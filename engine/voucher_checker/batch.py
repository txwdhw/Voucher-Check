"""批量跑账套任务调度

业务场景：审计组长/财务负责人一次性把多个账套的 Excel 拖进来，
后台串行执行检查（避免内存爆炸），把每套的结果聚合成一份总览报告。

特性：
- 任务状态机：pending → running → done / failed
- 任务 ID 持久化（崩溃后可重启查看）
- 进度通过回调发出，前端实时刷新
- 单套失败不影响整体继续
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import traceback
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from .importer import import_balance_file, import_voucher_file


@dataclass
class AccountBookItem:
    name: str
    industry: str
    taxpayer_type: str
    voucher_path: str
    balance_path: str = ""
    period: str = ""
    status: str = "pending"  # pending / running / done / failed
    score: float = 0.0
    issues_total: dict[str, int] = field(default_factory=dict)
    error_message: str = ""
    started_at: str = ""
    finished_at: str = ""


@dataclass
class BatchTask:
    task_id: str
    status: str = "pending"
    total: int = 0
    done: int = 0
    failed: int = 0
    started_at: str = ""
    finished_at: str = ""
    progress_percent: int = 0
    current_account_book: str = ""
    overall_score: float = 0.0
    issues_total: dict[str, int] = field(default_factory=dict)
    per_book: list[AccountBookItem] = field(default_factory=list)
    options: dict[str, Any] = field(default_factory=dict)


ProgressCallback = Callable[[BatchTask], None]


class BatchRunner:
    """批量任务运行器

    设计为单进程内并发安全；多个 submit 会复用同一个持久化通道。
    """

    def __init__(self, db_path: str | Path = ":memory:") -> None:
        self._db = str(db_path)
        self._shared_conn: sqlite3.Connection | None = None
        self._tasks: dict[str, BatchTask] = {}
        self._lock = threading.RLock()
        self._init_db()
        self._restore_tasks()

    # ====== 公共 API ======

    def submit(
        self,
        task_id: str,
        account_books: list[dict[str, Any]],
        options: dict[str, Any],
        on_progress: ProgressCallback | None = None,
    ) -> BatchTask:
        with self._lock:
            items = [
                AccountBookItem(
                    name=ab.get("name", f"账套{i + 1}"),
                    industry=ab.get("industry", "manufacturing"),
                    taxpayer_type=ab.get("taxpayer_type", "general_vat"),
                    voucher_path=ab.get("voucher_path", ""),
                    balance_path=ab.get("balance_path", ""),
                    period=ab.get("period", ""),
                )
                for i, ab in enumerate(account_books)
            ]
            task = BatchTask(
                task_id=task_id,
                status="pending",
                total=len(items),
                per_book=items,
                started_at=datetime.now(timezone.utc).isoformat(),
                options=options,
            )
            self._tasks[task_id] = task
            self._persist_task(task)

        # 真正执行（不持锁，避免卡 UI）
        self._run(task, on_progress)
        return task

    def get(self, task_id: str) -> BatchTask | None:
        with self._lock:
            return self._tasks.get(task_id)

    def list_tasks(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                {
                    "task_id": t.task_id,
                    "status": t.status,
                    "total": t.total,
                    "done": t.done,
                    "failed": t.failed,
                    "progress_percent": t.progress_percent,
                    "started_at": t.started_at,
                    "finished_at": t.finished_at,
                }
                for t in self._tasks.values()
            ]

    # ====== 内部 ======

    def _run(self, task: BatchTask, on_progress: ProgressCallback | None) -> None:
        task.status = "running"
        self._emit(task, on_progress)

        # 延迟导入避免循环引用
        from .checker import run_combined_checks

        for item in task.per_book:
            item.status = "running"
            item.started_at = datetime.now(timezone.utc).isoformat()
            task.current_account_book = item.name
            self._emit(task, on_progress)

            try:
                voucher_result = import_voucher_file(item.voucher_path)
                balance_accounts = None
                if item.balance_path and Path(item.balance_path).exists():
                    balance_result = import_balance_file(item.balance_path)
                    balance_accounts = balance_result.accounts

                check_result = run_combined_checks(
                    lines=voucher_result.lines,
                    industry=item.industry,
                    taxpayer_type=item.taxpayer_type,
                    balance_accounts=balance_accounts,
                    enabled_layers=task.options.get("layers") or ["L1", "L2", "L3"],
                )
                item.score = _extract_score(check_result)
                # 累加 issues
                sev = _extract_issues(check_result)
                item.issues_total = {
                    "HIGH": int(sev.get("HIGH", 0)),
                    "MEDIUM": int(sev.get("MEDIUM", 0)),
                    "LOW": int(sev.get("LOW", 0)),
                    "INFO": int(sev.get("INFO", 0)),
                }
                for k, v in item.issues_total.items():
                    task.issues_total[k] = task.issues_total.get(k, 0) + v
                item.status = "done"
                task.done += 1
            except Exception as exc:  # noqa: BLE001 - 任务级隔离
                item.status = "failed"
                item.error_message = f"{type(exc).__name__}: {exc}\n{traceback.format_exc(limit=2)}"
                task.failed += 1
            finally:
                item.finished_at = datetime.now(timezone.utc).isoformat()
                task.progress_percent = int(
                    (task.done + task.failed) * 100 / max(task.total, 1)
                )
                self._persist_task(task)
                self._emit(task, on_progress)

        # 总结
        finished = [b for b in task.per_book if b.status == "done"]
        if finished:
            task.overall_score = round(
                sum(b.score for b in finished) / len(finished), 1
            )
        task.status = "done" if task.failed == 0 else "done_with_errors"
        task.finished_at = datetime.now(timezone.utc).isoformat()
        task.progress_percent = 100
        task.current_account_book = ""
        self._persist_task(task)
        self._emit(task, on_progress)

    def _emit(self, task: BatchTask, callback: ProgressCallback | None) -> None:
        if callback is not None:
            try:
                callback(task)
            except Exception:  # noqa: BLE001
                # 回调出错不能影响主流程
                pass

    def _init_db(self) -> None:
        with self._conn() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS batch_tasks (
                    task_id TEXT PRIMARY KEY,
                    status TEXT NOT NULL,
                    total INTEGER NOT NULL,
                    done INTEGER NOT NULL,
                    failed INTEGER NOT NULL,
                    started_at TEXT,
                    finished_at TEXT,
                    payload TEXT NOT NULL
                )
                """
            )

    def _conn(self) -> sqlite3.Connection:
        if self._db == ":memory:":
            if self._shared_conn is None:
                self._shared_conn = sqlite3.connect(":memory:")
            return self._shared_conn
        Path(self._db).parent.mkdir(parents=True, exist_ok=True)
        return sqlite3.connect(self._db)

    def _persist_task(self, task: BatchTask) -> None:
        payload = asdict(task)
        with self._conn() as conn:
            conn.execute(
                "INSERT OR REPLACE INTO batch_tasks (task_id, status, total, done, failed, started_at, finished_at, payload) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    task.task_id,
                    task.status,
                    task.total,
                    task.done,
                    task.failed,
                    task.started_at,
                    task.finished_at,
                    json.dumps(payload, ensure_ascii=False),
                ),
            )
            conn.commit()

    def _restore_tasks(self) -> None:
        with self._conn() as conn:
            rows = conn.execute("SELECT payload FROM batch_tasks").fetchall()
        for (raw,) in rows:
            try:
                payload = json.loads(raw)
                items = [
                    AccountBookItem(**b) for b in payload.pop("per_book", [])
                ]
                payload["per_book"] = items
                self._tasks[payload["task_id"]] = BatchTask(**payload)
            except Exception:  # noqa: BLE001
                continue


def _extract_score(check_result: Any) -> float:
    score = getattr(check_result, "score", None)
    if hasattr(score, "total"):
        return float(score.total)
    report = getattr(check_result, "report", None)
    report_score = getattr(report, "score", 0.0)
    if hasattr(report_score, "total"):
        return float(report_score.total)
    return float(report_score or 0.0)


def _extract_issues(check_result: Any) -> dict[str, int]:
    issues = {"HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0}
    active_findings = getattr(check_result, "findings_active", None)
    if active_findings is not None:
        for finding in active_findings:
            severity = getattr(finding, "severity", None)
            if severity in issues:
                issues[severity] += 1
        return issues

    report = getattr(check_result, "report", None)
    report_issues = getattr(report, "issues_by_severity", None)
    if isinstance(report_issues, dict):
        return {key: int(report_issues.get(key, 0)) for key in issues}
    return issues
