import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { normalizeWorkspaceRoot, useChatStore } from '../stores/chat-store';
import type { AccountingStandard, GeneralConversation, TaxpayerType } from '../stores/chat-store';
import type { EntityType } from '../types/api';
import { FieldMappingPanel } from './FieldMappingPanel';
import { ClientRuleConfigPanel } from './ClientRuleConfigPanel';

const statusText = {
  ready: '待检查',
  review: '待复核',
  clean: '低风险'
};

const defaultIndustry = 'manufacturing';
const defaultTaxpayerType: TaxpayerType = 'general_vat';
const defaultAccountingStandard: AccountingStandard = 'enterprise_standard';
const industries = [
  { id: 'manufacturing', label: '制造业' },
  { id: 'retail', label: '零售业' },
  { id: 'service', label: '服务业' },
  { id: 'construction', label: '建筑业' },
  { id: 'technology', label: '科技公司' }
];
const taxpayerTypes: Array<{ id: TaxpayerType; label: string }> = [
  { id: 'general_vat', label: '一般纳税人' },
  { id: 'small_scale_vat', label: '小规模纳税人' },
  { id: 'non_vat', label: '非增值税纳税主体' }
];
const accountingStandards: Array<{ id: AccountingStandard; label: string }> = [
  { id: 'enterprise_standard', label: '企业会计准则' },
  { id: 'small_business_standard', label: '小企业会计准则' },
  { id: 'business_entity_standard', label: '事业单位会计制度' }
];

const defaultEntityType: EntityType = 'corporate';
const entityTypes: Array<{ id: EntityType; label: string }> = [
  { id: 'corporate', label: '法人有限公司' },
  { id: 'small_low_profit', label: '小型微利企业' },
  { id: 'high_tech', label: '高新技术企业' },
  { id: 'individual_business', label: '个体工商户' },
  { id: 'sole_proprietorship', label: '个人独资企业' },
  { id: 'partnership', label: '合伙企业' }
];

function formatEntityType(id: EntityType): string {
  return entityTypes.find((e) => e.id === id)?.label ?? id;
}

/** 实体类型 → 推荐纳税人类型 + 会计准则 */
function getEntityDefaults(entityType: EntityType | ''): { taxpayerType: string; accountingStandard: string } | null {
  switch (entityType) {
    case 'high_tech':
      // 高新技术企业：必须是企业会计准则 + 一般纳税人
      return { taxpayerType: 'general_vat', accountingStandard: 'enterprise_standard' };
    case 'corporate':
      return { taxpayerType: 'general_vat', accountingStandard: 'enterprise_standard' };
    case 'small_low_profit':
      return { taxpayerType: 'small_scale_vat', accountingStandard: 'small_business_standard' };
    case 'individual_business':
    case 'sole_proprietorship':
    case 'partnership':
      return { taxpayerType: 'small_scale_vat', accountingStandard: 'small_business_standard' };
    default:
      return null;
  }
}

interface WorkspaceSidebarProps {
  onOpenSettings: () => void;
  onToggle: () => void;
}

