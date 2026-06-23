import { app, safeStorage, type IpcMain } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppSettings, LicenseStatus, McpServerConfig, ModelConfig } from '../../src/types/api.js';
import type { RuntimeMcpServerConfig } from '../services/mcp-client.js';

type StoredModelConfig = ModelConfig & {
  encryptedApiKey?: string;
};

type StoredMcpServerConfig = McpServerConfig & {
  encryptedAuthToken?: string;
};

type StoredSettings = {
  activeModelId: string;
  models: StoredModelConfig[];
  mcpServers: StoredMcpServerConfig[];
};

export type RuntimeModelConfig = {
  id: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
};

export type RuntimeModelTaskType = 'short-chat' | 'report-summary' | 'audit-review' | 'complex-reasoning';

// ── 模型能力标签 ──

export interface ModelCapability {
  toolCalling: boolean;
  structuredOutput: boolean;
  reasoning: boolean;
  longContext: boolean;
  local: boolean;
  vision: boolean;
  maxContextTokens: number;
  costLevel: 'low' | 'medium' | 'high';
}

// ── 供应商适配接口 ──

export interface LlmProvider {
  id: string;
  name: string;
  baseUrl: string;
  capabilities: ModelCapability;
  buildRequest: (model: string, messages: Array<{role:string;content:string}>, options: {
    temperature?: number;
    tools?: Array<any>;
    stream?: boolean;
    responseFormat?: 'text' | 'json_object';
  }) => { url: string; headers: Record<string,string>; body: string };
}

// ── 已知供应商能力注册表 ──

const PROVIDER_CAPABILITIES: Record<string, ModelCapability> = {
  'deepseek-v4-pro': {
    toolCalling: true, structuredOutput: true, reasoning: true,
    longContext: true, local: false, vision: false,
    maxContextTokens: 128000, costLevel: 'medium'
  },
  'deepseek-v4-flash': {
    toolCalling: true, structuredOutput: true, reasoning: false,
    longContext: true, local: false, vision: false,
    maxContextTokens: 128000, costLevel: 'low'
  },
  'glm': {
    toolCalling: true, structuredOutput: true, reasoning: true,
    longContext: true, local: false, maxContextTokens: 128000, costLevel: 'low',
    vision: true
  },
  'kimi': {
    toolCalling: true, structuredOutput: false, reasoning: false,
    longContext: true, local: false, vision: false,
    maxContextTokens: 32000, costLevel: 'low'
  },
  'minimax': {
    toolCalling: true, structuredOutput: true, reasoning: true,
    longContext: true, local: false, vision: true,
    maxContextTokens: 245760, costLevel: 'low'
  },
};

export function getModelCapability(modelId: string): ModelCapability {
  return PROVIDER_CAPABILITIES[modelId] ?? {
    toolCalling: false, structuredOutput: false, reasoning: false,
    longContext: false, local: false, vision: false,
    maxContextTokens: 32000, costLevel: 'medium'
  };
}

// ── 能力驱动任务路由 ──

export type RoutedModelTask =
  | 'intent_detect' | 'finding_query' | 'report_summary'
  | 'risk_explain' | 'cross_period' | 'tax_review'
  | 'report_writing' | 'result_verify';

export interface TaskRequirement {
  needsToolCalling: boolean;
  needsStructuredOutput: boolean;
  needsReasoning: boolean;
  needsLongContext: boolean;
  preferLowCost: boolean;
}

const TASK_REQUIREMENTS: Record<RoutedModelTask, TaskRequirement> = {
  intent_detect:       { needsToolCalling: false, needsStructuredOutput: false, needsReasoning: false, needsLongContext: false, preferLowCost: true },
  finding_query:       { needsToolCalling: true,  needsStructuredOutput: false, needsReasoning: false, needsLongContext: false, preferLowCost: false },
  report_summary:      { needsToolCalling: false, needsStructuredOutput: true,  needsReasoning: false, needsLongContext: true,  preferLowCost: false },
  risk_explain:        { needsToolCalling: true,  needsStructuredOutput: true,  needsReasoning: true,  needsLongContext: false, preferLowCost: false },
  cross_period:        { needsToolCalling: true,  needsStructuredOutput: false, needsReasoning: true,  needsLongContext: true,  preferLowCost: false },
  tax_review:          { needsToolCalling: true,  needsStructuredOutput: true,  needsReasoning: true,  needsLongContext: true,  preferLowCost: false },
  report_writing:      { needsToolCalling: false, needsStructuredOutput: false, needsReasoning: false, needsLongContext: true,  preferLowCost: false },
  result_verify:       { needsToolCalling: false, needsStructuredOutput: true,  needsReasoning: true,  needsLongContext: false, preferLowCost: true },
};

