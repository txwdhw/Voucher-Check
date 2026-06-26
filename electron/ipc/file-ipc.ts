import { app, dialog, shell, type IpcMain } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import mammoth from 'mammoth';
import type {
  AnalysisSource,
  FileInfo,
  OpenPathResult,
  SaveArtifactParams,
  SaveArtifactResult,
  WorkspaceFolder
} from '../../src/types/api.js';
import type { EngineManager } from '../services/engine-manager.js';

type SelectPathOptions = {
  defaultPath?: string;
};

export function registerFileIpc(ipcMain: IpcMain, engineManager: EngineManager) {
  ipcMain.handle('files:upload', async (_event, filePaths: string[]): Promise<FileInfo[]> => {
    return readFileInfos(filePaths);
  });

  ipcMain.handle('files:load-sample', async (): Promise<FileInfo[]> => {
    const sampleDir = path.resolve(process.cwd(), 'sample', 'real', '2026-01');
    const filePaths = [
      path.join(sampleDir, '测试-凭证-1月.xls'),
      path.join(sampleDir, '测试-余额表-1月.xls')
    ];
    return readFileInfos(filePaths);
  });

  ipcMain.handle('files:select-workspace-root', async (_event, options?: SelectPathOptions): Promise<string | null> => {
    const result = await dialog.showOpenDialog({
      title: '选择客户工作空间根目录',
      buttonLabel: '选择此文件夹',
      defaultPath: options?.defaultPath,
      properties: ['openDirectory', 'createDirectory']
    });

    if (result.canceled || !result.filePaths[0]) {
      return null;
    }
    return result.filePaths[0];
  });

  ipcMain.handle('files:select-analysis-source', async (_event, options?: SelectPathOptions): Promise<AnalysisSource | null> => {
    const result = await dialog.showOpenDialog({
      title: '选择分析月份文件夹或凭证/报表文件',
      buttonLabel: '选择用于分析',
      defaultPath: options?.defaultPath,
      filters: [
        { name: '凭证和报表文件', extensions: ['xlsx', 'xls', 'csv'] },
        { name: '全部文件', extensions: ['*'] }
      ],
      properties: ['openFile', 'openDirectory', 'multiSelections']
    });

    if (result.canceled || !result.filePaths.length) {
      return null;
    }

    const selectedPaths = result.filePaths;
    const firstStat = await fs.stat(selectedPaths[0]);
    const basePath = firstStat.isDirectory() ? selectedPaths[0] : path.dirname(selectedPaths[0]);
    const analysisFiles = firstStat.isDirectory()
      ? await listAnalysisFiles(basePath)
      : selectedPaths.filter(isAnalysisFile);

    return {
      basePath,
      files: await readFileInfos(analysisFiles),
      outputPath: path.join(basePath, '输出')
    };
  });

  ipcMain.handle('files:select-documents', async (_event, options?: SelectPathOptions): Promise<FileInfo[]> => {
    const result = await dialog.showOpenDialog({
      title: '选择文档文件',
      buttonLabel: '添加为附件',
      defaultPath: options?.defaultPath,
      filters: [
        { name: '文档文件', extensions: ['doc', 'docx', 'pdf', 'txt', 'md', 'xlsx', 'xls', 'csv', 'png', 'jpg', 'jpeg', 'bmp', 'tif', 'tiff', 'webp'] },
        { name: '全部文件', extensions: ['*'] }
      ],
      properties: ['openFile', 'multiSelections']
    });

    if (result.canceled || !result.filePaths.length) {
      return [];
    }

    return readFileInfos(result.filePaths);
  });

  ipcMain.handle('files:read-content', async (_event, filePaths: string[]): Promise<string[]> => {
    const results: string[] = [];
    for (const fp of filePaths) {
      const ext = path.extname(fp).toLowerCase();
      try {
        let text = '';
        if (ext === '.txt' || ext === '.md' || ext === '.csv') {
          text = await fs.readFile(fp, 'utf-8');
        } else if (ext === '.docx') {
          const r = await mammoth.extractRawText({ path: fp });
          text = r.value;
        } else if (ext === '.pdf' || isImageFile(fp)) {
          const result = await engineManager.extractDocumentText({
            filePath: fp,
            options: {
              mode: 'auto',
              dpi: 220,
              language: 'ch',
              useCache: true
            }
          });
          text = formatDocumentExtractionResult(fp, result);
        } else if (ext === '.xlsx' || ext === '.xls') {
          // 尝试读为 CSV（只读第一个 sheet）
          const XLSX = await import('xlsx');
          const wb = XLSX.readFile(fp);
          text = wb.SheetNames.map(n => XLSX.utils.sheet_to_csv(wb.Sheets[n])).join('\n');
        } else {
          results.push('');
          continue;
        }
        results.push(text);
      } catch (error) {
        results.push(formatFileReadError(fp, error));
      }
    }
    return results;
  });

  ipcMain.handle(
    'files:ensure-workspace-folder',
    async (_event, params: { rootPath: string; clientName: string; period: string }): Promise<WorkspaceFolder> => {
      const rootPath = params.rootPath || defaultWorkspaceRoot();
      const clientPath = path.join(rootPath, safeSegment(params.clientName));
      await fs.mkdir(clientPath, { recursive: true });
      return {
        rootPath,
        clientPath,
        periodPath: clientPath,
        inputPath: clientPath,
        outputPath: path.join(clientPath, '输出')
      };
    }
  );

  ipcMain.handle(
    'files:archive-workspace-files',
    async (_event, params: { periodPath: string; files: FileInfo[] }): Promise<FileInfo[]> => {
      return params.files;
    }
  );

  ipcMain.handle(
    'files:save-workspace-report',
    async (_event, params: { periodPath: string; report: unknown }): Promise<string> => {
      const outputPath = path.join(params.periodPath, '输出');
      await fs.mkdir(outputPath, { recursive: true });
      const reportTimestamp = timestamp();
      const reportPath = path.join(outputPath, `检查报告-${reportTimestamp}.json`);
      await fs.writeFile(reportPath, JSON.stringify(params.report, null, 2), 'utf8');

      const markdown = extractMarkdownReport(params.report);
      if (!markdown) {
        return reportPath;
      }

      const markdownPath = path.join(outputPath, `检查报告-${reportTimestamp}.md`);
      await fs.writeFile(markdownPath, markdown, 'utf8');
      return markdownPath;
    }
  );

  ipcMain.handle('files:write-temp-image', async (_event, dataUrl: string): Promise<string> => {
    const tmpDir = path.join(app.getPath('temp'), 'voucher-ai-images');
    await fs.mkdir(tmpDir, { recursive: true });
    const fileName = `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.txt`;
    const filePath = path.join(tmpDir, fileName);
    await fs.writeFile(filePath, dataUrl, 'utf-8');
    return `file://${filePath}`;
  });

  ipcMain.handle('files:open-path', async (_event, targetPath: string): Promise<OpenPathResult> => {
    if (!targetPath) {
      return { ok: false, message: '没有可打开的路径。' };
    }

    try {
      const errorMessage = await shell.openPath(targetPath);
      if (errorMessage) {
        return { ok: false, message: errorMessage };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error)
      };
    }
  });

  ipcMain.handle('files:save-artifact', async (_event, params: SaveArtifactParams): Promise<SaveArtifactResult> => {
    try {
      const outputDir = path.join(app.getPath('documents'), 'VoucherAI产出');
      await fs.mkdir(outputDir, { recursive: true });
      const filePath = path.join(outputDir, `${timestamp()}-${safeSegment(params.title)}${artifactExtension(params.type)}`);
      await fs.writeFile(filePath, stripThinkingContent(params.content), 'utf8');

      if (!params.skipOpen) {
        const errorMessage = await shell.openPath(filePath);
        if (errorMessage) {
          return { ok: false, path: filePath, message: errorMessage };
        }
      }
      return { ok: true, path: filePath };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error)
      };
    }
  });

  ipcMain.handle('files:export-threshold-template', async (_event, params: { industry: string; clientName: string }): Promise<{ ok: boolean; path?: string; message?: string }> => {
    try {
      const result = await dialog.showSaveDialog({
        title: '导出科目阈值模板',
        defaultPath: path.join(app.getPath('documents'), `${safeSegment(params.clientName)}_科目阈值模板.xlsx`),
        filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
      });

      if (result.canceled || !result.filePath) {
        return { ok: false, message: '已取消导出。' };
      }

      const output = await engineManager.exportThresholdTemplate(params.industry, result.filePath);
      return { ok: output.ok, path: output.path };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('files:import-threshold-overrides', async (_event, params: { industry: string; clientOverridesPath: string }): Promise<{ ok: boolean; count?: number; message?: string; errors?: string[] }> => {
    try {
      const result = await dialog.showOpenDialog({
        title: '导入科目阈值覆盖',
        filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }],
        properties: ['openFile']
      });

      if (result.canceled || !result.filePaths[0]) {
        return { ok: false, message: '已取消导入。' };
      }

      const output = await engineManager.importThresholdOverrides(
        result.filePaths[0],
        params.industry,
        params.clientOverridesPath
      );

      return {
        ok: output.ok,
        count: output.count,
        message: output.ok
          ? `成功导入 ${output.count} 个科目的阈值覆盖。`
          : (output.errors ?? []).join('\n'),
        errors: output.errors
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('threshold:list', async (_event, params: { industry: string; clientOverridesPath?: string }) => {
    return engineManager.listThresholds(params);
  });

  ipcMain.handle('threshold:save', async (_event, params: { overrides: Record<string, unknown>; outputPath: string; industry: string }) => {
    return engineManager.saveThresholdOverrides(params);
  });

  ipcMain.handle('threshold:balance-breakdown', async (_event, params: { balanceFilePath: string; industry: string }) => {
    const result = await dialog.showSaveDialog({
      title: '导出恒等式科目明细',
      defaultPath: path.join(app.getPath('documents'), '恒等式科目明细.xlsx'),
      filters: [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]
    });
    if (result.canceled || !result.filePath) {
      return { ok: false, message: '已取消导出。' };
    }
    return engineManager.exportBalanceBreakdown({
      balanceFilePath: params.balanceFilePath,
      industry: params.industry,
      outputPath: result.filePath
    });
  });

  ipcMain.handle('data:query', async (_event, params: Record<string, any>) => {
    return engineManager.queryData(params);
  });

}

async function readFileInfos(filePaths: string[]): Promise<FileInfo[]> {
  const results: FileInfo[] = [];

  for (const filePath of filePaths) {
    const stat = await fs.stat(filePath);
    results.push({
      path: filePath,
      name: path.basename(filePath),
      size: stat.size,
      extension: path.extname(filePath).toLowerCase(),
      type: inferFileType(filePath)
    });
  }

  return results;
}

async function listAnalysisFiles(directoryPath: string): Promise<string[]> {
  const entries = await fs.readdir(directoryPath, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(directoryPath, entry.name))
    .filter(isAnalysisFile);
}

function isAnalysisFile(filePath: string): boolean {
  return ['.xlsx', '.xls', '.csv'].includes(path.extname(filePath).toLowerCase());
}

function isImageFile(filePath: string): boolean {
  return ['.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp'].includes(path.extname(filePath).toLowerCase());
}

function formatFileReadError(filePath: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return [
    `[文档识别失败: ${path.basename(filePath)}]`,
    message || '未知错误',
  ].join('\n');
}

function formatDocumentExtractionResult(
  filePath: string,
  result: { ok: boolean; text: string; source: string; warnings?: string[] }
): string {
  const lines = [
    `[文档识别: ${path.basename(filePath)}]`,
    `来源: ${result.source}`,
  ];
  if (result.warnings?.length) {
    lines.push('提示:', ...result.warnings.map((warning) => `- ${warning}`));
  }
  if (!result.ok) {
    lines.push('识别失败。');
  }
  if (result.text?.trim()) {
    lines.push('', result.text.trim());
  } else {
    lines.push('', '未识别到可用文本。');
  }
  return lines.join('\n');
}

function inferFileType(filePath: string): FileInfo['type'] {
  const normalized = path.basename(filePath).toLowerCase();
  if (normalized.includes('余额') || normalized.includes('balance')) {
    return 'balance';
  }
  if (normalized.includes('银行') || normalized.includes('bank') || normalized.includes('流水')) {
    return 'bank_statement';
  }
  if (normalized.includes('凭证') || normalized.includes('voucher')) {
    return 'voucher';
  }
  return 'unknown';
}

function defaultWorkspaceRoot(): string {
  return path.join(app.getPath('documents'), 'VoucherAI工作空间');
}

function safeSegment(value: string): string {
  return value.replace(/[<>:"/\\|?*]/g, '_').trim().slice(0, 60) || '未命名';
}

function timestamp(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
}

function extractMarkdownReport(report: unknown): string | null {
  if (!report || typeof report !== 'object' || !('markdown_report' in report)) {
    return null;
  }
  const markdown = (report as { markdown_report?: unknown }).markdown_report;
  return typeof markdown === 'string' && markdown.trim() ? markdown : null;
}

function artifactExtension(type: SaveArtifactParams['type']) {
  if (type === 'html') {
    return '.html';
  }
  if (type === 'markdown') {
    return '.md';
  }
  return '.txt';
}

function stripThinkingContent(value: string) {
  return value
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```thinking[\s\S]*?```/gi, '')
    .replace(/(?:^|\n)\s*(?:思考过程|推理过程|分析过程)[:：][\s\S]*?(?=\n\s*(?:最终结论|结论|正文|方案)[:：]|\n#|\n##|$)/g, '\n')
    .replace(/^\s*(?:最终结论|结论|正文|方案)[:：]\s*/m, '')
    .trim();
}
