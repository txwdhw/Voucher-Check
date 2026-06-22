"""科目分类查询——从全科目阈值矩阵中获取科目档案

复用 account_aliases.yaml 的模糊匹配逻辑实现跨系统科目名映射。
"""

from __future__ import annotations

from functools import lru_cache
from typing import Any

import yaml
from pathlib import Path

from .models import AccountProfile


_CONFIG_DIR = Path(__file__).parent.parent / "config" / "anomaly_detection"


@lru_cache(maxsize=1)
def _load_thresholds() -> dict[str, Any]:
    """加载全科目阈值矩阵（缓存）"""
    path = _CONFIG_DIR / "account_thresholds.yaml"
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def get_account_profile(account_name: str) -> AccountProfile | None:
    """按科目名称精确查找"""
    data = _load_thresholds()
    accounts = data.get("accounts", {})
    defaults = data.get("defaults", {})

    # 精确匹配科目名称
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        if entry.get("name") == account_name:
            return _build_profile(code, entry)

    return _build_default_profile(account_name, defaults)


def find_account_profile(account_name: str) -> AccountProfile:
    """按科目名称查找（含别名模糊匹配），未匹配则返回默认值。

    与 account_aliases.yaml 的模糊匹配逻辑一致：
    先精确匹配 → 再别名匹配 → 包含匹配 → 默认值
    """
    data = _load_thresholds()
    accounts = data.get("accounts", {})
    defaults = data.get("defaults", {})

    # 1. 精确匹配
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        if entry.get("name") == account_name:
            return _build_profile(code, entry)

    # 2. 别名匹配
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        aliases: list[str] = entry.get("aliases", [])
        for alias in aliases:
            if alias == account_name or alias in account_name:
                return _build_profile(code, entry)

    # 3. 包含匹配（科目名含标准科目名，或标准科目名含科目名）
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        name: str = entry.get("name", "")
        if name and (name in account_name or account_name in name):
            return _build_profile(code, entry)

    # 4. 默认值
    return _build_default_profile(account_name, defaults)


def get_all_profiles() -> list[AccountProfile]:
    """获取全部科目档案"""
    data = _load_thresholds()
    accounts = data.get("accounts", {})
    return [
        _build_profile(code, entry)
        for code, entry in accounts.items()
        if isinstance(entry, dict)
    ]


def get_accounts_by_category(category: str) -> list[AccountProfile]:
    """按科目大类筛选"""
    return [p for p in get_all_profiles() if p.category == category]


def get_linkage_accounts(model_id: str) -> tuple[list[str], list[str]]:
    """获取联动模型的 numerator 和 denominator 科目名列表"""
    linkage_data = _load_linkage_models()
    models = linkage_data.get("models", {})
    model = models.get(model_id, {})
    numerator = model.get("numerator_accounts", [])
    denominator = model.get("denominator_accounts", [])
    return numerator, denominator


def _build_profile(code: str, entry: dict[str, Any]) -> AccountProfile:
    return AccountProfile(
        code=code,
        name=entry.get("name", ""),
        aliases=entry.get("aliases", []),
        category=entry.get("category", ""),
        volatility=entry.get("volatility", "medium"),
        seasonality=entry.get("seasonality", "none"),
        correlation_strength=entry.get("correlation_strength", "medium"),
        layer1=entry.get("layer1", {}),
        layer2=entry.get("layer2", {}),
        rules=entry.get("rules", []),
        linkage=entry.get("linkage", []),
    )


def _build_default_profile(account_name: str, defaults: dict[str, Any]) -> AccountProfile:
    """构造默认档案（用于未匹配科目）"""
    layer1 = defaults.get("layer1", {})
    layer2 = defaults.get("layer2", {})
    return AccountProfile(
        code="",
        name=account_name,
        aliases=[],
        category=defaults.get("category", "other"),
        volatility=defaults.get("volatility", "medium"),
        seasonality=defaults.get("seasonality", "none"),
        correlation_strength=defaults.get("correlation_strength", "weak"),
        layer1={
            "huanbi_threshold": layer1.get("huanbi_threshold", 25),
            "tongbi_threshold": layer1.get("tongbi_threshold", 30),
            "absolute_threshold": layer1.get("absolute_threshold"),
        },
        layer2={
            "z_warning": layer2.get("z_warning", 1.5),
            "z_alert": layer2.get("z_alert", 2.0),
            "z_critical": layer2.get("z_critical", 2.5),
        },
        rules=[],
        linkage=[],
    )


@lru_cache(maxsize=1)
def _load_linkage_models() -> dict[str, Any]:
    path = _CONFIG_DIR / "linkage_models.yaml"
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}