export function matchModelForTask(
  task: RoutedModelTask,
  availableModels: string[]
): string {
  const req = TASK_REQUIREMENTS[task];
  if (!req) return availableModels[0] ?? 'auto';

  let best = availableModels[0];
  let bestScore = -1;

  for (const modelId of availableModels) {
    const cap = getModelCapability(modelId);
    if (cap.local) continue; // 跳过本地模型

    let score = 0;
    if (!req.needsToolCalling || cap.toolCalling) score += 10;
    if (!req.needsStructuredOutput || cap.structuredOutput) score += 5;
    if (!req.needsReasoning || cap.reasoning) score += 8;
    if (!req.needsLongContext || cap.longContext) score += 3;
    if (req.preferLowCost && cap.costLevel === 'low') score += 5;

    if (score > bestScore) {
      bestScore = score;
      best = modelId;
    }
  }

  return best;
}

const defaultModelConfigs: StoredModelConfig[] = [
  {
    id: 'auto',
    provider: 'Auto',
    baseUrl: 'local://router',
    model: '自动选择',
    apiKeyMasked: '内置路由'
  },
  {
    id: 'deepseek-v4-flash',
    provider: 'DeepSeek V4 Flash',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash',
    apiKeyMasked: ''
  },
  {
    id: 'deepseek-v4-pro',
    provider: 'DeepSeek V4 Pro',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-pro',
    apiKeyMasked: ''
  },
  {
    id: 'glm',
    provider: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn',
    model: 'glm-4v',
    apiKeyMasked: ''
  },
  {
    id: 'kimi',
    provider: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn',
    model: 'moonshot-v1-32k',
    apiKeyMasked: ''
  },
  {
    id: 'minimax',
    provider: 'MiniMax',
    baseUrl: 'https://api.minimax.chat/v1',
    model: 'minimax-M3',
    apiKeyMasked: ''
  },
];

const defaultMcpServers: StoredMcpServerConfig[] = [
  {
    id: 'weather',
    name: '天气 MCP',
    url: '',
    transport: 'streamable-http',
    enabled: false,
    toolName: 'get_weather',
    authTokenMasked: ''
  },
  {
    id: 'one-search',
    name: 'OneSearch MCP',
    url: '',
    transport: 'stdio',
    enabled: false,
    command: 'npx',
    args: ['-y', 'one-search-mcp'],
    envVars: [],
    toolName: 'one_search',
    authTokenMasked: ''
  },
  {
    id: 'bing-search',
    name: 'Bing 搜索',
    url: 'https://api.bing.microsoft.com/v7.0/search',
    transport: 'streamable-http',
    enabled: false,
    toolName: '',
    authTokenMasked: ''
  }
];

const deepseekModelIds = new Set(['deepseek', 'deepseek-v4-flash', 'deepseek-v4-pro']);

let settingsCache: StoredSettings | null = null;

