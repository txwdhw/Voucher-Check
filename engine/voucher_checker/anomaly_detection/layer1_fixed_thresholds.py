"""第一层：固定百分比阈值检测

对每个科目的月度变动计算环比/同比/绝对额，与 YAML 配置的固定阈值对比。
适用于冷启动期（0-6 个月历史数据不足时），也作为统计阈值的基准线。
"""

from __future__ import annotations

from typing import Any

from ..importer import VoucherLine, BalanceAccount
from ..models import Finding
from .models import AnomalyCapability
from .account_classification import find_account_profile


# 最小变动金额和比例，低于此不生成 finding（控制误报量）
_MIN_ABSOLUTE_CHANGE = 5000.0  # 变动额小于此金额不告警
_MIN_CHANGE_PCT = 3.0  # 变动比例小于此不告警


def check_fixed_thresholds(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None,
    history_lines: list[VoucherLine] | None,
    config: dict[str, Any],
    capability: AnomalyCapability,
    industry: str = "manufacturing",
    yoy_history_lines: list[VoucherLine] | None = None,
) -> list[Finding]:
    """运行 Layer 1 固定百分比阈值检查。

    以科目余额表为主要数据源，凭证行聚合为辅助（当无余额表时）。
    同时检查环比（MoM）和同比（YoY）。
    """
    findings: list[Finding] = []

    # 优先使用余额表数据
    if balance_accounts:
        findings.extend(
            _check_balance_fixed_thresholds(balance_accounts, history_lines, industry, yoy_history_lines)
        )
    else:
        # 无余额表时用凭证行聚合
        findings.extend(
            _check_voucher_fixed_thresholds(lines, history_lines, industry, yoy_history_lines)
        )

    return findings


def _check_balance_fixed_thresholds(
    accounts: list[BalanceAccount],
    history_lines: list[VoucherLine] | None,
    industry: str,
    yoy_history_lines: list[VoucherLine] | None = None,
) -> list[Finding]:
    """基于科目余额表的固定阈值检测（环比 + 同比）"""
    findings: list[Finding] = []

    # 构建上期余额聚合（用于环比）
    prev_balances: dict[str, float] = {}
    if history_lines:
        prev_balances = _aggregate_voucher_net(history_lines)

    # 构建去年同期余额聚合（用于同比）
    yoy_balances: dict[str, float] = {}
    if yoy_history_lines:
        yoy_balances = _aggregate_voucher_net(yoy_history_lines)

    for acc in accounts:
        account_name = acc.account_name.strip() if acc.account_name else ""
        if not account_name:
            continue

        profile = find_account_profile(account_name, industry)

        # skip 类科目不检测
        if profile.volatility == "skip":
            continue

        # 本期净发生额
        current_amount = abs(acc.period_debit - acc.period_credit)
        if current_amount == 0:
            continue

        # 环比检测（有上期数据时）
        if history_lines and account_name in prev_balances:
            prev_amount = prev_balances[account_name]
            if prev_amount > 0:
                huanbi_pct = abs(current_amount - prev_amount) / prev_amount * 100
                threshold = profile.huanbi_threshold
                if threshold and huanbi_pct > threshold:
                    abs_change = abs(current_amount - prev_amount)
                    if abs_change >= _MIN_ABSOLUTE_CHANGE and huanbi_pct >= _MIN_CHANGE_PCT:
                        findings.append(
                            _build_fixed_finding(
                                profile, account_name,
                                current_amount, prev_amount,
                                huanbi_pct, threshold,
                                "环比", "huanbi",
                            )
                        )

        # 同比检测（有去年同期数据时）
        if yoy_history_lines and account_name in yoy_balances:
            yoy_amount = yoy_balances[account_name]
            if yoy_amount > 0:
                tongbi_pct = abs(current_amount - yoy_amount) / yoy_amount * 100
                threshold = profile.tongbi_threshold
                if threshold and tongbi_pct > threshold:
                    abs_change = abs(current_amount - yoy_amount)
                    if abs_change >= _MIN_ABSOLUTE_CHANGE and tongbi_pct >= _MIN_CHANGE_PCT:
                        findings.append(
                            _build_fixed_finding(
                                profile, account_name,
                                current_amount, yoy_amount,
                                tongbi_pct, threshold,
                                "同比", "tongbi",
                            )
                        )

        # 绝对额阈值检测（无需历史数据，独立生成 INFO 级别 finding）
        abs_threshold = profile.absolute_threshold
        if abs_threshold and current_amount > abs_threshold:
            # 已通过环比/同比检测的科目跳过重复
            already_reported = any(
                f.account_name == account_name
                and any(t in (f.evidence[0] if f.evidence else "") for t in ("环比", "同比"))
                for f in findings
            )
            if not already_reported:
                volatility_label = {
                    "stable": "稳定型", "medium": "一般波动型", "high": "高波动型",
                }.get(profile.volatility, profile.volatility)
                findings.append(
                    Finding(
                        finding_id=f"F-L3-ANOM-ABSTH-{account_name[:8]}",
                        rule_id="L3-ANOM-FIXED-ABS",
                        rule_name="科目月度变动绝对额阈值检测",
                        title=f"{account_name} 单月发生额 {current_amount:,.2f}，超出绝对额阈值 {abs_threshold:,.2f}",
                        layer="L3",
                        severity="INFO",
                        status="review_required",
                        account_name=account_name,
                        amount=current_amount,
                        evidence=[
                            f"科目「{account_name}」：本期发生额 {current_amount:,.2f}。",
                            f"超出绝对额阈值 {abs_threshold:,.2f}（该科目属{volatility_label}）。",
                            "环比/同比变动率未超标，但绝对金额需关注是否存在大额异常交易。",
                        ],
                        calculation=f"|{current_amount:,.2f}| > {abs_threshold:,.2f}",
                        recommendation=f"核实 {account_name} 大额发生额的交易背景和凭证附件。如属正常经营（如大额采购、集中回款），可记录原因后忽略。",
                        requires_human_review=True,
                    )
                )

    return findings


