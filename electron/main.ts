import { app, BrowserWindow, Menu, ipcMain } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerEngineIpc } from './ipc/engine-ipc.js';
import { registerFileIpc } from './ipc/file-ipc.js';
import { registerLlmIpc } from './ipc/llm-ipc.js';
import { registerManagementIpc } from './ipc/management-ipc.js';
import { registerSettingsIpc } from './ipc/settings-ipc.js';
import { EngineManager } from './services/engine-manager.js';
import { setDataQueryFn } from './services/agent-tools.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;
let engineManager: EngineManager | null = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1080,
    minHeight: 720,
    title: '凭证检查智能体',
    backgroundColor: '#f4f1ea',
    webPreferences: {
      preload: app.isPackaged
        ? path.join(__dirname, 'preload.cjs')
        : path.resolve(__dirname, '../../electron/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL ?? 'http://localhost:5173';
  const loadBuiltRenderer = process.env.VOUCHERAI_LOAD_BUILT === '1';
  if (!app.isPackaged && !loadBuiltRenderer) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../../dist-renderer/index.html'));
  }
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);

  engineManager = new EngineManager({
    projectRoot: path.resolve(__dirname, '../..'),
    userDataPath: app.getPath('userData')
  });

  // 注册财务数据查询函数（供 LLM Function Calling 使用）
  setDataQueryFn((params: Record<string, any>) => engineManager!.queryData(params));

  registerFileIpc(ipcMain, engineManager);
  registerSettingsIpc(ipcMain);
  registerLlmIpc(ipcMain);
  registerEngineIpc(ipcMain, engineManager);
  registerManagementIpc(ipcMain, engineManager);

  // 首次启动健康检查（不阻塞 UI，仅写日志）
  void engineManager.healthCheck().then((status) => {
    if (status.ok) {
      console.log(`[startup] engine OK (mode=${status.mode}, rules=${status.rule_version.slice(0, 8)})`);
    } else {
      console.error(`[startup] engine health check failed: ${status.error}`);
    }
  });

  createWindow();
});

app.on('window-all-closed', () => {
  void engineManager?.shutdown();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
