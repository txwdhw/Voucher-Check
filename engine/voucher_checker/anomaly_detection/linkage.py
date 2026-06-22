"""联动模型（K1-K6）

跨科目联动检测：单一科目波动可能是正常的，
但多个关联科目同时异常则高度可疑。
通过"变动弹性系数K"实现交叉验证。

第1轮：完整实现 K1（收入-应收）、K5（收入-税费）
        K2-K4, K6 框架已就绪，第2轮激活
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

import yaml
from pathlib import Path

from ..importer import VoucherLine, BalanceAccount
from ..models import Finding
from .models import LinkageResult, AnomalyCapability
from .account_classification import get_linkage_accounts


_CONFIG_DIR = Path(__file__).parent.parent / "config" / "anomaly_detection"


def run_linkage_models(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None,
    history_lines: list[VoucherLine] | None,
    config: dict[str, Any],
    capability: AnomalyCapability,
    industry: str = "manufacturing",
    taxpayer_type: str = "general_vat",
) -> list[Finding]:
    """运行已启用的联动模型，返回 Finding 列表。

    当前激活：K1, K5
    """
    findings: list[Finding] = []
    linkage_config = _load_linkage_config()
    models = linkage_config.get("models", {})

    # 聚合当期数据
    current_agg = _aggregate_by_account(lines, balance_accounts)

    # 聚合上期数据
    prev_agg: dict[str, float] = {}
    if history_lines:
        prev_agg = _aggregate_by_account(history_lines, None)

    # K1: 收入-应收联动
    if models.get("K1", {}).get("enabled", True):
        results = compute_k1(current_agg, prev_agg, models["K1"])
        findings.extend(_linkage_results_to_findings(results, models["K1"]))

    # K5: 收入-税费联动
    if models.get("K5", {}).get("enabled", True):
        results = compute_k5(lines, current_agg, models["K5"], taxpayer_type, industry)
        findings.extend(_linkage_results_to_findings(results, models["K5"]))

    # K2-K4, K6: 第2轮激活
    # (框架已就绪，调用 compute_k2/k3/k4/k6 即可)

    return findings


# ============================================================
# K1: 收入-应收联动
# ============================================================

def compute_k1(
    current_agg: dict[str, float],
    prev_agg: dict[str, float],
    model_config: dict[str, Any],
) -> list[LinkageResult]:
    """K1 = Δ应收账款 / Δ营业收入"""
    results: list[LinkageResult] = []
    normal_range = tuple(model_config.get("normal_range", [0.7, 1.3]))

    ar_change = _get_account_change(current_agg, prev_agg, ["应收账款"])
    rev_change = _get_account_change(current_agg, prev_agg, ["主营业务收入"])

    if rev_change == 0:
        return results

    k_value = ar_change / rev_change if rev_change != 0 else 0
    is_anomalous = not (normal_range[0] <= k_value <= normal_range[1])
    direction = (
        "above" if k_value > normal_range[1]
        else "below" if k_value < normal_range[0]
        else "normal"
    )

    results.append(
        LinkageResult(
            model_id="K1",
            model_name="收入-应收联动",
            k_value=round(k_value, 3),
            normal_range=normal_range,
            deviation=_compute_deviation(k_value, normal_range),
            is_anomalous=is_anomalous,
            direction=direction,
            numerator_value=ar_change,
            denominator_value=rev_change,
            evidence=[
                f"应收账款变动率：{ar_change:.1%}",
                f"营业收入变动率：{rev_change:.1%}",
                f"弹性系数 K1 = {k_value:.2f}（正常区间 [{normal_range[0]}, {normal_range[1]}]）",
            ],
        )
    )
    return results


# ============================================================
# K5: 收入-税费联动
# ============================================================

def compute_k5(
    lines: list[VoucherLine],
    current_agg: dict[str, float],
    model_config: dict[str, Any],
    taxpayer_type: str,
    industry: str,
) -> list[LinkageResult]:
    """K5 = 账面销项税额 / (账面收入 × 适用税率)"""
    results: list[LinkageResult] = []
    normal_range = tuple(model_config.get("normal_range", [0.95, 1.05]))

    # 只对一般纳税人计算
    if taxpayer_type != "general_vat":
        return results

    # 聚合销项税额
    output_tax = sum(
        line.credit_amount for line in lines
        if "销项税额" in line.account_name
    )

    # 聚合主营业务收入
    revenue = sum(
        line.credit_amount for line in lines
        if _is_revenue_account(line.account_name)
    )

    if revenue == 0:
        return results

    # 适用税率
    tax_rate = model_config.get("tax_rate") or _default_tax_rate(industry)

    expected_tax = revenue * tax_rate
    if expected_tax == 0:
        return results

    k_value = output_tax / expected_tax
    is_anomalous = not (normal_range[0] <= k_value <= normal_range[1])
    direction = (
        "above" if k_value > normal_range[1]
        else "below" if k_value < normal_range[0]
        else "normal"
    )

    results.append(
        LinkageResult(
            model_id="K5",
            model_name="收入-税费联动",
            k_value=round(k_value, 3),
            normal_range=normal_range,
            deviation=_compute_deviation(k_value, normal_range),
            is_anomalous=is_anomalous,
            direction=direction,
            numerator_value=output_tax,
            denominator_value=revenue,
            evidence=[
                f"账面销项税额：{output_tax:,.2f}",
                f"账面收入 × {tax_rate:.0%}：{expected_tax:,.2f}",
                f"弹性系数 K5 = {k_value:.3f}（正常区间 [{normal_range[0]}, {normal_range[1]}]）",
            ],
        )
    )
    return results


# ============================================================
# 辅助函数
# ============================================================

def _aggregate_by_account(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None,
) -> dict[str, float]:
    """聚合当期科目净额（优先余额表，其次凭证）"""
    agg: dict[str, float] = {}

    if balance_accounts:
        for acc in balance_accounts:
            name = acc.account_name.strip() if acc.account_name else ""
            if name:
                agg[name] = abs(acc.period_debit - acc.period_credit)
    else:
        for line in lines:
            name = line.account_name.strip()
            if name:
                net = abs(line.debit_amount - line.credit_amount)
                agg[name] = agg.get(name, 0) + net

    return agg


def _get_account_change(
    current: dict[str, float],
    previous: dict[str, float],
    account_names: list[str],
) -> float:
    """计算指定科目的总变动率"""
    cur_total = sum(
        amt for name, amt in current.items()
        if any(an in name for an in account_names)
    )
    prev_total = sum(
        amt for name, amt in previous.items()
        if any(an in name for an in account_names)
    )

    if prev_total == 0:
        return cur_total  # 新科目，变动率 = 当期值

    return (cur_total - prev_total) / prev_total


def _compute_deviation(k_value: float, normal_range: tuple[float, float]) -> float:
    """计算偏离度 = |K - midpoint| / half_range"""
    mid = (normal_range[0] + normal_range[1]) / 2
    half = (normal_range[1] - normal_range[0]) / 2
    if half == 0:
        return 0.0
    return abs(k_value - mid) / half


def _is_revenue_account(account_name: str) -> bool:
    kw = ("主营业务收入", "其他业务收入", "营业收入", "销售收入", "服务收入")
    return any(k in account_name for k in kw)


def _default_tax_rate(industry: str) -> float:
    rates = {
        "manufacturing": 0.13,
        "retail": 0.13,
        "service": 0.06,
        "construction": 0.09,
        "technology": 0.06,
    }
    return rates.get(industry, 0.13)


def _linkage_results_to_findings(
    results: list[LinkageResult],
    model_config: dict[str, Any],
) -> list[Finding]:
    """将联动模型结果转换为 Finding 对象"""
    findings: list[Finding] = []
    for r in results:
        if not r.is_anomalous:
            continue

        severity = model_config.get(
            f"severity_{r.direction}",
            "MEDIUM" if r.deviation > 1.0 else "LOW",
        )

        direction_text = {
            "above": "高于正常区间上限",
            "below": "低于正常区间下限",
            "normal": "",
        }.get(r.direction, "")

        findings.append(
            Finding(
                finding_id=f"F-L3-ANOM-{r.model_id}",
                rule_id=f"L3-ANOM-{r.model_id}",
                rule_name=r.model_name,
                title=f"{r.model_name} 弹性系数 {r.k_value:.2f} {direction_text}",
                layer="L3",
                severity=severity,
                status="review_required",
                evidence=r.evidence,
                calculation=f"K = {r.numerator_value:.2f} / {r.denominator_value:.2f} = {r.k_value:.3f}",
                recommendation=_get_linkage_recommendation(r.model_id, r.direction),
                requires_human_review=True,
            )
        )
    return findings


def _get_linkage_recommendation(model_id: str, direction: str) -> str:
    recommendations = {
        ("K1", "above"): "应收账款增长快于收入增长，可能存在赊销激进或收入确认问题。建议查验大额应收账款的账龄和回款情况。",
        ("K1", "below"): "收入增长但应收未同比例增长，可能预收增加或现金销售增加。确认为良性变化后可记录原因。",
        ("K5", "above"): "销项税额高于收入×税率，可能存在：1) 税率适用偏高 2) 非收入项目计提了销项税 3) 收入未完整记录。",
        ("K5", "below"): "销项税额低于收入×税率，可能存在：1) 免税/零税率收入未分离 2) 漏记销项税额 3) 隐匿收入。这是高权重联动模型，建议24小时内复核。",
    }
    return recommendations.get((model_id, direction), "建议结合业务背景逐项核查联动异常的底层原因。")


@lru_cache(maxsize=1)
def _load_linkage_config() -> dict[str, Any]:
    path = _CONFIG_DIR / "linkage_models.yaml"
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}
