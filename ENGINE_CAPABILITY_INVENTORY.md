# Engine 当前能力盘点

> Date: 2026-06-15  
> Purpose: 作为后续从“桌面智能体”转向“凭证检查能力核心 / Skill”的基线清单。

## 1. 当前结论

当前 `engine/` 已经具备最小可运行骨架：

- 能通过 JSON-RPC 接收 `voucher.check` 请求。
- 能读取凭证 Excel/CSV。
- 能读取科目余额表 Excel。
- 能执行少量 L1/L3 规则。
- 能输出结构化 `CheckReport` JSON。
- 有基础自测和 pytest 用例。

但它还不是完整的凭证检查能力核心：

- L1 规则数量不足。
- L2 规则为空。
- L3 只有一条余额表反推规则。
- 还没有独立 Markdown 报告生成器。
- `Finding` 缺少 `layer`、`source_refs` 等更适合 Skill 调用的字段。
- 行业规则、税务规则、营运分析尚未真正落地。

## 2. 文件结构盘点

```text
engine/
  server.py                         JSON-RPC 服务入口
  selftest.py                       基础自测
  tests/
    test_l1_rules.py
    test_server.py
  voucher_checker/
    importer.py                     凭证/余额表导入
    models.py                       Finding、CheckReport
    report.py                       CheckReport 构建
    rules_l1.py                     L1 规则
    rules_l2.py                     L2 占位
    rules_l3.py                     L3 规则
    industry_matrix.py              行业矩阵占位
```

## 3. 数据导入能力

### 3.1 凭证导入

入口：

```text
engine/voucher_checker/importer.py
import_voucher_file()
```

支持：

- `.xlsx`
- `.xlsm`
- `.xls`
- `.csv`

当前标准字段：

| 字段 | 必填 | 当前状态 |
|---|---:|---|
| voucher_no | 是 | 已支持别名映射 |
| voucher_date | 是 | 已支持日期清洗 |
| summary | 否 | 已支持 |
| account_code | 否 | 已支持 |
| account_name | 是 | 已支持 |
| debit_amount | 是 | 已支持金额清洗 |
| credit_amount | 是 | 已支持金额清洗 |
| auxiliary | 否 | 已支持 |
| preparer | 否 | 已支持 |

缺口：

- 缺少 `source_file` 字段。
- `VoucherLine` 只有 `row_no`，但 `Finding` 没有统一 `source_refs`。
- 字段别名需要恢复/校验中文编码显示，避免维护困难。
- 尚未支持利润表、资产负债表、纳税申报表、营运数据。

### 3.2 科目余额表导入

入口：

```text
engine/voucher_checker/importer.py
import_balance_file()
```

当前能力：

- 支持多行表头识别。
- 支持科目编码、科目名称。
- 支持期初、本期发生、期末的借贷金额。
- 支持跳过合计/小计行。

缺口：

- 表头识别规则较固定。
- 未输出字段映射结果。
- 未保留来源文件路径。
- 未对余额表自身平衡关系做检查。

## 4. 当前规则清单

### 4.1 L1 数据质量规则

文件：

```text
engine/voucher_checker/rules_l1.py
```

| 规则 ID | 名称 | 当前状态 | 说明 |
|---|---|---|---|
| L1-001 | 凭证号连续性检查 | 已实现 | 按凭证号数字后缀识别跳号 |
| L1-001R | 凭证号非连续重复检查 | 已实现 | 同一凭证号在其他凭证号之后再次出现时触发 |
| L1-002 | 日期顺序检查 | 已实现 | 后续凭证日期早于前一张凭证时触发 |
| L1-002D | 同一凭证日期一致性检查 | 已实现 | 同一凭证号下存在多个日期时触发 |
| L1-003 | 借贷平衡检查 | 已实现 | 按凭证号汇总借贷金额，差额超过 0.01 触发 HIGH |
| L1-004 | 分录行数检查 | 已实现 | 单张凭证只有 1 行分录时触发 LOW |
| L1-005 | 摘要完整性检查 | 已实现 | 空摘要分录比例超过 5% 触发 MEDIUM |
| L1-006 | 分录金额方向检查 | 已实现 | 借贷金额均为 0 或同一分录借贷同时有金额时触发 |

L1 主要缺口：

- 跨期期间边界检查。
- 金额为负数检查。
- 单边凭证检查。
- 科目名称缺失/无法识别检查。
- 凭证号格式混乱或无法提取序号时的提示。

### 4.2 L2 会计处理与税务规则

文件：

```text
engine/voucher_checker/rules_l2.py
```

当前状态：

- 只有占位说明，尚未实现规则。

优先补充规则：

