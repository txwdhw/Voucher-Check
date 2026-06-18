# CLAUDE.md — 凭证检查智能体 (Voucher Check AI Agent)

> 团队自用桌面端 · Electron + React + Python 引擎
> 目标：财务/税务/审计团队的月度凭证复核工具

---

## 项目概述

凭证检查智能体是一个桌面应用，帮助财务团队对客户月度凭证和科目余额表进行自动检查。
核心能力：L1 数据质量检查（借贷平衡、凭证号连续性等）→ L2 行业/税务规则检查 → L3 余额反推推理 → 生成可追溯的结构化报告。

**设计原则**：规则引擎负责结论，LLM 负责解释；原始财务数据默认本地处理；每条 finding 必须可追溯到具体凭证行。

---

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面壳 | Electron 28+ |
| 前端 | React 18 + TypeScript + Vite + Zustand |
| 引擎 | Python 3.11+ (pandas, openpyxl, PyYAML) |
| 通信 | Electron IPC (renderer↔main) + JSON-RPC 2.0 (main↔python stdin/stdout) |
| 打包 | electron-builder (桌面端) + PyInstaller (引擎单文件) |
| 测试 | pytest (Python 引擎), TypeScript typecheck (前端) |

---

## 项目结构

```
凭证检查智能体/
├── electron/                    # Electron 主进程
│   ├── main.ts                  # 入口：窗口创建、IPC 注册、引擎启动
│   ├── preload.ts               # TypeScript 版预加载（开发用）
│   ├── preload.cjs              # CommonJS 版预加载（打包用，与 preload.ts 同步）
│   ├── paths.ts                 # 路径工具（引擎路径解析等）
│   ├── ipc/
│   │   ├── engine-ipc.ts        # 引擎检查、取消、规则列表的 IPC 通道
│   │   ├── file-ipc.ts          # 文件选择、上传、工作空间、报告保存的 IPC 通道
│   │   ├── llm-ipc.ts           # LLM 模型调用的 IPC 通道
│   │   ├── management-ipc.ts    # 豁免中心、规则管理、批量任务的 IPC 通道
│   │   └── settings-ipc.ts      # 模型配置、MCP 配置的 IPC 通道
│   └── services/
│       ├── engine-manager.ts    # Python 子进程生命周期管理 + JSON-RPC 客户端
│       ├── json-rpc-client.ts   # 基于 stdin/stdout 行的 JSON-RPC 2.0 客户端
│       ├── mcp-client.ts        # MCP 工具调用客户端
│       └── agent-tools.ts       # Agent 工具定义
├── src/                         # 渲染进程（React 前端）
│   ├── main.tsx                 # 入口：挂载 React、mock API、beforeunload 持久化
│   ├── App.tsx                  # 根组件 → ChatWorkspace
│   ├── styles.css               # 全局样式（~3500 行）
│   ├── model-options.ts         # 内置模型列表 + 任务路由策略
│   ├── mock-api.ts              # 浏览器开发模式的模拟 API（检测 Electron 时跳过）
│   ├── global.d.ts              # window.voucherAI 类型声明
│   ├── components/
│   │   ├── ChatWorkspace.tsx    # 主布局：侧边栏 + 消息区 + 报告面板 + 设置
│   │   ├── WorkspaceSidebar.tsx # 侧边栏：客户列表、通用对话、创建/编辑客户
│   │   ├── MessageList.tsx      # 聊天消息渲染
│   │   ├── InputBar.tsx         # 输入区：文本框、模型选择、文件选择、发送
│   │   ├── ReportPanel.tsx      # 右侧产出面板：凭证检查结果 + 产出文档
│   │   ├── SettingsPanel.tsx    # 设置弹窗：模型/MCP/豁免/规则/批量
│   │   ├── FieldMappingPanel.tsx # 字段映射配置面板
│   │   ├── ClientRuleConfigPanel.tsx # 客户级规则覆盖配置
│   │   ├── ExemptionCenter.tsx  # 豁免管理中心
│   │   ├── RuleManager.tsx      # 全局规则管理器
│   │   └── BatchRunner.tsx      # 批量跑账套界面
│   ├── stores/
│   │   ├── chat-store.ts        # Zustand 主状态：客户、对话、消息、报告、进度
│   │   └── artifact-store.ts    # Zustand 产出物状态：Markdown/HTML/Text 文档
│   └── types/
│       └── api.ts               # 全部 TypeScript 类型定义
└── engine/                      # Python 凭证检查引擎
    ├── server.py                # JSON-RPC 服务端 + 请求路由
    ├── selftest.py              # 引擎自检：ping、L1 规则、跨平台、JSON 序列化、CSV 编码
    ├── engine.spec              # PyInstaller 打包配置
    ├── requirements.txt         # Python 依赖
    ├── voucher_checker/
    │   ├── __init__.py          # 包标记
    │   ├── checker.py           # 检查编排器：组合路由 → L1/L2/L3/SV → 豁免 → 评分 → 报告
    │   ├── models.py            # 数据模型：Finding, CheckReport
    │   ├── importer.py          # Excel/CSV 导入 + 字段映射
    │   ├── rules_l1.py          # L1 规则实现：借贷平衡、凭证号、日期、摘要等
    │   ├── rules_l2.py          # L2 规则适配层
    │   ├── rules_l3.py          # L3 余额反推 + 历史连续性
    │   ├── strict_vouchers.py   # 行业刚性凭证检查
    │   ├── scorer.py            # 完备性评分（0-100）
    │   ├── report.py            # 报告生成 + Markdown 渲染
    │   ├── report_enhancer.py   # 报告增强：分组、评分、AI 摘要
    │   ├── ai_explainer.py      # AI 解释层（模板化，禁止 LLM 自由发挥）
    │   ├── exemption.py         # 豁免存储与匹配
    │   ├── rule_registry.py     # 规则注册表（YAML + SQLite 变更日志）
    │   ├── rule_adapters.py     # 规则函数适配器注册表
    │   ├── batch.py             # 批量跑账套调度器
    │   ├── json_utils.py        # JSON 序列化工具（Decimal/date/datetime/Path）
    │   ├── utils.py             # 通用工具
    │   └── config/              # YAML 配置驱动
    │       ├── loader.py        # 配置加载器
    │       ├── industries.py    # 行业定义
    │       ├── taxpayer_types.py # 纳税人类型定义
    │       ├── accounting_standards.py # 会计准则定义
    │       ├── account_aliases.py # 科目别名库
    │       ├── thresholds.py    # 阈值管理
    │       ├── combinations.py  # 行业×纳税人组合配置
    │       ├── strict_vouchers.py # 刚性凭证配置
    │       ├── data/            # 运行时数据
    │       └── rules/           # YAML 规则定义
    │           ├── l1_rules.yaml      # L1 数据面规则（7 条）
    │           ├── l2_industry_rules.yaml # L2 行业规则
    │           ├── l2_tax_rules.yaml     # L2 税务规则
    │           └── l3_rules.yaml        # L3 推理规则
    └── tests/
        ├── conftest.py          # pytest fixtures
        ├── test_l1_rules.py     # L1 规则测试
        ├── test_l2_rules.py     # L2 规则测试
        ├── test_server.py       # JSON-RPC 服务测试
        ├── test_report_markdown.py # 报告生成测试
        ├── test_batch.py        # 批量测试
        ├── test_rule_registry.py # 规则注册表测试
        └── test_v3_modules.py   # V3 模块测试
```

