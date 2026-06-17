"""配置加载器

负责加载 `engine/config/` 目录下的所有 YAML 配置文件。
所有配置加载都是惰性的：只有在第一次访问时才读取磁盘，缓存到内存。
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml


CONFIG_DIR = Path(__file__).resolve().parent
RULES_DIR = CONFIG_DIR / "rules"
DATA_DIR = CONFIG_DIR / "data"


def _load_yaml(path: Path) -> dict[str, Any]:
    if not path.exists():
        return {}
    with path.open("r", encoding="utf-8") as fh:
        data = yaml.safe_load(fh) or {}
    if not isinstance(data, dict):
        raise ValueError(f"配置文件根节点必须是 mapping：{path}")
    return data


@lru_cache(maxsize=1)
def load_thresholds() -> dict[str, Any]:
    """加载阈值配置"""
    return _load_yaml(CONFIG_DIR / "thresholds.yaml")


@lru_cache(maxsize=4)
def load_account_aliases(accounting_standard: str = "enterprise_standard") -> dict[str, list[str]]:
    """加载科目别名库，按会计准侧合并。

    enterprise_standard / business_entity_standard → common + enterprise
    small_business_standard → common + small_biz
    """
    raw = _load_yaml(CONFIG_DIR / "account_aliases.yaml")
    common = raw.get("common", {})

    if accounting_standard == "small_business_standard":
        extra = raw.get("small_biz", {})
    else:
        extra = raw.get("enterprise", {})

    return _deep_merge_aliases(common, extra)


def _deep_merge_aliases(
    base: dict[str, Any], overlay: dict[str, Any]
) -> dict[str, list[str]]:
    """深度合并两层科目别名：category → standard_name → aliases

    每个 standard_name 下有 {'aliases': [...]} 格式。
    """
    result: dict[str, list[str]] = {}
    all_categories = set(base.keys()) | set(overlay.keys())
    for category in all_categories:
        result[category] = {}
        base_cat = base.get(category, {}) or {}
        overlay_cat = overlay.get(category, {}) or {}
        for name in set(base_cat.keys()) | set(overlay_cat.keys()):
            base_entry = base_cat.get(name)
            overlay_entry = overlay_cat.get(name)
            # 提取 aliases 列表
            base_aliases = base_entry.get("aliases", []) if isinstance(base_entry, dict) else []
            overlay_aliases = overlay_entry.get("aliases", []) if isinstance(overlay_entry, dict) else []
            result[category][name] = base_aliases + overlay_aliases
    return result


@lru_cache(maxsize=1)
def load_industries() -> dict[str, Any]:
    """加载行业配置"""
    return _load_yaml(CONFIG_DIR / "industries.yaml")


@lru_cache(maxsize=1)
def load_taxpayer_types() -> dict[str, Any]:
    """加载纳税人类型配置"""
    return _load_yaml(CONFIG_DIR / "taxpayer_types.yaml")


@lru_cache(maxsize=1)
def load_accounting_standards() -> dict[str, Any]:
    """加载会计准则/制度配置"""
    return _load_yaml(CONFIG_DIR / "accounting_standards.yaml")


@lru_cache(maxsize=1)
def load_strict_vouchers() -> dict[str, Any]:
    """加载行业刚性凭证配置"""
    return _load_yaml(CONFIG_DIR / "strict_vouchers.yaml")


def _load_rule_file(name: str) -> dict[str, Any]:
    """加载规则配置（l1/l2_industry/l2_tax/l3）"""
    return _load_yaml(RULES_DIR / f"{name}.yaml")


@lru_cache(maxsize=1)
def load_l1_rules() -> dict[str, Any]:
    return _load_rule_file("l1_rules")


@lru_cache(maxsize=1)
def load_l2_industry_rules() -> dict[str, Any]:
    return _load_rule_file("l2_industry_rules")


@lru_cache(maxsize=1)
def load_l2_tax_rules() -> dict[str, Any]:
    return _load_rule_file("l2_tax_rules")


@lru_cache(maxsize=1)
def load_l3_rules() -> dict[str, Any]:
    return _load_rule_file("l3_rules")


@lru_cache(maxsize=1)
def load_combinations() -> dict[str, Any]:
    """加载 5×2 配置组合矩阵"""
    return _load_yaml(CONFIG_DIR / "combinations.yaml")


def clear_cache() -> None:
    """清空所有 lru_cache（用于测试和热更新）"""
    for fn in (
        load_thresholds,
        load_account_aliases,
        load_industries,
        load_taxpayer_types,
        load_accounting_standards,
        load_strict_vouchers,
        load_l1_rules,
        load_l2_industry_rules,
        load_l2_tax_rules,
        load_l3_rules,
        load_combinations,
    ):
        fn.cache_clear()


def get_combination(industry: str, taxpayer_type: str) -> dict[str, Any] | None:
    """根据行业 + 纳税人类型返回对应的配置组合"""
    combos = load_combinations().get("combinations", [])
    for combo in combos:
        if combo.get("industry") == industry and combo.get("taxpayer_type") == taxpayer_type:
            return combo
    return None
