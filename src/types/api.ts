export type FileType = 'voucher' | 'balance' | 'bank_statement' | 'unknown';

/** 纳税实体类型 —— 决定所得税处理逻辑 */
export type EntityType =
  | 'corporate'            // 法人有限公司（企业所得税 25%）
  | 'small_low_profit'     // 小型微利企业（优惠税率 5% / 10%）
  | 'high_tech'            // 高新技术企业（优惠税率 15% + 研发加计扣除）
  | 'individual_business'  // 个体工商户（个人所得税-经营所得）
  | 'sole_proprietorship'  // 个人独资企业（个人所得税-经营所得）
  | 'partnership';         // 合伙企业（先分后税）

export interface FileInfo {
  path: string;
  name: string;
  size: number;
  extension: string;
  type: FileType;
}

export interface AnalysisSource {
  basePath: string;
  files: FileInfo[];
  outputPath: string;
}

export interface RunCheckParams {
  taskId: string;
  files: FileInfo[];
  industry: string;
  taxpayerType?: 'general_vat' | 'small_scale_vat' | 'non_vat';
  accountingStandard?: 'enterprise_standard' | 'small_business_standard' | 'business_entity_standard';
  entityType?: EntityType;
  clientName?: string;
  clientRuleOverrides?: ClientRuleOverride[];
  /** 数据快照保存路径（供LLM Function Calling动态查询） */
  dataSnapshotPath?: string;
  options: {
    enableLlmSummary: boolean;
    layers: Array<'L1' | 'L2' | 'L3'>;
  };
}

export interface EngineProgress {
  task_id: string;
  stage: string;
  message: string;
  percent: number;
}

export type Severity = 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
export type FindingStatus = 'open' | 'confirmed' | 'ignored' | 'waived' | 'review_required';

export interface Finding {
  finding_id: string;
  rule_id: string;
  rule_name: string;
  layer?: 'L1' | 'L2' | 'L3';
  title?: string;
  severity: Severity;
  status: FindingStatus;
  voucher_no?: string;
  voucher_date?: string;
  account_name?: string;
  amount?: number;
  source_refs?: Array<Record<string, unknown>>;
  evidence: string[];
  calculation: string;
  recommendation: string;
  requires_human_review: boolean;
  handling_note?: string;
  handled_at?: string;
  /** AI 模板解释（引擎 ai_explainer.py 生成） */
  ai_explanation?: {
    headline: string;
    explanation: string;
    suggestion: string;
    evidence_prefix: string;
    ai_generated: boolean;
  };
}

export interface ImportError {
  row?: number;
  field?: string;
  message: string;
}

export interface FieldMappingInfo {
  recognized_columns: string[];
  mapped_columns: Record<string, string>;
  unmapped_columns: string[];
  missing_required: string[];
  available_standard_fields: Record<string, {
    label: string;
    aliases: string[];
    required: boolean;
    matched: boolean;
    matched_column?: string;
  }>;
}

export interface ImportPreviewResult {
  ok: boolean;
  voucher_file?: FileInfo | null;
  balance_file?: FileInfo | null;
  voucher_line_count: number;
  balance_account_count: number;
  mapped_columns: Record<string, string>;
  field_mapping?: FieldMappingInfo | null;
  import_errors: ImportError[];
  warnings: string[];
}

export interface CheckReport {
  report_id: string;
  created_at: string;
  industry: string;
  taxpayer_type?: string;
  accounting_standard?: string;
  input_files: FileInfo[];
  score: number;
  issues_by_severity: Record<Severity, number>;
  findings: Finding[];
  import_errors: ImportError[];
  ai_summary?: string;
  markdown_report?: string;
  /** 数据快照文件路径（供LLM Function Calling动态查询） */
  data_snapshot_path?: string;
}

export interface ModelConfig {
  id: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  apiKeyMasked?: string;
}

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  transport: 'streamable-http' | 'sse' | 'stdio';
  enabled: boolean;
  toolName?: string;
  authToken?: string;
  authTokenMasked?: string;
  command?: string;
  args?: string[];
  envVars?: string[];
}

export interface AppSettings {
  activeModelId: string;
  models: ModelConfig[];
  mcpServers: McpServerConfig[];
  llmEnabled: boolean;
}

export interface LicenseStatus {
  activated: boolean;
  licenseType?: string;
  expiresAt?: string;
  deviceLimit?: number;
  activatedDevices?: number;
}

export interface ModelTestResult {
  ok: boolean;
  message: string;
}

export type ModelTaskType = 'short-chat' | 'report-summary' | 'audit-review' | 'complex-reasoning';

export interface AskModelParams {
  modelId: string;
  taskType: ModelTaskType;
  prompt: string;
  images?: string[];  // base64 encoded images for multimodal models
  options?: {
    webSearch?: boolean;
    deepReasoning?: boolean;
  };
  history?: Array<{
    role: 'user' | 'assistant';
    content: string;
  }>;
  context?: {
    clientName?: string;
    period?: string;
    industry?: string;
    taxpayerType?: string;
    accountingStandard?: string;
    entityType?: string;
    report?: CheckReport | null;
    /** 数据快照路径（供LLM query_financial_data工具使用） */
    dataSnapshotPath?: string;
  };
}

