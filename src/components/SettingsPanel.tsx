import { useEffect, useMemo, useState } from 'react';
import type { AppSettings, McpServerConfig, ModelConfig } from '../types/api';
import { useChatStore } from '../stores/chat-store';

interface SettingsPanelProps {
  onClose: () => void;
}

type SettingsTab = 'model' | 'mcp';

const emptyModel: ModelConfig = {
  id: 'deepseek-v4-pro',
  provider: 'DeepSeek V4 Pro',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-pro',
  apiKeyMasked: ''
};

const emptyWeatherMcp: McpServerConfig = {
  id: 'weather',
  name: '天气 MCP',
  url: '',
  transport: 'streamable-http',
  enabled: false,
  toolName: 'get_weather',
  authTokenMasked: ''
};

export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [activeTab, setActiveTab] = useState<SettingsTab>('model');
  const [selectedModelId, setSelectedModelId] = useState('deepseek-v4-pro');
  const [provider, setProvider] = useState('DeepSeek V4 Pro');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com');
  const [modelName, setModelName] = useState('deepseek-v4-pro');
  const [apiKey, setApiKey] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpName, setMcpName] = useState('天气 MCP');
  const [mcpToolName, setMcpToolName] = useState('get_weather');
  const [mcpToken, setMcpToken] = useState('');
  const [mcpEnabled, setMcpEnabled] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [mcpSaveState, setMcpSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [mcpErrorMessage, setMcpErrorMessage] = useState('');
  const activeModelId = useChatStore((state) => state.activeModelId);
  const setActiveModelId = useChatStore((state) => state.setActiveModelId);

  const selectedModel = useMemo(
    () => settings?.models.find((model) => model.id === selectedModelId) ?? emptyModel,
    [selectedModelId, settings]
  );

  const weatherMcp = useMemo(
    () => settings?.mcpServers.find((server) => server.id === 'weather') ?? emptyWeatherMcp,
    [settings]
  );

  useEffect(() => {
    void refreshSettings();
  }, []);

  useEffect(() => {
    setProvider(selectedModel.provider);
    setBaseUrl(selectedModel.baseUrl);
    setModelName(selectedModel.model);
    setApiKey('');
    setSaveState('idle');
    setErrorMessage('');
  }, [selectedModel]);

  useEffect(() => {
    setMcpName(weatherMcp.name);
    setMcpUrl(weatherMcp.url);
    setMcpToolName(weatherMcp.toolName || 'get_weather');
    setMcpEnabled(weatherMcp.enabled);
    setMcpToken('');
    setMcpSaveState('idle');
    setMcpErrorMessage('');
  }, [weatherMcp]);

  async function refreshSettings() {
    const nextSettings = await window.voucherAI.getSettings();
    setSettings(nextSettings);
    setSelectedModelId(
      nextSettings.models.some((model) => model.id === 'deepseek-v4-pro')
        ? 'deepseek-v4-pro'
        : nextSettings.activeModelId
    );
  }

  async function saveModelConfig() {
    const nextConfig: ModelConfig = {
      ...selectedModel,
      id: selectedModelId,
      provider: provider.trim() || selectedModel.provider,
      baseUrl: baseUrl.trim(),
      model: modelName.trim(),
      apiKey: apiKey.trim() || undefined,
      apiKeyMasked: apiKey.trim() ? undefined : selectedModel.apiKeyMasked
    };

    if (!nextConfig.baseUrl || !nextConfig.model) {
      setSaveState('error');
      setErrorMessage('Base URL 和模型名称不能为空。');
      return;
    }

    setSaveState('saving');
    setErrorMessage('');
    try {
      await window.voucherAI.saveModelConfig(nextConfig);
      setActiveModelId(nextConfig.id);
      await refreshSettings();
      setSaveState('saved');
    } catch (error) {
      setSaveState('error');
      setErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveWeatherMcpConfig() {
    const nextConfig: McpServerConfig = {
      ...weatherMcp,
      id: 'weather',
      name: mcpName.trim() || '天气 MCP',
      url: mcpUrl.trim(),
      transport: 'streamable-http',
      enabled: mcpEnabled,
      toolName: mcpToolName.trim() || undefined,
      authToken: mcpToken.trim() || undefined,
      authTokenMasked: mcpToken.trim() ? undefined : weatherMcp.authTokenMasked
    };

    if (nextConfig.enabled && !nextConfig.url) {
      setMcpSaveState('error');
      setMcpErrorMessage('启用天气 MCP 前，需要填写远程 MCP URL。');
      return;
    }

    setMcpSaveState('saving');
    setMcpErrorMessage('');
    try {
      await window.voucherAI.saveMcpServerConfig(nextConfig);
      await refreshSettings();
      setMcpSaveState('saved');
    } catch (error) {
      setMcpSaveState('error');
      setMcpErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  function selectModel(model: ModelConfig) {
    setSelectedModelId(model.id);
  }

  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true">
      <section className="settings-panel">
        <header>
          <div>
            <div className="eyebrow">Settings</div>
            <h2>系统配置</h2>
          </div>
          <button className="ghost-button" onClick={onClose}>
            关闭
          </button>
        </header>

        <div className="settings-tabs" role="tablist" aria-label="设置分类">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'model'}
            className={activeTab === 'model' ? 'active' : ''}
            onClick={() => setActiveTab('model')}
          >
            模型
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'mcp'}
            className={activeTab === 'mcp' ? 'active' : ''}
            onClick={() => setActiveTab('mcp')}
          >
            MCP 工具
          </button>
        </div>

        {activeTab === 'model' ? (
          <div className="settings-section settings-tab-panel" role="tabpanel">
            <h3>AI 模型</h3>
            <div className="model-config-grid">
              <div className="model-list">
                {settings?.models.map((model) => (
                  <button
                    type="button"
                    className={`model-list-item ${model.id === selectedModelId ? 'selected' : ''}`}
                    key={model.id}
                    onClick={() => selectModel(model)}
                  >
                    <strong>{model.provider}</strong>
                    <span>{model.model}</span>
                    <small>{model.apiKeyMasked || '未配置 Key'}</small>
                  </button>
                ))}
              </div>

              <div className="model-config-form">
                <div className="model-config-head">
                  <div>
                    <strong>{selectedModel.provider}</strong>
                    <span>{selectedModel.id === activeModelId ? '当前使用中' : '保存后切换为当前模型'}</span>
                  </div>
                  <button
                    type="button"
                    className={selectedModel.id === activeModelId ? 'model-active-button' : ''}
                    onClick={() => setActiveModelId(selectedModel.id)}
                  >
                    {selectedModel.id === activeModelId ? '使用中' : '仅切换'}
                  </button>
                </div>

                <label>
                  <span>服务商名称</span>
                  <input value={provider} onChange={(event) => setProvider(event.target.value)} />
                </label>
                <label>
                  <span>Base URL</span>
                  <input value={baseUrl} placeholder="https://api.deepseek.com" onChange={(event) => setBaseUrl(event.target.value)} />
                </label>
                <label>
                  <span>模型名称</span>
                  <input value={modelName} placeholder="deepseek-v4-pro" onChange={(event) => setModelName(event.target.value)} />
                </label>
                <label>
                  <span>API Key</span>
                  <input
                    value={apiKey}
                    type="password"
                    placeholder={selectedModel.apiKeyMasked ? `已保存：${selectedModel.apiKeyMasked}` : '粘贴 API Key'}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                </label>

                <div className="settings-save-row">
                  <span>
                    {saveState === 'saved'
                      ? '已保存并切换为当前模型。'
                      : saveState === 'error'
                        ? errorMessage
                        : '保存后会用于后续 AI 问答和任务路由。'}
                  </span>
                  <button type="button" className="primary-button" disabled={saveState === 'saving'} onClick={() => void saveModelConfig()}>
                    {saveState === 'saving' ? '保存中' : '保存模型配置'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="settings-section settings-tab-panel" role="tabpanel">
            <h3>工具 / MCP 服务</h3>
            <div className="model-config-form mcp-config-form">
              <div className="model-config-head">
                <div>
                  <strong>天气 MCP</strong>
                  <span>{weatherMcp.enabled && weatherMcp.url ? '天气查询会优先调用远程 MCP' : '未启用时使用内置天气源降级'}</span>
                </div>
                <label className="inline-toggle">
                  <input type="checkbox" checked={mcpEnabled} onChange={(event) => setMcpEnabled(event.target.checked)} />
                  <span>启用</span>
                </label>
              </div>

              <label>
                <span>服务名称</span>
                <input value={mcpName} placeholder="天气 MCP" onChange={(event) => setMcpName(event.target.value)} />
              </label>
              <label>
                <span>远程 MCP URL</span>
                <input value={mcpUrl} placeholder="https://example.com/mcp" onChange={(event) => setMcpUrl(event.target.value)} />
              </label>
              <label>
                <span>工具名</span>
                <input value={mcpToolName} placeholder="get_weather" onChange={(event) => setMcpToolName(event.target.value)} />
              </label>
              <label>
                <span>鉴权 Token</span>
                <input
                  value={mcpToken}
                  type="password"
                  placeholder={weatherMcp.authTokenMasked ? `已保存：${weatherMcp.authTokenMasked}` : '可选，Bearer Token'}
                  onChange={(event) => setMcpToken(event.target.value)}
                />
              </label>

              <div className="settings-save-row">
                <span>
                  {mcpSaveState === 'saved'
                    ? '天气 MCP 配置已保存。'
                    : mcpSaveState === 'error'
                      ? mcpErrorMessage
                      : '远程 MCP 不可用时会自动切换到内置天气源。'}
                </span>
                <button type="button" className="primary-button" disabled={mcpSaveState === 'saving'} onClick={() => void saveWeatherMcpConfig()}>
                  {mcpSaveState === 'saving' ? '保存中' : '保存 MCP 配置'}
                </button>
              </div>
            </div>

            <p className="settings-boundary-note">
              模型 Key 和 MCP Token 只保存在本机应用数据目录。天气、搜索等实时问题会优先走工具能力，不让模型凭记忆编造。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
