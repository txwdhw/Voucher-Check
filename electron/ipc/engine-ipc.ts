import type { IpcMain } from 'electron';
import type { EngineManager } from '../services/engine-manager.js';
import type { CheckReport, RunCheckParams } from '../../src/types/api.js';

export function registerEngineIpc(ipcMain: IpcMain, engineManager: EngineManager) {
  ipcMain.handle('engine:run-check', async (event, params: RunCheckParams): Promise<CheckReport> => {
    const report = await engineManager.runCombinedCheck(params, (progress) => {
      event.sender.send('engine:progress', progress);
    });
    return report;
  });

  ipcMain.handle('engine:preview-import', async (_event, params: Pick<RunCheckParams, 'files' | 'dataSnapshotPath'>) => {
    return engineManager.previewImport(params);
  });

  ipcMain.handle('engine:cancel', async (_event, _taskId: string): Promise<{ ok: true }> => {
    await engineManager.cancelCurrentTask();
    return { ok: true };
  });

  ipcMain.handle('engine:rule-list', async (_event, params: Record<string, unknown>): Promise<unknown> => {
    return engineManager.ruleList();
  });

  ipcMain.handle('engine:generate-report-markdown', async (_event, params: Record<string, unknown>): Promise<{ markdown_report: string }> => {
    return engineManager.generateReportMarkdown(params);
  });
}
