"""第二层：统计自适应阈值检测

基于历史数据计算滚动 μ±zσ 动态区间。
数据 ≥6 个月启用，≥12 个月启用季节修正，≥18 个月启用趋势修正。
"""

from __future__ import annotations

import math
from collections import defaultdict
from functools import lru_cache
from typing import Any

import yaml
from pathlib import Path

from ..importer import VoucherLine, BalanceAccount
from ..models import Finding
from .models import AnomalyCapability
from .account_classification import find_account_profile
from .seasonal import (
    compute_seasonal_index,
    apply_seasonal_correction,
    compute_trend_adjusted_stats,
)


_CONFIG_DIR = Path(__file__).parent.parent / "config" / "anomaly_detection"

# 最小变动过滤
_MIN_ABSOLUTE_CHANGE = 5000.0
_MIN_CHANGE_PCT = 3.0


def check_statistical_thresholds(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None,
    history_periods: list[list[VoucherLine]],
    config: dict[str, Any],
    capability: AnomalyCapability,
    industry: str = "manufacturing",
) -> list[Finding]:
    """运行 Layer 2 统计自适应阈值检查。

    对每个科目取历史变动率序列 → μ±zσ 动态区间 → z-score 检验。
    """
    if not history_periods or len(history_periods) < 2:
        return []

    findings: list[Finding] = []
    stats_config = _load_stats_config()

    # 构建各期科目聚合
    period_aggregates = _build_period_aggregates(history_periods, balance_accounts)

    # 当前期聚合
    current_agg: dict[str, float] = {}
    if balance_accounts:
        for acc in balance_accounts:
            name = acc.account_name.strip() if acc.account_name else ""
            if name:
                current_agg[name] = abs(acc.period_debit - acc.period_credit)
    else:
        current_agg = _aggregate_voucher_net(lines)

    z_config = stats_config.get("z_values", {}).get("default", {})
    z_w = z_config.get("warning", 1.5)
    z_a = z_config.get("alert", 2.0)
    z_c = z_config.get("critical", 2.5)

    # 按波动性细分 z 值
    z_by_volatility = stats_config.get("z_values", {}).get("by_volatility", {})

    for account_name, current_amount in current_agg.items():
        if current_amount < _MIN_ABSOLUTE_CHANGE:
            continue

        profile = find_account_profile(account_name, industry)
        if profile.volatility == "skip":
            continue

        # 提取该科目的历史净额序列
        history_values = _extract_history_values(period_aggregates, account_name)
        if len(history_values) < 3:
            continue  # 样本太少，无法计算统计量

        # 计算变动率序列
        changes = _compute_change_rates(history_values + [current_amount])

        # 计算滚动统计量
        n = len(changes)
        if n < 2:
            continue

        mu = sum(changes) / n
        variance = sum((c - mu) ** 2 for c in changes) / n
        sigma = math.sqrt(variance) if variance > 0 else 0.0

        if sigma == 0:
            continue  # 历史无波动，不检测

        # 趋势修正（≥18个月）
        if capability.can_run_trend_correction:
            trend_config = stats_config.get("trend_correction", {})
            if trend_config.get("enabled", True):
                mu, sigma = compute_trend_adjusted_stats(
                    history_values,
                    method=trend_config.get("method", "rolling_baseline"),
                )

        # 当前变动率
        current_change = changes[-1] if changes else 0

        # 季节修正（≥12个月）
        if capability.can_run_seasonal_correction and current_amount > 0:
            seasonal_config = stats_config.get("seasonal_correction", {})
            if seasonal_config.get("enabled", True):
                from datetime import datetime
                current_month = datetime.now().month
                s_idx = compute_seasonal_index(period_aggregates, current_month, account_name)
                current_change = apply_seasonal_correction(
                    current_change, s_idx,
                    method=seasonal_config.get("method", "multiplicative"),
                    min_strength=seasonal_config.get("min_seasonal_strength", 1.2),
                )

        # z-score 检验
        z_score = abs(current_change - mu) / sigma if sigma > 0 else 0

        # 按波动性选择 z 阈值
        vol_config = z_by_volatility.get(profile.volatility, {})
        effective_zw = vol_config.get("warning", z_w)
        effective_za = vol_config.get("alert", z_a)
        effective_zc = vol_config.get("critical", z_c)

        if z_score < effective_zw:
            continue

        severity = "LOW"
        if z_score >= effective_zc:
            severity = "HIGH"
        elif z_score >= effective_za:
            severity = "MEDIUM"

        findings.append(
            _build_statistical_finding(
                profile, account_name, current_amount,
                current_change, mu, sigma, z_score,
                effective_zw, severity, n,
            )
        )

    return findings


