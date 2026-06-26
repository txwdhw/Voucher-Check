import { useEffect, useMemo, useState } from 'react';
import type { AppSettings, McpServerConfig, ModelConfig } from '../types/api';
import { useChatStore, normalizeWorkspaceRoot } from '../stores/chat-store';
import { ExemptionCenter } from './ExemptionCenter';
import { RuleManager } from './RuleManager';
import { BatchRunner } from './BatchRunner';

interface SettingsPanelProps {
  onClose: () => void;
}

type SettingsTab = 'model' | 'mcp' | 'exemption' | 'rules' | 'batch' | 'general';
type SettingsGroup = 'ai' | 'voucher' | 'general';

const settingsGroups: Array<{ id: SettingsGroup; label: string }> = [
  { id: 'ai', label: '智能能力' },
  { id: 'voucher', label: '凭证检查' },
  { id: 'general', label: '通用设置' },
];

const settingsTabs: Array<{ id: SettingsTab; label: string; description: string; group: SettingsGroup }> = [
  { id: 'model', label: '模型服务', description: 'AI 服务商、模型名、API Key', group: 'ai' },
  { id: 'mcp', label: 'MCP 工具', description: '外部工具服务与鉴权', group: 'ai' },
  { id: 'exemption', label: '豁免中心', description: '试运行、转正、撤销', group: 'voucher' },
  { id: 'rules', label: '规则管理', description: '规则启停、等级、阈值', group: 'voucher' },
  { id: 'batch', label: '批量跑账套', description: '多账套任务队列', group: 'voucher' },
  { id: 'general', label: '工作空间', description: '根目录、通用偏好', group: 'general' },
];

const emptyModel: ModelConfig = {
  id: 'deepseek-v4-pro',
  provider: 'DeepSeek V4 Pro',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-v4-pro',
  apiKeyMasked: ''
};

function isHiddenSettingsModel(model: ModelConfig) {
  const key = `${model.id} ${model.provider} ${model.model}`.toLowerCase();
  return model.id === 'auto' || key.includes('ollama');
}

