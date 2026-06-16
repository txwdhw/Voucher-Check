import type { ModelConfig } from './types/api';

export const builtInModels: ModelConfig[] = [
  {
    id: 'auto',
    provider: 'Auto',
    baseUrl: 'local://router',
    model: '自动选择'
  },
  {
    id: 'deepseek-v4-flash',
    provider: 'DeepSeek V4 Flash',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash'
  },
  {
    id: 'deepseek-v4-pro',
    provider: 'DeepSeek V4 Pro',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-v4-pro'
  },
  {
    id: 'glm',
    provider: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn',
    model: 'glm-4'
  },
  {
    id: 'kimi',
    provider: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn',
    model: 'moonshot-v1-32k'
  },
  {
    id: 'ollama',
    provider: 'Ollama',
    baseUrl: 'http://localhost:11434',
    model: 'qwen2.5:7b'
  }
];

export type ModelTaskType = 'short-chat' | 'report-summary' | 'audit-review' | 'complex-reasoning';

export function getModelLabel(modelId: string) {
  const model = builtInModels.find((item) => item.id === modelId) ?? builtInModels[0];
  return model.id === 'auto' ? 'Auto' : `${model.provider} · ${model.model}`;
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