def _build_period_aggregates(
    history_periods: list[list[VoucherLine]],
    balance_accounts: list[BalanceAccount] | None,
) -> list[dict[str, float]]:
    """构建各期科目净额聚合"""
    result: list[dict[str, float]] = []
    for period_lines in history_periods:
        agg = _aggregate_voucher_net(period_lines)
        result.append(agg)
    if balance_accounts:
        # 最后一期加入余额表数据
        current: dict[str, float] = {}
        for acc in balance_accounts:
            name = acc.account_name.strip() if acc.account_name else ""
            if name:
                current[name] = abs(acc.period_debit - acc.period_credit)
        result.append(current)
    return result


def _extract_history_values(
    period_aggregates: list[dict[str, float]],
    account_name: str,
) -> list[float]:
    """从多期聚合中提取指定科目的历史净额序列"""
    values: list[float] = []
    for agg in period_aggregates:
        val = agg.get(account_name, 0)
        if val > 0:
            values.append(val)
    return values


def _compute_change_rates(values: list[float]) -> list[float]:
    """计算环比变动率序列 rᵢ = (Xᵢ - Xᵢ₋₁) / |Xᵢ₋₁|"""
    rates: list[float] = []
    for i in range(1, len(values)):
        prev = values[i - 1]
        if prev > 0:
            rates.append((values[i] - prev) / prev)
    return rates


def _aggregate_voucher_net(lines: list[VoucherLine]) -> dict[str, float]:
    """按科目名聚合凭证净额"""
    agg: dict[str, float] = defaultdict(float)
    for line in lines:
        name = line.account_name.strip()
        if name:
            net = abs(line.debit_amount - line.credit_amount)
            agg[name] += net
    return dict(agg)


def _build_statistical_finding(
    profile: Any,
    account_name: str,
    current_amount: float,
    change_rate: float,
    mu: float,
    sigma: float,
    z_score: float,
    z_threshold: float,
    severity: str,
    n_samples: int,
) -> Finding:
    """构造统计阈值 finding"""
    direction = "增加" if change_rate > 0 else "减少"
    severity_label = {"LOW": "提示", "MEDIUM": "预警", "HIGH": "告警"}.get(severity, "")

    return Finding(
        finding_id=f"F-L3-ANOM-STAT-{account_name[:8]}",
        rule_id="L3-ANOM-STAT",
        rule_name="科目月度变动统计自适应检测",
        title=(
            f"{account_name} 月度变动 z={z_score:.1f}，"
            f"超出{z_threshold}σ{severity_label}线"
        ),
        layer="L3",
        severity=severity,
        status="review_required",
        account_name=account_name,
        amount=current_amount,
        evidence=[
            f"科目「{account_name}」本期净额 {current_amount:,.2f}，变动率 {change_rate:.1%}（{direction}）。",
            f"历史{profile.volatility}型科目，基于 {n_samples} 期数据：μ={mu:.1%}，σ={sigma:.1%}。",
            f"z-score = |{change_rate:.1%} - {mu:.1%}| / {sigma:.1%} = {z_score:.1f} > {z_threshold}。",
        ],
        calculation=(
            f"z = |{change_rate:.3f} - {mu:.3f}| / {sigma:.3f} = {z_score:.2f} > {z_threshold}"
        ),
        recommendation=(
            f"结合业务背景判断 {account_name} 的异常变动原因："
            f"1) 是否为大额一次性事项 2) 是否为行业整体趋势 3) 是否存在记账错误。"
            f"当前变动高于历代 {n_samples} 期的 {z_threshold}σ 线，建议重点复核。"
        ),
        requires_human_review=True,
    )


@lru_cache(maxsize=1)
def _load_stats_config() -> dict[str, Any]:
    path = _CONFIG_DIR / "statistical_params.yaml"
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}
