# VoucherAI 桌面智能体架构设计 v3.0

> Project Name: `VoucherAI`  
> Version: v3.0 MVP  
> Date: 2026-06-12  
> Target Platform: Windows Desktop first  
> Architecture Principle: 规则引擎负责结论，LLM 负责解释；原始财务数据默认本地处理。

---

## 1. 架构目标

v3.0 的架构目标是交付一个可运行、可测试、可迭代的桌面应用骨架，并优先保证凭证检查结果可信。

核心目标：

1. Electron + React 提供桌面对话式工作台。
2. Python 子进程承载凭证检查引擎，保留独立测试能力。
3. Electron 主进程负责本地文件、License、配置、LLM 中转和 Python 生命周期管理。
4. 渲染进程不直接访问文件系统、API Key 或外部 LLM。
5. 所有检查结果必须可追溯到规则 ID、输入数据和计算过程。

---

## 2. 总体架构

```mermaid
graph TB
    subgraph Renderer["Electron Renderer - React"]
        UI[桌面工作台]
        Chat[聊天与文件上传]
        Report[报告预览]
        Settings[设置]
        Store[Zustand 状态]
    end

    subgraph Main["Electron Main - Node.js"]
        IPC[IPC Handlers]
        FileSvc[文件服务]
        EngineMgr[Python 引擎管理]
        License[License 校验]
        ModelSvc[LLM 适配器]
        Config[配置与 SQLite]
        Secret[SafeStorage]
    end

    subgraph Python["Python Engine"]
        Rpc[JSON-RPC Server]
        Importer[Excel 导入与字段映射]
        Rules[三层规则引擎]
        ReportGen[报告生成]
    end

    UI --> Chat
    UI --> Report
    UI --> Settings
    Chat --> Store
    Report --> Store
    Settings --> Store
    Store --> IPC
    IPC --> FileSvc
    IPC --> EngineMgr
    IPC --> License
    IPC --> ModelSvc
    IPC --> Config
    Config --> Secret
    EngineMgr --> Rpc
    Rpc --> Importer
    Importer --> Rules
    Rules --> ReportGen
```

---

## 3. 进程职责

### 3.1 Renderer

职责：

- 展示会话列表、聊天消息、文件卡片、检查进度、报告摘要。
- 触发文件上传、检查任务、取消任务、模型配置。
- 渲染 Markdown/HTML 报告。
- 不持有 API Key 明文，不直接调用 LLM。

技术：

- React 18
- TypeScript
- Vite
- Zustand
- react-markdown
- CSS Modules 或单一 CSS 入口

### 3.2 Main

职责：

- 注册安全 IPC。
- 读取用户选择的本地文件元数据。
- 启动、监控、重启 Python 子进程。
- 执行 License 校验。
- 使用 safeStorage 保存 API Key。
- 使用 SQLite 保存会话、配置和检查历史摘要。
- 作为 LLM API 的唯一出口。

技术：

- Electron
- TypeScript
- child_process
- better-sqlite3
- Electron safeStorage

### 3.3 Python Engine

职责：

- Excel 解析和字段映射。
- L1/L2/L3 凭证检查。
- 行业刚性凭证矩阵判断。
- 报告 JSON 生成。
- 保持可独立命令行测试。

技术：

- Python 3.10+
- pandas
- openpyxl
- pydantic
- pytest

---

## 4. 项目目录

```text
voucher-checker-desktop/
  package.json
  tsconfig.json
  vite.config.ts
  electron/
    main.ts
    preload.ts
    ipc/
      engine-ipc.ts
      file-ipc.ts
      settings-ipc.ts
    services/
      engine-manager.ts
      json-rpc-client.ts
      license-service.ts
      model-service.ts
      config-store.ts
  src/
    App.tsx
    main.tsx
    styles.css
    components/
      ChatWorkspace.tsx
      SessionSidebar.tsx
      MessageList.tsx
      InputBar.tsx
      ReportPanel.tsx
      SettingsPanel.tsx
    stores/
      chat-store.ts
    types/
      api.ts
  engine/
    server.py
    voucher_checker/
      importer.py
      models.py
      rules_l1.py
      rules_l2.py
      rules_l3.py
      report.py
      industry_matrix.py
    tests/
      test_l1_rules.py
      fixtures/
  docs/
    sample-data-spec.md
```

---

## 5. IPC API

Renderer 只能通过 `window.voucherAI` 调用主进程。

```ts
interface VoucherAIAPI {
  uploadFiles(paths: string[]): Promise<FileInfo[]>;
  runCheck(params: RunCheckParams): Promise<CheckReport>;
  cancelCheck(taskId: string): Promise<{ ok: true }>;
  getSettings(): Promise<AppSettings>;
  saveModelConfig(config: ModelConfig): Promise<{ ok: true }>;
  testModelConnection(configId: string): Promise<ModelTestResult>;
  getLicenseStatus(): Promise<LicenseStatus>;
  activateLicense(key: string): Promise<LicenseStatus>;
  onEngineProgress(callback: (event: EngineProgress) => void): () => void;
}
```

IPC 通道：