export function WorkspaceSidebar({
  onOpenSettings,
  onToggle
}: WorkspaceSidebarProps) {
  const {
    clients,
    activeClientId,
    generalConversations,
    activeGeneralConversationId,
    workspaceRoot,
    workspaceData,
    setWorkspaceRoot,
    setActiveClient,
    startGeneralConversation,
    setActiveGeneralConversation,
    renameGeneralConversation,
    deleteGeneralConversation,
    createClient,
    deleteClient,
    updateClientInfo,
    updateActiveClientPeriod,
    setFiles,
    addMessage,
    setActiveWorkspaceFolder
  } = useChatStore();
  const [query, setQuery] = useState('');
  const [clientsOpen, setClientsOpen] = useState(true);
  const [generalOpen, setGeneralOpen] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [clientName, setClientName] = useState('');
  const [clientIndustry, setClientIndustry] = useState('');
  const [clientTaxpayerType, setClientTaxpayerType] = useState('');
  const [clientAccountingStandard, setClientAccountingStandard] = useState('');
  const [clientEntityType, setClientEntityType] = useState('');

  // 实体类型 → 约束可选范围
  const constrainedTaxpayerTypes = useMemo(() => {
    if (clientEntityType === 'high_tech') {
      return taxpayerTypes.filter((t) => t.id === 'general_vat');
    }
    return taxpayerTypes;
  }, [clientEntityType]);

  const constrainedAccountingStandards = useMemo(() => {
    if (clientEntityType === 'high_tech') {
      return accountingStandards.filter((a) => a.id === 'enterprise_standard');
    }
    return accountingStandards;
  }, [clientEntityType]);

  // 实体类型 → 智能联动推荐值 + 约束修正
  useEffect(() => {
    const recommendation = getEntityDefaults(clientEntityType as EntityType | '');
    if (!recommendation) return;
    setClientTaxpayerType((prev) => {
      const allowed: string[] = constrainedTaxpayerTypes.map((t) => t.id);
      return allowed.includes(prev) ? prev : recommendation.taxpayerType;
    });
    setClientAccountingStandard((prev) => {
      const allowed: string[] = constrainedAccountingStandards.map((a) => a.id);
      return allowed.includes(prev) ? prev : recommendation.accountingStandard;
    });
  }, [clientEntityType, constrainedTaxpayerTypes, constrainedAccountingStandards]);

  const [selectedRoot, setSelectedRoot] = useState('');
  const [contextMenu, setContextMenu] = useState<{ clientId: string; x: number; y: number } | null>(null);
  const [conversationMenu, setConversationMenu] = useState<{ conversationId: string; x: number; y: number } | null>(null);
  const clientNameInputRef = useRef<HTMLInputElement>(null);

  // isCreating 切换为 true 时，输入框还未挂载到 DOM，autoFocus 不可靠 ——
  // 用 ref + requestAnimationFrame 在下一帧手动聚焦。
  useEffect(() => {
    if (isCreating && clientNameInputRef.current) {
      requestAnimationFrame(() => {
        clientNameInputRef.current?.focus();
      });
    }
  }, [isCreating]);
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editIndustry, setEditIndustry] = useState(defaultIndustry);
  const [editTaxpayerType, setEditTaxpayerType] = useState<TaxpayerType>(defaultTaxpayerType);
  const [editAccountingStandard, setEditAccountingStandard] = useState<AccountingStandard>(defaultAccountingStandard);
  const [editEntityType, setEditEntityType] = useState<EntityType>(defaultEntityType);
  const [editRoot, setEditRoot] = useState('');
  const [isEditing, setIsEditing] = useState(false);
  const [fieldMappingOpen, setFieldMappingOpen] = useState(false);
  const [ruleConfigOpen, setRuleConfigOpen] = useState(false);

  const filteredClients = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) {
      return clients;
    }
    return clients.filter((client) =>
      `${client.name} ${client.period} ${statusText[client.status]}`.toLowerCase().includes(keyword)
    );
  }, [clients, query]);

  const editingClient = useMemo(
    () => clients.find((client) => client.id === editingClientId) ?? null,
    [clients, editingClientId]
  );
  const menuClient = useMemo(
    () => clients.find((client) => client.id === contextMenu?.clientId) ?? null,
    [clients, contextMenu]
  );
  const visibleGeneralConversations = useMemo(() => generalConversations.slice(0, 5), [generalConversations]);
  const menuConversation = useMemo(
    () => generalConversations.find((conversation) => conversation.id === conversationMenu?.conversationId) ?? null,
    [generalConversations, conversationMenu]
  );

  useEffect(() => {
    if (!contextMenu && !conversationMenu) {
      return;
    }

    function closeMenu() {
      setContextMenu(null);
      setConversationMenu(null);
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setContextMenu(null);
        setConversationMenu(null);
      }
    }

    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [contextMenu, conversationMenu]);

  async function chooseRoot() {
    try {
      const selected = await window.voucherAI.selectWorkspaceRoot({ defaultPath: selectedRoot || workspaceRoot });
      if (!selected) {
        return;
      }
      const normalizedRoot = normalizeWorkspaceRoot(selected);
      setSelectedRoot(normalizedRoot);
      setWorkspaceRoot(normalizedRoot);
    } catch (error) {
      window.alert(`选择文件夹失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function chooseEditRoot() {
    try {
      const selected = await window.voucherAI.selectWorkspaceRoot({ defaultPath: editRoot || workspaceRoot });
      if (!selected) {
        return;
      }
      setEditRoot(normalizeWorkspaceRoot(selected));
    } catch (error) {
      window.alert(`选择文件夹失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function submitClient(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = clientName.trim();
    if (!name || !clientIndustry || !clientTaxpayerType || !clientAccountingStandard || !clientEntityType) {
      return;
    }

    setIsSubmitting(true);
    try {
      const rootPath = normalizeWorkspaceRoot(selectedRoot || workspaceRoot);
      setWorkspaceRoot(rootPath);
      const folder = await window.voucherAI.ensureWorkspaceFolder({
        rootPath,
        clientName: name,
        period: '未选择月份'
      });
      createClient({
        name,
        period: '未选择月份',
        industry: clientIndustry,
        taxpayerType: clientTaxpayerType as TaxpayerType,
        accountingStandard: clientAccountingStandard as AccountingStandard,
        entityType: clientEntityType as EntityType,
        folder
      });
      setClientName('');
      setClientIndustry('');
      setClientTaxpayerType('');
      setClientAccountingStandard('');
      setClientEntityType('');
      setSelectedRoot('');
      setIsCreating(false);
    } finally {
      setIsSubmitting(false);
    }
  }

  function openEditClient(clientId: string) {
    const client = clients.find((item) => item.id === clientId);
    if (!client) {
      return;
    }
    const folder = workspaceData[client.id]?.folder;
    setEditingClientId(client.id);
    setEditName(client.name);
    setEditIndustry(client.industry);
    setEditTaxpayerType(client.taxpayerType);
    setEditAccountingStandard(client.accountingStandard);
    setEditEntityType(client.entityType);
    setEditRoot(folder?.rootPath ?? workspaceRoot);
    setContextMenu(null);
  }

  async function submitClientEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingClient) {
      return;
    }

    const name = editName.trim();
    const rootPath = normalizeWorkspaceRoot(editRoot || workspaceRoot);
    if (!name) {
      return;
    }

    const currentFolder = workspaceData[editingClient.id]?.folder;
    const nameChanged = editingClient.name !== name;
    const rootChanged = (currentFolder?.rootPath ?? workspaceRoot) !== rootPath;
    const shouldResetContext = nameChanged || rootChanged;

    setIsEditing(true);
    try {
      const folder = await window.voucherAI.ensureWorkspaceFolder({
        rootPath,
        clientName: name,
        period: editingClient.period
      });
      setWorkspaceRoot(rootPath);
      updateClientInfo({
        clientId: editingClient.id,
        name,
        period: shouldResetContext ? '未选择月份' : editingClient.period,
        industry: editIndustry,
        taxpayerType: editTaxpayerType,
        accountingStandard: editAccountingStandard,
        entityType: editEntityType,
        folder,
        resetContext: shouldResetContext
      });
      setEditingClientId(null);
    } finally {
      setIsEditing(false);
    }
  }

  async function selectClientAnalysisSource(clientId: string) {
    const client = clients.find((item) => item.id === clientId);
    if (!client) {
      return;
    }
    setActiveClient(client.id);
    setContextMenu(null);

    const clientFolder =
      workspaceData[client.id]?.folder ??
      (await window.voucherAI.ensureWorkspaceFolder({
        rootPath: workspaceRoot,
        clientName: client.name,
        period: client.period
      }));

    const source = await window.voucherAI.selectAnalysisSource({
      defaultPath: clientFolder.clientPath
    });
    if (!source) {
      return;
    }

    // 从选中文件夹名提取月份（如 "2026-01"、"2026年1月"）
    const folderName = source.basePath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
    const monthMatch = folderName.match(/(\d{4})[年\-_./](\d{1,2})/);
    const period = monthMatch
      ? `${monthMatch[1]}-${monthMatch[2].padStart(2, '0')}`
      : folderName || '未选择月份';
    updateActiveClientPeriod(period);

    setActiveWorkspaceFolder({
      ...clientFolder,
      periodPath: source.basePath,
      inputPath: source.basePath,
      outputPath: source.outputPath
    });
    setFiles(source.files);
    addMessage({
      id: crypto.randomUUID(),
      role: 'user',
      content: source.files.length
        ? `已选择分析目录：${source.basePath}。识别到 ${source.files.length} 个凭证/报表文件，报告将输出到：${source.outputPath}`
        : `已选择分析目录：${source.basePath}，但没有识别到 .xls/.xlsx/.csv 文件。请重新选择月份文件夹或直接选择文件。`,
      files: source.files
    });
  }

  function removeClient(client: { id: string; name: string }) {
    setContextMenu(null);
    const confirmed = window.confirm(`删除客户「${client.name}」？此操作只会从应用列表移除客户，不会删除本地工作空间文件。`);
    if (!confirmed) {
      return;
    }
    deleteClient(client.id);
  }

  function openConversationMenu(
    conversationId: string,
    event: MouseEvent<HTMLButtonElement | HTMLElement>
  ) {
    event.preventDefault();
    event.stopPropagation();
    setConversationMenu({
      conversationId,
      x: event.clientX,
      y: event.clientY
    });
  }

  function openClientMenu(
    clientId: string,
    event: MouseEvent<HTMLButtonElement | HTMLElement>
  ) {
    event.preventDefault();
    event.stopPropagation();
    setActiveClient(clientId);
    setContextMenu({
      clientId,
      x: event.clientX,
      y: event.clientY
    });
  }

  async function openGeneralFolder() {
    setConversationMenu(null);
    const result = await window.voucherAI.openPath(workspaceRoot);
    if (!result.ok) {
      window.alert(result.message || '打开文件夹失败。');
    }
  }

  function renameConversation(conversation: GeneralConversation) {
    setConversationMenu(null);
    const nextTitle = window.prompt('重命名对话', conversation.title);
    if (!nextTitle?.trim()) {
      return;
    }
    renameGeneralConversation(conversation.id, nextTitle.trim());
  }

  async function saveConversation(conversation: GeneralConversation) {
    setConversationMenu(null);
    const result = await window.voucherAI.saveConversation({
      rootPath: workspaceRoot,
      title: conversation.title,
      markdown: serializeConversation(conversation)
    });
    if (!result.ok) {
      window.alert(result.message || '保存到工作空间失败。');
      return;
    }
    if (result.path) {
      await window.voucherAI.openPath(result.path);
    }
  }

  async function shareConversation(conversation: GeneralConversation) {
    setConversationMenu(null);
    const text = `${conversation.title}\n${serializeConversation(conversation)}`;
    try {
      await navigator.clipboard.writeText(text);
      window.alert('已复制分享内容。');
    } catch (error) {
      window.alert(`分享失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function removeConversation(conversation: GeneralConversation) {
    setConversationMenu(null);
    const confirmed = window.confirm(`删除「${conversation.title}」？此操作不会删除已导出的本地文件。`);
    if (!confirmed) {
      return;
    }
    deleteGeneralConversation(conversation.id);
  }

  return (
    <aside className="workspace-sidebar">
      <div className="product-mark">
        <div className="brand-lockup" aria-label="Voucher Check">
          <span className="brand-voucher">Voucher</span>
          <span className="brand-check">Check</span>
          <svg viewBox="0 0 38 38" aria-hidden="true">
            <path d="M8 6h15l7 7v19H8z" fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="3" />
            <path d="M23 6v8h7" fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="3" />
            <path d="M13 22l4 4 8-10" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="3.4" />
          </svg>
        </div>
        <button className="collapse-button" title="隐藏侧栏" onClick={onToggle}>
          <svg viewBox="0 0 20 20" aria-hidden="true">
            <rect x="3" y="4" width="14" height="12" rx="3" fill="none" stroke="currentColor" strokeWidth="1.7" />
            <path d="M12 4v12" stroke="currentColor" strokeWidth="1.7" />
            <path d="M9.2 10H5.8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </button>
      </div>

      <div className="sidebar-actions">
        <button className="sidebar-action" onClick={startGeneralConversation}>
          <span>+</span>
          新建对话
        </button>
        <button className="sidebar-action secondary" onClick={() => setIsCreating(true)}>
          <span>▣</span>
          新增客户
        </button>
      </div>

      <button className="sidebar-title collapsible-title" onClick={() => setGeneralOpen((value) => !value)}>
        <span>通用对话 ({generalConversations.length})</span>
        <em>{generalOpen ? '⌃' : '⌄'}</em>
      </button>
      {generalOpen ? (
        <nav className="conversation-list" aria-label="通用对话">
          {visibleGeneralConversations.map((conversation) => (
            <div
              className={`conversation-item ${
                !activeClientId && conversation.id === activeGeneralConversationId ? 'active' : ''
              }`}
              key={conversation.id}
              title={conversation.title}
              role="button"
              tabIndex={0}
              onClick={() => setActiveGeneralConversation(conversation.id)}
              onContextMenu={(event) => openConversationMenu(conversation.id, event)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  setActiveGeneralConversation(conversation.id);
                }
              }}
            >
              <span className="conversation-copy">
                <strong>{conversation.title}</strong>
                <span>{formatRelativeSidebarTime(conversation.updatedAt)}</span>
              </span>
              <button
                type="button"
                className="conversation-more"
                title="对话操作"
                aria-label={`打开 ${conversation.title} 的操作菜单`}
                onClick={(event) => openConversationMenu(conversation.id, event)}
              >
                <IconDots />
              </button>
            </div>
          ))}
          {!visibleGeneralConversations.length ? (
            <div className="conversation-empty-state">暂无对话</div>
          ) : null}
        </nav>
      ) : null}

      {isCreating ? (
        <form className="create-client-form" onSubmit={submitClient}>
          <input
            ref={clientNameInputRef}
            value={clientName}
            placeholder="① 客户公司名称"
            onChange={(event) => setClientName(event.target.value)}
          />
          <div className="create-client-row3">
            <label className="compact-field">
              <span><em className="step-num">②</em> 行业</span>
              <select
                className={!clientIndustry ? 'placeholder-visible' : ''}
                value={clientIndustry}
                onChange={(event) => setClientIndustry(event.target.value)}
              >
                <option value="" disabled>请选择行业</option>
                {industries.map((item) => (
                  <option value={item.id} key={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="compact-field">
              <span><em className="step-num">③</em> 纳税实体类型</span>
              <select
                className={!clientEntityType ? 'placeholder-visible' : ''}
                value={clientEntityType}
                onChange={(event) => setClientEntityType(event.target.value)}
              >
                <option value="" disabled>请选择实体类型</option>
                {entityTypes.map((item) => (
                  <option value={item.id} key={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="create-client-row3">
            <label className="compact-field">
              <span><em className="step-num">④</em> 纳税人类型</span>
              <select
                className={!clientTaxpayerType ? 'placeholder-visible' : ''}
                value={clientTaxpayerType}
                onChange={(event) => setClientTaxpayerType(event.target.value)}
              >
                <option value="" disabled>请选择</option>
                {constrainedTaxpayerTypes.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="compact-field">
              <span><em className="step-num">⑤</em> 会计准则/制度</span>
              <select
                className={!clientAccountingStandard ? 'placeholder-visible' : ''}
                value={clientAccountingStandard}
                onChange={(event) => setClientAccountingStandard(event.target.value)}
              >
                <option value="" disabled>请选择</option>
                {constrainedAccountingStandards.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
              {clientEntityType === 'high_tech' ? (
                <span className="constraint-hint">* 高新技术企业须使用企业会计准则</span>
              ) : null}
            </label>
          </div>
          <div className="workspace-root-picker">
            <span><em className="step-num">⑥</em> 客户工作空间</span>
            <strong title={selectedRoot || workspaceRoot}>{selectedRoot || workspaceRoot}</strong>
            <button type="button" onClick={chooseRoot}>
              选择文件夹
            </button>
          </div>
          <div>
            <button type="submit" disabled={isSubmitting || !clientName.trim() || !clientIndustry || !clientTaxpayerType || !clientAccountingStandard || !clientEntityType}>
              {isSubmitting ? '创建中' : '创建'}
            </button>
            <button type="button" disabled={isSubmitting} onClick={() => setIsCreating(false)}>
              取消
            </button>
          </div>
        </form>
      ) : null}

      <button className="sidebar-title collapsible-title" onClick={() => setClientsOpen((value) => !value)}>
        <span>客户公司</span>
        <em>{clientsOpen ? '⌃' : '⌄'}</em>
      </button>
      {clientsOpen ? (
        <input
          className="sidebar-search"
          value={query}
          placeholder="搜索客户"
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}

      {clientsOpen && filteredClients.length ? (
        <nav className="client-list" aria-label="客户公司">
          {filteredClients.map((client) => {
            const folder = workspaceData[client.id]?.folder;
            const analysisPath = folder?.periodPath && folder.periodPath !== folder.clientPath ? folder.periodPath : '未选择分析月份';
            return (
              <div
                className={`client-item ${client.id === activeClientId ? 'active' : ''}`}
                key={client.id}
                role="button"
                tabIndex={0}
                onClick={() => setActiveClient(client.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    setActiveClient(client.id);
                  }
                }}
              >
                <span className="client-avatar">{client.shortName.slice(0, 2)}</span>
                <span className="client-copy">
                  <span className="client-name-row">
                    <strong>{client.shortName}</strong>
                    <span className="client-entity-tag">{formatEntityType(client.entityType)}</span>
                  </span>
                  <span className="client-meta">
                    <em className={`status-dot status-${client.status}`} />
                    {statusText[client.status]}
                    <span className="meta-sep">·</span>
                    {formatTaxpayerType(client.taxpayerType)}
                    <span className="meta-sep">·</span>
                    {client.period}
                  </span>
                </span>
                <button
                  type="button"
                  className="client-more"
                  title="客户操作"
                  aria-label={`打开 ${client.name} 的操作菜单`}
                  onClick={(event) => openClientMenu(client.id, event)}
                >
                  <IconDots />
                </button>
              </div>
            );
          })}
        </nav>
      ) : clientsOpen ? (
        <div className="client-empty-state">
          <strong>{query.trim() ? '没有匹配的客户' : '还没有客户公司'}</strong>
          <span>{query.trim() ? '换个关键词再试。' : '点击“新增客户”，选择客户工作空间后开始。'}</span>
        </div>
      ) : null}

      {conversationMenu && menuConversation ? (
        <div
          className="task-context-menu"
          style={{ left: conversationMenu.x, top: conversationMenu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <button onClick={() => void openGeneralFolder()}>
            <IconFolder />
            <span>打开文件夹</span>
          </button>
          <button onClick={() => renameConversation(menuConversation)}>
            <IconEdit />
            <span>重命名</span>
          </button>
          <button onClick={() => void saveConversation(menuConversation)}>
            <IconSave />
            <span>保存到工作空间</span>
          </button>
          <button onClick={() => void shareConversation(menuConversation)}>
            <IconShare />
            <span>分享任务</span>
          </button>
          <button className="danger" onClick={() => removeConversation(menuConversation)}>
            <IconTrash />
            <span>删除任务</span>
          </button>
        </div>
      ) : null}

      {contextMenu && menuClient ? (
        <div
          className="client-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(event) => event.stopPropagation()}
        >
          <button onClick={() => openEditClient(menuClient.id)}>
            <IconEdit />
            <span>修改信息</span>
          </button>
          <button onClick={() => void selectClientAnalysisSource(menuClient.id)}>
            <IconFolder />
            <span>选择月份</span>
          </button>
          <button onClick={() => {
            setContextMenu(null);
            setFieldMappingOpen(true);
          }}>
            <IconMapping />
            <span>字段映射</span>
          </button>
          <button onClick={() => {
            setContextMenu(null);
            setRuleConfigOpen(true);
          }}>
            <IconSettings />
            <span>规则配置</span>
          </button>
          <button className="danger" onClick={() => removeClient(menuClient)}>
            <IconTrash />
            <span>移除卡片</span>
          </button>
        </div>
      ) : null}

      {fieldMappingOpen ? (
        <FieldMappingPanel onClose={() => setFieldMappingOpen(false)} />
      ) : null}

      {ruleConfigOpen ? (
        <ClientRuleConfigPanel onClose={() => setRuleConfigOpen(false)} />
      ) : null}

      {editingClient ? (
        <div className="client-edit-backdrop" onMouseDown={() => setEditingClientId(null)}>
          <form className="client-edit-panel" onSubmit={submitClientEdit} onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div>
                <span>客户基本信息</span>
                <h2>修改客户空间</h2>
              </div>
              <button type="button" className="icon-button" title="关闭" onClick={() => setEditingClientId(null)}>
                ×
              </button>
            </header>

            <label>
              <span>公司名称</span>
              <input value={editName} onChange={(event) => setEditName(event.target.value)} autoFocus />
            </label>

            <label>
              <span>行业</span>
              <select value={editIndustry} onChange={(event) => setEditIndustry(event.target.value)}>
                {industries.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>纳税实体类型</span>
              <select value={editEntityType} onChange={(event) => setEditEntityType(event.target.value as EntityType)}>
                {entityTypes.map((item) => (
                  <option value={item.id} key={item.id}>{item.label}</option>
                ))}
              </select>
            </label>

            <label>
              <span>纳税人类型</span>
              <select
                value={editTaxpayerType}
                onChange={(event) => setEditTaxpayerType(event.target.value as TaxpayerType)}
              >
                {taxpayerTypes.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            <label>
              <span>会计准则/制度</span>
              <select
                value={editAccountingStandard}
                onChange={(event) => setEditAccountingStandard(event.target.value as AccountingStandard)}
              >
                {accountingStandards.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="edit-root-row">
              <span>客户工作空间</span>
              <strong title={editRoot}>{editRoot}</strong>
              <button type="button" onClick={chooseEditRoot}>
                选择文件夹
              </button>
            </div>

            <footer>
              <button type="button" className="secondary-button" disabled={isEditing} onClick={() => setEditingClientId(null)}>
                取消
              </button>
              <button type="submit" className="primary-button" disabled={isEditing || !editName.trim()}>
                {isEditing ? '保存中' : '保存修改'}
              </button>
            </footer>
          </form>
        </div>
      ) : null}

      <div className="sidebar-footer">
        <button className="settings-entry" title="设置" onClick={onOpenSettings}>
          <IconSliders />
          <span>系统设置</span>
        </button>
      </div>
    </aside>
  );
}

function formatSidebarTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${date.getHours().toString().padStart(2, '0')}:${date
    .getMinutes()
    .toString()
    .padStart(2, '0')}`;
}

function formatRelativeSidebarTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  const diffMs = Date.now() - date.getTime();
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diffMs < minute) {
    return '刚刚';
  }
  if (diffMs < hour) {
    return `${Math.max(1, Math.floor(diffMs / minute))}分钟前`;
  }
  if (diffMs < day) {
    return `${Math.max(1, Math.floor(diffMs / hour))}小时前`;
  }
  if (diffMs < 30 * day) {
    return `${Math.max(1, Math.floor(diffMs / day))}天前`;
  }
  return formatSidebarTime(value);
}

function formatTaxpayerType(value: TaxpayerType) {
  return taxpayerTypes.find((item) => item.id === value)?.label ?? '一般纳税人';
}

function formatAccountingStandard(value: AccountingStandard) {
  return accountingStandards.find((item) => item.id === value)?.label ?? '企业会计准则';
}

function serializeConversation(conversation: GeneralConversation) {
  const lines = [`# ${conversation.title}`, '', `导出时间：${new Date().toLocaleString()}`, ''];
  for (const message of conversation.messages) {
    lines.push(`## ${formatRoleLabel(message.role)}`, '');
    lines.push(message.content.trim() || '(空消息)', '');
    if (message.files?.length) {
      lines.push('附件：');
      for (const file of message.files) {
        lines.push(`- ${file.name} (${file.path})`);
      }
      lines.push('');
    }
  }
  return lines.join('\n');
}

function formatRoleLabel(role: string) {
  if (role === 'assistant') {
    return 'AI';
  }
  if (role === 'system') {
    return '系统';
  }
  return '用户';
}

function MenuIcon({ children }: { children: ReactNode }) {
  return (
    <svg className="menu-icon" viewBox="0 0 24 24" aria-hidden="true">
      {children}
    </svg>
  );
}

function IconDots() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="6" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="18" cy="12" r="1.8" />
    </svg>
  );
}

