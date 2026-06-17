import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppSettings,
  AskModelParams,
  AskModelResult,
  CheckReport,
  EngineProgress,
  FileInfo,
  AnalysisSource,
  ImportPreviewResult,
  LicenseStatus,
  McpServerConfig,
  ModelConfig,
  OpenPathResult,
  RunCheckParams,
  SaveArtifactParams,
  SaveArtifactResult,
  SaveConversationParams,
  SaveConversationResult,
  WorkspaceFolder
} from '../src/types/api.js';

const voucherAI = {
  uploadFiles(paths: string[]): Promise<FileInfo[]> {
    return ipcRenderer.invoke('files:upload', paths);
  },
  loadSampleFiles(): Promise<FileInfo[]> {
    return ipcRenderer.invoke('files:load-sample');
  },
  selectWorkspaceRoot(options?: { defaultPath?: string }): Promise<string | null> {
    return ipcRenderer.invoke('files:select-workspace-root', options);
  },
  selectAnalysisSource(options?: { defaultPath?: string }): Promise<AnalysisSource | null> {
    return ipcRenderer.invoke('files:select-analysis-source', options);
  },
  ensureWorkspaceFolder(params: {
    rootPath: string;
    clientName: string;
    period: string;
  }): Promise<WorkspaceFolder> {
    return ipcRenderer.invoke('files:ensure-workspace-folder', params);
  },
  archiveWorkspaceFiles(params: { periodPath: string; files: FileInfo[] }): Promise<FileInfo[]> {
    return ipcRenderer.invoke('files:archive-workspace-files', params);
  },
  saveWorkspaceReport(params: { periodPath: string; report: CheckReport }): Promise<string> {
    return ipcRenderer.invoke('files:save-workspace-report', params);
  },
  openPath(path: string): Promise<OpenPathResult> {
    return ipcRenderer.invoke('files:open-path', path);
  },
  saveArtifact(params: SaveArtifactParams): Promise<SaveArtifactResult> {
    return ipcRenderer.invoke('files:save-artifact', params);
  },
  saveConversation(params: SaveConversationParams): Promise<SaveConversationResult> {
    return ipcRenderer.invoke('files:save-conversation', params);
  },
  runCheck(params: RunCheckParams): Promise<CheckReport> {
    return ipcRenderer.invoke('engine:run-check', params);
  },
  previewImport(params: { files: FileInfo[] }): Promise<ImportPreviewResult> {
    return ipcRenderer.invoke('engine:preview-import', params);
  },
  cancelCheck(taskId: string): Promise<{ ok: true }> {
    return ipcRenderer.invoke('engine:cancel', taskId);
  },
  getSettings(): Promise<AppSettings> {
    return ipcRenderer.invoke('settings:get');
  },
  saveModelConfig(config: ModelConfig): Promise<{ ok: true }> {
    return ipcRenderer.invoke('settings:model-save', config);
  },
  saveMcpServerConfig(config: McpServerConfig): Promise<{ ok: true }> {
    return ipcRenderer.invoke('settings:mcp-save', config);
  },
  askModel(params: AskModelParams): Promise<AskModelResult> {
    return ipcRenderer.invoke('llm:ask', params);
  },
  getLicenseStatus(): Promise<LicenseStatus> {
    return ipcRenderer.invoke('license:status');
  },
  activateLicense(key: string): Promise<LicenseStatus> {
    return ipcRenderer.invoke('license:activate', key);
  },
  ruleList(): Promise<unknown> {
    return ipcRenderer.invoke('engine:rule-list', {});
  },
  onEngineProgress(callback: (event: EngineProgress) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, payload: EngineProgress) => callback(payload);
    ipcRenderer.on('engine:progress', listener);
    return () => ipcRenderer.removeListener('engine:progress', listener);
  }
};

contextBridge.exposeInMainWorld('voucherAI', voucherAI);

export type VoucherAIContext = typeof voucherAI;