| 通道 | 方向 | 说明 |
|---|---|---|
| `files:upload` | Renderer -> Main | 文件元数据读取 |
| `files:select-workspace-root` | Renderer -> Main | 选择工作空间根目录 |
| `files:ensure-workspace-folder` | Renderer -> Main | 创建公司/月份/输入/输出目录 |
| `files:archive-workspace-files` | Renderer -> Main | 复制输入文件到当前期间 `输入` 目录 |
| `files:save-workspace-report` | Renderer -> Main | 保存结构化报告到当前期间 `输出` 目录 |
| `engine:run-check` | Renderer -> Main | 发起检查 |
| `engine:cancel` | Renderer -> Main | 取消任务 |
| `engine:progress` | Main -> Renderer | 推送进度 |
| `settings:get` | Renderer -> Main | 读取设置 |
| `settings:model-save` | Renderer -> Main | 保存模型配置 |
| `license:status` | Renderer -> Main | 查询 License |
| `license:activate` | Renderer -> Main | 激活 License |

---

## 6. Python JSON-RPC

Electron Main 与 Python Engine 使用 stdin/stdout JSON-RPC 2.0。

### 6.1 `engine.ping`

```json
{
  "jsonrpc": "2.0",
  "id": "1",
  "method": "engine.ping",
  "params": {}
}
```

### 6.2 `voucher.check`

```json
{
  "jsonrpc": "2.0",
  "id": "2",
  "method": "voucher.check",
  "params": {
    "files": [
      {"path": "D:/data/voucher.xlsx", "type": "voucher"},
      {"path": "D:/data/balance.xlsx", "type": "balance"}
    ],
    "industry": "manufacturing",
    "options": {
      "enable_llm_summary": false,
      "rules": ["L1", "L2", "L3"]
    }
  }
}
```

返回：

```json
{
  "jsonrpc": "2.0",
  "id": "2",
  "result": {
    "report_id": "20260612-001",
    "score": 82,
    "issues_by_severity": {"HIGH": 1, "MEDIUM": 3, "LOW": 2, "INFO": 0},
    "findings": []
  }
}
```

### 6.3 进度事件

```json
{
  "jsonrpc": "2.0",
  "method": "progress",
  "params": {
    "task_id": "task-001",
    "stage": "L1",
    "message": "借贷平衡检查完成",
    "percent": 35
  }
}
```

---

## 7. 核心数据模型

### 7.1 Finding

```ts
interface Finding {
  finding_id: string;
  rule_id: string;
  rule_name: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  status: 'open' | 'confirmed' | 'ignored' | 'waived' | 'review_required';
  voucher_no?: string;
  voucher_date?: string;
  account_name?: string;
  amount?: number;
  evidence: string[];
  calculation: string;
  recommendation: string;
  requires_human_review: boolean;
}
```

### 7.2 CheckReport

```ts
interface CheckReport {
  report_id: string;
  created_at: string;
  industry: string;
  input_files: FileInfo[];
  score: number;
  issues_by_severity: Record<string, number>;
  findings: Finding[];
  import_errors: ImportError[];
  ai_summary?: string;
}
```

---

## 8. 规则引擎边界

规则引擎负责：

- 解析标准化数据。
- 执行可复算检查。
- 生成 Finding。
- 给出默认风险等级。

LLM 负责：

- 总结报告。
- 解释规则结果。
- 生成修改建议文本。
- 回答用户关于当前报告的问题。

LLM 不负责：

- 新增高风险 Finding。
- 修改规则等级。
- 修改原始凭证数据。

---

## 9. 隐私安全设计

| 风险 | 设计 |
|---|---|
| API Key 泄露 | safeStorage 加密，渲染进程不可读明文 |
| 财务数据外发 | 默认只发送脱敏报告摘要给 LLM |
| 日志泄露 | 日志不得包含 API Key、License Key、凭证明细 |
| 临时文件残留 | 检查结束后清理临时副本 |
| License 绕过 | v3.0 基础本地签名校验，复杂防破解后置 |

---

## 10. 错误处理

| 场景 | 处理 |
|---|---|
| Python 未启动 | 主进程自动重启一次，失败后返回可读错误 |
| Excel 字段缺失 | 返回字段缺失清单，不执行规则 |
| 检查任务超时 | 支持取消并保留错误状态 |
| LLM 失败 | 不影响规则报告，显示 AI 摘要生成失败 |
| License 无效 | 禁止运行检查，允许进入激活界面 |

---

## 11. 测试策略

Python：

- 每条规则至少一个正例和反例。
- 使用 fixtures 生成 golden report。
- `pytest` 作为规则回归测试入口。

Electron：

- IPC handler 单元测试。
- Engine manager JSON-RPC 通信测试。
- React 组件基础渲染测试。

端到端：

- 上传样例凭证。
- 选择制造业。
- 执行检查。
- 验证报告包含指定 Finding。

---

## 12. 首批开发任务

### Phase 1: 可运行骨架

1. 创建 Electron + Vite + React + TypeScript 项目结构。
2. 创建 Python JSON-RPC server，支持 `engine.ping` 和模拟 `voucher.check`。
3. 主进程启动 Python 子进程并完成 ping。
4. 渲染进程提供财务检查工作台 UI。

### Phase 2: 最小规则闭环

1. Python 读取凭证 Excel。
2. 实现 L1-003 借贷平衡检查。
3. 实现 L1-005 摘要完整性检查。
4. 返回结构化 CheckReport。
5. 前端渲染报告摘要和问题列表。

### Phase 3: 生产化基础

1. 增加字段映射错误提示。
2. 增加 License 基础校验。
3. 增加模型配置保存。
4. 增加样例数据和 pytest。
