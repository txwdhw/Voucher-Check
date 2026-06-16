# 凭证检查能力核心与 Skill 化路线图

> Date: 2026-06-15  
> Decision: 停止继续手搓通用智能体，把项目收缩为凭证检查能力核心，并逐步抽象成可被 Codex、Claude Code、WorkBuddy 等成熟 Agent 调用的专业 Skill。

## 1. 方向判断

当前项目不再以“通用 AI Agent 桌面应用”为主要目标。通用对话、长期记忆、任务空间、文件产出、工具调度、搜索、上下文压缩、UI 状态管理等能力已经由成熟 Agent 产品承担，继续自研会消耗大量时间，且很难做到稳定。

项目的核心价值应转向财务审计垂直能力：

- 凭证、科目余额表、利润表、营运数据的结构化解析。
- L1/L2/L3 分层检查。
- 可复核、可追溯的规则结果。
- Markdown、JSON、Excel 等稳定报告输出。
- 财务、税务、营运风险解释与复核建议。

一句话定位：

> 规则引擎负责事实和结论，LLM/Agent 负责解释、编排和报告表达。

## 2. 当前项目保留边界

保留：

- 本地文件选择、工作空间、客户/期间管理。
- Excel/CSV 文件解析入口。
- Python 检查引擎。
- 结构化检查结果 JSON。
- Markdown 检查报告生成。
- 必要的报告预览与打开本地文件能力。
- 基础模型配置，用于报告解释和风险分析。

停止继续投入：

- 对标 WorkBuddy/Codex/Claude Code 的通用 Agent UI。
- 复杂通用对话能力。
- 任意任务的文件产出系统。
- 通用搜索、网页阅读、天气、计算器等非财税主线工具。
- 复杂任务空间、跨会话通用记忆、通用自动化编排。

可以保留但降级：

- 通用对话只作为辅助入口，支持简单问答和当前检查结果解释。
- 右侧产出区只展示凭证检查、财务分析、税务分析、营运分析相关产物。

## 3. 目标架构

```text
用户/Agent
  |
  | 选择文件、提出检查目标
  v
Voucher Audit Skill / Core
  |
  |-- importers/      解析凭证、余额表、利润表、营运数据
  |-- normalize/      字段映射、金额清洗、日期标准化、科目标准化
  |-- rules/          L1/L2/L3 规则定义
  |-- engine/         执行规则并生成 Finding
  |-- reports/        JSON、Markdown、Excel 输出
  |-- prompts/        风险解释、复核建议、报告润色提示
  |
  v
可复核产物
  |
  |-- check-result.json
  |-- voucher-audit-report.md
  |-- tax-risk-report.md
  |-- operation-analysis.md
  |-- finding-list.xlsx
```

成熟 Agent 只需要知道：

1. 什么时候调用这个能力。
2. 输入文件需要放在哪里。
3. 调用哪个脚本。
4. 产物在哪里读取。
5. 如何基于结果解释风险。

## 4. 输入输出契约

### 4.1 输入文件

最低输入：

- 凭证序时账或凭证分录表。

推荐输入：

- 凭证序时账。
- 科目余额表。
- 利润表。
- 资产负债表。
- 纳税申报表或税额明细。
- 销售、采购、库存、应收、应付等营运数据。

### 4.2 标准化数据对象

凭证分录标准字段：

| 字段 | 说明 |
|---|---|
| voucher_no | 凭证号 |
| voucher_date | 凭证日期 |
| summary | 摘要 |
| account_code | 科目编码 |
| account_name | 科目名称 |
| debit_amount | 借方金额 |
| credit_amount | 贷方金额 |
| auxiliary | 辅助核算 |
| preparer | 制单人 |
| source_file | 来源文件 |
| source_row | 来源行号 |

检查发现标准字段：

| 字段 | 说明 |
|---|---|
| finding_id | 发现 ID |
| rule_id | 规则 ID |
| layer | L1/L2/L3 |
| severity | HIGH/MEDIUM/LOW/INFO |
| title | 问题标题 |
| evidence | 证据链 |
| calculation | 计算过程 |
| recommendation | 复核建议 |
| source_refs | 来源文件、行号、凭证号 |