---

## 开发命令

```bash
# 前端开发（浏览器模式，使用 mock API）
npm run dev                # 启动 Vite 开发服务器

# 类型检查
npm run typecheck          # tsc --noEmit

# Python 引擎自检
python engine/selftest.py  # 必须输出 "engine selftest passed"
python -m pytest engine/tests -q  # 运行全部引擎测试

# 打包 Python 引擎
npm run engine:package     # 调用 PyInstaller，产物在 dist/voucher-engine/

# 打包桌面端
npm run pack:win           # Windows NSIS 安装包
npm run pack:mac           # macOS DMG
npm run pack:linux         # Linux AppImage
npm run pack:dir           # 仅解压目录（内测用）

# 一键全量验证
npm run verify             # typecheck + pytest + selftest
```

---

## 核心工作流

### 用户操作流程

```
1. 选择/创建客户 → 设定行业、纳税人类型、会计准则、实体类型
2. 右键客户卡片 → "选择月份" → 选择包含凭证/余额表的文件夹
3. 发送"凭证分析" → 引擎执行 L1+L2+L3 检查 → 报告面板展示结果
4. 逐条复核 finding：确认/忽略/试运行豁免
5. 发送"生成检查报告" → 保存 Markdown 报告到工作空间
```

### 引擎执行流程 (server.py `voucher.check.combined`)