function IconFolder() {
  return (
    <MenuIcon>
      <path d="M3.5 7.5h6l1.7 2h9.3v8.2a2.3 2.3 0 0 1-2.3 2.3H5.8a2.3 2.3 0 0 1-2.3-2.3z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M3.5 9.5V6.8A2.3 2.3 0 0 1 5.8 4.5h3.4l2 2.2h4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </MenuIcon>
  );
}

function IconEdit() {
  return (
    <MenuIcon>
      <path d="M4.5 19.5l4.4-1 9.9-9.9a2.2 2.2 0 0 0-3.1-3.1l-9.9 9.9z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M14.4 6.8l2.8 2.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </MenuIcon>
  );
}

function IconSave() {
  return (
    <MenuIcon>
      <path d="M5 4.5h11.2L19 7.3V19.5H5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M8 4.5v5h7v-5M8 19.5v-6h8v6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </MenuIcon>
  );
}

function IconShare() {
  return (
    <MenuIcon>
      <path d="M8.4 12.6l7.2-4.2M8.4 11.4l7.2 4.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="6.5" cy="12" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="17.5" cy="7.4" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="17.5" cy="16.6" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </MenuIcon>
  );
}

function IconTrash() {
  return (
    <MenuIcon>
      <path d="M5 7h14M9 7V5h6v2M8 10v8M12 10v8M16 10v8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M7 7l1 13h8l1-13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
    </MenuIcon>
  );
}

function IconSliders() {
  return (
    <MenuIcon>
      <path d="M5 7h14M5 17h14M8.5 5v4M15.5 15v4" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
      <circle cx="8.5" cy="7" r="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="15.5" cy="17" r="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </MenuIcon>
  );
}

function IconMapping() {
  return (
    <MenuIcon>
      <path d="M4 7h7M4 17h7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M17 7l-3.5 3.3L17 13.7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 7v6.7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </MenuIcon>
  );
}

function IconSettings() {
  return (
    <MenuIcon>
      <circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </MenuIcon>
  );
}