### 4.3 输出文件

每次检查输出一个独立目录：

```text
输出/
  20260615-153000/
    check-result.json
    voucher-audit-report.md
    tax-risk-report.md
    operation-analysis.md
    finding-list.xlsx
```

## 5. L1/L2/L3 检查边界

### L1：数据质量与形式检查

目标：发现基础数据质量问题，结果应高度确定。

典型规则：

- 凭证号缺失、重复、跳号。
- 日期为空、格式异常、跨期异常。
- 单张凭证借贷不平。
- 摘要为空或过短。
- 金额为负、异常大额、零金额分录。
- 科目名称缺失或无法映射。
- 同一凭证只有单边分录。

输出特征：

- 几乎不依赖 AI。
- 每条结果都必须能定位到行号、凭证号和字段。

### L2：会计处理与税务规则检查

目标：发现会计分录、科目组合、税务处理上的高概率异常。

典型规则：

- 收入确认未同步结转成本。
- 应交税费与收入、税率关系异常。
- 管理费用、销售费用、研发费用科目组合异常。
- 长期挂账往来款。
- 固定资产入账未见折旧或折旧异常。
- 银行存款、现金出现异常负数或大额调整。
- 暂估、预付、预收、其他应收应付长期未清。

输出特征：

- 规则给出触发依据。
- LLM 只能解释风险含义，不能替代规则判断。

### L3：跨表、跨期与经营风险分析

目标：结合利润表、余额表、营运数据识别业务风险和趋势异常。

典型规则：

- 毛利率环比/同比异常波动。
- 税负率异常偏低或偏高。
- 收入增长与应收账款增长不匹配。
- 存货增长与销售增长不匹配。
- 费用率异常波动。
- 现金流与利润背离。
- 采购、销售、库存周转异常。

输出特征：

- 需要跨文件、跨期间数据。
- 结论应区分“确定异常”和“需人工复核的风险信号”。

## 6. Skill 化目录建议

后续从当前项目抽出独立能力包：

```text
voucher-audit-skill/
  SKILL.md
  README.md
  rules/
    l1-data-quality.json
    l2-accounting-tax.json
    l3-business-risk.json
  scripts/
    run_check.py
    generate_report.py
    normalize_excel.py
  templates/
    voucher-audit-report.md
    tax-risk-report.md
    operation-analysis.md
  examples/
    input/
    output/
```

`SKILL.md` 应包含：

- 何时使用该 Skill。
- 用户需要提供哪些文件。
- 如何执行检查脚本。
- 输出文件在哪里。
- Agent 如何解释检查结果。
- 哪些结论必须引用规则结果，不能凭空判断。

## 7. 近期执行计划

### 阶段 1：收缩项目边界

- 冻结通用 Agent 功能开发。
- 删除或隐藏非财税主线工具入口。
- 将右侧产出区限定为财税检查相关产物。
- 明确 UI 文案：这是凭证检查工具，不是通用 Agent 替代品。

### 阶段 2：整理检查核心

- 梳理现有 Python engine 目录。
- 确定标准输入 schema。
- 确定 Finding schema。
- 将 L1/L2/L3 规则从代码里抽成可配置规则文件或清晰模块。
- 为每层规则补样例数据和测试。

### 阶段 3：报告生成稳定化

- 先由规则结果生成固定 Markdown 报告。
- 再让 LLM 基于 JSON 结果生成风险解释段落。
- 报告中区分：
  - 规则事实。
  - 风险解释。
  - 人工复核建议。

### 阶段 4：抽 Skill

- 建立 `voucher-audit-skill/` 目录。
- 把检查脚本、规则、模板复制/迁移进去。
- 写 `SKILL.md`。
- 用 2-3 组样例文件验证成熟 Agent 能否按说明完成检查。

## 8. 下一步具体任务

下一步不继续修通用对话，而是执行：

1. 盘点 `engine/` 当前已有能力。
2. 输出当前规则清单。
3. 对照本路线图标记规则属于 L1、L2 还是 L3。
4. 建立标准 `Finding` 类型。
5. 让现有检查输出稳定落到 `check-result.json` 和 `voucher-audit-report.md`。

完成这一步后，项目才真正回到主线。