def _check_voucher_fixed_thresholds(
    lines: list[VoucherLine],
    history_lines: list[VoucherLine] | None,
    industry: str,
    yoy_history_lines: list[VoucherLine] | None = None,
) -> list[Finding]:
    """基于凭证行聚合的固定阈值检测（余额表不可用时的降级方案，环比 + 同比）"""
    findings: list[Finding] = []

    current_agg = _aggregate_voucher_net(lines)
    prev_agg = _aggregate_voucher_net(history_lines) if history_lines else {}
    yoy_agg = _aggregate_voucher_net(yoy_history_lines) if yoy_history_lines else {}

    for account_name, current_amount in current_agg.items():
        if current_amount < _MIN_ABSOLUTE_CHANGE:
            continue

        profile = find_account_profile(account_name, industry)
        if profile.volatility == "skip":
            continue

        # 环比检测
        prev_amount = prev_agg.get(account_name, 0)
        if prev_amount > 0:
            huanbi_pct = abs(current_amount - prev_amount) / prev_amount * 100
            threshold = profile.huanbi_threshold
            if threshold and huanbi_pct > threshold and huanbi_pct >= _MIN_CHANGE_PCT:
                findings.append(
                    _build_fixed_finding(
                        profile, account_name,
                        current_amount, prev_amount,
                        huanbi_pct, threshold,
                        "环比", "huanbi",
                    )
                )

        # 同比检测
        yoy_amount = yoy_agg.get(account_name, 0)
        if yoy_amount > 0:
            tongbi_pct = abs(current_amount - yoy_amount) / yoy_amount * 100
            threshold = profile.tongbi_threshold
            if threshold and tongbi_pct > threshold and tongbi_pct >= _MIN_CHANGE_PCT:
                findings.append(
                    _build_fixed_finding(
                        profile, account_name,
                        current_amount, yoy_amount,
                        tongbi_pct, threshold,
                        "同比", "tongbi",
                    )
                )

    return findings


def _aggregate_voucher_net(lines: list[VoucherLine]) -> dict[str, float]:
    """按科目名聚合凭证净额（abs(debit - credit)）"""
    agg: dict[str, float] = {}
    for line in lines:
        name = line.account_name.strip()
        if not name:
            continue
        net = abs(line.debit_amount - line.credit_amount)
        agg[name] = agg.get(name, 0) + net
    return agg


def _build_fixed_finding(
    profile: AccountProfile,
    account_name: str,
    current_amount: float,
    prev_amount: float,
    change_pct: float,
    threshold: float,
    comparison_label: str,
    comparison_type: str,
) -> Finding:
    """构造固定阈值 finding"""
    direction = "增加" if current_amount > prev_amount else "减少"
    volatility_label = {
        "stable": "稳定型",
        "medium": "一般波动型",
        "high": "高波动型",
    }.get(profile.volatility, profile.volatility)

    return Finding(
        finding_id=f"F-L3-ANOM-FIXED-{comparison_type}-{account_name[:8]}",
        rule_id="L3-ANOM-FIXED",
        rule_name="科目月度变动固定阈值检测",
        title=f"{account_name} 月度{comparison_label}变动 {change_pct:.1f}%，超出 {volatility_label}阈值 {threshold}%",
        layer="L3",
        severity="LOW",
        status="review_required",
        account_name=account_name,
        amount=abs(current_amount - prev_amount),
        evidence=[
            f"科目「{account_name}」：本期 {current_amount:,.2f}，上期 {prev_amount:,.2f}。",
            f"{comparison_label}变动 {change_pct:.1f}%（{direction}），超出设定阈值 {threshold}%。",
            f"该科目属于{volatility_label}（波动性={profile.volatility}，季节性={profile.seasonality}）。",
        ],
        calculation=(
            f"{comparison_label}变动率 = |{current_amount:,.2f} - {prev_amount:,.2f}| "
            f"/ {prev_amount:,.2f} × 100% = {change_pct:.1f}% > {threshold}%"
        ),
        recommendation=f"核实 {account_name} 月度变动原因。如是正常业务变动（如大额采购、季节性波动），可记录原因后忽略或加入白名单。",
        requires_human_review=True,
    )
