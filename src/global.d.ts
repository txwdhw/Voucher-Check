import type {
  AppSettings,
  AskModelParams,
  AskModelResult,
  BatchSubmitParams,
  BatchTaskSummary,
  CheckReport,
  EngineProgress,
  ExemptionAddParams,
  ExemptionListResult,
  FileInfo,
  ImportPreviewResult,
  LicenseStatus,
  McpServerConfig,
  ModelConfig,
  OpenPathResult,
  RuleChangeLogEntry,
  RuleListResult,
  RuleUpdateParams,
  RunCheckParams,
  SaveArtifactParams,
  SaveArtifactResult,
  WorkspaceFolder
} from './types/api';

interface VoucherAIContext {
  uploadFiles(paths: string[]): Promise<FileInfo[]>;
  loadSampleFiles(): Promise<FileInfo[]>;
  selectWorkspaceRoot(options?: { defaultPath?: string }): Promise<string | null>;
  selectAnalysisSource(options?: { defaultPath?: string }): Promise<import('./types/api').AnalysisSource | null>;
  selectDocuments(options?: { defaultPath?: string }): Promise<FileInfo[]>;
  readFileContent(paths: string[]): Promise<string[]>;
  ensureWorkspaceFolder(params: {
    rootPath: string;
    clientName: string;
    period: string;
  }): Promise<WorkspaceFolder>;
  archiveWorkspaceFiles(params: { periodPath: string; files: FileInfo[] }): Promise<FileInfo[]>;
  saveWorkspaceReport(params: { periodPath: string; report: CheckReport }): Promise<string>;
  openPath(path: string): Promise<OpenPathResult>;
  saveArtifact(params: SaveArtifactParams): Promise<SaveArtifactResult>;
  exportThresholdTemplate(params: { industry: string; clientName: string }): Promise<{ ok: boolean; path?: string; message?: string }>;
  importThresholdOverrides(params: { industry: string; clientOverridesPath: string }): Promise<{ ok: boolean; count?: number; message?: string }>;
  listThresholds(params: { industry: string; clientOverridesPath?: string }): Promise<{ accounts: Array<Record<string, unknown>>; account_count: number; client_overrides_count: number }>;
  saveThresholdOverrides(params: { overrides: Record<string, unknown>; outputPath: string; industry: string }): Promise<{ ok: boolean; count: number; path: string }>;
  exportBalanceBreakdown(params: { balanceFilePath: string; industry: string }): Promise<{ ok: boolean; path?: string; message?: string }>;
  runCheck(params: RunCheckParams): Promise<CheckReport>;
  previewImport(params: { files: FileInfo[]; dataSnapshotPath?: string }): Promise<ImportPreviewResult>;
  cancelCheck(taskId: string): Promise<{ ok: true }>;
  getSettings(): Promise<AppSettings>;
  saveModelConfig(config: ModelConfig): Promise<{ ok: true }>;
  saveMcpServerConfig(config: McpServerConfig): Promise<{ ok: true }>;
  askModel(params: AskModelParams): Promise<AskModelResult>;
  askModelStream(
    params: AskModelParams,
    onChunk: (chunk: string) => void,
    onDone: (result: AskModelResult) => void,
    onError: (error: string) => void
  ): () => void;
  cancelModelStream(): Promise<{ ok: boolean }>;
  writeTempImage(dataUrl: string): Promise<string>;
  getLicenseStatus(): Promise<LicenseStatus>;
  activateLicense(key: string): Promise<LicenseStatus>;
  ruleList(): Promise<import('../src/types/api').RuleListResult>;
  generateReportMarkdown(params: Record<string, unknown>): Promise<{ markdown_report: string }>;
  onEngineProgress(callback: (event: EngineProgress) => void): () => void;

  // 豁免中心
  exemptionList(params?: { status?: string }): Promise<ExemptionListResult>;
  exemptionAdd(params: ExemptionAddParams): Promise<{ id: number; ok: boolean }>;
  exemptionPromote(params: { id: number }): Promise<{ id: number; promoted: boolean }>;
  exemptionRevoke(params: { id: number }): Promise<{ id: number; revoked: boolean }>;

  // 规则管理
  ruleList(): Promise<RuleListResult>;
  ruleReload(params: { operator: string; reason: string }): Promise<{ version: string; last_loaded_at: string }>;
  ruleUpdate(params: RuleUpdateParams): Promise<{ ok: boolean }>;
  ruleChangeLog(params?: { limit?: number }): Promise<{ entries: RuleChangeLogEntry[] }>;

  // 批量跑账套
  batchSubmit(params: BatchSubmitParams): Promise<{ task_id: string; task: BatchTaskSummary }>;
  batchStatus(taskId: string): Promise<{ task: BatchTaskSummary | null }>;
  batchList(): Promise<{ tasks: Array<{ task_id: string; status: string }> }>;
  onBatchProgress(callback: (event: { task_id: string; task: unknown }) => void): () => void;

  // 引擎健康检查
  getEngineHealth(): Promise<{
    ok: boolean;
    mode: 'bundled' | 'dev';
    engine_version: string;
    rule_version: string;
    error?: string;
  }>;
}

declare global {
  interface Window {
    voucherAI: VoucherAIContext;
  }
}

export {};
