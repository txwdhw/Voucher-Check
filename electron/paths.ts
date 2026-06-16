/**
 * 路径工具：统一处理 Windows / macOS / Linux 路径相关操作
 *
 * 设计原则：
 * 1. 内部统一用 Node.js 的 path.posix/posix/forward slash，不混用
 * 2. 用户输入的 Windows 反斜杠先 normalize，再做 join
 * 3. 所有跨进程/跨 IPC 的路径都先 toString() 走绝对路径，避免子进程 cwd 差异
 * 4. 暴露给 Python 引擎的路径一定是 absolute，且经过 path.normalize
 */

import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

/** Windows 路径分隔符正则（含混合正反斜杠） */
const WIN_PATH_RE = /[\\/]+/g;

/**
 * 把任意形式的输入路径（用户拖拽 / 前端 file.path / Windows 反斜杠）
 * 统一规整为当前平台的 native 绝对路径。
 */
export function normalizePath(input: string | undefined | null): string {
  if (!input) return '';
  let s = String(input).trim();
  if (!s) return '';

  // 处理 file:// 协议
  if (s.startsWith('file://')) {
    try {
      // URL 解码 + 处理 Windows 盘符
      const url = new URL(s);
      s = decodeURIComponent(url.pathname);
      if (process.platform === 'win32' && s.startsWith('/') && /^\/[A-Za-z]:/.test(s)) {
        s = s.slice(1);
      }
    } catch {
      // 解析失败时保留原值继续尝试
    }
  }

  // 把所有反斜杠转成正斜杠后再处理
  s = s.replace(/\\/g, '/');

  // 展开 ~ 为用户目录
  if (s.startsWith('~')) {
    s = path.join(os.homedir(), s.slice(1));
  }

  // 处理相对路径
  if (!path.isAbsolute(s)) {
    s = path.resolve(s);
  }

  return path.normalize(s);
}

/**
 * 取路径所在目录（统一返回绝对路径）。
 */
export function dirnameOf(input: string): string {
  const normalized = normalizePath(input);
  if (!normalized) return '';
  return path.dirname(normalized);
}

/**
 * 取文件名（不含目录）。
 */
export function basenameOf(input: string, ext?: string): string {
  const normalized = normalizePath(input);
  if (!normalized) return '';
  return path.basename(normalized, ext);
}

/**
 * 取扩展名（带点号，小写）。
 */
export function extnameOf(input: string): string {
  return path.extname(normalizePath(input)).toLowerCase();
}

/**
 * 跨平台 join。
 */
export function joinPath(...parts: Array<string | undefined | null>): string {
  return path.join(...parts.filter((p): p is string => Boolean(p)));
}

/**
 * 判断路径是否存在（异步）。
 */
export function pathExists(input: string): Promise<boolean> {
  return new Promise((resolve) => {
    fs.access(normalizePath(input), fs.constants.F_OK, (err) => resolve(!err));
  });
}

/**
 * 跨平台获取用户数据目录（用于存 SQLite、配置、缓存）。
 * 开发态用项目根下的 .data 目录；打包后用 app.getPath('userData')。
 */
export function getUserDataDir(): string {
  // 在开发态中，process.env 可能没有 userData，由调用方在 Electron 主进程里覆盖
  const env = process.env.VOUCHER_USER_DATA_DIR;
  if (env) return env;
  if (process.env.APPDATA && process.platform === 'win32') {
    return path.join(process.env.APPDATA, 'voucher-checker');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'voucher-checker');
  }
  return path.join(os.homedir(), '.config', 'voucher-checker');
}

/**
 * 用于传给 Python 子进程的路径：必须是 absolute 且用 native 分隔符。
 */
export function toEnginePath(input: string): string {
  return normalizePath(input);
}

/**
 * 用户展示用的路径：开发态显示完整路径；打包后可考虑脱敏。
 * 目前直接返回绝对路径，未来如需脱敏（隐藏用户名）只改这一个函数。
 */
export function toDisplayPath(input: string): string {
  return normalizePath(input);
}

/**
 * 在 Windows 上做特殊处理：把路径里的 / 转成 \
 * 其它平台保持不变。
 */
export function toNativeSeparator(input: string): string {
  const normalized = normalizePath(input);
  if (process.platform === 'win32') {
    return normalized.replace(/\//g, '\\');
  }
  return normalized;
}

/**
 * 解析 PyInstaller 打包后的 Python 引擎可执行文件路径。
 * 打包态：resources/engine/voucher-engine(.exe)，由 electron-builder 复制到 extraResources。
 * 开发态：返回空字符串，调用方回退到系统 python。
 */
export function getBundledEnginePath(): string {
  // 1) 显式环境变量（允许打包后自定义）
  const explicit = process.env.VOUCHER_ENGINE_PATH;
  if (explicit) return normalizePath(explicit);

  // 2) electron-builder extraResources：process.resourcesPath
  //    在开发态中 process.resourcesPath 不存在
  const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const exeName = process.platform === 'win32' ? 'voucher-engine.exe' : 'voucher-engine';
    const bundled = path.join(resourcesPath, 'engine', exeName);
    return normalizePath(bundled);
  }

  // 3) 开发态无打包
  return '';
}
