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
  selectDocuments(options?: { defaultPath?: string }): Promise<FileInfo[]> {
    return ipcRenderer.invoke('files:select-documents', options);
  },
  readFileContent(paths: string[]): Promise<string[]> {
    return ipcRenderer.invoke('files:read-content', paths);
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
  exportThresholdTemplate(params: { industry: string; clientName: string }): Promise<{ ok: boolean; path?: string; message?: string }> {
    return ipcRenderer.invoke('files:export-threshold-template', params);
  },
  importThresholdOverrides(params: { industry: string; clientOverridesPath: string }): Promise<{ ok: boolean; count?: number; message?: string }> {
    return ipcRenderer.invoke('files:import-threshold-overrides', params);
  },
  listThresholds(params: { industry: string; clientOverridesPath?: string }): Promise<{ accounts: Array<Record<string, unknown>>; account_count: number; client_overrides_count: number }> {
    return ipcRenderer.invoke('threshold:list', params);
  },
  saveThresholdOverrides(params: { overrides: Record<string, unknown>; outputPath: string; industry: string }): Promise<{ ok: boolean; count: number; path: string }> {
    return ipcRenderer.invoke('threshold:save', params);
  },
  exportBalanceBreakdown(params: { balanceFilePath: string; industry: string }): Promise<{ ok: boolean; path?: string; message?: string }> {
    return ipcRenderer.invoke('threshold:balance-breakdown', params);
  },
  // ===== 引擎 =====
  runCheck(params: RunCheckParams): Promise<CheckReport> {
    return ipcRenderer.invoke('engine:run-check', params);
  },
  previewImport(params: { files: FileInfo[]; dataSnapshotPath?: string }): Promise<ImportPreviewResult> {
    return ipcRenderer.invoke('engine:preview-import', params);
  },
  cancelCheck(taskId: string): Promise<{ ok: true }> {
    return ipcRenderer.invoke('engine:cancel', taskId);
  },
  onEngineProgress(callback: (event: EngineProgress) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, payload: EngineProgress) => callback(payload);
    ipcRenderer.on('engine:progress', listener);
    return () => ipcRenderer.removeListener('engine:progress', listener);
  },
  getEngineHealth(): Promise<{ ok: boolean; mode: 'bundled' | 'dev'; engine_version: string; rule_version: string }> {
    return ipcRenderer.invoke('engine:health');
  },
  // ===== 设置 =====
  getSettings(): Promise<AppSettings> {
    return ipcRenderer.invoke('settings:get');
  },
  saveModelConfig(config: ModelConfig): Promise<{ ok: true }> {
    return ipcRenderer.invoke('settings:model-save', config);
  },
  saveMcpServerConfig(config: McpServerConfig): Promise<{ ok: true }> {
    return ipcRenderer.invoke('settings:mcp-save', config);
  },
  // ===== LLM =====
  askModel(params: AskModelParams): Promise<AskModelResult> {
    return ipcRenderer.invoke('llm:ask', params);
  },
  askModelStream(
    params: AskModelParams,
    onChunk: (chunk: string) => void,
    onDone: (result: AskModelResult) => void,
    onError: (error: string) => void
  ): () => void {
    const streamId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let disposed = false;
    let completed = false;

    const chunkHandler = (_event: any, data: { streamId: string; content: string }) => {
      if (!disposed && data.streamId === streamId) onChunk(data.content);
    };
    const doneHandler = (_event: any, data: { streamId: string }) => {
      if (data.streamId !== streamId) return;
      cleanup();
      if (!disposed) {
        completed = true;
        onDone({ answer: '', modelId: params.modelId, model: '' });
      }
    };
    const errorHandler = (_event: any, data: { streamId: string; error: string }) => {
      if (data.streamId !== streamId) return;
      cleanup();
      if (!disposed) onError(data.error);
    };

    ipcRenderer.on('llm:stream-chunk', chunkHandler);
    ipcRenderer.on('llm:stream-end', doneHandler);
    ipcRenderer.on('llm:stream-error', errorHandler);

    ipcRenderer.invoke('llm:ask-stream', { ...params, streamId }).then((result: AskModelResult) => {
      if (!disposed && !completed && result.answer) {
        cleanup();
        completed = true;
        onDone(result);
      }
    }).catch((err: Error) => {
      cleanup();
      if (!disposed) onError(err.message);
    });

    function cleanup() {
      ipcRenderer.removeListener('llm:stream-chunk', chunkHandler);
      ipcRenderer.removeListener('llm:stream-end', doneHandler);
      ipcRenderer.removeListener('llm:stream-error', errorHandler);
    }

    return () => {
      disposed = true;
      cleanup();
    };
  },
  cancelModelStream(): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke('llm:cancel-stream');
  },
  writeTempImage(dataUrl: string): Promise<string> {
    return ipcRenderer.invoke('files:write-temp-image', dataUrl);
  },
  // ===== License =====
  getLicenseStatus(): Promise<LicenseStatus> {
    return ipcRenderer.invoke('license:status');
  },
  activateLicense(key: string): Promise<LicenseStatus> {
    return ipcRenderer.invoke('license:activate', key);
  },
  // ===== 豁免中心 =====
  exemptionList(params?: { status?: string }): Promise<unknown> {
    return ipcRenderer.invoke('exemption:list', params || {});
  },
  exemptionAdd(params: unknown): Promise<unknown> {
    return ipcRenderer.invoke('exemption:add', params);
  },
  exemptionPromote(params: { id: number }): Promise<unknown> {
    return ipcRenderer.invoke('exemption:promote', params);
  },
  exemptionRevoke(params: { id: number }): Promise<unknown> {
    return ipcRenderer.invoke('exemption:revoke', params);
  },
  // ===== 规则管理 =====
  ruleList(): Promise<unknown> {
    return ipcRenderer.invoke('rule:list');
  },
  generateReportMarkdown(params: Record<string, unknown>): Promise<{ markdown_report: string }> {
    return ipcRenderer.invoke('engine:generate-report-markdown', params);
  },
  ruleReload(params: { operator: string; reason: string }): Promise<unknown> {
    return ipcRenderer.invoke('rule:reload', params);
  },
  ruleUpdate(params: unknown): Promise<unknown> {
    return ipcRenderer.invoke('rule:update', params);
  },
  ruleChangeLog(params?: { limit?: number }): Promise<unknown> {
    return ipcRenderer.invoke('rule:change-log', params || { limit: 100 });
  },
  // ===== 批量跑账套 =====
  batchSubmit(params: unknown): Promise<unknown> {
    return ipcRenderer.invoke('batch:submit', params);
  },
  batchStatus(taskId: string): Promise<unknown> {
    return ipcRenderer.invoke('batch:status', taskId);
  },
  batchList(): Promise<unknown> {
    return ipcRenderer.invoke('batch:list');
  },
  onBatchProgress(callback: (event: { task_id: string; task: unknown }) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, payload: { task_id: string; task: unknown }) => callback(payload);
    ipcRenderer.on('batch:progress', listener);
    return () => ipcRenderer.removeListener('batch:progress', listener);
  },
};

contextBridge.exposeInMainWorld('voucherAI', voucherAI);

export type VoucherAIContext = typeof voucherAI;
