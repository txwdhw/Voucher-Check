import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { useChatStore } from './stores/chat-store';
import { installMockApi } from './mock-api';
import './styles.css';

installMockApi();

// 窗口关闭前强制持久化，防止 Electron 强杀导致数据丢失
window.addEventListener('beforeunload', () => {
  const state = useChatStore.getState();
  try {
    const partial = {
      clients: state.clients,
      workspaceData: state.workspaceData,
      generalConversations: state.generalConversations,
      activeGeneralConversationId: state.activeGeneralConversationId,
      generalMessages: state.generalMessages,
      workspaceRoot: state.workspaceRoot,
      activeModelId: state.activeModelId,
      activeClientId: state.activeClientId,
      industry: state.industry,
    };
    localStorage.setItem('voucher-ai-workspaces', JSON.stringify({ state: partial, version: 4 }));
  } catch {
    // 静默失败，localStorage 可能已满
  }
});

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
