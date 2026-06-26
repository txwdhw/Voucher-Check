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
    messages,
    isRunning,
    progress,
    setProgress,
  } = useChatStore();

  const activeClient = useMemo(
    () => clients.find((client) => client.id === activeClientId) ?? null,
    [activeClientId, clients]
  );
  const workspaceTitle = activeClient ? activeClient.name : '';
  const isGeneralEmpty = !activeClient && !messages.length && !isRunning && !progress;
  const effectiveReportOpen = reportOpen;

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
  }, [activeClientId, setActiveArtifact]);

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {!sidebarCollapsed ? (
        <WorkspaceSidebar
          onOpenSettings={() => setSettingsOpen(true)}
          onToggle={() => setSidebarCollapsed(true)}
        />
      ) : null}

      <main className={`workspace ${activeClient ? '' : 'general-mode'} ${isGeneralEmpty ? 'general-empty' : ''} ${effectiveReportOpen ? 'report-open' : ''}`}>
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
              className={`icon-button workspace-toggle-button ${effectiveReportOpen ? 'active' : ''}`}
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

        <section className={`client-board ${effectiveReportOpen ? 'with-report' : ''}`}>
          <section className="ledger-panel">
            {isGeneralEmpty ? (
              <div className="general-empty-heading">
                <div className="general-empty-logo" aria-hidden="true">
                  <svg viewBox="0 0 120 120">
                    <rect x="26" y="30" width="58" height="72" rx="12" fill="#ffffff" stroke="currentColor" strokeWidth="4" />
                    <path d="M84 46l14 14v42H84z" fill="#d9f0e9" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" />
                    <path d="M84 46v16h14" fill="none" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" />
                    <path d="M39 68l12 12 24-31" fill="none" stroke="#176b5c" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round" />
                    <circle cx="87" cy="31" r="13" fill="#176b5c" />
                    <path d="M82 31h10M87 26v10" stroke="#fff" strokeWidth="4" strokeLinecap="round" />
                  </svg>
                </div>
                <h1>有什么可以帮你？</h1>
              </div>
            ) : null}
            <div className="assistant-thread">
              <MessageList />
            </div>

            <InputBar onOpenSettings={() => setSettingsOpen(true)} />
          </section>
        </section>

        {effectiveReportOpen ? <ReportPanel /> : null}
      </main>

      {settingsOpen ? <SettingsPanel onClose={() => setSettingsOpen(false)} /> : null}
    </div>
  );
}
