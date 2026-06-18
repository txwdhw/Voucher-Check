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
    model: 'glm-4',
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
    id: 'ollama',
    provider: 'Ollama',
    baseUrl: 'http://localhost:11434',
    model: 'qwen2.5:7b',
    apiKeyMasked: '本地服务'
  }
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
      (model.id === 'ollama' ? ' 本地模型需先启动 Ollama 服务（ollama serve）。' : '')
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
    authToken: server.encryptedAuthToken ? decryptSecret(server.encryptedAuthToken) : undefined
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