export function registerSettingsIpc(ipcMain: IpcMain) {
  ipcMain.handle('settings:get', async (): Promise<AppSettings> => {
    const settings = await loadSettings();
    return {
      activeModelId: normalizeActiveModelId(settings.activeModelId),
      models: settings.models.map(sanitizeModelConfig),
      mcpServers: settings.mcpServers.map(sanitizeMcpServerConfig),
      llmEnabled: settings.activeModelId !== 'auto'
    };
  });

  ipcMain.handle('settings:model-save', async (_event, config: ModelConfig): Promise<{ ok: true }> => {
    const settings = await loadSettings();
    const encryptedApiKey = config.apiKey ? encryptSecret(config.apiKey) : undefined;
    const apiKeyMasked = config.apiKey ? maskSecret(config.apiKey) : undefined;

    settings.activeModelId = normalizeActiveModelId(config.id);
    settings.models = upsertModel(settings.models, config, encryptedApiKey, apiKeyMasked);

    if (deepseekModelIds.has(config.id) && encryptedApiKey && apiKeyMasked) {
      settings.models = syncDeepSeekApiKey(settings.models, encryptedApiKey, apiKeyMasked);
    }

    settingsCache = settings;
    await saveSettings(settings);
    return { ok: true };
  });

  ipcMain.handle('settings:mcp-save', async (_event, config: McpServerConfig): Promise<{ ok: true }> => {
    const settings = await loadSettings();
    const encryptedAuthToken = config.authToken ? encryptSecret(config.authToken) : undefined;
    const authTokenMasked = config.authToken ? maskSecret(config.authToken) : undefined;

    settings.mcpServers = upsertMcpServer(settings.mcpServers, config, encryptedAuthToken, authTokenMasked);
    settingsCache = settings;
    await saveSettings(settings);
    return { ok: true };
  });

  ipcMain.handle('license:status', async (): Promise<LicenseStatus> => ({
    activated: true,
    licenseType: 'development',
    deviceLimit: 1,
    activatedDevices: 1
  }));

  ipcMain.handle('license:activate', async (_event, _key: string): Promise<LicenseStatus> => ({
    activated: true,
    licenseType: 'development',
    deviceLimit: 1,
    activatedDevices: 1
  }));
}

export async function getRuntimeModelConfig(modelId: string, taskType: RuntimeModelTaskType): Promise<RuntimeModelConfig> {
  const settings = await loadSettings();
  const resolvedId = resolveModelId(modelId, taskType);
  const model = settings.models.find((item) => item.id === resolvedId);

  if (!model) {
    throw new Error(`未找到模型配置：${resolvedId}`);
  }
  if (model.baseUrl.startsWith('local://')) {
    throw new Error('Auto 路由没有解析到可调用模型，请检查 DeepSeek V4 Flash/Pro 配置。');
  }
  if (!model.encryptedApiKey) {
    throw new Error(
      `${model.provider} 尚未配置 API Key。请在设置 → 模型配置中添加 Key 后重试。` +
      ''
    );
  }

  return {
    id: model.id,
    provider: model.provider,
    baseUrl: model.baseUrl,
    model: model.model,
    apiKey: decryptSecret(model.encryptedApiKey)
  };
}

export async function getRuntimeMcpServerConfig(id: string): Promise<RuntimeMcpServerConfig | null> {
  const settings = await loadSettings();
  const server = settings.mcpServers.find((item) => item.id === id);
  if (!server || !server.enabled || !server.url.trim()) {
    return null;
  }

  return {
    id: server.id,
    name: server.name,
    url: server.url,
    transport: server.transport,
    enabled: server.enabled,
    toolName: server.toolName,
    authToken: server.encryptedAuthToken ? decryptSecret(server.encryptedAuthToken) : undefined,
    command: server.command,
    args: server.args,
    envVars: server.envVars
  };
}

async function loadSettings(): Promise<StoredSettings> {
  if (settingsCache) {
    return settingsCache;
  }

  try {
    const raw = await fs.readFile(settingsPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoredSettings>;
    settingsCache = {
      activeModelId: normalizeActiveModelId(parsed.activeModelId || 'auto'),
      models: migrateSettingsModels(parsed.models ?? []),
      mcpServers: migrateMcpServers(parsed.mcpServers ?? [])
    };
    return settingsCache;
  } catch {
    settingsCache = {
      activeModelId: 'auto',
      models: defaultModelConfigs,
      mcpServers: defaultMcpServers
    };
    return settingsCache;
  }
}

async function saveSettings(settings: StoredSettings) {
  const filePath = settingsPath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(settings, null, 2), 'utf8');
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'model-settings.json');
}

function migrateSettingsModels(storedModels: StoredModelConfig[]) {
  const legacyDeepSeek = storedModels.find((model) => model.id === 'deepseek');
  const byId = new Map<string, StoredModelConfig>();

  for (const model of defaultModelConfigs) {
    byId.set(model.id, model);
  }

  for (const model of storedModels) {
    if (model.id === 'deepseek') {
      continue;
    }
    byId.set(model.id, { ...byId.get(model.id), ...model });
  }

  if (legacyDeepSeek?.encryptedApiKey || legacyDeepSeek?.apiKeyMasked) {
    for (const id of ['deepseek-v4-flash', 'deepseek-v4-pro']) {
      byId.set(id, {
        ...byId.get(id),
        encryptedApiKey: legacyDeepSeek.encryptedApiKey,
        apiKeyMasked: legacyDeepSeek.apiKeyMasked
      } as StoredModelConfig);
    }
  }

  return Array.from(byId.values());
}

