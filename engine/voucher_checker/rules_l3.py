"""L3 推理规则

包括：
- L3-001 余额反推缺失凭证
- L3-002 历史连续性中断
- L3-003 金额突变
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any

from .importer import BalanceAccount, VoucherLine
from .models import Finding
from .utils import build_finding, contains_any, source_refs


def check_balance_activity_without_voucher(
    lines: list[VoucherLine],
    accounts: list[BalanceAccount],
) -> list[Finding]:
    """L3-001: 余额表发生额未找到对应凭证"""
    voucher_codes = {line.account_code for line in lines if line.account_code}
    voucher_names = {line.account_name for line in lines if line.account_name}
    findings: list[Finding] = []

    for index, account in enumerate(accounts, start=1):
        period_total = round(account.period_debit + account.period_credit, 2)
        if period_total <= 0:
            continue

        if has_matching_voucher_account(account, voucher_codes, voucher_names):
            continue

        findings.append(
            build_finding(
                finding_id=f"F-L3-001-{index:03d}",
                rule_id="L3-001",
                rule_name="余额发生额反推凭证缺失",
                title="余额表发生额未找到对应凭证",
                layer="L3",
                severity="HIGH",
                voucher_no=None,
                account_name=f"{account.account_code} {account.account_name}".strip(),
                amount=period_total,
                evidence=[
                    f"余额表科目 {account.account_code} {account.account_name} 本期借方 {account.period_debit:,.2f}，本期贷方 {account.period_credit:,.2f}。",
                    "凭证分录中未找到可匹配的科目编码或科目名称。",
                ],
                calculation="余额表存在本期发生额，但凭证分录中没有对应科目记录。",
                recommendation="复核凭证文件是否缺少该科目分录，或检查科目编码/名称是否与余额表口径不一致。",
                requires_human_review=True,
                source_refs_list=[
                    {
                        "row_no": account.row_no,
                        "account_code": account.account_code,
                        "account_name": account.account_name,
                    }
                ],
            )
        )

    return findings


def has_matching_voucher_account(
    account: BalanceAccount,
    voucher_codes: set[str],
    voucher_names: set[str],
) -> bool:
    account_code = account.account_code.strip()
    account_name = account.account_name.strip()

    if account_code:
        for voucher_code in voucher_codes:
            if voucher_code.startswith(account_code) or account_code.startswith(voucher_code):
                return True

    if account_name:
        for voucher_name in voucher_names:
            if voucher_name.startswith(account_name) or account_name.startswith(voucher_name):
                return True

    return False


def check_historical_continuity(
    lines: list[VoucherLine],
    history_lines: list[VoucherLine] | None = None,
    config: dict[str, Any] | None = None,
) -> list[Finding]:
    """L3-002: 历史连续性中断

    对比本期与上期的关键科目发生额。
    - 本期有的科目/凭证类型上期没有 = HIGH
    - 本期金额与上期偏差 > 50% = MEDIUM
    """
    config = config or {}
    threshold = config.get("amount_deviation_threshold", 0.50)
    findings: list[Finding] = []

    if not history_lines:
        return findings

    current_account_totals = aggregate_by_account(lines)
    history_account_totals = aggregate_by_account(history_lines)

    for index, (account, current_total) in enumerate(current_account_totals.items(), start=1):
        history_total = history_account_totals.get(account, 0.0)
        if history_total == 0 and current_total == 0:
            continue

        # 金额太小跳过
        if _skip_by_amount(current_total):
            continue

        # 本期有而上期没有 —— 仅排除资产负债表科目
        if history_total == 0 and current_total > 0 and not _skip_new_account_check(account):
            findings.append(
                build_finding(
                    finding_id=f"F-L3-002-NEW-{index:03d}",
                    rule_id="L3-002",
                    rule_name="历史连续性中断",
                    title=f"科目 {account} 本期首次出现",
                    layer="L3",
                    severity="MEDIUM",  # 降级：新科目不一定是问题
                    account_name=account,
                    amount=current_total,
                    evidence=[
                        f"科目 {account} 本期发生净额 {current_total:,.2f}，上期未出现该科目。",
                    ],
                    calculation="历史连续性检查：本期存在但上期不存在的科目。",
                    recommendation="复核该科目本期首次出现的合理性。如为新业务，应在客户基础信息中记录变更时间。",
                    requires_human_review=True,
                    source_refs_list=source_refs([ln for ln in lines if ln.account_name == account][:10]),
                )
            )
            continue

        # 金额突变 —— 按科目类别使用不同阈值
        if history_total > 0:
            cat_threshold = _get_deviation_threshold(account)
            if cat_threshold is not None:
                deviation = abs(current_total - history_total) / history_total
                abs_diff = abs(current_total - history_total)
                if deviation > cat_threshold and abs_diff > _MIN_ABS_DEVIATION and not _skip_by_amount(current_total):
                    findings.append(
                        build_finding(
                            finding_id=f"F-L3-002-DEV-{index:03d}",
                            rule_id="L3-002",
                            rule_name="历史连续性中断",
                            title=f"科目 {account} 金额较上期偏离 {deviation:.0%}",
                            layer="L3",
                            severity="LOW",
                            account_name=account,
                            amount=current_total,
                            evidence=[
                                f"科目 {account} 本期发生净额 {current_total:,.2f}，上期 {history_total:,.2f}（差额 {abs_diff:,.2f}）。",
                            ],
                            calculation=f"偏差率 {deviation:.1%}，绝对值差额 {abs_diff:,.2f} 超过 {_MIN_ABS_DEVIATION:,.0f}。",
                            recommendation="复核本期业务是否发生重大变化。考虑季节性因素、合同变更或大额一次性业务。",
                            requires_human_review=True,
                            source_refs_list=source_refs([ln for ln in lines if ln.account_name == account][:10]),
                        )
                    )

    return findings


def check_amount_spike(
    lines: list[VoucherLine],
    history_lines: list[VoucherLine] | None = None,
    config: dict[str, Any] | None = None,
    industry: str = "",
) -> list[Finding]:
    """L3-003: 金额突变

    对比本期与历史均值的偏差，超过阈值的科目单独告警。
    """
    config = config or {}
    base_threshold = config.get("spike_threshold", 0.50)
    industry_overrides = config.get("industry_overrides", {})
    threshold = industry_overrides.get(industry, base_threshold)
    seasonal_keywords = config.get("seasonal_exempt_keywords", [])

    findings: list[Finding] = []
    if not history_lines:
        return findings

    # 至少需要 2 期历史均值
    history_periods = config.get("history_periods", [history_lines])
    if not history_periods:
        return findings

    history_avg = aggregate_by_account_multi_period(history_periods)
    current_totals = aggregate_by_account(lines)

    for index, (account, current_total) in enumerate(current_totals.items(), start=1):
        avg = history_avg.get(account, 0.0)
        if avg == 0:
            continue

        # 金额太小或该科目不检查偏差
        if _skip_by_amount(current_total):
            continue

        cat_threshold = _get_deviation_threshold(account)
        if cat_threshold is None:
            continue

        deviation = abs(current_total - avg) / avg
        abs_diff = abs(current_total - avg)
        if deviation <= cat_threshold or abs_diff < _MIN_ABS_DEVIATION:
            continue

        # 季节性豁免
        account_lines = [ln for ln in lines if ln.account_name == account]
        if any(contains_any(ln.summary, seasonal_keywords) for ln in account_lines):
            continue

        findings.append(
            build_finding(
                finding_id=f"F-L3-003-{index:03d}",
                rule_id="L3-003",
                rule_name="金额突变",
                title=f"科目 {account} 本期较历史均值偏离 {deviation:.0%}",
                layer="L3",
                severity="LOW",  # 降级：单月波动不一定是问题
                account_name=account,
                amount=current_total,
                evidence=[
                    f"科目 {account} 本期发生额 {current_total:,.2f}，历史均值 {avg:,.2f}。",
                    f"偏差 = {deviation:.2%}，超过阈值 {threshold:.0%}。",
                ],
                calculation=f"|本期 - 历史均值| / 历史均值 = {deviation:.2%}",
                recommendation="复核本期业务变动原因。需结合业务背景判断是否合理。",
                requires_human_review=True,
                source_refs_list=source_refs(account_lines[:10]),
            )
        )

    return findings


def aggregate_by_account(lines: list[VoucherLine]) -> dict[str, float]:
    """按科目名聚合本期发生额（借贷净额绝对值）。

    使用净额 |借方 - 贷方| 而非总额 |借方| + |贷方|，
    避免中转科目（如银行存款）因正常流水波动被误报。
    """
    totals: dict[str, float] = defaultdict(float)
    for line in lines:
        totals[line.account_name] += line.debit_amount - line.credit_amount
    # 取绝对值作为"活跃程度"
    return {k: abs(v) for k, v in totals.items()}


# 小额豁免阈值 —— 金额低于此值不触发 L3 报警
_MIN_AMOUNT_THRESHOLD = 2000.0
# 绝对值差需超过此值才报警（避免小额高百分比误报）
_MIN_ABS_DEVIATION = 5000.0

# === 科目波动类别 ===
# 高波动：天然大幅波动，不参与偏差检查
_HIGH_VOLATILITY = (
    "库存现金", "银行存款", "其他货币资金", "应收票据", "应付票据",
    "主营业务收入", "主营业务成本", "其他业务收入", "其他业务成本",
)
# 中波动：随业务周期波动，阈值 100%（翻倍才报警）
_MEDIUM_VOLATILITY = (
    "应收账款", "应付账款", "预付账款", "预收账款", "其他应收款",
    "其他应付款", "原材料", "库存商品", "材料采购", "在途物资",
    "销售费用", "管理费用", "财务费用", "应付职工薪酬", "短期借款",
)
# 低波动：不应频繁变动，阈值 50%
_LOW_VOLATILITY = (
    "固定资产", "累计折旧", "无形资产", "累计摊销", "在建工程",
    "长期待摊费用", "实收资本", "资本公积", "盈余公积", "长期借款",
    "长期应付款",
)
# 不检查：偶发性/按季度/按项目，按月看不合理
_SKIP_DEVIATION = (
    "应交税费", "所得税费用", "税金及附加", "生产成本", "制造费用",
    "研发费用", "委托加工物资", "投资收益", "公允价值变动损益",
    "资产减值损失", "营业外收入", "营业外支出", "本年利润",
    "利润分配", "应收股利", "应收利息",
)
# 新增科目检查：资产负债表科目始终存在，跳过
_SKIP_NEW_ACCOUNT = _HIGH_VOLATILITY + _MEDIUM_VOLATILITY + _LOW_VOLATILITY


def _skip_by_amount(amount: float) -> bool:
    """金额太小，不参与 L3 检查"""
    return amount < _MIN_AMOUNT_THRESHOLD


def _skip_new_account_check(account_name: str) -> bool:
    """资产负债表科目跳过'新增科目'检查（它们始终存在）"""
    return account_name.startswith(_SKIP_NEW_ACCOUNT)


def _get_deviation_threshold(account_name: str) -> float | None:
    """根据科目类别返回偏差阈值。返回 None 表示不参与偏差检查。"""
    if account_name.startswith(_SKIP_DEVIATION):
        return None
    if account_name.startswith(_HIGH_VOLATILITY):
        return None  # 高波动不检查
    if account_name.startswith(_MEDIUM_VOLATILITY):
        return 1.00  # 100%
    if account_name.startswith(_LOW_VOLATILITY):
        return 0.50  # 50%
    return 0.50  # 未知科目默认低波动阈值


def aggregate_by_account_multi_period(periods: list[list[VoucherLine]]) -> dict[str, float]:
    """多期历史均值"""
    all_totals: list[dict[str, float]] = [aggregate_by_account(p) for p in periods]
    if not all_totals:
        return {}

    avg: dict[str, float] = {}
    all_accounts = set()
    for t in all_totals:
        all_accounts.update(t.keys())

    for account in all_accounts:
        values = [t.get(account, 0.0) for t in all_totals]
        avg[account] = sum(values) / len(values)
    return avg


def run_l3_checks(
    lines: list[VoucherLine],
    accounts: list[BalanceAccount] | None = None,
    history_lines: list[VoucherLine] | None = None,
    history_periods: list[list[VoucherLine]] | None = None,
    config: dict[str, Any] | None = None,
    industry: str = "",
) -> list[Finding]:
    """运行所有 L3 推理规则"""
    config = config or {}
    findings: list[Finding] = []

    if accounts:
        findings.extend(check_balance_activity_without_voucher(lines, accounts))

    if history_lines:
        findings.extend(check_historical_continuity(lines, history_lines, config))

    if history_periods and len(history_periods) > 0:
        findings.extend(
            check_amount_spike(
                lines,
                history_lines=history_periods[0] if history_periods else None,
                config=config,
                industry=industry,
            )
        )
    elif history_lines:
        # 单期历史视为均值
        findings.extend(
            check_amount_spike(
                lines,
                history_lines=history_lines,
                config=config,
                industry=industry,
            )
        )

    return findings
