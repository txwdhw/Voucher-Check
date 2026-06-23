"""联动模型（K1-K6）

跨科目联动检测：单一科目波动可能是正常的，
但多个关联科目同时异常则高度可疑。
通过"变动弹性系数K"实现交叉验证。

所有 K1-K6 均已激活。行业差异化通过 industry_overrides.yaml 驱动。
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


@lru_cache(maxsize=1)
def _load_industry_overrides() -> dict[str, Any]:
    """加载行业差异化覆盖（缓存）"""
    path = _CONFIG_DIR / "industry_overrides.yaml"
    if not path.exists():
        return {}
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _get_industry_tax_rate(industry: str, model_config: dict[str, Any]) -> float:
    """获取行业适用的增值税税率。

    优先级：industry_overrides.yaml > linkage_models.yaml model_config > 硬编码回退
    """
    # 1. 检查 industry_overrides.yaml 中的 linkage_overrides
    overrides = _load_industry_overrides()
    industry_config = overrides.get(industry, {})
    linkage_overrides = industry_config.get("linkage_overrides", {})
    k5_override = linkage_overrides.get("K5", {})
    if "tax_rate" in k5_override:
        return float(k5_override["tax_rate"])

    # 2. 检查 linkage_models.yaml 中的 model_config
    if model_config.get("tax_rate") is not None:
        return float(model_config["tax_rate"])

    # 3. 硬编码回退
    rates: dict[str, float] = {
        "manufacturing": 0.13,
        "retail": 0.13,
        "service": 0.06,
        "construction": 0.09,
        "technology": 0.06,
    }
    return rates.get(industry, 0.13)


def _merge_linkage_override(model_config: dict[str, Any], industry: str, model_id: str) -> dict[str, Any]:
    """将行业级联动模型覆盖合并到模型配置中"""
    overrides = _load_industry_overrides()
    industry_config = overrides.get(industry, {})
    linkage_overrides = industry_config.get("linkage_overrides", {})
    model_override = linkage_overrides.get(model_id, {})

    if not model_override:
        return model_config

    merged = dict(model_config)
    # enabled 可被行业覆盖关闭（如服务业无存货，关闭 K2）
    if "enabled" in model_override:
        merged["enabled"] = model_override["enabled"]
    # normal_range 可被行业覆盖调整
    if "normal_range" in model_override:
        merged["normal_range"] = model_override["normal_range"]
    # tax_rate 已在 _get_industry_tax_rate 中处理

    return merged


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

    行业差异化覆盖通过 industry_overrides.yaml 自动应用。
    """
    findings: list[Finding] = []
    linkage_config = _load_linkage_config()
    base_models = linkage_config.get("models", {})

    # 对每个模型应用行业覆盖
    models: dict[str, dict[str, Any]] = {}
    for model_id, model_config in base_models.items():
        models[model_id] = _merge_linkage_override(model_config, industry, model_id)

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

    # K2: 成本-存货联动（制造业核心）
    if models.get("K2", {}).get("enabled", True):
        results = compute_k2(current_agg, prev_agg, models["K2"])
        findings.extend(_linkage_results_to_findings(results, models["K2"]))

    # K3: 成本-应付联动
    if models.get("K3", {}).get("enabled", True):
        results = compute_k3(current_agg, prev_agg, models["K3"])
        findings.extend(_linkage_results_to_findings(results, models["K3"]))

    # K4: 费用-薪酬联动
    if models.get("K4", {}).get("enabled", True):
        results = compute_k4(current_agg, prev_agg, models["K4"])
        findings.extend(_linkage_results_to_findings(results, models["K4"]))

    # K6: 现金流-利润联动
    if models.get("K6", {}).get("enabled", True):
        results = compute_k6(current_agg, prev_agg, models["K6"])
        findings.extend(_linkage_results_to_findings(results, models["K6"]))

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
    tax_rate = _get_industry_tax_rate(industry, model_config)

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
# K2: 成本-存货联动
# ============================================================

def compute_k2(
    current_agg: dict[str, float],
    prev_agg: dict[str, float],
    model_config: dict[str, Any],
) -> list[LinkageResult]:
    """K2 = Δ存货 / Δ营业成本"""
    results: list[LinkageResult] = []
    normal_range = tuple(model_config.get("normal_range", [0.8, 1.2]))

    inv_change = _get_account_change(
        current_agg, prev_agg,
        ["原材料", "库存商品", "生产成本", "在产品"],
    )
    cogs_change = _get_account_change(current_agg, prev_agg, ["主营业务成本"])

    if cogs_change == 0:
        return results

    k_value = inv_change / cogs_change if cogs_change != 0 else 0
    is_anomalous = not (normal_range[0] <= k_value <= normal_range[1])
    direction = _k_direction(k_value, normal_range)

    results.append(LinkageResult(
        model_id="K2", model_name="成本-存货联动",
        k_value=round(k_value, 3), normal_range=normal_range,
        deviation=_compute_deviation(k_value, normal_range),
        is_anomalous=is_anomalous, direction=direction,
        numerator_value=inv_change, denominator_value=cogs_change,
        evidence=[
            f"存货变动率：{inv_change:.1%}",
            f"营业成本变动率：{cogs_change:.1%}",
            f"弹性系数 K2 = {k_value:.2f}（正常区间 [{normal_range[0]}, {normal_range[1]}]）",
        ],
    ))
    return results


