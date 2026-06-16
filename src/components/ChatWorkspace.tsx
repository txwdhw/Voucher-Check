import { useEffect, useMemo, useState } from 'react';
import { InputBar } from './InputBar';
import { MessageList } from './MessageList';
import { ReportPanel } from './ReportPanel';
import { SettingsPanel } from './SettingsPanel';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { ExemptionCenter } from './ExemptionCenter';
import { RuleManager } from './RuleManager';
import { BatchRunner } from './BatchRunner';
import { useChatStore } from '../stores/chat-store';
import { useArtifactStore } from '../stores/artifact-store';

type CenterView = 'chat' | 'exemption' | 'rule' | 'batch';

export function ChatWorkspace() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [centerView, setCenterView] = useState<CenterView>('chat');
  const lastArtifactCreatedAt = useArtifactStore((state) => state.lastCreatedAt);
  const {
    clients,
    activeClientId,
    activeGeneralConversationId,
    generalConversations,
    setProgress,
  } = useChatStore();

  const activeClient = useMemo(
    () => clients.find((client) => client.id === activeClientId) ?? null,
    [activeClientId, clients]
  );
  const activeGeneralConversation = useMemo(
    () => generalConversations.find((conversation) => conversation.id === activeGeneralConversationId) ?? null,
    [activeGeneralConversationId, generalConversations]
  );
  const workspaceTitle = activeClient ? activeClient.name : getGeneralConversationHeaderTitle(activeGeneralConversation?.title);

  useEffect(() => {
    return window.voucherAI.onEngineProgress((nextProgress) => {
      setProgress(nextProgress);
    });
  }, [setProgress]);

  useEffect(() => {
    if (lastArtifactCreatedAt) {
      setReportOpen(true);
    }
  }, [lastArtifactCreatedAt]);

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {!sidebarCollapsed ? (
        <WorkspaceSidebar
          activeView={centerView}
          onOpenSettings={() => setSettingsOpen(true)}
          onToggle={() => setSidebarCollapsed(true)}
          onOpenExemption={() => setCenterView('exemption')}
          onOpenRuleManager={() => setCenterView('rule')}
          onOpenBatchRunner={() => setCenterView('batch')}
          onBackToChat={() => setCenterView('chat')}
        />
      ) : null}

      <main className={`workspace ${activeClient ? '' : 'general-mode'} ${reportOpen ? 'report-open' : ''}`}>
        <header className="workspace-header">
          <div className="workspace-header-leading">
            {sidebarCollapsed ? (
              <button className="sidebar-expand-button" title="展开侧边栏" onClick={() => setSidebarCollapsed(false)}>
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <rect x="3" y="4" width="14" height="12" rx="3" fill="none" stroke="currentColor" strokeWidth="1.7" />
                  <path d="M8 4v12" stroke="currentColor" strokeWidth="1.7" />
                  <path d="M10.8 10h3.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
                </svg>
              </button>
            ) : null}
            {centerView === 'chat' && workspaceTitle ? <h1>{workspaceTitle}</h1> : null}
            {centerView === 'exemption' ? <h1>豁免中心</h1> : null}
            {centerView === 'rule' ? <h1>规则管理</h1> : null}
            {centerView === 'batch' ? <h1>批量跑账套</h1> : null}
          </div>

          <div className="workspace-utility">
            {centerView === 'chat' ? (
              <button
                className={`icon-button workspace-toggle-button ${reportOpen ? 'active' : ''}`}
                title={reportOpen ? '隐藏产出面板' : '显示产出面板'}
                onClick={() => setReportOpen((value) => !value)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="4" y="5" width="16" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
                  <path d="M14 5v14" stroke="currentColor" strokeWidth="2" />
                </svg>
              </button>
            ) : (
              <button className="workspace-back-button" title="返回对话" onClick={() => setCenterView('chat')}>
                返回对话
              </button>
            )}
          </div>
        </header>

        {centerView === 'chat' ? (
          <section className={`client-board ${reportOpen ? 'with-report' : ''}`}>
            <section className="ledger-panel">
              <div className="assistant-thread">
                <MessageList />
              </div>

              <InputBar />
            </section>
          </section>
        ) : null}

        {centerView === 'exemption' ? (
          <section className="management-panel"><ExemptionCenter /></section>
        ) : null}

        {centerView === 'rule' ? (
          <section className="management-panel"><RuleManager /></section>
        ) : null}

        {centerView === 'batch' ? (
          <section className="management-panel"><BatchRunner /></section>
        ) : null}

        {reportOpen && centerView === 'chat' ? <ReportPanel /> : null}
      </main>

      {settingsOpen ? <SettingsPanel onClose={() => setSettingsOpen(false)} /> : null}
    </div>
  );
}

function getGeneralConversationHeaderTitle(title?: string) {
  const trimmed = title?.trim();
  if (!trimmed || isPlaceholderGeneralTitle(trimmed)) {
    return '';
  }
  return trimmed;
}

function isPlaceholderGeneralTitle(title: string) {
  return title === '通用对话' || title === '开始使用' || title.startsWith('新对话') || title.includes('通用');
}
