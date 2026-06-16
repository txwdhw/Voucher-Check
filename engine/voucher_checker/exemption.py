"""豁免机制

提供三层豁免：
1. 规则级豁免：整条规则关闭
2. 条件级豁免：满足特定条件时豁免
3. 凭证级豁免：单条 finding 忽略

存储后端：SQLite（带 .json 兼容）
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .models import Finding


@dataclass
class ExemptionRecord:
    """豁免记录"""
    id: int = 0
    rule_id: str = ""
    reason: str = ""
    operator: str = ""
    scope: dict[str, Any] = field(default_factory=dict)  # {"industry": ..., "taxpayer_type": ..., "voucher_no": ..., "account_name": ...}
    finding_pattern: dict[str, Any] = field(default_factory=dict)  # 触发豁免的 finding 特征
    level: str = "rule"  # rule | condition | finding
    status: str = "trial"  # trial | active | expired
    created_at: str = ""
    trial_ends_at: str = ""  # 试运行 3 期
    effective_count: int = 0  # 触发次数
    exempt_count: int = 0  # 豁免次数

    def matches(self, finding: Finding, context: dict[str, Any]) -> bool:
        """判断此豁免记录是否匹配某个 finding"""
        if finding.rule_id != self.rule_id:
            return False

        # 检查 scope
        for key, value in self.scope.items():
            if context.get(key) != value:
                return False

        # 检查 finding_pattern
        for key, value in self.finding_pattern.items():
            finding_value = getattr(finding, key, None)
            if isinstance(value, str) and isinstance(finding_value, str):
                if value not in finding_value:
                    return False
            elif finding_value != value:
                return False

        return True


class ExemptionStore:
    """豁免库存储"""

    def __init__(self, db_path: str | Path = ":memory:") -> None:
        self.db_path = str(db_path)
        # 对于 :memory:，保持单一连接以保证表/数据可重用
        self._shared_conn: sqlite3.Connection | None = None
        self._init_db()

    def _init_db(self) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS exemptions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    rule_id TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    operator TEXT NOT NULL,
                    scope_json TEXT NOT NULL,
                    finding_pattern_json TEXT NOT NULL,
                    level TEXT NOT NULL,
                    status TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    trial_ends_at TEXT,
                    effective_count INTEGER DEFAULT 0,
                    exempt_count INTEGER DEFAULT 0
                )
                """
            )

    def _conn(self) -> sqlite3.Connection:
        if self.db_path == ":memory:":
            if self._shared_conn is None:
                self._shared_conn = sqlite3.connect(":memory:")
            return self._shared_conn
        # 确保目录存在
        Path(self.db_path).parent.mkdir(parents=True, exist_ok=True)
        return sqlite3.connect(self.db_path)

    def add(self, record: ExemptionRecord) -> int:
        """新增豁免记录（默认进入 trial 状态）"""
        if not record.created_at:
            record.created_at = datetime.now(timezone.utc).isoformat()
        if record.level == "rule" and not record.trial_ends_at:
            # 试运行 3 个月
            from datetime import timedelta
            record.trial_ends_at = (datetime.now(timezone.utc) + timedelta(days=90)).isoformat()

        with self._conn() as conn:
            cursor = conn.execute(
                """
                INSERT INTO exemptions (
                    rule_id, reason, operator, scope_json, finding_pattern_json,
                    level, status, created_at, trial_ends_at, effective_count, exempt_count
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record.rule_id,
                    record.reason,
                    record.operator,
                    json.dumps(record.scope, ensure_ascii=False),
                    json.dumps(record.finding_pattern, ensure_ascii=False),
                    record.level,
                    record.status,
                    record.created_at,
                    record.trial_ends_at,
                    record.effective_count,
                    record.exempt_count,
                ),
            )
            conn.commit()
            return int(cursor.lastrowid or 0)

    def list(self, status: str | None = None) -> list[ExemptionRecord]:
        """列出豁免记录"""
        query = "SELECT * FROM exemptions"
        params: tuple = ()
        if status:
            query += " WHERE status = ?"
            params = (status,)
        query += " ORDER BY id DESC"

        with self._conn() as conn:
            rows = conn.execute(query, params).fetchall()
        return [self._row_to_record(r) for r in rows]

    def promote_trial(self, record_id: int) -> bool:
        """试运行 → 正式生效"""
        with self._conn() as conn:
            cursor = conn.execute(
                "UPDATE exemptions SET status = 'active' WHERE id = ? AND status = 'trial'",
                (record_id,),
            )
            conn.commit()
            return cursor.rowcount > 0

    def revoke(self, record_id: int) -> bool:
        """撤销豁免"""
        with self._conn() as conn:
            cursor = conn.execute(
                "UPDATE exemptions SET status = 'expired' WHERE id = ?",
                (record_id,),
            )
            conn.commit()
            return cursor.rowcount > 0

    def _row_to_record(self, row: tuple) -> ExemptionRecord:
        return ExemptionRecord(
            id=row[0],
            rule_id=row[1],
            reason=row[2],
            operator=row[3],
            scope=json.loads(row[4]) if row[4] else {},
            finding_pattern=json.loads(row[5]) if row[5] else {},
            level=row[6],
            status=row[7],
            created_at=row[8],
            trial_ends_at=row[9] or "",
            effective_count=row[10] or 0,
            exempt_count=row[11] or 0,
        )


def apply_exemptions(
    findings: list[Finding],
    store: ExemptionStore,
    context: dict[str, Any] | None = None,
) -> tuple[list[Finding], list[Finding]]:
    """应用豁免库

    Returns:
        (active_findings, exempted_findings)
    """
    context = context or {}
    records = store.list(status="active") + store.list(status="trial")
    active: list[Finding] = []
    exempted: list[Finding] = []

    for finding in findings:
        matched = False
        for record in records:
            if record.matches(finding, context):
                # 标记为已豁免
                finding.status = "waived"
                finding.evidence.append(f"[豁免] {record.reason} (operator: {record.operator})")
                exempted.append(finding)
                matched = True
                break
        if not matched:
            active.append(finding)

    return active, exempted


def filter_disabled_rules(
    findings: list[Finding],
    disabled_rule_ids: set[str],
) -> list[Finding]:
    """过滤掉被规则级关闭的 finding"""
    return [f for f in findings if f.rule_id not in disabled_rule_ids]