export interface AskModelResult {
  answer: string;
  modelId: string;
  model: string;
}

export type ArtifactType = 'markdown' | 'html' | 'text';

export interface GeneratedArtifact {
  id: string;
  scopeId: string;
  type: ArtifactType;
  title: string;
  content: string;
  sourcePrompt: string;
  createdAt: string;
  path?: string;
}

export interface SaveArtifactParams {
  title: string;
  type: ArtifactType;
  content: string;
  skipOpen?: boolean;
}

export interface SaveArtifactResult {
  ok: boolean;
  path?: string;
  message?: string;
}

export interface WorkspaceFolder {
  rootPath: string;
  clientPath: string;
  periodPath: string;
  inputPath: string;
  outputPath: string;
}

export interface OpenPathResult {
  ok: boolean;
  message?: string;
}

// ===== 豁免中心 =====

export type ExemptionLevel = 'rule' | 'condition' | 'finding';
export type ExemptionStatus = 'trial' | 'active' | 'expired';

export interface ExemptionRecord {
  id: number;
  rule_id: string;
  level: ExemptionLevel;
  status: ExemptionStatus;
  reason: string;
  operator: string;
  scope: Record<string, unknown>;
  finding_pattern: Record<string, unknown>;
  created_at: string;
  trial_ends_at: string;
  effective_count: number;
  exempt_count: number;
}

export interface ExemptionListResult {
  records: ExemptionRecord[];
  count: number;
}

export interface ExemptionPromoteResult {
  id: number;
  promoted: boolean;
}

export interface ExemptionRevokeResult {
  id: number;
  revoked: boolean;
}

export interface ExemptionAddParams {
  ruleId: string;
  level: ExemptionLevel;
  reason: string;
  operator: string;
  scope?: Record<string, unknown>;
  findingPattern?: Record<string, unknown>;
  status?: ExemptionStatus;
}

// ===== 规则管理 =====

export type RuleLayer = 'L1' | 'L2' | 'L3';
export type RuleStatus = 'enabled' | 'disabled' | 'trial';

export interface RuleMeta {
  rule_id: string;
  name: string;
  layer: RuleLayer;
  description: string;
  default_severity: 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  current_severity: 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  status: RuleStatus;
  threshold?: number;
  category?: string;
  industries: string[];
  taxpayer_types: string[];
  implemented?: boolean;
}

export interface RuleListResult {
  rules: RuleMeta[];
  last_loaded_at?: string;
  config_version?: string;
  version?: string;
}

export interface RuleUpdateParams {
  ruleId: string;
  severity?: 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  status?: RuleStatus;
  threshold?: number;
  reason: string;
  operator: string;
}

export interface RuleReloadResult {
  version: string;
  last_loaded_at: string;
}

export interface RuleUpdateResult {
  ok: boolean;
  rule_id?: string;
  current_severity?: string;
  status?: string;
  effective_threshold?: number;
}

export interface RuleChangeLogResult {
  entries: RuleChangeLogEntry[];
}

export interface RuleChangeLogEntry {
  id: number;
  rule_id: string;
  change_type: 'severity' | 'status' | 'threshold' | 'reload';
  old_value: string;
  new_value: string;
  operator: string;
  reason: string;
  created_at: string;
}

// ===== 批量跑账套 =====

export type BatchTaskStatus = 'pending' | 'running' | 'done' | 'done_with_errors' | 'failed';

export interface BatchAccountBook {
  name: string;
  industry: string;
  taxpayer_type: 'general_vat' | 'small_scale_vat' | 'non_vat';
  voucher_path: string;
  balance_path?: string;
  period?: string;
}

export interface BatchSubmitParams {
  taskId: string;
  accountBooks: BatchAccountBook[];
  options: {
    enableLlmSummary: boolean;
    layers: Array<'L1' | 'L2' | 'L3'>;
  };
}

export interface BatchTaskSummary {
  task_id: string;
  status: BatchTaskStatus;
  total: number;
  done: number;
  failed: number;
  started_at: string;
  finished_at: string;
  progress_percent: number;
  current_account_book: string;
  overall_score: number;
  issues_total: { HIGH: number; MEDIUM: number; LOW: number; INFO: number };
  per_book: Array<{
    name: string;
    status: BatchTaskStatus;
    score: number;
    issues_total: { HIGH: number; MEDIUM: number; LOW: number; INFO: number };
    error_message?: string;
  }>;
}

/** 客户级别的规则覆盖 */
export interface ClientRuleOverride {
  rule_id: string;
  enabled?: boolean;
  severity?: Severity;
  /** 客户级规则阈值覆盖（数值型阈值，如 tolerance / gap_threshold / amount_threshold 等） */
  threshold?: number;
}
