import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import type { CheckReport, EngineProgress, RunCheckParams } from '../../src/types/api.js';
import { JsonRpcClient } from './json-rpc-client.js';
import { getBundledEnginePath, normalizePath } from '../paths.js';

type EngineManagerOptions = {
  projectRoot: string;
  userDataPath: string;
};

type InterpreterCandidate = {
  command: string;
  args: string[];
};

/**
 * 解析可用的 Python 解释器。
 *
 * 优先级：
 * 1. VOUCHER_PYTHON 环境变量（CI / 打包时注入）
 * 2. python / python3 / py（Windows 上的官方 launcher）
 * 3. 逐个 spawn --version 验证（最多 2 秒超时）
 */
async function resolvePython(): Promise<InterpreterCandidate> {
  const fromEnv = process.env.VOUCHER_PYTHON;
  if (fromEnv && existsSync(fromEnv)) {
    return { command: fromEnv, args: [] };
  }
  const candidates: InterpreterCandidate[] =
    process.platform === 'win32'
      ? [
          { command: 'py', args: ['-3.12'] },
          { command: 'py', args: ['-3.11'] },
          { command: 'py', args: ['-3.10'] },
          { command: 'py', args: ['-3'] },
          { command: 'python', args: [] },
          { command: 'python3', args: [] }
        ]
      : [
          { command: 'python3', args: [] },
          { command: 'python', args: [] }
        ];

  for (const cand of candidates) {
    const ok = await probeInterpreter(cand);
    if (ok) return cand;
  }
  throw new Error(
    '找不到可用的 Python 解释器。请安装 Python 3.10+ 并加入 PATH，或设置 VOUCHER_PYTHON 环境变量。'
  );
}

function probeInterpreter(cand: InterpreterCandidate): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const child = spawn(cand.command, [...cand.args, '--version'], {
        stdio: 'ignore',
        windowsHide: true
      });
      const timer = setTimeout(() => {
        child.kill();
        resolve(false);
      }, 2000);
      child.on('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    } catch {
      resolve(false);
    }
  });
}

export class EngineManager {
  private process: ChildProcessWithoutNullStreams | null = null;
  private client: JsonRpcClient | null = null;
  private progressHandler: ((event: EngineProgress) => void) | null = null;
  private batchProgressHandler: ((event: { task_id: string; task: unknown }) => void) | null = null;
  private lastStderr: string = '';

  constructor(private readonly options: EngineManagerOptions) {}

  async runCheck(
    params: RunCheckParams,
    onProgress: (event: EngineProgress) => void
  ): Promise<CheckReport> {
    this.progressHandler = onProgress;
    const client = await this.ensureClient();
    return client.request<CheckReport>('voucher.check', params);
  }

  async runCombinedCheck(
    params: RunCheckParams,
    onProgress: (event: EngineProgress) => void
  ): Promise<CheckReport> {
    this.progressHandler = onProgress;
    const client = await this.ensureClient();
    return client.request<CheckReport>('voucher.check.combined', {
      ...params,
      exemptionDbPath: this.dbPath('exemptions.sqlite')
    });
  }

