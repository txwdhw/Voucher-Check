# LLM 智能体上下文分析报告

> 问题：用户在对话框中询问上传资料的具体数据（如"当期资产总计是多少"），AI 无法回答，声称没有资产负债表数据。

---

## 一、根因分析

### 1.1 LLM 实际收到的上下文

当用户在对话框中提问时，系统构建以下内容发给 LLM：

| 上下文项 | 是否传递 | 说明 |
|----------|----------|------|
| 客户名称 | ✅ | `context.clientName` |
| 行业/纳税人类型/会计准则 | ✅ | `context.industry` 等 |
| **检查报告 (CheckReport)** | ⚠️ 仅 findings 摘要 | 最多 10 条最相关 finding 的文本摘要 |
| **资产负债表原始数据** | ❌ 不传递 | 资产负债表由 Python 引擎本地处理，不传给 LLM |
| **科目余额表原始数据** | ❌ 不传递 | 同上 |
| **利润表原始数据** | ❌ 不传递 | 同上 |
| **文件列表 (FileInfo)** | ❌ 不传递 | `CheckReport.input_files` 有文件信息但 `buildAuditContext()` 未读取 |
| **报告汇总信息** | ⚠️ 仅 score/severity 计数 | `issues_by_severity` 被传递，但不含资产/负债/权益汇总 |

### 1.2 数据断层图

```
用户上传文件
├── 资产负债表.xls  ──→ Python引擎本地处理 ──→ findings ──→ LLM(仅文本摘要)
├── 科目余额表.xls  ──→ Python引擎本地处理 ──→ findings ──→ LLM(仅文本摘要)
├── 利润表.xls      ──→ Python引擎本地处理 ──→ findings ──→ LLM(仅文本摘要)
└── 凭证.xls        ──→ Python引擎本地处理 ──→ findings ──→ LLM(仅文本摘要)

用户问："资产总计是多少？"
└── LLM 只能看到 findings 文本 → 如果没有 R001 触发 → 完全不知道资产总计
    即使 R001 触发了 → 也只有一条"资产 XXX 不等于负债 XXX"的文本
    根本没有结构化的资产负债表汇总数据
```

### 1.3 为什么 AI 说要你提供数据

LLM 收到的系统提示词中包含：
```
## 回答原则
1. 基于证据——只基于检查报告中实际发现的finding回答问题
```

它被训练成**只依据 findings 回答**。当 findings 中没有资产负债表汇总数据时，它只能说"我没有资产负债表数据，请提供"。

---

## 二、缺失的数据传递环节

### 2.1 `buildAuditContext()` 缺失的内容

文件：`electron/ipc/llm-ipc.ts`，`buildAuditContext()` 函数

当前提取并传递给 LLM：
- ✅ 评分 (score)
- ✅ 严重性计数 (issues_by_severity)
- ✅ 最多 10 条相关 finding 的完整文本
- ✅ 最多 5 条未匹配 finding 的单行摘要

**缺失：**
- ❌ 文件清单（上传了哪些文件、各文件的列信息）
- ❌ 资产负债表汇总（资产总计 / 负债总计 / 所有者权益总计）
- ❌ 科目余额表关键科目摘要（货币资金、应收账款、存货等大额科目）
- ❌ 利润表关键指标（营业收入、营业成本、净利润）
- ❌ R001 恒等式校验的完整结果（即使平衡也应该告知 LLM）

### 2.2 `CheckReport` 类型缺失的字段

文件：`src/types/api.ts`

```typescript
export interface CheckReport {
  report_id: string;
  created_at: string;
  industry: string;
  taxpayer_type?: string;
  accounting_standard?: string;
  input_files: FileInfo[];        // ← 有但 buildAuditContext 不读
  score: number;
  issues_by_severity: Record<Severity, number>;
  findings: Finding[];
  import_errors: ImportError[];
  ai_summary?: string;
  markdown_report?: string;
  // ❌ 缺少: balance_summary（资产负债表汇总）
  // ❌ 缺少: income_summary（利润表汇总）
  // ❌ 缺少: key_accounts（关键科目余额摘要）
}
```

### 2.3 `buildSystemPrompt()` 缺失的提示

文件：`electron/ipc/llm-ipc.ts`，`buildSystemPrompt()` 函数

当前提示词强调"基于证据回答"，但没有告知 LLM：
- ❌ 它收到的是**检查引擎产出**，不是原始上传文件
- ❌ 文件清单在 `input_files` 中，但未格式化到提示词里
- ❌ 没有说明什么数据对他可见、什么不可见

---

## 三、修复方案

### 方案 A：引擎产出增加「报表摘要」（推荐，核心修复）

