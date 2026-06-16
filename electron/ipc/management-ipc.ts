import type { IpcMain } from 'electron';
import type { EngineManager } from '../services/engine-manager.js';
import type {
  BatchSubmitParams,
  BatchTaskSummary,
  ExemptionAddParams,
  ExemptionListResult,
  RuleChangeLogEntry,
  RuleListResult,
  RuleUpdateParams
} from '../../src/types/api.js';

export function registerManagementIpc(ipcMain: IpcMain, engineManager: EngineManager) {
  // ===== 豁免中心 =====
  ipcMain.handle(
    'exemption:list',
    async (_event, params?: { status?: string }): Promise<ExemptionListResult> => {
      return (await engineManager.exemptionList(params ?? {})) as ExemptionListResult;
    }
  );

  ipcMain.handle(
    'exemption:add',
    async (_event, params: ExemptionAddParams): Promise<{ id: number; ok: boolean }> => {
      return (await engineManager.exemptionAdd(params)) as { id: number; ok: boolean };
    }
  );

  ipcMain.handle(
    'exemption:promote',
    async (_event, params: { id: number }): Promise<{ id: number; promoted: boolean }> => {
      return (await engineManager.exemptionPromote(params)) as { id: number; promoted: boolean };
    }
  );

  ipcMain.handle(
    'exemption:revoke',
    async (_event, params: { id: number }): Promise<{ id: number; revoked: boolean }> => {
      return (await engineManager.exemptionRevoke(params)) as { id: number; revoked: boolean };
    }
  );

  // ===== 规则管理 =====
  ipcMain.handle('rule:list', async (): Promise<RuleListResult> => {
    return (await engineManager.ruleList()) as RuleListResult;
  });

  ipcMain.handle(
    'rule:reload',
    async (
      _event,
      params: { operator: string; reason: string }
    ): Promise<{ version: string; last_loaded_at: string }> => {
      return (await engineManager.ruleReload(params)) as { version: string; last_loaded_at: string };
    }
  );

  ipcMain.handle(
    'rule:update',
    async (_event, params: RuleUpdateParams): Promise<{ ok: boolean }> => {
      return (await engineManager.ruleUpdate(params)) as { ok: boolean };
    }
  );

  ipcMain.handle(
    'rule:change-log',
    async (_event, params?: { limit?: number }): Promise<{ entries: RuleChangeLogEntry[] }> => {
      return (await engineManager.ruleChangeLog(params ?? { limit: 100 })) as {
        entries: RuleChangeLogEntry[];
      };
    }
  );

  // ===== 批量跑账套 =====
  ipcMain.handle(
    'batch:submit',
    async (event, params: BatchSubmitParams): Promise<{ task_id: string; task: BatchTaskSummary }> => {
      const result = (await engineManager.batchSubmit(params, (progress) => {
        event.sender.send('batch:progress', progress);
      })) as { task_id: string; task: BatchTaskSummary };
      return result;
    }
  );

  ipcMain.handle(
    'batch:status',
    async (_event, taskId: string): Promise<{ task: BatchTaskSummary | null }> => {
      return (await engineManager.batchStatus(taskId)) as { task: BatchTaskSummary | null };
    }
  );

  ipcMain.handle('batch:list', async (): Promise<{ tasks: Array<{ task_id: string; status: string }> }> => {
    return (await engineManager.batchList()) as { tasks: Array<{ task_id: string; status: string }> };
  });

  ipcMain.handle('engine:health', async () => {
    return engineManager.healthCheck();
  });
}
