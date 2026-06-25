import type {
  AppSettings,
  BatchSubmitParams,
  BatchTaskSummary,
  CheckReport,
  EngineProgress,
  ExemptionAddParams,
  ExemptionListResult,
  ExemptionPromoteResult,
  ExemptionRevokeResult,
  FileInfo,
  ImportError,
  ImportPreviewResult,
  LicenseStatus,
  McpServerConfig,
  ModelConfig,
  OpenPathResult,
  AskModelParams,
  AskModelResult,
  RuleChangeLogResult,
  RuleListResult,
  RuleReloadResult,
  RuleUpdateParams,
  RuleUpdateResult,
  RunCheckParams,
  SaveArtifactParams,
  SaveArtifactResult,
  WorkspaceFolder
} from './types/api';
import { builtInModels } from './model-options';

type ProgressCallback = (event: EngineProgress) => void;

const callbacks = new Set<ProgressCallback>();

export function installMockApi() {
  if (window.voucherAI) {
    return;
  }

  const mock = {
    async uploadFiles(paths: string[]): Promise<FileInfo[]> {
      return paths.map((filePath, index) => ({
        path: filePath || `mock-file-${index + 1}.xlsx`,
        name: filePath ? filePath.split(/[\\/]/).pop() ?? filePath : `样例文件-${index + 1}.xlsx`,
        size: 48_000 + index * 12_000,
        extension: '.xlsx',
        type: index === 1 ? 'balance' : 'voucher'
      }));
    },
    async loadSampleFiles(): Promise<FileInfo[]> {
      return [
        {
          path: 'sample/real/2026-01/测试-凭证-1月.xls',
          name: '测试-凭证-1月.xls',
          size: 94720,
          extension: '.xls',
          type: 'voucher'
        },
        {
          path: 'sample/real/2026-01/测试-余额表-1月.xls',
          name: '测试-余额表-1月.xls',
          size: 92160,
          extension: '.xls',
          type: 'balance'
        }
      ];
    },
    async selectWorkspaceRoot(options?: { defaultPath?: string }): Promise<string | null> {
      const selected = window.prompt(
        '浏览器预览无法打开系统文件夹选择器，请输入一个工作空间根目录用于界面预览：',
        options?.defaultPath || 'D:\\VoucherAI工作空间'
      );
      return selected?.trim() || null;
    },
    async selectAnalysisSource(options?: { defaultPath?: string }) {
      const basePath = window.prompt('请选择要分析的月份文件夹或输入文件所在目录：', options?.defaultPath || 'D:\\VoucherAI工作空间');
      if (!basePath?.trim()) {
        return null;
      }
      return {
        basePath: basePath.trim(),
        outputPath: `${basePath.trim()}\\输出`,
        files: []
      };
    },
    async selectDocuments(_options?: { defaultPath?: string }) {
    	return [];
    },
    async readFileContent(_paths: string[]) {
    	return [];
    },
    async ensureWorkspaceFolder(params: {
      rootPath: string;
      clientName: string;
      period: string;
    }): Promise<WorkspaceFolder> {
      const rootPath = params.rootPath || 'D:\\VoucherAI工作空间';
      return {
        rootPath,
        clientPath: `${rootPath}\\${params.clientName}`,
        periodPath: `${rootPath}\\${params.clientName}\\${params.period}`,
        inputPath: `${rootPath}\\${params.clientName}\\${params.period}\\输入`,
        outputPath: `${rootPath}\\${params.clientName}\\${params.period}\\输出`
      };
    },
    async archiveWorkspaceFiles(params: { periodPath: string; files: FileInfo[] }): Promise<FileInfo[]> {
      return params.files.map((file) => ({
        ...file,
        path: `${params.periodPath}\\输入\\${file.name}`
      }));
    },
    async saveWorkspaceReport(params: { periodPath: string; report: CheckReport }): Promise<string> {
      return `${params.periodPath}\\输出\\检查报告-${params.report.report_id}.json`;
    },
    async openPath(path: string): Promise<OpenPathResult> {
      window.alert(`浏览器预览无法打开系统文件夹。\n\n桌面版会打开：\n${path}`);
      return { ok: true };
    },
    async saveArtifact(params: SaveArtifactParams): Promise<SaveArtifactResult> {
      const extension = params.type === 'html' ? 'html' : params.type === 'markdown' ? 'md' : 'txt';
      return { ok: true, path: `browser-preview/${params.title}.${extension}` };
    },
    async exportThresholdTemplate(_params: { industry: string; clientName: string }): Promise<{ ok: boolean; path?: string; message?: string }> {
      return { ok: false, message: '浏览器模式下不支持导出阈值模板，请使用桌面端。' };
    },
    async importThresholdOverrides(_params: { industry: string; clientOverridesPath: string }): Promise<{ ok: boolean; count?: number; message?: string }> {
      return { ok: false, message: '浏览器模式下不支持导入阈值覆盖，请使用桌面端。' };
    },
    async listThresholds(_params: { industry: string; clientOverridesPath?: string }): Promise<{ accounts: Array<Record<string, unknown>>; account_count: number; client_overrides_count: number }> {
      return { accounts: [], account_count: 0, client_overrides_count: 0 };
    },
    async saveThresholdOverrides(_params: { overrides: Record<string, unknown>; outputPath: string; industry: string }): Promise<{ ok: boolean; count: number; path: string }> {
      return { ok: false, count: 0, path: '', message: '浏览器模式下不支持保存阈值覆盖。' } as unknown as { ok: boolean; count: number; path: string };
    },
    async exportBalanceBreakdown(_params: { balanceFilePath: string; industry: string }): Promise<{ ok: boolean; path?: string; message?: string }> {
      return { ok: false, message: '浏览器模式下不支持导出恒等式明细，请使用桌面端。' };
    },
    async runCheck(params: RunCheckParams): Promise<CheckReport> {
      const isRealJanuarySample = params.files.some((file) => file.name.includes('测试-凭证-1月'));
      const steps: EngineProgress[] = [
        { task_id: params.taskId, stage: '导入', message: '读取文件并映射字段', percent: 20 },
        { task_id: params.taskId, stage: 'L1', message: '完成借贷平衡和摘要完整性检查', percent: 48 },
        { task_id: params.taskId, stage: 'L2', message: '完成行业刚性凭证检查', percent: 74 },
        { task_id: params.taskId, stage: '报告', message: '生成结构化检查报告', percent: 100 }
      ];

      for (const step of steps) {
        callbacks.forEach((callback) => callback(step));
        await wait(120);
      }

      if (isRealJanuarySample) {
        return {
          report_id: `MOCK-${Date.now()}`,
          created_at: new Date().toISOString(),
          industry: params.industry,
          input_files: params.files,
          score: 100,
          issues_by_severity: { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 },
          import_errors: [],
          findings: []
        };
      }

      return {
        report_id: `MOCK-${Date.now()}`,
        created_at: new Date().toISOString(),
        industry: params.industry,
        input_files: params.files,
        score: 71,
        issues_by_severity: { HIGH: 2, MEDIUM: 1, LOW: 0, INFO: 0 },
        import_errors: [],
        findings: [
          {
            finding_id: 'F-L1-003-001',
            rule_id: 'L1-003',
            rule_name: '借贷平衡检查',
            severity: 'HIGH',
            status: 'open',
            voucher_no: '记-024',
            voucher_date: '2026-06-12',
            account_name: '主营业务收入',
            amount: 1280,
            evidence: ['凭证 记-024 借方合计 12,800.00，贷方合计 11,520.00。'],
            calculation: '借贷差额 = 1,280.00，超过 0.01 阈值。',
            recommendation: '复核是否漏录税费、应收账款或收入科目分录。',
            requires_human_review: true
          },
          {
            finding_id: 'F-L2-002-001',
            rule_id: 'L2-002',
            rule_name: '折旧专项检查',
            severity: 'HIGH',
            status: 'open',
            account_name: '固定资产',
            evidence: ['余额表存在固定资产期末余额，但未识别到累计折旧贷方发生额。'],
            calculation: '固定资产余额 > 0 且累计折旧本期贷方发生额 = 0。',
            recommendation: '确认当月是否应计提折旧，必要时补录折旧分录。',
            requires_human_review: true
          },
          {
            finding_id: 'F-L1-005-001',
            rule_id: 'L1-005',
            rule_name: '摘要完整性检查',
            severity: 'MEDIUM',
            status: 'open',
            evidence: ['部分分录摘要为空。'],
            calculation: '空摘要占比超过 5% 的内控阈值。',
            recommendation: '补充摘要，确保凭证业务背景可追溯。',
            requires_human_review: false
          }
        ]
      };
    },
    async cancelCheck(): Promise<{ ok: true }> {
      return { ok: true };
    },
    async previewImport(params: { files: FileInfo[] }): Promise<ImportPreviewResult> {
      const voucher = params.files.find((file) => file.type === 'voucher') ?? params.files[0] ?? null;
      const balance = params.files.find((file) => file.type === 'balance') ?? null;
      const importErrors: ImportError[] = voucher ? [] : [{ message: '请至少选择一个凭证 Excel/CSV 文件。' }];
      return {
        ok: importErrors.length === 0,
        voucher_file: voucher,
        balance_file: balance,
        voucher_line_count: voucher ? 128 : 0,
        balance_account_count: balance ? 48 : 0,
        mapped_columns: voucher
          ? {
              voucher_no: '凭证号',
              voucher_date: '日期',
              summary: '摘要',
              account_name: '科目名称',
              debit_amount: '借方',
              credit_amount: '贷方'
            }
          : {},
        import_errors: importErrors,
        warnings: balance ? [] : ['未选择余额表文件，本次检查将跳过依赖余额表的 L3 规则。']
      };
    },
    async getSettings(): Promise<AppSettings> {
      return {
        activeModelId: 'auto',
        llmEnabled: false,
        models: builtInModels.map((model) => ({ ...model, apiKeyMasked: model.id === 'auto' ? '内置路由' : '' })),
        mcpServers: [
          {
            id: 'weather',
            name: '天气 MCP',
            url: '',
            transport: 'streamable-http',
            enabled: false,
            toolName: 'get_weather',
            authTokenMasked: ''
          }
        ]
      };
    },
    async saveModelConfig(_config: ModelConfig): Promise<{ ok: true }> {
      return { ok: true };
    },
    async saveMcpServerConfig(_config: McpServerConfig): Promise<{ ok: true }> {
      return { ok: true };
    },
    async askModel(params: AskModelParams): Promise<AskModelResult> {
      const model = params.taskType === 'short-chat' ? 'deepseek-v4-flash' : 'deepseek-v4-pro';
      return {
        answer: `这是浏览器预览模式的模拟回答。桌面版会调用 ${model}。你的问题是：${params.prompt}`,
        modelId: model,
        model
      };
    },
    askModelStream(
      _params: AskModelParams,
      onChunk: (chunk: string) => void,
      onDone: (result: AskModelResult) => void,
      _onError: (error: string) => void
    ): () => void {
      const mockAnswer = '这是浏览器预览模式的流式模拟。桌面版会实时流式输出大模型回复。';
      let index = 0;
      const timer = setInterval(() => {
        if (index < mockAnswer.length) {
          onChunk(mockAnswer[index]);
          index++;
        } else {
          clearInterval(timer);
          onDone({ answer: mockAnswer, modelId: 'deepseek-v4-pro', model: 'deepseek-v4-pro' });
        }
      }, 30);
      return () => clearInterval(timer);
    },
    async cancelModelStream(): Promise<{ ok: boolean }> {
      return { ok: true };
    },
    async writeTempImage(_dataUrl: string): Promise<string> {
      return `file:///tmp/mock-image-${Date.now()}.txt`;
    },
    async getLicenseStatus(): Promise<LicenseStatus> {
      return { activated: true, licenseType: 'development', deviceLimit: 1, activatedDevices: 1 };
    },
    async activateLicense(_key: string): Promise<LicenseStatus> {
      return { activated: true, licenseType: 'development', deviceLimit: 1, activatedDevices: 1 };
    },
    onEngineProgress(callback: ProgressCallback): () => void {
      callbacks.add(callback);
      return () => callbacks.delete(callback);
    },
    async getEngineHealth(): Promise<{ ok: boolean; mode: 'bundled' | 'dev'; engine_version: string; rule_version: string }> {
      return { ok: true, mode: 'dev', engine_version: 'mock', rule_version: 'mock' };
    },
    // ===== 豁免中心 =====
    async exemptionList(_params?: { status?: string }): Promise<ExemptionListResult> {
      return { records: [], count: 0 };
    },
    async exemptionAdd(_params: ExemptionAddParams): Promise<{ id: number; ok: boolean }> {
      return { id: 1, ok: true };
    },
    async exemptionPromote(params: { id: number }): Promise<ExemptionPromoteResult> {
      return { id: params.id, promoted: true };
    },
    async exemptionRevoke(params: { id: number }): Promise<ExemptionRevokeResult> {
      return { id: params.id, revoked: true };
    },
    // ===== 规则管理 =====
    async ruleList(): Promise<RuleListResult> {
      return { rules: [], version: 'mock', last_loaded_at: new Date().toISOString(), config_version: 'mock' };
    },
    async generateReportMarkdown(_params: Record<string, unknown>): Promise<{ markdown_report: string }> {
      return { markdown_report: '# 凭证检查报告\n\nMock 模式，报告内容为空。' };
    },
    async ruleReload(_params: { operator: string; reason: string }): Promise<RuleReloadResult> {
      return { version: 'mock', last_loaded_at: new Date().toISOString() };
    },
    async ruleUpdate(_params: RuleUpdateParams): Promise<RuleUpdateResult> {
      return { ok: true };
    },
    async ruleChangeLog(_params?: { limit?: number }): Promise<RuleChangeLogResult> {
      return { entries: [] };
    },
    // ===== 批量跑账套 =====
    async batchSubmit(params: BatchSubmitParams): Promise<{ task_id: string; task: BatchTaskSummary }> {
      return {
        task_id: params.taskId,
        task: {
          task_id: params.taskId,
          status: 'done',
          total: 0,
          done: 0,
          failed: 0,
          started_at: '',
          finished_at: '',
          progress_percent: 100,
          current_account_book: '',
          overall_score: 0,
          issues_total: { HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 },
          per_book: []
        }
      };
    },
    async batchStatus(_taskId: string): Promise<{ task: null }> {
      return { task: null };
    },
    async batchList(): Promise<{ tasks: Array<{ task_id: string; status: string }> }> {
      return { tasks: [] };
    },
    onBatchProgress(_callback: (event: { task_id: string; task: unknown }) => void): () => void {
      return () => undefined;
    }
  };

  window.voucherAI = mock;
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