**Python 引擎侧：** `checker.py` 在生成 `CheckReport` 时，新增一个 `report_summary` 字段，包含：

```python
report_summary = {
    "balance_sheet": {          # 从科目余额表按编码分类汇总
        "assets_total": 8567844.68,
        "liabilities_total": 5200000.00,
        "equity_total": 3367844.68,
        "current_assets": [...],
        "non_current_assets": [...],
        "current_liabilities": [...],
        "non_current_liabilities": [...],
    },
    "income_statement": {       # 如有利润表
        "revenue": ...,
        "cost": ...,
        "net_profit": ...,
    },
    "account_count": {          # 按编码前缀统计
        "asset_accounts": 38,
        "liability_accounts": 16,
        "equity_accounts": 5,
    },
    "files_uploaded": [         # 上传的文件清单
        {"name": "测试-凭证-1月.xls", "type": "voucher", "rows": 1234},
        {"name": "测试-余额表-1月.xls", "type": "balance", "rows": 200},
    ]
}
```

**TypeScript 侧：** 扩展 `CheckReport` 类型，增加 `report_summary` 字段。

**llm-ipc.ts 侧：** `buildAuditContext()` 读取 `report_summary`，格式化为 Markdown 表格传给 LLM：

```markdown
## 报表摘要

### 资产负债表（从科目余额表按编码分类汇总）
| 项目 | 金额 |
|------|------|
| 资产总计 | 8,567,844.68 |
| 负债合计 | 5,200,000.00 |
| 所有者权益合计 | 3,367,844.68 |

### 上传文件清单
| 文件名 | 类型 | 行数 |
|--------|------|------|
| 测试-凭证-1月.xls | 凭证 | 1234 |
| 测试-余额表-1月.xls | 科目余额表 | 200 |
| 测试-资产负债表-1月.xls | 资产负债表 | 47 |
| 测试-利润表-1月.xls | 利润表 | 30 |
```

这样当用户问"资产总计是多少"时，LLM 可以直接从上下文中找到答案。

**改动量：** Python 1个文件（`checker.py` 增加汇总逻辑）+ TypeScript 3个文件（`api.ts` 类型扩展 + `llm-ipc.ts` `buildAuditContext` + `buildSystemPrompt`）

### 方案 B：文件清单透传（快速止血）

在 `buildSystemPrompt()` 中，从 `report.input_files` 读取文件信息并告知 LLM：

```markdown
## 已上传资料清单
用户已上传以下文件，检查引擎已从中提取数据并生成 findings：
| 文件名 | 类型 |
|--------|------|
| 测试-凭证-1月.xls | 凭证 |
| 测试-余额表-1月.xls | 科目余额表 |
| 测试-资产负债表-1月.xls | 资产负债表 |
| 测试-利润表-1月.xls | 利润表 |

注意：你是 AI 辅助分析层，只能看到引擎产出的 findings。
如需原始数据的具体数值，请引导用户查看报告面板或导出相关 Excel。
```

同时修改系统提示词的"回答原则"，增加：

```markdown
7. 文件感知——用户上传的文件已由检查引擎处理，你只能看到引擎产出的 findings。
   如果 findings 中没有相关信息，请告知用户数据未在 findings 中，而非说"没有文件"。
```

**改动量：** TypeScript 1个文件（`llm-ipc.ts` `buildSystemPrompt` + `buildAuditContext`）

### 方案 C：两者都做（推荐组合）

A + B 组合：B 快速止血（让 LLM 知道文件存在），A 根治问题（让 LLM 能回答具体数据问题）。

---

## 四、建议实施顺序

| 优先级 | 方案 | 效果 |
|--------|------|------|
| **P0** | B（文件清单透传 + 提示词优化） | 用户问"有资产负债表吗"→ AI 回答"有，已上传资产负债表（47行），但具体数值请查看报告面板或导出Excel"。不会再出现"请提供第47行数据"这种扯淡回答。 |
| **P1** | A（报表摘要） | 用户问"资产总计是多少"→ AI 直接从上下文中读取 `assets_total: 8,567,844.68` 并回答。 |

---

## 五、涉及文件

| 文件 | 改动 |
|------|------|
| `electron/ipc/llm-ipc.ts` | `buildAuditContext()` 增加报表摘要格式化 + `buildSystemPrompt()` 增加文件清单和感知说明 |
| `src/types/api.ts` | `CheckReport` 增加 `report_summary` 字段 |
| `engine/voucher_checker/checker.py` | `run_combined_checks()` 在生成 report 前计算报表摘要 |
| `engine/voucher_checker/models.py` | 可能新增 `ReportSummary` 数据类 |
