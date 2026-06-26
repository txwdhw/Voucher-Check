const { contextBridge, ipcRenderer } = require('electron');

const voucherAI = {
  uploadFiles(paths) {
    return ipcRenderer.invoke('files:upload', paths);
  },
  loadSampleFiles() {
    return ipcRenderer.invoke('files:load-sample');
  },
  selectWorkspaceRoot(options) {
    return ipcRenderer.invoke('files:select-workspace-root', options);
  },
  selectAnalysisSource(options) {
    return ipcRenderer.invoke('files:select-analysis-source', options);
  },
  selectDocuments(options) {
    return ipcRenderer.invoke('files:select-documents', options);
  },
  readFileContent(paths) {
    return ipcRenderer.invoke('files:read-content', paths);
  },
  ensureWorkspaceFolder(params) {
    return ipcRenderer.invoke('files:ensure-workspace-folder', params);
  },
  archiveWorkspaceFiles(params) {
    return ipcRenderer.invoke('files:archive-workspace-files', params);
  },
  saveWorkspaceReport(params) {
    return ipcRenderer.invoke('files:save-workspace-report', params);
  },
  openPath(path) {
    return ipcRenderer.invoke('files:open-path', path);
  },
  saveArtifact(params) {
    return ipcRenderer.invoke('files:save-artifact', params);
  },
  exportThresholdTemplate(params) {
    return ipcRenderer.invoke('files:export-threshold-template', params);
  },
  importThresholdOverrides(params) {
    return ipcRenderer.invoke('files:import-threshold-overrides', params);
  },
  listThresholds(params) {
    return ipcRenderer.invoke('threshold:list', params);
  },
  saveThresholdOverrides(params) {
    return ipcRenderer.invoke('threshold:save', params);
  },
  exportBalanceBreakdown(params) {
    return ipcRenderer.invoke('threshold:balance-breakdown', params);
  },
  runCheck(params) {
    return ipcRenderer.invoke('engine:run-check', params);
  },
  previewImport(params) {
    return ipcRenderer.invoke('engine:preview-import', params);
  },
  cancelCheck(taskId) {
    return ipcRenderer.invoke('engine:cancel', taskId);
  },
  getSettings() {
    return ipcRenderer.invoke('settings:get');
  },
  saveModelConfig(config) {
    return ipcRenderer.invoke('settings:model-save', config);
  },
  saveMcpServerConfig(config) {
    return ipcRenderer.invoke('settings:mcp-save', config);
  },
  askModel(params) {
    return ipcRenderer.invoke('llm:ask', params);
  },
  askModelStream(params, onChunk, onDone, onError) {
    const streamId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let disposed = false;
    let completed = false;

    const chunkHandler = (_event, data) => {
      if (!disposed && data.streamId === streamId) onChunk(data.content);
    };
    const doneHandler = (_event, data) => {
      if (data.streamId !== streamId) return;
      cleanup();
      if (!disposed) {
        completed = true;
        onDone({ answer: '', modelId: params.modelId, model: '' });
      }
    };
    const errorHandler = (_event, data) => {
      if (data.streamId !== streamId) return;
      cleanup();
      if (!disposed) onError(data.error);
    };
    ipcRenderer.on('llm:stream-chunk', chunkHandler);
    ipcRenderer.on('llm:stream-end', doneHandler);
    ipcRenderer.on('llm:stream-error', errorHandler);
    ipcRenderer.invoke('llm:ask-stream', { ...params, streamId }).then((result) => {
      if (!disposed && !completed && result.answer) {
        cleanup();
        completed = true;
        onDone(result);
      }
    }).catch((err) => {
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
  cancelModelStream() {
    return ipcRenderer.invoke('llm:cancel-stream');
  },
  writeTempImage(dataUrl) {
    return ipcRenderer.invoke('files:write-temp-image', dataUrl);
  },
  getLicenseStatus() {
    return ipcRenderer.invoke('license:status');
  },
  activateLicense(key) {
    return ipcRenderer.invoke('license:activate', key);
  },
  onEngineProgress(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('engine:progress', listener);
    return () => ipcRenderer.removeListener('engine:progress', listener);
  },
  // ===== 豁免中心 =====
  exemptionList(params) {
    return ipcRenderer.invoke('exemption:list', params || {});
  },
  exemptionAdd(params) {
    return ipcRenderer.invoke('exemption:add', params);
  },
  exemptionPromote(params) {
    return ipcRenderer.invoke('exemption:promote', params);
  },
  exemptionRevoke(params) {
    return ipcRenderer.invoke('exemption:revoke', params);
  },
  // ===== 规则管理 =====
  ruleList() {
    return ipcRenderer.invoke('rule:list');
  },
  ruleReload(params) {
    return ipcRenderer.invoke('rule:reload', params);
  },
  ruleUpdate(params) {
    return ipcRenderer.invoke('rule:update', params);
  },
  ruleChangeLog(params) {
    return ipcRenderer.invoke('rule:change-log', params || { limit: 100 });
  },
  // ===== 批量跑账套 =====
  batchSubmit(params) {
    return ipcRenderer.invoke('batch:submit', params);
  },
  batchStatus(taskId) {
    return ipcRenderer.invoke('batch:status', taskId);
  },
  batchList() {
    return ipcRenderer.invoke('batch:list');
  },
  onBatchProgress(callback) {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('batch:progress', listener);
    return () => ipcRenderer.removeListener('batch:progress', listener);
  },
  getEngineHealth() {
    return ipcRenderer.invoke('engine:health');
  }
};

contextBridge.exposeInMainWorld('voucherAI', voucherAI);