```
导入(20%) → 配置加载(40%) → L1+L2 规则路由(60%) → 报告生成+评分+解释(100%)
```

### IPC 通信路径

```
Renderer (React) → window.voucherAI.* → ipcRenderer.invoke('channel', params)
  → Main (Electron) → ipcMain.handle('channel', handler)
    → EngineManager → JSON-RPC over stdin/stdout → Python server.py
```

---

## 关键业务概念

### 客户配置维度（影响规则子集选择）

- **实体类型 (entityType)**: 法人有限公司 / 小型微利企业 / 高新技术企业 / 个体工商户 / 个人独资企业 / 合伙企业
- **行业 (industry)**: 制造业 / 零售业 / 服务业 / 建筑业 / 科技公司
- **纳税人类型 (taxpayerType)**: 一般纳税人 / 小规模纳税人 / 非增值税纳税主体
- **会计准则 (accountingStandard)**: 企业会计准则 / 小企业会计准则 / 事业单位会计制度

### 三层规则体系

| 层级 | 范围 | 依赖 |
|---|---|---|
| L1 | 数据质量（借贷平衡、凭证号连续性、日期顺序、摘要、金额） | 仅凭证文件 |
| L2 | 行业规则 + 税务规则（刚性凭证、科目口径、税率匹配） | 凭证 + 行业/纳税人配置 |
| L3 | 推理规则（余额反推、历史连续性、金额突变） | 凭证 + 余额表 + 历史数据 |

### Finding 生命周期

```
open → confirmed（确认需处理）
     → ignored（人工忽略）
     → waived（试运行豁免 → 3 期后转正或撤销）
```

### 完备性评分 (0-100)

- 导入完备性（最高 30 分）：必填字段、日期/金额可解析
- 规则覆盖度（最高 30 分）：启用规则数 / 总规则数
- 历史数据完备性（最高 20 分）：有无历史对比
- 风险惩罚（最多 -30 分）：按 HIGH×8 + MEDIUM×3 + LOW×1

---

## 代码约定

- **TypeScript**: 严格模式，所有 API 接口在 `src/types/api.ts` 定义
- **React**: 函数组件 + Hooks，状态管理用 Zustand + persist 中间件
- **Python**: 所有 public 函数带 type hints，用 `from __future__ import annotations`
- **提交**: 中文 commit message，格式 `feat/fix/refactor/style: 描述`
- **localStorage**: key 为 `voucher-ai-workspaces`，version 4 迁移逻辑在 chat-store.ts
- **引擎输出**: 所有 JSON-RPC 响应通过 `json_utils.safe_dumps` 序列化（处理 Decimal/date/datetime/Path）

---

## 重要约束

1. **AI 边界**: AI 只做"重组模板 + 摘抄证据"，不允许生造科目、税率、金额
2. **误报率**: 目标 < 20%，每条规则上线前需 3 套历史账套回放
3. **数据本地化**: 原始凭证数据不离开本机，LLM 只收脱敏报告摘要
4. **证据链**: 每条 finding 必须可追溯到具体凭证/余额表行
