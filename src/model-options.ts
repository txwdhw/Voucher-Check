import type { ModelConfig } from './types/api';

interface ModelDisplayInfo {
  provider: string;
  shortName: string;
  color: string;
  logo: string;  // 简单 SVG 路径或单字母
}

export const MODEL_DISPLAY: Record<string, ModelDisplayInfo> = {
  'auto':          { provider: 'Auto',   shortName: '自动',   color: '#667575', logo: 'A' },
  'deepseek-v4-pro':   { provider: 'DeepSeek', shortName: 'DeepSeek V4 Pro',   color: '#4F46E5', logo: 'D' },
  'deepseek-v4-flash': { provider: 'DeepSeek', shortName: 'DeepSeek V4 Flash', color: '#6366F1', logo: 'D' },
  'glm':               { provider: '智谱',    shortName: '智谱 GLM-4',        color: '#2563EB', logo: 'G' },
  'kimi':              { provider: '月之暗面', shortName: 'Moonshot Kimi',    color: '#8B5CF6', logo: 'K' },
  'ollama':            { provider: '本地',     shortName: '本地 Qwen 7B',     color: '#6B7280', logo: 'O' },
};

export const builtInModels: ModelConfig[] = [
  { id: 'auto', provider: 'Auto', baseUrl: 'local://router', model: '自动选择' },
  { id: 'deepseek-v4-pro', provider: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro' },
  { id: 'deepseek-v4-flash', provider: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash' },
  { id: 'glm', provider: '智谱', baseUrl: 'https://open.bigmodel.cn', model: 'glm-4' },
  { id: 'kimi', provider: '月之暗面', baseUrl: 'https://api.moonshot.cn', model: 'moonshot-v1-32k' },
  { id: 'ollama', provider: 'Ollama', baseUrl: 'http://localhost:11434', model: 'qwen2.5:7b' },
];

export type ModelTaskType = 'short-chat' | 'report-summary' | 'audit-review' | 'complex-reasoning';

export function getModelLabel(modelId: string) {
  const info = MODEL_DISPLAY[modelId];
  return info ? info.shortName : modelId;
}

export function resolveModelForTask(modelId: string, taskType: ModelTaskType) {
  if (modelId !== 'auto') {
    return builtInModels.find((item) => item.id === modelId) ?? builtInModels[0];
  }

  if (taskType === 'short-chat') {
    return builtInModels.find((item) => item.id === 'deepseek-v4-flash') ?? builtInModels[0];
  }

  return builtInModels.find((item) => item.id === 'deepseek-v4-pro') ?? builtInModels[0];
}