  async previewImport(params: Pick<RunCheckParams, 'files' | 'dataSnapshotPath'>): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('voucher.import.preview', params);
  }

  async exemptionList(params: Record<string, unknown>): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('exemption.list', this.withExemptionDb(params));
  }

  async exemptionAdd(params: Record<string, unknown> | unknown): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('exemption.add', this.withExemptionDb(params as Record<string, unknown>));
  }

  async exemptionPromote(params: Record<string, unknown>): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('exemption.promote', this.withExemptionDb(params));
  }

  async exemptionRevoke(params: Record<string, unknown>): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('exemption.revoke', this.withExemptionDb(params));
  }

  async ruleList(): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('rule.list', this.withRuleDb({}));
  }

  async generateReportMarkdown(params: Record<string, unknown>): Promise<{ markdown_report: string }> {
    const client = await this.ensureClient();
    return client.request('voucher.report.markdown', params);
  }

  async ruleReload(params: Record<string, unknown>): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('rule.reload', this.withRuleDb(params));
  }

  async ruleUpdate(params: Record<string, unknown> | unknown): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('rule.update', this.withRuleDb(params as Record<string, unknown>));
  }

  async ruleChangeLog(params: Record<string, unknown>): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('rule.change_log', this.withRuleDb(params));
  }

  async batchSubmit(
    params: Record<string, unknown> | unknown,
    onProgress: (event: { task_id: string; task: unknown }) => void
  ): Promise<unknown> {
    this.batchProgressHandler = onProgress;
    const client = await this.ensureClient();
    return client.request('batch.submit', this.withBatchDb(params as Record<string, unknown>));
  }

  async batchStatus(taskId: string): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('batch.status', this.withBatchDb({ taskId }));
  }

  async batchList(): Promise<unknown> {
    const client = await this.ensureClient();
    return client.request('batch.list', this.withBatchDb({}));
  }

  async exportThresholdTemplate(industry: string, outputPath: string): Promise<{ ok: boolean; path: string }> {
    const client = await this.ensureClient();
    return client.request('template.export', { industry, outputPath });
  }

  async importThresholdOverrides(
    filePath: string,
    industry: string,
    outputPath: string
  ): Promise<{ ok: boolean; count: number; overrides: Record<string, unknown>; errors: string[]; path: string }> {
    const client = await this.ensureClient();
    return client.request('template.import', { filePath, industry, outputPath });
  }

  async listThresholds(params: { industry: string; clientOverridesPath?: string }): Promise<{
    accounts: Array<Record<string, unknown>>;
    industry: string;
    account_count: number;
    client_overrides_count: number;
  }> {
    const client = await this.ensureClient();
    return client.request('threshold.list', params);
  }

  async saveThresholdOverrides(params: { overrides: Record<string, unknown>; outputPath: string; industry: string }): Promise<{
    ok: boolean;
    count: number;
    path: string;
  }> {
    const client = await this.ensureClient();
    return client.request('threshold.save', params);
  }

  async exportBalanceBreakdown(params: { balanceFilePath: string; industry: string; outputPath: string }): Promise<{
    ok: boolean;
    path: string;
  }> {
    const client = await this.ensureClient();
    return client.request('threshold.balance-breakdown', params);
  }

  async queryData(params: Record<string, any>): Promise<Record<string, any>> {
    const client = await this.ensureClient();
    return client.request('data.query', params);
  }

  async extractDocumentText(params: {
    filePath: string;
    options?: Record<string, unknown>;
  }): Promise<{
    ok: boolean;
    text: string;
    source: string;
    warnings: string[];
    pages: Array<Record<string, unknown>>;
  }> {
    const client = await this.ensureClient();
    return client.request(
      'document.extract_text',
      {
        filePath: normalizePath(params.filePath),
        cacheDir: normalizePath(path.join(this.options.userDataPath, 'ocr-cache')),
        options: params.options ?? {}
      },
      10 * 60_000
    );
  }

  async cancelCurrentTask() {
    if (this.client) {
      await this.client.request('engine.cancel', {});
    }
  }

  /**
   * 健康检查：第一次启动时由主进程调用。
   * 返回引擎是否就绪、版本、规则版本、引擎类型（bundled / dev）。
   */
  async healthCheck(): Promise<{
    ok: boolean;
    mode: 'bundled' | 'dev';
    engine_version: string;
    rule_version: string;
    error?: string;
  }> {
    try {
      const bundled = getBundledEnginePath();
      const mode: 'bundled' | 'dev' = bundled && existsSync(bundled) ? 'bundled' : 'dev';
      const client = await this.ensureClient();
      const result = (await client.request('engine.health', {})) as {
        engine_version: string;
        rule_version: string;
      };
      return {
        ok: true,
        mode,
        engine_version: result.engine_version,
        rule_version: result.rule_version
      };
    } catch (err) {
      return { ok: false, mode: 'dev', engine_version: '', rule_version: '', error: (err as Error).message };
    }
  }

  async shutdown() {
    if (this.client) {
      try {
        await this.client.request('engine.shutdown', {});
      } catch {
        // The app is closing; process termination below is the fallback.
      }
    }
    this.process?.kill();
    this.process = null;
    this.client = null;
  }

  private async ensureClient() {
    if (this.client) {
      return this.client;
    }

    const bundledEngine = getBundledEnginePath();
    const isPackaged = bundledEngine && existsSync(bundledEngine);

    let command: string;
    let args: string[];
    let cwd: string;
    let extraEnv: NodeJS.ProcessEnv;

    if (isPackaged) {
      // 打包态：直接执行 PyInstaller 产物，零依赖
      command = bundledEngine;
      args = [];
      cwd = path.dirname(bundledEngine);
      extraEnv = {
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
        PYTHONWARNINGS: 'ignore::DeprecationWarning',
        PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT: '0'
      };
    } else {
      // 开发态：依赖系统 Python
      const serverPath = normalizePath(
        path.join(this.options.projectRoot, 'engine', 'server.py')
      );
      if (!existsSync(serverPath)) {
        throw new Error(`Python 引擎入口未找到：${serverPath}`);
      }
      const ocrVenvPython = process.platform === 'win32'
        ? path.join(this.options.projectRoot, '.venv-ocr', 'Scripts', 'python.exe')
        : path.join(this.options.projectRoot, '.venv-ocr', 'bin', 'python');
      const interpreter = existsSync(ocrVenvPython)
        ? { command: ocrVenvPython, args: [] }
        : await resolvePython();
      const engineDir = path.dirname(serverPath);
      const pythonPath = process.env.PYTHONPATH
        ? `${engineDir}${path.delimiter}${process.env.PYTHONPATH}`
        : engineDir;
      command = interpreter.command;
      args = [...interpreter.args, serverPath];
      cwd = engineDir;
      extraEnv = {
        PYTHONUTF8: '1',
        PYTHONIOENCODING: 'utf-8',
        PYTHONUNBUFFERED: '1',
        PYTHONPATH: pythonPath,
        PYTHONWARNINGS: process.env.PYTHONWARNINGS ?? 'ignore::DeprecationWarning',
        PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT: process.env.PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT ?? '0'
      };
    }

    this.process = spawn(command, args, {
      cwd,
      env: { ...process.env, ...extraEnv },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    this.lastStderr = '';
    this.process.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf-8');
      this.lastStderr += text;
      // 仅打印前 4KB，避免日志风暴
      if (this.lastStderr.length < 4096) {
        console.error('[engine stderr]', text.trim());
      }
    });
    this.process.on('exit', (code, signal) => {
      if (code !== 0 && this.lastStderr) {
        console.error(
          `[engine] exited with code=${code} signal=${signal}\nstderr tail:\n${this.lastStderr.slice(-2048)}`
        );
      }
    });

    this.client = new JsonRpcClient(this.process, (method, params) => {
      if (method === 'progress' && this.progressHandler) {
        this.progressHandler(params as EngineProgress);
      } else if (method === 'batch.progress' && this.batchProgressHandler) {
        this.batchProgressHandler(params as { task_id: string; task: unknown });
      }
    });

    try {
      await this.client.request('engine.ping', {});
    } catch (err) {
      const tail = this.lastStderr ? `\nPython 错误输出：\n${this.lastStderr.slice(-1024)}` : '';
      throw new Error(
        `Python 引擎 ping 失败：${(err as Error).message}${tail}`
      );
    }
    return this.client;
  }

  private dbPath(fileName: string): string {
    return normalizePath(path.join(this.options.userDataPath, 'state', fileName));
  }

  private withExemptionDb(params: Record<string, unknown>): Record<string, unknown> {
    return { ...params, dbPath: this.dbPath('exemptions.sqlite') };
  }

  private withRuleDb(params: Record<string, unknown>): Record<string, unknown> {
    return { ...params, dbPath: this.dbPath('rules.sqlite') };
  }

  private withBatchDb(params: Record<string, unknown>): Record<string, unknown> {
    return { ...params, dbPath: this.dbPath('batch.sqlite') };
  }
}
