"""Tests for BatchRunner: submit, progress, status, listing."""
import threading
import time
from types import SimpleNamespace

import pytest

from voucher_checker.batch import BatchRunner


class _FakeReport:
    def __init__(self, score=90.0, issues=None):
        self.score = score
        self.issues_by_severity = issues or {"HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0}


class _FakeImportResult:
    def __init__(self, lines=None, accounts=None):
        self.lines = lines or []
        self.accounts = accounts or []


@pytest.fixture
def patch_batch_io(monkeypatch):
    """屏蔽 voucher/balance 文件读取与规则引擎，跑一个不依赖真实 Excel 的测试。"""
    def fake_import_voucher(path):
        return _FakeImportResult()

    def fake_import_balance(path):
        return _FakeImportResult()

    def fake_run_combined_checks(*args, **kwargs):
        return SimpleNamespace(report=_FakeReport(score=85.0))

    monkeypatch.setattr("voucher_checker.batch.import_voucher_file", fake_import_voucher)
    monkeypatch.setattr("voucher_checker.batch.import_balance_file", fake_import_balance)
    monkeypatch.setattr("voucher_checker.checker.run_combined_checks", fake_run_combined_checks)


def test_submit_runs_and_completes(tmp_path, patch_batch_io):
    runner = BatchRunner(db_path=str(tmp_path / "batch.db"))
    books = [
        {"name": "A", "industry": "manufacturing", "taxpayer_type": "general_vat", "voucher_path": "a.xlsx", "balance_path": "", "period": "2026-01"},
        {"name": "B", "industry": "retail", "taxpayer_type": "small_scale_vat", "voucher_path": "b.xlsx", "balance_path": "", "period": "2026-01"},
    ]
    task_id = "t-1"
    task = runner.submit(task_id, books, {"layers": ["L1"]}, on_progress=None)
    # submit 会等 _run 跑完才返回
    assert task.status in ("done", "done_with_errors")
    assert task.done == 2
    assert task.failed == 0
    assert task.overall_score == 85.0


def test_progress_callback_fires(tmp_path, patch_batch_io):
    runner = BatchRunner(db_path=str(tmp_path / "batch.db"))
    received: list = []

    def on_progress(t):
        received.append(t)

    books = [
        {"name": "X", "industry": "service", "taxpayer_type": "general_vat", "voucher_path": "x.xlsx", "balance_path": "", "period": "2026-01"},
    ]
    runner.submit("t-2", books, {}, on_progress=on_progress)
    # 至少应收到：running 起点 + per-book running + 末尾完成
    assert len(received) >= 2
    assert received[-1].status.startswith("done")


def test_list_persists_across_runner_instances(tmp_path, patch_batch_io):
    workspace = str(tmp_path / "ws.db")
    runner1 = BatchRunner(db_path=workspace)
    runner1.submit("t-3", [
        {"name": "Y", "industry": "tech", "taxpayer_type": "general_vat", "voucher_path": "y.xlsx", "balance_path": "", "period": "2026-01"},
    ], {}, on_progress=None)

    runner2 = BatchRunner(db_path=workspace)
    listed = runner2.list_tasks()
    assert any(t["task_id"] == "t-3" for t in listed)

