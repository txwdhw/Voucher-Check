import { useEffect, useMemo, useState } from 'react';
import { InputBar } from './InputBar';
import { MessageList } from './MessageList';
import { ReportPanel } from './ReportPanel';
import { SettingsPanel } from './SettingsPanel';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { useChatStore } from '../stores/chat-store';
import { useArtifactStore } from '../stores/artifact-store';

export function ChatWorkspace() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const lastArtifactCreatedAt = useArtifactStore((state) => state.lastCreatedAt);
  const setActiveArtifact = useArtifactStore((state) => state.setActiveArtifact);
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

  useEffect(() => {
    setActiveArtifact(null);
  }, [activeClientId, activeGeneralConversationId, setActiveArtifact]);

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {!sidebarCollapsed ? (
        <WorkspaceSidebar
          onOpenSettings={() => setSettingsOpen(true)}
          onToggle={() => setSidebarCollapsed(true)}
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
            {workspaceTitle ? <h1>{workspaceTitle}</h1> : null}
          </div>

          <div className="workspace-utility">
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
          </div>
        </header>

        <section className={`client-board ${reportOpen ? 'with-report' : ''}`}>
          <section className="ledger-panel">
            <div className="assistant-thread">
              <MessageList />
            </div>

            <InputBar onOpenSettings={() => setSettingsOpen(true)} />
          </section>
        </section>

        {reportOpen ? <ReportPanel /> : null}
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
