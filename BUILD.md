# BUILD.md — 打包与签名手册

> 适用版本：v0.1.0 起
> 目标产物：桌面端安装包（Windows NSIS / macOS DMG / Linux AppImage），含内置 Python 引擎

## 1. 准备环境

| 工具 | 最低版本 | 用途 |
| --- | --- | --- |
| Node.js | 20.x | 前端构建、electron-builder |
| Python | 3.11+ | 本地自检、打包前的引擎运行验证 |
| PyInstaller | 6.x | 把 `engine/server.py` 打成单文件可执行 |
| NSIS | 3.09+ | Windows 安装器（electron-builder 自动调用） |
| 7-Zip | 23+ | 临时产物归档、可选 |

### 一次性安装

```bash
# Node 端
npm ci

# Python 端（建议在 venv 内）
python -m venv .venv
. .venv/Scripts/activate    # Windows
pip install -r engine/requirements.txt
pip install pyinstaller pytest
```

## 2. 跑通本地自检

打包前先确保**全量绿**，避免带病上线：

```bash
# 1. Python 引擎
python engine/selftest.py          # 必须输出 "engine selftest passed"
python -m pytest engine/tests -q   # 当前 40 passed

# 2. 前端 + Electron TS
npm run typecheck                  # 必须 0 error
```

## 3. 打包 Python 引擎

执行下面任一命令会调用 `engine.spec`：

```bash
npm run engine:package
# 等价于：pyinstaller engine.spec --clean --noconfirm
```

产物：

- Windows：`dist/voucher-engine/voucher-engine.exe`
- macOS / Linux：`dist/voucher-engine/voucher-engine`

spec 文件已经做了：
- 单文件 (`onefile`) 打包
- 注入 `PYTHONUTF8 / PYTHONIOENCODING` 等运行时变量
- 把 4 个 YAML 规则文件随打包带上
- 排除 tkinter / matplotlib / 测试框架，减少 30MB 体积

## 4. 打包桌面端

```bash
# Windows
npm run pack:win        # 生成 release/<ver>/凭证检查智能体-<ver>-setup.exe

# macOS（需要 macOS 主机 + Xcode CLT）
npm run pack:mac

# Linux
npm run pack:linux

# 仅生成解压目录（用于内测，零安装器）
npm run pack:dir
```

`electron-builder.json` 关键点：
- `extraResources` 把 `dist/voucher-engine/` 复制到安装包根目录的 `engine/`
- 运行时由 `electron/services/paths.ts` 中的 `getBundledEnginePath()` 解析
- 已就绪的 NSIS 钩子在 `build/installer.nsh` 里（包含桌面/开始菜单快捷方式）

## 5. 代码签名（可选但强烈建议）

### 5.1 Windows — Authenticode

环境变量：

```
WIN_CSC_LINK=path\to\codesign.pfx     # PFX 证书；可用 base64 内嵌（文件名前缀 "-----BEGIN PKCS7-----"）
WIN_CSC_KEY_PASSWORD=******
```

电子签名会自动附加到 setup.exe 与 uninstall.exe。HCA 还需要：

```
CSC_IDENTITY_AUTO_DISCOVERY=false     # 关闭自动发现
```

### 5.2 macOS — 公证

```
CSC_LINK=path/to/DeveloperIDApplication.p12
CSC_KEY_PASSWORD=******
APPLE_ID=team@company.com
APPLE_APP_SPECIFIC_PASSWORD=******
APPLE_TEAM_ID=XXXXXXXXXX
```

electron-builder 会自动 `xcrun notarytool` 提交公证。

### 5.3 不签名的快速出包

把 `electron-builder.json` 里 `win.target` 改成 `["nsis"]` 不带 `signtoolOptions` 即可。
本项目主要用于团队内用，不签名也能安装。

## 6. 版本号升级流程

1. 改 `package.json` 的 `version`
2. 改 `electron-builder.json` 里 `directories.output` 同步
3. 跑 `npm run typecheck` 确认无回归
4. 跑全套 `pack:win`，把产物丢到内网发布页

## 7. 常见问题

| 现象 | 排查 |
| --- | --- |
| 启动后提示 `engine not found` | 检查 `release/<ver>/resources/engine/voucher-engine(.exe)` 是否随包 |
| 启动后 5s 超时 | `electron/services/engine-manager.ts` 中 `ensureClient` 默认超时调到 30s |
| PyInstaller 报 `ModuleNotFoundError: yaml` | `engine.spec` 中 `hiddenimports` 已经包含，确认 spec 未被覆盖 |
| DMG 报 “App is damaged” | 没走公证流程；本指引中提供两种解决：① 公证 ② 用户在终端 `xattr -d com.apple.quarantine` |

## 8. 一键全量命令

```bash
npm run verify          # typecheck + pytest + selftest
npm run pack:win        # 再叠加 PyInstaller 与 electron-builder
```

通过即说明：前端编译、Python 引擎单测、引擎冒烟、桌面端安装包四件套同时健康。