| 建议规则 ID | 名称 | 输入依赖 | 风险 |
|---|---|---|---|
| L2-001 | 收入确认未见成本结转 | 凭证 | 收入成本匹配异常 |
| L2-002 | 固定资产未见折旧 | 凭证 + 余额表 | 折旧计提遗漏 |
| L2-003 | 税费计提与收入不匹配 | 凭证 + 利润表/税率配置 | 增值税/附加税风险 |
| L2-004 | 长期挂账往来款 | 余额表 + 期间 | 往来清理风险 |
| L2-005 | 费用科目异常大额 | 凭证 + 科目规则 | 费用归集异常 |
| L2-006 | 摘要关键词与科目不匹配 | 凭证 | 分录分类异常 |

### 4.3 L3 跨表与经营风险规则

文件：

```text
engine/voucher_checker/rules_l3.py
```

| 规则 ID | 名称 | 当前状态 | 说明 |
|---|---|---|---|
| L3-001 | 余额发生额反推凭证缺失 | 已实现 | 余额表本期发生额存在，但凭证分录找不到匹配科目 |

L3 主要缺口：

- 毛利率异常波动。
- 税负率异常。
- 收入与应收增长不匹配。
- 存货与销售增长不匹配。
- 费用率异常波动。
- 利润与现金流背离。
- 营运周转指标异常。

## 5. 当前模型与报告结构

文件：

```text
engine/voucher_checker/models.py
engine/voucher_checker/report.py
```

当前 `Finding` 字段：

| 字段 | 当前状态 |
|---|---|
| finding_id | 已有 |
| rule_id | 已有 |
| rule_name | 已有 |
| severity | 已有 |
| status | 已有 |
| evidence | 已有 |
| calculation | 已有 |
| recommendation | 已有 |
| requires_human_review | 已有 |
| voucher_no | 可选 |
| voucher_date | 可选 |
| account_name | 可选 |
| amount | 可选 |

建议补充字段：

| 字段 | 目的 |
|---|---|
| layer | 明确 L1/L2/L3 |
| title | 更适合报告展示 |
| source_refs | 统一记录文件、sheet、行号、凭证号 |
| risk_type | 财务风险/税务风险/营运风险/数据质量 |
| confidence | deterministic/review_required |
| related_accounts | 涉及科目列表 |
| related_periods | 涉及期间 |

## 6. 当前运行链路

客户档案当前已记录规则口径：

| 字段 | 说明 |
|---|---|
| taxpayerType | 一般纳税人、小规模纳税人、非增值税纳税主体 |
| accountingStandard | 企业会计准则、小企业会计准则、事业单位会计制度 |

这两个字段已随检查参数传入 engine，并写入报告及 Markdown 概览。后续 L2 税务和会计处理规则必须基于这两个字段分流，不能只按行业判断。

```text
Electron Renderer
  -> Electron Main IPC
  -> Python server.py JSON-RPC voucher.check
  -> import_voucher_file()
  -> import_balance_file()
  -> run_l1_checks()
  -> run_l3_checks()
  -> build_check_report()
  -> CheckReport JSON
```

当前链路缺口：

- `options.layers` 尚未真正控制 L1/L2/L3 执行。
- `rules_l2.py` 没有接入。
- 报告只返回 JSON，Markdown 主要由前端/桌面侧处理，不利于 Skill 化。
- 没有 CLI 形式的 `run_check.py`，成熟 Agent 调用不够直接。

## 7. 建议下一步实施顺序

### 第一步：稳定数据模型

- 给 `Finding` 增加 `layer` 和 `source_refs`。
- 保持向前兼容，前端旧字段继续可用。
- 更新 L1/L3 规则输出。
- 补测试。

### 第二步：补齐 L1 基础规则

优先顺序：

1. 凭证号缺失/重复/跳号。
2. 日期为空、无法解析、跨期。
3. 同一凭证日期不一致。
4. 单边凭证和单行凭证。
5. 借贷金额同时为空、同时有值、零金额。

### 第三步：实现 Markdown 报告生成

- 新增 `generate_markdown_report(report: dict) -> str`。
- 报告分为总览、问题清单、证据链、复核建议。
- 所有结论必须引用 `rule_id` 和来源。

### 第四步：补第一批 L2 规则

优先做确定性较高的：

- 固定资产有余额但未见折旧。
- 收入存在但未见成本结转。
- 长期挂账往来款。

### 第五步：抽 CLI/Skill

- 新增 `engine/run_check.py` 或 `voucher-audit-skill/scripts/run_check.py`。
- 输入文件路径，输出目录。
- 固定输出 `check-result.json` 和 `voucher-audit-report.md`。

## 8. 当前风险

- 旧文档和代码中部分中文在 PowerShell 下显示乱码，实际文件多为 UTF-8。后续编辑时应使用 UTF-8 工具链核对。
- 当前 demo report 包含未实现的 L2 示例，容易误导，应在主线中弱化或删除。
- 如果继续在 UI 层补通用智能体能力，会偏离凭证检查核心。
