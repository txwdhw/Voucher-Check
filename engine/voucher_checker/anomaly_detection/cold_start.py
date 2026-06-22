"""冷启动评估：根据历史数据充足度判断可用的检测能力"""

from __future__ import annotations

from typing import Any

from .models import AnomalyCapability


def assess_capability(
    history_periods: list[list[Any]] | None = None,
    history_lines: list[Any] | None = None,
) -> AnomalyCapability:
    """评估当前可用的异常检测能力层级。

    Args:
        history_periods: 多期历史数据（每期一个 list）
        history_lines: 单期历史数据（向后兼容）

    Returns:
        AnomalyCapability 描述各层是否可用
    """
    months = _count_distinct_months(history_periods)

    return AnomalyCapability(
        history_months=months,
        can_run_layer1_fixed=True,
        can_run_layer2_statistical=months >= 6,
        can_run_layer2_full=months >= 12,
        can_run_layer3_hard_rules=True,
        can_run_linkage=months >= 3,
        can_run_seasonal_correction=months >= 12,
        can_run_trend_correction=months >= 18,
    )


def _count_distinct_months(history_periods: list[list[Any]] | None) -> int:
    """统计去重后的历史月数"""
    if not history_periods:
        return 0
    # 每个非空 period 算一个月
    return sum(1 for period in history_periods if period)


def cold_start_note(capability: AnomalyCapability) -> str:
    """生成冷启动状态说明文本"""
    if capability.history_months == 0:
        return (
            "[冷启动模式] 未检测到历史数据。仅启用固定百分比阈值和业务硬约束规则。"
            "建议积累3个月以上历史数据后自动开启联动模型，6个月以上开启统计自适应阈值。"
        )
    if capability.history_months < 3:
        return (
            f"[冷启动模式] 历史数据仅 {capability.history_months} 个月。"
            "仅启用固定百分比阈值和业务硬约束规则。"
        )
    if capability.history_months < 6:
        return (
            f"[过渡模式] 历史数据 {capability.history_months} 个月。"
            "已启用固定阈值 + 硬约束 + 联动模型；统计自适应阈值待数据达到6个月后自动开启。"
        )
    if capability.history_months < 12:
        return (
            f"[成熟模式] 历史数据 {capability.history_months} 个月。"
            "已启用全量检测（统计阈值、联动模型）；季节修正待数据达到12个月后自动开启。"
        )
    return (
        f"[全量模式] 历史数据 {capability.history_months} 个月。"
        "所有检测能力已全部启用。"
    )
