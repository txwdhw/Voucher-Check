"""季节修正 + 趋势修正算法

季节修正：消除因季节性因素导致的周期性波动
趋势修正：消除因企业增长/收缩导致的趋势性偏差
"""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any


def compute_seasonal_index(
    period_aggregates: list[dict[str, float]],
    month: int,
    account_name: str,
) -> float:
    """计算指定科目在某月份的季节性指数 S_j。

    S_j = 该月历史均值 / 全年历史均值

    Args:
        period_aggregates: 各期科目聚合数据列表
        month: 当前月份 (1-12)
        account_name: 科目名称

    Returns:
        季节性指数，正常范围约 0.5-1.5
    """
    if not period_aggregates or month < 1 or month > 12:
        return 1.0

    # 收集该科目在各期的值
    monthly_values: dict[int, list[float]] = defaultdict(list)

    for i, agg in enumerate(period_aggregates):
        val = agg.get(account_name, 0)
        if val > 0:
            # 取绝对值，只关心幅度
            monthly_values[i % 12 + 1].append(val)  # 注意：这里简化了月份对应

    # 如果没有足够的数据，返回 1.0（无季节效应）
    all_values: list[float] = []
    for vals in monthly_values.values():
        all_values.extend(vals)

    if len(all_values) < 6:
        return 1.0

    overall_mean = sum(all_values) / len(all_values)
    if overall_mean == 0:
        return 1.0

    # 计算目标月份均值
    target_values = monthly_values.get(month, [])
    if not target_values:
        # 如果该月没有历史数据，用相邻月份插值
        prev_month = ((month - 2) % 12) + 1
        next_month = (month % 12) + 1
        prev_vals = monthly_values.get(prev_month, [])
        next_vals = monthly_values.get(next_month, [])
        if prev_vals and next_vals:
            target_mean = (sum(prev_vals) / len(prev_vals) + sum(next_vals) / len(next_vals)) / 2
        elif prev_vals:
            target_mean = sum(prev_vals) / len(prev_vals)
        elif next_vals:
            target_mean = sum(next_vals) / len(next_vals)
        else:
            return 1.0
    else:
        target_mean = sum(target_values) / len(target_values)

    if target_mean == 0:
        return 1.0

    return target_mean / overall_mean


def apply_seasonal_correction(
    change_rate: float,
    seasonal_index: float,
    method: str = "multiplicative",
    min_strength: float = 1.2,
) -> float:
    """对变动率应用季节修正。

    Args:
        change_rate: 原始变动率（如 0.30 = 30%）
        seasonal_index: 季节性指数 S_j
        method: "multiplicative" 或 "additive"
        min_strength: 季节性强度阈值，|S_j - 1| < min_strength-1 时不修正

    Returns:
        修正后的变动率
    """
    # 季节性不够强 → 不修正
    if abs(seasonal_index - 1.0) < (min_strength - 1.0):
        return change_rate

    if seasonal_index == 0:
        return change_rate

    if method == "multiplicative":
        # r' = r / S_j
        # 旺季（S_j > 1）→ 降低变动率；淡季（S_j < 1）→ 放大变动率
        return change_rate / seasonal_index

    if method == "additive":
        # r' = r - (S_j - 1.0)
        return change_rate - (seasonal_index - 1.0)

    return change_rate


def linear_detrend(values: list[float]) -> tuple[float, float, list[float]]:
    """对时间序列做线性去趋势。

    Args:
        values: 按时间排序的余额序列 [X₁, X₂, ..., Xₙ]

    Returns:
        (slope, intercept, residuals) — 趋势参数和残差序列
    """
    n = len(values)
    if n < 3:
        return 0.0, sum(values) / max(n, 1), values

    # 线性回归：X = a + b·t + ε
    t_mean = (n - 1) / 2
    x_mean = sum(values) / n

    numerator = sum((i - t_mean) * (values[i] - x_mean) for i in range(n))
    denominator = sum((i - t_mean) ** 2 for i in range(n))

    if denominator == 0:
        return 0.0, x_mean, values

    slope = numerator / denominator
    intercept = x_mean - slope * t_mean

    # 残差
    residuals = [values[i] - (intercept + slope * i) for i in range(n)]

    return slope, intercept, residuals


def rolling_baseline(
    period_aggregates: list[dict[str, float]],
    account_name: str,
    window: int = 12,
) -> list[float]:
    """取滚动窗口内的值作为基线（用于趋势修正的简化方法）。

    只用最近 window 个月的数据计算统计量，
    避免旧数据影响当前判断。
    """
    if not period_aggregates:
        return []

    window_data = period_aggregates[-window:]
    return [agg.get(account_name, 0) for agg in window_data]


def compute_trend_adjusted_stats(
    values: list[float],
    method: str = "rolling_baseline",
    window: int = 12,
) -> tuple[float, float]:
    """计算去趋势后的均值和标准差。

    Args:
        values: 按时间排序的值序列
        method: "rolling_baseline" 或 "linear_detrend"

    Returns:
        (mu, sigma) — 去趋势后的均值和标准差
    """
    n = len(values)
    if n < 2:
        return (values[0] if values else 0.0), 0.0

    if method == "linear_detrend" and n >= 6:
        _, _, residuals = linear_detrend(values)
        mu = sum(residuals) / n
        variance = sum((r - mu) ** 2 for r in residuals) / n
        sigma = math.sqrt(variance) if variance > 0 else 0.0
        return mu, sigma

    if method == "rolling_baseline":
        # 只用最近 window 个值
        windowed = values[-min(window, n):]
        mu = sum(windowed) / len(windowed)
        variance = sum((v - mu) ** 2 for v in windowed) / len(windowed)
        sigma = math.sqrt(variance) if variance > 0 else 0.0
        return mu, sigma

    # 默认：直接计算
    mu = sum(values) / n
    variance = sum((v - mu) ** 2 for v in values) / n
    sigma = math.sqrt(variance) if variance > 0 else 0.0
    return mu, sigma