export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [activeGroup, setActiveGroup] = useState<SettingsGroup>('ai');
  const [activeTab, setActiveTab] = useState<SettingsTab>('model');
  const [workspaceRootInput, setWorkspaceRootInput] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('deepseek-v4-pro');
  const [isCreatingModel, setIsCreatingModel] = useState(false);
  const [provider, setProvider] = useState('DeepSeek V4 Pro');
  const [baseUrl, setBaseUrl] = useState('https://api.deepseek.com');
  const [modelName, setModelName] = useState('deepseek-v4-pro');
  const [apiKey, setApiKey] = useState('');
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpName, setMcpName] = useState('');
  const [mcpToolName, setMcpToolName] = useState('');
  const [mcpToken, setMcpToken] = useState('');
  const [mcpEnabled, setMcpEnabled] = useState(false);
  const [mcpTransport, setMcpTransport] = useState<'streamable-http' | 'stdio'>('streamable-http');
  const [mcpCommand, setMcpCommand] = useState('');
  const [mcpArgs, setMcpArgs] = useState('');
  const [mcpEnvVars, setMcpEnvVars] = useState('');
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [mcpSaveState, setMcpSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [mcpErrorMessage, setMcpErrorMessage] = useState('');
  const activeModelId = useChatStore((state) => state.activeModelId);
  const setActiveModelId = useChatStore((state) => state.setActiveModelId);
  const workspaceRoot = useChatStore((state) => state.workspaceRoot);
  const setWorkspaceRoot = useChatStore((state) => state.setWorkspaceRoot);

  const selectedModel = useMemo(
    () =>
      settings?.models.find((model) => model.id === selectedModelId) ??
      (isCreatingModel
        ? {
            id: selectedModelId,
            provider: provider || '自定义模型',
            baseUrl,
            model: modelName,
            apiKeyMasked: ''
          }
        : emptyModel),
    [baseUrl, isCreatingModel, modelName, provider, selectedModelId, settings]
  );

  const visibleModels = useMemo(
    () => settings?.models.filter((model) => !isHiddenSettingsModel(model)) ?? [],
    [settings]
  );

  const editingMcp = useMemo(
    () => settings?.mcpServers.find((s) => s.id === editingMcpId) ?? null,
    [settings, editingMcpId]
  );

  useEffect(() => {
    void refreshSettings();
  }, []);

  useEffect(() => {
    setWorkspaceRootInput(workspaceRoot);
  }, [workspaceRoot]);

  function switchGroup(groupId: SettingsGroup) {
    setActiveGroup(groupId);
    const firstTab = settingsTabs.find((t) => t.group === groupId);
    if (firstTab) setActiveTab(firstTab.id);
  }

  async function handleSelectWorkspaceRoot() {
    const selected = await window.voucherAI.selectWorkspaceRoot({ defaultPath: workspaceRootInput });
    if (selected) {
      setWorkspaceRootInput(selected);
      setWorkspaceRoot(selected);
    }
  }

  useEffect(() => {
    if (isCreatingModel) return;
    setProvider(selectedModel.provider);
    setBaseUrl(selectedModel.baseUrl);
    setModelName(selectedModel.model);
    setApiKey('');
    setSaveState('idle');
    setErrorMessage('');
  }, [isCreatingModel, selectedModel]);

  useEffect(() => {
    if (!editingMcp) return;
    setMcpName(editingMcp.name);
    setMcpUrl(editingMcp.url || '');
    setMcpToolName(editingMcp.toolName || '');
    setMcpEnabled(editingMcp.enabled);
    setMcpTransport(editingMcp.transport === 'stdio' ? 'stdio' : 'streamable-http');
    setMcpCommand(editingMcp.command || '');
    setMcpArgs((editingMcp.args ?? []).join(' '));
    setMcpEnvVars((editingMcp.envVars ?? []).join('\n'));
    setMcpToken('');
    setMcpSaveState('idle');
    setMcpErrorMessage('');
  }, [editingMcp]);

  async function refreshSettings(preferredModelId?: string) {
    const nextSettings = await window.voucherAI.getSettings();
    const nextVisibleModels = nextSettings.models.filter((model) => !isHiddenSettingsModel(model));
    setSettings(nextSettings);
    setSelectedModelId(
      preferredModelId && nextVisibleModels.some((model) => model.id === preferredModelId)
        ? preferredModelId
        : nextVisibleModels.some((model) => model.id === nextSettings.activeModelId)
        ? nextSettings.activeModelId
        : nextVisibleModels.some((model) => model.id === 'deepseek-v4-pro')
        ? 'deepseek-v4-pro'
        : nextVisibleModels[0]?.id ?? nextSettings.activeModelId
    );
  }

  function startCreateModel() {
    const id = `custom-${Date.now()}`;
    setIsCreatingModel(true);
    setSelectedModelId(id);
    setProvider('');
    setBaseUrl('');
    setModelName('');
    setApiKey('');
    setSaveState('idle');
    setErrorMessage('');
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

    if (!nextConfig.provider || !nextConfig.baseUrl || !nextConfig.model) {
      setSaveState('error');
      setErrorMessage('服务商名称、Base URL 和模型名称不能为空。');
      return;
    }

    setSaveState('saving');
    setErrorMessage('');
    try {
      await window.voucherAI.saveModelConfig(nextConfig);
      setActiveModelId(nextConfig.id);
      setIsCreatingModel(false);
      await refreshSettings(nextConfig.id);
      setSaveState('saved');
    } catch (error) {
      setSaveState('error');
      setErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  async function saveMcpConfig() {
    if (!editingMcpId) {
      setMcpSaveState('error');
      setMcpErrorMessage('内部错误：未选择编辑的 MCP 服务。');
      return;
    }

    const base = editingMcp ?? { id: editingMcpId, name: '', url: '', transport: 'streamable-http' as const, enabled: false, authTokenMasked: '' };

    const nextConfig: McpServerConfig = {
      ...base,
      id: editingMcpId,
      name: mcpName.trim() || base.name,
      url: mcpUrl.trim(),
      transport: mcpTransport,
      enabled: mcpEnabled,
      toolName: mcpToolName.trim() || undefined,
      command: mcpTransport === 'stdio' ? (mcpCommand.trim() || undefined) : undefined,
      args: mcpTransport === 'stdio' ? mcpArgs.trim().split(/\s+/).filter(Boolean) : undefined,
      envVars: mcpTransport === 'stdio' ? mcpEnvVars.trim().split('\n').filter(Boolean) : undefined,
      authToken: mcpToken.trim() || undefined,
      authTokenMasked: mcpToken.trim() ? undefined : base.authTokenMasked
    };

    if (nextConfig.enabled) {
      if (mcpTransport !== 'stdio' && !nextConfig.url) {
        setMcpSaveState('error');
        setMcpErrorMessage('启用 HTTP MCP 前，需要填写远程 URL。');
        return;
      }
      if (mcpTransport === 'stdio' && !nextConfig.command) {
        setMcpSaveState('error');
        setMcpErrorMessage('启用 stdio MCP 前，需要填写启动命令。');
        return;
      }
    }

    setMcpSaveState('saving');
    setMcpErrorMessage('');
    try {
      await window.voucherAI.saveMcpServerConfig(nextConfig);
      await refreshSettings();
      setEditingMcpId(null);
    } catch (error) {
      setMcpSaveState('error');
      setMcpErrorMessage(error instanceof Error ? error.message : String(error));
    }
  }

  function selectModel(model: ModelConfig) {
    setIsCreatingModel(false);
    setSelectedModelId(model.id);
  }

  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true">
      <section className="settings-panel">
        <div className="settings-layout">
          <nav className="settings-group-nav" aria-label="设置分组">
            {settingsGroups.map((group) => (
              <button
                type="button"
                className={activeGroup === group.id ? 'active' : ''}
                key={group.id}
                onClick={() => switchGroup(group.id)}
              >
                {group.label}
              </button>
            ))}
          </nav>

          <nav className="settings-side-tabs" role="tablist" aria-label="设置分类">
            {settingsTabs.filter((tab) => tab.group === activeGroup).map((tab) => (
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={activeTab === tab.id ? 'active' : ''}
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
              >
                <span className="settings-tab-copy">
                  <strong>{tab.label}</strong>
                  <span>{tab.description}</span>
                </span>
              </button>
            ))}
          </nav>

          <div className="settings-content" role="tabpanel">
            <div className="settings-content-actions">
              <button className="ghost-button" onClick={onClose}>
                关闭
              </button>
            </div>

            {activeTab === 'model' ? (
              <div className="settings-section settings-tab-panel">
                <div className="model-config-grid">
                  <div className="model-list">
                    {visibleModels.map((model) => (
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
                    <button
                      type="button"
                      className={`model-list-item model-list-add ${isCreatingModel ? 'selected' : ''}`}
                      onClick={startCreateModel}
                    >
                      <strong>新增自定义模型</strong>
                      <span>OpenAI 兼容服务商</span>
                      <small>手动填写 Base URL、模型名和 API Key</small>
                    </button>
                  </div>

                  <div className="model-config-form">
                    <div className="model-config-head">
                      <div>
                        <strong>{isCreatingModel ? '新增自定义模型' : selectedModel.provider}</strong>
                        <span>{isCreatingModel ? '保存后会自动切换为当前模型' : selectedModel.id === activeModelId ? '当前使用中' : '保存后切换为当前模型'}</span>
                      </div>
                      <button
                        type="button"
                        className={selectedModel.id === activeModelId ? 'model-active-button' : ''}
                        disabled={isCreatingModel}
                        onClick={() => setActiveModelId(selectedModel.id)}
                      >
                        {isCreatingModel ? '待保存' : selectedModel.id === activeModelId ? '使用中' : '仅切换'}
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
                        {saveState === 'saving' ? '保存中' : isCreatingModel ? '保存自定义模型' : '保存模型配置'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {activeTab === 'mcp' ? (
              <div className="settings-section settings-tab-panel">
                <h3>工具 / MCP 服务</h3>

                {editingMcpId ? (
                  <div className="model-config-form mcp-config-form">
                    <div className="model-config-head">
                      <div>
                        <strong>{editingMcp?.name ?? '编辑 MCP 服务'}</strong>
                        <span>传输方式：{mcpTransport === 'stdio' ? 'stdio（本地子进程）' : 'HTTP（远程）'}</span>
                      </div>
                      <label className="inline-toggle">
                        <input type="checkbox" checked={mcpEnabled} onChange={(event) => setMcpEnabled(event.target.checked)} />
                        <span>启用</span>
                      </label>
                    </div>

                    <label>
                      <span>服务名称</span>
                      <input value={mcpName} placeholder="服务名称" onChange={(event) => setMcpName(event.target.value)} />
                    </label>

                    <label>
                      <span>传输方式</span>
                      <select value={mcpTransport} onChange={(event) => setMcpTransport(event.target.value as 'streamable-http' | 'stdio')}>
                        <option value="streamable-http">HTTP 远程</option>
                        <option value="stdio">stdio 子进程</option>
                      </select>
                    </label>

                    {mcpTransport !== 'stdio' ? (
                      <>
                        <label>
                          <span>远程 MCP URL</span>
                          <input value={mcpUrl} placeholder="https://example.com/mcp" onChange={(event) => setMcpUrl(event.target.value)} />
                        </label>
                        <label>
                          <span>鉴权 Token</span>
                          <input
                            value={mcpToken}
                            type="password"
                            placeholder={editingMcp?.authTokenMasked ? `已保存：${editingMcp.authTokenMasked}` : '可选，Bearer Token'}
                            onChange={(event) => setMcpToken(event.target.value)}
                          />
                        </label>
                      </>
                    ) : (
                      <>
                        <label>
                          <span>启动命令</span>
                          <input value={mcpCommand} placeholder="npx" onChange={(event) => setMcpCommand(event.target.value)} />
                        </label>
                        <label>
                          <span>命令参数（空格分隔）</span>
                          <input value={mcpArgs} placeholder="-y @modelcontextprotocol/server-brave-search" onChange={(event) => setMcpArgs(event.target.value)} />
                        </label>
                        <label>
                          <span>环境变量（每行一个，KEY=VALUE）</span>
                          <textarea
                            value={mcpEnvVars}
                            placeholder="BRAVE_API_KEY=your_key_here"
                            rows={3}
                            onChange={(event) => setMcpEnvVars(event.target.value)}
                          />
                        </label>
                      </>
                    )}

                    <label>
                      <span>工具名（可选）</span>
                      <input value={mcpToolName} placeholder="自动发现" onChange={(event) => setMcpToolName(event.target.value)} />
                    </label>

                    <div className="settings-save-row">
                      <span>
                        {mcpSaveState === 'saved'
                          ? 'MCP 配置已保存。'
                          : mcpSaveState === 'error'
                            ? mcpErrorMessage
                            : mcpTransport === 'stdio'
                              ? '首次调用时自动启动子进程。'
                              : '远程 MCP 不可用时会自动降级到内置服务。'}
                      </span>
                      <button type="button" className="secondary-button" onClick={() => setEditingMcpId(null)}>返回列表</button>
                      <button type="button" className="primary-button" disabled={mcpSaveState === 'saving'} onClick={() => void saveMcpConfig()}>
                        {mcpSaveState === 'saving' ? '保存中' : '保存 MCP 配置'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="mcp-server-list">
                    {settings?.mcpServers.map((server) => (
                      <div className={`mcp-server-row ${server.enabled ? 'enabled' : ''}`} key={server.id}>
                        <div className="mcp-server-info">
                          <strong>{server.name}</strong>
                          <span>{server.transport === 'stdio' ? (server.command ?? 'npx') : (server.url || '未配置 URL')}</span>
                        </div>
                        <span className={`mcp-status-tag ${server.enabled && (server.url || server.command) ? 'on' : 'off'}`}>
                          {server.enabled && (server.url || server.command) ? '已启用' : '未启用'}
                        </span>
                        <button type="button" className="mini-button" onClick={() => setEditingMcpId(server.id)}>编辑</button>
                      </div>
                    ))}
                  </div>
                )}

                <p className="settings-boundary-note">
                  模型 Key 和 MCP Token 只保存在本机应用数据目录。联网搜索需要在输入框中主动开启；天气等本地工具能力会按配置使用。
                </p>
              </div>
            ) : null}

            {activeTab === 'general' ? (
              <div className="settings-section settings-tab-panel">
                <div className="model-config-form">
                  <label>
                    <span>工作空间根目录</span>
                    <div className="workspace-root-row">
                      <input
                        value={workspaceRootInput}
                        placeholder="D:\VoucherAI工作空间"
                        onChange={(event) => setWorkspaceRootInput(event.target.value)}
                        onBlur={() => { if (workspaceRootInput.trim()) setWorkspaceRoot(workspaceRootInput.trim()); }}
                      />
                      <button type="button" className="secondary-button" onClick={() => void handleSelectWorkspaceRoot()}>
                        浏览…
                      </button>
                    </div>
                  </label>
                  <p className="settings-boundary-note">
                    客户文件夹将在此目录下按名称自动创建。修改后不会移动已有文件夹。
                  </p>
                </div>
              </div>
            ) : null}

            {activeTab === 'exemption' ? <ExemptionCenter /> : null}
            {activeTab === 'rules' ? <RuleManager /> : null}
            {activeTab === 'batch' ? <BatchRunner onClose={onClose} /> : null}
          </div>
        </div>
      </section>
    </div>
  );
}