function migrateMcpServers(storedServers: StoredMcpServerConfig[]) {
  const byId = new Map<string, StoredMcpServerConfig>();
  for (const server of defaultMcpServers) {
    byId.set(server.id, server);
  }
  for (const server of storedServers) {
    byId.set(server.id, { ...byId.get(server.id), ...server });
  }
  return Array.from(byId.values());
}

function upsertModel(
  models: StoredModelConfig[],
  config: ModelConfig,
  encryptedApiKey?: string,
  apiKeyMasked?: string,
) {
  const existing = models.find((item) => item.id === config.id);
  const nextConfig: StoredModelConfig = {
    ...existing,
    ...config,
    apiKeyMasked: apiKeyMasked ?? config.apiKeyMasked ?? existing?.apiKeyMasked ?? ''
  };

  delete nextConfig.apiKey;
  if (encryptedApiKey) {
    nextConfig.encryptedApiKey = encryptedApiKey;
  } else if (existing?.encryptedApiKey) {
    nextConfig.encryptedApiKey = existing.encryptedApiKey;
  }

  return models.some((item) => item.id === nextConfig.id)
    ? models.map((item) => (item.id === nextConfig.id ? nextConfig : item))
    : [...models, nextConfig];
}

function upsertMcpServer(
  servers: StoredMcpServerConfig[],
  config: McpServerConfig,
  encryptedAuthToken?: string,
  authTokenMasked?: string,
) {
  const existing = servers.find((item) => item.id === config.id);
  const nextConfig: StoredMcpServerConfig = {
    ...existing,
    ...config,
    authTokenMasked: authTokenMasked ?? config.authTokenMasked ?? existing?.authTokenMasked ?? ''
  };

  delete nextConfig.authToken;
  if (encryptedAuthToken) {
    nextConfig.encryptedAuthToken = encryptedAuthToken;
  } else if (existing?.encryptedAuthToken) {
    nextConfig.encryptedAuthToken = existing.encryptedAuthToken;
  }

  return servers.some((item) => item.id === nextConfig.id)
    ? servers.map((item) => (item.id === nextConfig.id ? nextConfig : item))
    : [...servers, nextConfig];
}

function syncDeepSeekApiKey(models: StoredModelConfig[], encryptedApiKey: string, apiKeyMasked: string) {
  return models.map((model) =>
    model.id === 'deepseek-v4-flash' || model.id === 'deepseek-v4-pro'
      ? {
          ...model,
          encryptedApiKey,
          apiKeyMasked
        }
      : model
  );
}

function normalizeActiveModelId(modelId: string) {
  return modelId === 'deepseek' ? 'deepseek-v4-pro' : modelId;
}

function resolveModelId(modelId: string, taskType: RuntimeModelTaskType) {
  const normalized = normalizeActiveModelId(modelId);
  if (normalized !== 'auto') {
    return normalized;
  }
  if (taskType === 'short-chat') {
    return 'deepseek-v4-flash';
  }
  return 'deepseek-v4-pro';
}

function sanitizeModelConfig(model: StoredModelConfig): ModelConfig {
  const { encryptedApiKey: _encryptedApiKey, apiKey: _apiKey, ...safeModel } = model;
  return safeModel;
}

function sanitizeMcpServerConfig(server: StoredMcpServerConfig): McpServerConfig {
  const { encryptedAuthToken: _encryptedAuthToken, authToken: _authToken, ...safeServer } = server;
  return safeServer;
}

function encryptSecret(secret: string) {
  if (!safeStorage.isEncryptionAvailable()) {
    return Buffer.from(secret, 'utf8').toString('base64');
  }
  return safeStorage.encryptString(secret).toString('base64');
}

function decryptSecret(encryptedSecret: string) {
  const buffer = Buffer.from(encryptedSecret, 'base64');
  if (!safeStorage.isEncryptionAvailable()) {
    return buffer.toString('utf8');
  }
  return safeStorage.decryptString(buffer);
}

function maskSecret(secret: string) {
  if (secret.length <= 8) {
    return '********';
  }
  return `${secret.slice(0, 4)}****${secret.slice(-4)}`;
}
