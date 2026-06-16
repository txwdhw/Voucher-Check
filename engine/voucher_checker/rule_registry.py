"""规则元数据注册表

统一管理所有 L1/L2/L3 规则的元数据，支持：
- 列出所有规则（前端规则管理 Tab 用）
- 按 ID 查找规则
- 运行时调整 severity / status（配合 rule_change_log 做审计）
- 热更新（清缓存 + 重新加载）

不存储业务运行态数据，只读取 YAML 配置文件 + 用户 runtime overrides。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import (
    clear_cache,
    load_l1_rules,
    load_l2_industry_rules,
    load_l2_tax_rules,
    load_l3_rules,
    load_thresholds,
)


@dataclass
class RuleOverride:
    rule_id: str
    severity: str | None = None
    status: str | None = None  # enabled | disabled | trial
    threshold: float | None = None


@dataclass
class RuleMeta:
    rule_id: str
    name: str
    layer: str
    description: str
    default_severity: str
    function: str
    params: dict[str, Any]
    category: str
    enabled_in_yaml: bool
    industries: list[str] = field(default_factory=list)
    taxpayer_types: list[str] = field(default_factory=list)
    # 运行时
    current_severity: str = ""
    status: str = "enabled"
    effective_threshold: float | None = None
    has_override: bool = False


class RuleRegistry:
    """规则元数据中央注册表

    线程安全：所有读/写操作都加锁；reload 是耗时操作，所以有专门的 RWLock 风格。
    """

    def __init__(self, change_log_db: str | Path = ":memory:") -> None:
        self._lock = threading.RLock()
        self._overrides: dict[str, RuleOverride] = {}
        self._change_log_path = str(change_log_db)
        self._shared_conn: sqlite3.Connection | None = None
        self._config_version = str(int(time.time()))
        self._init_db()
        self._overrides = self._load_overrides()
        self.reload()

    # ====== 元数据加载 ======

    def reload(self) -> dict[str, Any]:
        """清缓存 + 重新加载所有 YAML，返回 {rules, version}"""
        with self._lock:
            clear_cache()
            self._config_version = str(int(time.time()))
            self._meta_cache = self._build_meta()
            return {
                "rules": [self._to_dict(m) for m in self._meta_cache.values()],
                "version": self._config_version,
                "last_loaded_at": datetime.now(timezone.utc).isoformat(),
            }

    def list(self) -> list[RuleMeta]:
        with self._lock:
            return list(self._meta_cache.values())

    def get(self, rule_id: str) -> RuleMeta | None:
        with self._lock:
            return self._meta_cache.get(rule_id)

    # ====== 用户修改 ======

    def update(
        self,
        rule_id: str,
        *,
        operator: str,
        reason: str,
        severity: str | None = None,
        status: str | None = None,
        threshold: float | None = None,
    ) -> RuleMeta:
        """运行时调整规则的 severity / status / threshold；写 change_log。"""
        with self._lock:
            meta = self._meta_cache.get(rule_id)
            if meta is None:
                raise KeyError(f"规则不存在：{rule_id}")

            old_severity = meta.current_severity
            old_status = meta.status
            old_threshold = meta.effective_threshold

            if severity is not None and severity != old_severity:
                self._log_change(rule_id, "severity", old_severity, severity, operator, reason)
                meta.current_severity = severity
                meta.has_override = True
            if status is not None and status != old_status:
                self._log_change(rule_id, "status", old_status, status, operator, reason)
                meta.status = status
                meta.has_override = True
            if threshold is not None and threshold != old_threshold:
                self._log_change(
                    rule_id,
                    "threshold",
                    str(old_threshold) if old_threshold is not None else "",
                    str(threshold),
                    operator,
                    reason,
                )
                meta.effective_threshold = threshold
                meta.has_override = True

            self._overrides[rule_id] = RuleOverride(
                rule_id=rule_id,
                severity=meta.current_severity if meta.has_override else None,
                status=meta.status,
                threshold=meta.effective_threshold,
            )
            self._persist_override(self._overrides[rule_id])
            return meta

    def get_effective_severity(self, rule_id: str, default: str) -> str:
        with self._lock:
            meta = self._meta_cache.get(rule_id)
            if meta is None:
                return default
            return meta.current_severity or default

    def is_enabled(self, rule_id: str) -> bool:
        with self._lock:
            meta = self._meta_cache.get(rule_id)
            if meta is None:
                return True
            return meta.status != "disabled" and meta.enabled_in_yaml

    def get_change_log(self, limit: int = 100) -> list[dict[str, Any]]:
        with self._lock:
            with self._conn() as conn:
                rows = conn.execute(
                    "SELECT id, rule_id, change_type, old_value, new_value, operator, reason, created_at "
                    "FROM rule_change_log ORDER BY id DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [
                {
                    "id": r[0],
                    "rule_id": r[1],
                    "change_type": r[2],
                    "old_value": r[3],
                    "new_value": r[4],
                    "operator": r[5],
                    "reason": r[6],
                    "created_at": r[7],
                }
                for r in rows
            ]

    # ====== 内部实现 ======

    def _init_db(self) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS rule_change_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    rule_id TEXT NOT NULL,
                    change_type TEXT NOT NULL,
                    old_value TEXT NOT NULL,
                    new_value TEXT NOT NULL,
                    operator TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS rule_overrides (
                    rule_id TEXT PRIMARY KEY,
                    severity TEXT,
                    status TEXT,
                    threshold REAL,
                    updated_at TEXT NOT NULL
                )
                """
            )

    def _conn(self) -> sqlite3.Connection:
        if self._change_log_path == ":memory:":
            if self._shared_conn is None:
                self._shared_conn = sqlite3.connect(":memory:")
            return self._shared_conn
        Path(self._change_log_path).parent.mkdir(parents=True, exist_ok=True)
        return sqlite3.connect(self._change_log_path)

    def _log_change(
        self,
        rule_id: str,
        change_type: str,
        old_value: str,
        new_value: str,
        operator: str,
        reason: str,
    ) -> None:
        with self._conn() as conn:
            conn.execute(
                "INSERT INTO rule_change_log (rule_id, change_type, old_value, new_value, operator, reason, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    rule_id,
                    change_type,
                    old_value,
                    new_value,
                    operator,
                    reason,
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
            conn.commit()

    def _load_overrides(self) -> dict[str, RuleOverride]:
        with self._conn() as conn:
            rows = conn.execute(
                "SELECT rule_id, severity, status, threshold FROM rule_overrides"
            ).fetchall()
        return {
            row[0]: RuleOverride(
                rule_id=row[0],
                severity=row[1],
                status=row[2],
                threshold=row[3],
            )
            for row in rows
        }

    def _persist_override(self, override: RuleOverride) -> None:
        with self._conn() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO rule_overrides (rule_id, severity, status, threshold, updated_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (
                    override.rule_id,
                    override.severity,
                    override.status,
                    override.threshold,
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
            conn.commit()

    def _build_meta(self) -> dict[str, RuleMeta]:
        meta: dict[str, RuleMeta] = {}
        thresholds = load_thresholds()

        sources = [
            ("L1", load_l1_rules()),
            ("L2", load_l2_industry_rules()),
            ("L2", load_l2_tax_rules()),
            ("L3", load_l3_rules()),
        ]
        for layer, rules_doc in sources:
            for rule_id, spec in rules_doc.get("rules", {}).items():
                if rule_id in meta:
                    # 冲突时保留先出现的（l1/l2_industry 先于 l2_tax）
                    continue
                default_sev = spec.get("default_severity", "MEDIUM")
                override = self._overrides.get(rule_id)
                current_sev = override.severity if override and override.severity else default_sev
                status = override.status if override and override.status else "enabled"
                threshold = override.threshold if override else None

                # 尝试从 thresholds.yaml 找阈值
                if threshold is None and rule_id in thresholds:
                    threshold_val = thresholds[rule_id]
                    if isinstance(threshold_val, (int, float)):
                        threshold = float(threshold_val)

                meta[rule_id] = RuleMeta(
                    rule_id=rule_id,
                    name=spec.get("name", rule_id),
                    layer=layer,
                    description=spec.get("description", ""),
                    default_severity=default_sev,
                    function=spec.get("function", ""),
                    params=spec.get("params", {}) or {},
                    category=spec.get("category", ""),
                    enabled_in_yaml=bool(spec.get("enabled", True)),
                    current_severity=current_sev,
                    status=status,
                    effective_threshold=threshold,
                    has_override=override is not None,
                )
        return meta

    def _to_dict(self, meta: RuleMeta) -> dict[str, Any]:
        from .rule_adapters import RULE_ADAPTERS

        implemented = meta.function in RULE_ADAPTERS or meta.layer == "L3"

        return {
            "rule_id": meta.rule_id,
            "name": meta.name,
            "layer": meta.layer,
            "description": meta.description,
            "default_severity": meta.default_severity,
            "current_severity": meta.current_severity,
            "status": meta.status,
            "threshold": meta.effective_threshold,
            "industries": meta.industries,
            "taxpayer_types": meta.taxpayer_types,
            "enabled_in_yaml": meta.enabled_in_yaml,
            "has_override": meta.has_override,
            "function": meta.function,
            "implemented": implemented,
            "category": meta.category,
        }


# 单例：进程内共享一个 registry（热更新时清缓存，不需要重启）
_default_registry: RuleRegistry | None = None


def get_default_registry() -> RuleRegistry:
    global _default_registry
    if _default_registry is None:
        _default_registry = RuleRegistry()
    return _default_registry
