"""科目分类查询——从全科目阈值矩阵中获取科目档案

复用 account_aliases.yaml 的模糊匹配逻辑实现跨系统科目名映射。
支持按行业加载差异化阈值覆盖（industry_overrides.yaml）。
支持客户级阈值覆盖（account_threshold_overrides.json）。

合并优先级（从高到低）：
  客户覆盖 > 行业差异化 > 全局默认值
"""

from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
from typing import Any

import yaml
from pathlib import Path

from .models import AccountProfile
from .account_threshold_io import load_client_overrides


_CONFIG_DIR = Path(__file__).parent.parent / "config" / "anomaly_detection"

# 客户覆盖缓存（按路径缓存，避免重复读取文件）
_client_overrides_cache: dict[str, dict[str, dict[str, Any]]] = {}


@lru_cache(maxsize=1)
def _load_thresholds() -> dict[str, Any]:
    """加载全科目阈值矩阵（缓存）"""
    path = _CONFIG_DIR / "account_thresholds.yaml"
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


@lru_cache(maxsize=1)
def _load_industry_overrides() -> dict[str, Any]:
    """加载行业差异化阈值覆盖（缓存）"""
    path = _CONFIG_DIR / "industry_overrides.yaml"
    if not path.exists():
        return {}
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _apply_industry_overrides(profile: AccountProfile, industry: str) -> AccountProfile:
    """将行业级阈值覆盖合并到科目档案。

    覆盖规则：
    - layer1/layer2 中的字段会覆盖默认值（deep merge）
    - 不改变 code/name/category/volatility 等分类字段
    """
    if not industry:
        return profile

    overrides = _load_industry_overrides()
    industry_config = overrides.get(industry, {})
    if not industry_config:
        return profile

    account_overrides = industry_config.get("account_overrides", {})
    if not account_overrides:
        return profile

    # 按科目名称匹配覆盖
    override = account_overrides.get(profile.name)
    if not override:
        # 也尝试按别名匹配
        for override_name, override_config in account_overrides.items():
            if override_name in profile.aliases or override_name == profile.name:
                override = override_config
                break

    if not override:
        return profile

    # Deep merge layer1
    if "layer1" in override:
        merged_layer1 = deepcopy(dict(profile.layer1))
        merged_layer1.update(override["layer1"])
        profile.layer1 = merged_layer1

    # Deep merge layer2
    if "layer2" in override:
        merged_layer2 = deepcopy(dict(profile.layer2))
        merged_layer2.update(override["layer2"])
        profile.layer2 = merged_layer2

    return profile


def _apply_client_overrides(profile: AccountProfile, client_overrides: dict[str, dict[str, Any]]) -> AccountProfile:
    """将客户级阈值覆盖合并到科目档案。

    优先级最高：客户覆盖 > 行业覆盖 > 全局默认值。
    """
    if not client_overrides:
        return profile

    account_name = profile.name
    override = client_overrides.get(account_name)
    if not override:
        for override_name, override_config in client_overrides.items():
            if override_name in profile.aliases:
                override = override_config
                break

    if not override:
        return profile

    layer1_keys = {"huanbi_threshold", "tongbi_threshold", "absolute_threshold"}
    layer2_keys = {"z_warning", "z_alert", "z_critical"}

    layer1_override = {k: v for k, v in override.items() if k in layer1_keys and v is not None}
    layer2_override = {k: v for k, v in override.items() if k in layer2_keys and v is not None}

    if layer1_override:
        profile.layer1.update(layer1_override)
    if layer2_override:
        profile.layer2.update(layer2_override)

    return profile


def _get_client_overrides(client_overrides_path: str | None) -> dict[str, dict[str, Any]]:
    """获取客户阈值覆盖（带缓存）"""
    if not client_overrides_path:
        return {}
    if client_overrides_path not in _client_overrides_cache:
        _client_overrides_cache[client_overrides_path] = load_client_overrides(client_overrides_path)
    return _client_overrides_cache[client_overrides_path]


def clear_client_overrides_cache(client_overrides_path: str | None = None) -> None:
    """清除客户覆盖缓存（导入新覆盖后调用）"""
    if client_overrides_path:
        _client_overrides_cache.pop(client_overrides_path, None)
    else:
        _client_overrides_cache.clear()


def get_account_profile(account_name: str, industry: str = "", client_overrides_path: str | None = None) -> AccountProfile | None:
    """按科目名称精确查找，支持行业阈值覆盖 + 客户阈值覆盖"""
    data = _load_thresholds()
    accounts = data.get("accounts", {})
    defaults = data.get("defaults", {})
    client_overrides = _get_client_overrides(client_overrides_path)

    # 精确匹配科目名称
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        if entry.get("name") == account_name:
            profile = _build_profile(code, entry)
            profile = _apply_industry_overrides(profile, industry)
            return _apply_client_overrides(profile, client_overrides)

    return _build_default_profile(account_name, defaults)


def find_account_profile(account_name: str, industry: str = "", client_overrides_path: str | None = None) -> AccountProfile:
    """按科目名称查找（含别名模糊匹配），未匹配则返回默认值。
    支持行业差异化阈值覆盖 + 客户阈值覆盖。

    合并优先级：客户覆盖 > 行业覆盖 > 全局默认值。

    与 account_aliases.yaml 的模糊匹配逻辑一致：
    先精确匹配 → 再别名匹配 → 包含匹配 → 默认值
    """
    data = _load_thresholds()
    accounts = data.get("accounts", {})
    defaults = data.get("defaults", {})
    client_overrides = _get_client_overrides(client_overrides_path)

    # 1. 精确匹配
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        if entry.get("name") == account_name:
            profile = _build_profile(code, entry)
            profile = _apply_industry_overrides(profile, industry)
            return _apply_client_overrides(profile, client_overrides)

    # 2. 别名匹配
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        aliases: list[str] = entry.get("aliases", [])
        for alias in aliases:
            if alias == account_name or alias in account_name:
                profile = _build_profile(code, entry)
                profile = _apply_industry_overrides(profile, industry)
                return _apply_client_overrides(profile, client_overrides)

    # 3. 包含匹配（科目名含标准科目名，或标准科目名含科目名）
    for code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        name: str = entry.get("name", "")
        if name and (name in account_name or account_name in name):
            profile = _build_profile(code, entry)
            profile = _apply_industry_overrides(profile, industry)
            return _apply_client_overrides(profile, client_overrides)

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
