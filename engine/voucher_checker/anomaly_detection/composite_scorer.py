"""联动模型综合评分卡

当多个联动模型同时异常时，计算加权综合评分。
评分 = Σ(模型权重 × 偏离度)
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

import yaml
from pathlib import Path

from ..models import Finding
from .models import LinkageResult, AnomalyCapability


_CONFIG_DIR = Path(__file__).parent.parent / "config" / "anomaly_detection"


def compute_composite_score(
    linkage_results: list[LinkageResult],
    capability: AnomalyCapability | None = None,
) -> tuple[float, str, Finding | None]:
    """计算联动模型综合评分。

    Args:
        linkage_results: 全部联动模型计算结果
        capability: 能力评估（未使用，预留）

    Returns:
        (score, severity_label, optional Finding)
    """
    scoring_config = _load_scoring_config()
    model_weights = scoring_config.get("model_weights", {})
    thresholds = scoring_config.get("score_thresholds", {})
    severity_map = scoring_config.get("severity_mapping", {})
    min_models = scoring_config.get("min_anomalous_models", 2)
    output_config = scoring_config.get("output", {})

    anomalous = [r for r in linkage_results if r.is_anomalous]

    # 不足最少异常模型数 → 不生成综合评分
    if len(anomalous) < min_models:
        return 0.0, "normal", None

    # 计算加权评分
    total_score = 0.0
    model_scores: list[tuple[str, float, float]] = []

    for r in anomalous:
        weight = model_weights.get(r.model_id, 0.10)
        score = weight * r.deviation
        total_score += score
        model_scores.append((r.model_id, weight, r.deviation))

    # 判定等级
    if total_score <= thresholds.get("normal", 1.0):
        severity_label = "normal"
        finding_severity = severity_map.get("normal", "INFO")
    elif total_score <= thresholds.get("caution", 2.0):
        severity_label = "caution"
        finding_severity = severity_map.get("caution", "LOW")
    elif total_score <= thresholds.get("warning", 3.0):
        severity_label = "warning"
        finding_severity = severity_map.get("warning", "MEDIUM")
    else:
        severity_label = "alert"
        finding_severity = severity_map.get("alert", "HIGH")

    # 构建 Finding
    severity_labels = {
        "normal": "正常", "caution": "提示",
        "warning": "预警", "alert": "告警",
    }
    label = severity_labels.get(severity_label, severity_label)

    evidence: list[str] = [
        f"本期共评估 {len(linkage_results)} 个联动模型，"
        f"其中 {len(anomalous)} 个模型偏离正常区间。",
        f"综合评分：{total_score:.2f}（{label}）。",
    ]

    if output_config.get("include_model_scores", True):
        for mid, w, d in sorted(model_scores, key=lambda x: -x[2]):
            evidence.append(f"  {mid}：权重={w:.0%}，偏离度={d:.2f}")

    finding = Finding(
        finding_id="F-L3-ANOM-SCORE",
        rule_id="L3-ANOM-SCORE",
        rule_name="联动模型综合评分",
        title=f"联动模型综合评分 {total_score:.2f}，{len(anomalous)}/{len(linkage_results)} 模型异常",
        layer="L3",
        severity=finding_severity,
        status="review_required",
        evidence=evidence,
        calculation=(
            f"综合评分 = Σ(权重 × 偏离度) = {total_score:.2f}"
        ),
        recommendation=_composite_recommendation(severity_label, len(anomalous)),
        requires_human_review=True,
    )

    return total_score, severity_label, finding


def _composite_recommendation(severity_label: str, anomaly_count: int) -> str:
    if severity_label == "alert":
        return (
            f"综合评分处于告警区间（{anomaly_count} 个模型异常）。"
            "多个关联科目同时异常变动，高度提示业务或账务存在系统性问题。"
            "建议召开专项复核会议，逐项排查各联动模型的底层触发原因。"
        )
    if severity_label == "warning":
        return (
            f"综合评分处于预警区间（{anomaly_count} 个模型异常）。"
            "多个科目关联异常，建议在月度复核会议上讨论。"
            "重点关注权重最高的 K5（收入-税费）和 K1（收入-应收）联动模型。"
        )
    if severity_label == "caution":
        return (
            f"综合评分处于提示区间（{anomaly_count} 个模型异常）。"
            "存在一定程度的科目关联异常，建议关注趋势并记录原因。"
            "如连续3个月触发，应提升为预警级别。"
        )
    return ""


@lru_cache(maxsize=1)
def _load_scoring_config() -> dict[str, Any]:
    path = _CONFIG_DIR / "scoring_card.yaml"
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}