# ============================================================
# K3: 成本-应付联动
# ============================================================

def compute_k3(
    current_agg: dict[str, float],
    prev_agg: dict[str, float],
    model_config: dict[str, Any],
) -> list[LinkageResult]:
    """K3 = Δ应付账款 / Δ营业成本"""
    results: list[LinkageResult] = []
    normal_range = tuple(model_config.get("normal_range", [0.8, 1.2]))

    ap_change = _get_account_change(current_agg, prev_agg, ["应付账款"])
    cogs_change = _get_account_change(current_agg, prev_agg, ["主营业务成本"])

    if cogs_change == 0:
        return results

    k_value = ap_change / cogs_change if cogs_change != 0 else 0
    is_anomalous = not (normal_range[0] <= k_value <= normal_range[1])
    direction = _k_direction(k_value, normal_range)

    results.append(LinkageResult(
        model_id="K3", model_name="成本-应付联动",
        k_value=round(k_value, 3), normal_range=normal_range,
        deviation=_compute_deviation(k_value, normal_range),
        is_anomalous=is_anomalous, direction=direction,
        numerator_value=ap_change, denominator_value=cogs_change,
        evidence=[
            f"应付账款变动率：{ap_change:.1%}",
            f"营业成本变动率：{cogs_change:.1%}",
            f"弹性系数 K3 = {k_value:.2f}（正常区间 [{normal_range[0]}, {normal_range[1]}]）",
        ],
    ))
    return results


# ============================================================
# K4: 费用-薪酬联动
# ============================================================

def compute_k4(
    current_agg: dict[str, float],
    prev_agg: dict[str, float],
    model_config: dict[str, Any],
) -> list[LinkageResult]:
    """K4 = Δ管理费用 / (Δ应付职工薪酬 + Δ累计折旧)"""
    results: list[LinkageResult] = []
    normal_range = tuple(model_config.get("normal_range", [0.9, 1.1]))

    admin_change = _get_account_change(current_agg, prev_agg, ["管理费用"])
    payroll_change = _get_account_change(current_agg, prev_agg, ["应付职工薪酬"])
    depr_change = _get_account_change(current_agg, prev_agg, ["累计折旧"])

    denom = payroll_change + depr_change
    if denom == 0:
        return results

    k_value = admin_change / denom
    is_anomalous = not (normal_range[0] <= k_value <= normal_range[1])
    direction = _k_direction(k_value, normal_range)

    results.append(LinkageResult(
        model_id="K4", model_name="费用-薪酬联动",
        k_value=round(k_value, 3), normal_range=normal_range,
        deviation=_compute_deviation(k_value, normal_range),
        is_anomalous=is_anomalous, direction=direction,
        numerator_value=admin_change, denominator_value=denom,
        evidence=[
            f"管理费用变动率：{admin_change:.1%}",
            f"应付职工薪酬变动 + 折旧变动：{denom:.1%}",
            f"弹性系数 K4 = {k_value:.2f}（正常区间 [{normal_range[0]}, {normal_range[1]}]）",
        ],
    ))
    return results


# ============================================================
# K6: 现金流-利润联动
# ============================================================

def compute_k6(
    current_agg: dict[str, float],
    prev_agg: dict[str, float],
    model_config: dict[str, Any],
) -> list[LinkageResult]:
    """K6 = 银行存款变动 / 净利润变动（代理经营活动现金流/净利润）

    无银行对账单时以银行存款变动作为现金流的代理指标。
    """
    results: list[LinkageResult] = []
    normal_range = tuple(model_config.get("normal_range", [0.5, 2.0]))

    cash_change = _get_account_change(current_agg, prev_agg, ["银行存款"])
    profit_change = _get_account_change(current_agg, prev_agg, ["本年利润"])

    if profit_change == 0:
        return results

    k_value = cash_change / profit_change
    is_anomalous = not (normal_range[0] <= k_value <= normal_range[1])
    direction = _k_direction(k_value, normal_range)

    results.append(LinkageResult(
        model_id="K6", model_name="现金流-利润联动",
        k_value=round(k_value, 3), normal_range=normal_range,
        deviation=_compute_deviation(k_value, normal_range),
        is_anomalous=is_anomalous, direction=direction,
        numerator_value=cash_change, denominator_value=profit_change,
        evidence=[
            f"银行存款变动率（现金流代理）：{cash_change:.1%}",
            f"净利润变动率：{profit_change:.1%}",
            f"弹性系数 K6 = {k_value:.2f}（正常区间 [{normal_range[0]}, {normal_range[1]}]）",
        ],
    ))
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


def _k_direction(k_value: float, normal_range: tuple[float, float]) -> str:
    """判断 K 值方向"""
    if k_value > normal_range[1]:
        return "above"
    if k_value < normal_range[0]:
        return "below"
    return "normal"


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
