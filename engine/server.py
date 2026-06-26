from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from voucher_checker.batch import BatchRunner
from voucher_checker.checker import run_combined_checks
from voucher_checker.exemption import ExemptionStore
from voucher_checker.importer import (
    ImportResult,
    VoucherLine,
    build_field_mapping_result,
    import_balance_file,
    import_voucher_file,
)
from voucher_checker.json_utils import safe_dumps
from voucher_checker.report import build_check_report, build_demo_report, generate_markdown_report
from voucher_checker.rule_registry import RuleRegistry, get_default_registry
from voucher_checker.rules_l1 import run_l1_checks
from voucher_checker.rules_l2 import run_l2_checks
from voucher_checker.rules_l3 import run_l3_checks
from voucher_checker.anomaly_detection.bank_importer import (
    BankStatementLine,
    BankStatementImportResult,
    import_bank_statement_file,
)


# 进程内单例：豁免库、规则注册表、批量调度器
_EXEMPTION_STORE: ExemptionStore | None = None
_RULE_REGISTRY: RuleRegistry | None = None
_BATCH_RUNNER: BatchRunner | None = None
_EXEMPTION_DB_PATH: str | None = None
_RULE_DB_PATH: str | None = None
_BATCH_DB_PATH: str | None = None


def get_exemption_store(db_path: str | None = None) -> ExemptionStore:
    global _EXEMPTION_STORE, _EXEMPTION_DB_PATH
    resolved = db_path or ":memory:"
    if _EXEMPTION_STORE is None or _EXEMPTION_DB_PATH != resolved:
        _EXEMPTION_STORE = ExemptionStore(resolved)
        _EXEMPTION_DB_PATH = resolved
    return _EXEMPTION_STORE


def get_rule_registry(db_path: str | None = None) -> RuleRegistry:
    global _RULE_REGISTRY, _RULE_DB_PATH
    resolved = db_path or ":memory:"
    if _RULE_REGISTRY is None or _RULE_DB_PATH != resolved:
        _RULE_REGISTRY = RuleRegistry(resolved)
        _RULE_DB_PATH = resolved
    return _RULE_REGISTRY


def get_batch_runner(db_path: str | None = None) -> BatchRunner:
    global _BATCH_RUNNER, _BATCH_DB_PATH
    resolved = db_path or ":memory:"
    if _BATCH_RUNNER is None or _BATCH_DB_PATH != resolved:
        _BATCH_RUNNER = BatchRunner(resolved)
        _BATCH_DB_PATH = resolved
    return _BATCH_RUNNER


def emit(message: dict[str, Any]) -> None:
    sys.stdout.write(safe_dumps(message) + "\n")
    sys.stdout.flush()


def progress(task_id: str, stage: str, message: str, percent: int) -> None:
    emit(
        {
            "jsonrpc": "2.0",
            "method": "progress",
            "params": {
                "task_id": task_id,
                "stage": stage,
                "message": message,
                "percent": percent,
            },
        }
    )


def _document_extract_text(params: dict[str, Any]) -> dict[str, Any]:
    from voucher_checker.document_ocr import extract_document_text

    file_path = params.get("filePath") or params.get("file_path")
    if not file_path:
        raise ValueError("document.extract_text requires filePath")
    return extract_document_text(
        str(file_path),
        cache_dir=params.get("cacheDir") or params.get("cache_dir"),
        options=params.get("options") or {},
    )


def handle_request(request: dict[str, Any]) -> dict[str, Any] | None:
    request_id = request.get("id")
    method = request.get("method")
    params = request.get("params") or {}

    try:
        if method == "engine.ping":
            result = {
                "pong": True,
                "version": "3.0-mvp",
                "time": datetime.now(timezone.utc).isoformat(),
            }
        elif method == "engine.health":
            from voucher_checker.rule_registry import get_default_registry
            registry = get_default_registry()
            result = {
                "engine_version": "3.0-mvp",
                "rule_version": registry._config_version,
                "rule_count": len(registry.list()),
            }
        elif method == "voucher.check":
            task_id = params.get("taskId") or params.get("task_id") or "task-python"
            result = run_check(task_id, params)
        elif method == "voucher.check.combined":
            task_id = params.get("taskId") or params.get("task_id") or "task-python"
            result = run_check_combined(task_id, params)
        elif method == "voucher.report.markdown":
            result = {"markdown_report": generate_markdown_report(params.get("report") or {})}
        elif method == "voucher.import.preview":
            result = preview_import(params)
        elif method == "exemption.list":
            result = _exemption_list(params)
        elif method == "exemption.add":
            result = _exemption_add(params)
        elif method == "exemption.promote":
            result = _exemption_promote(params)
        elif method == "exemption.revoke":
            result = _exemption_revoke(params)
        elif method == "rule.list":
            result = _rule_list(params)
        elif method == "rule.reload":
            result = _rule_reload(params)
        elif method == "rule.update":
            result = _rule_update(params)
        elif method == "rule.change_log":
            result = _rule_change_log(params)
        elif method == "batch.submit":
            result = _batch_submit(params)
        elif method == "batch.status":
            result = _batch_status(params)
        elif method == "batch.list":
            result = _batch_list(params)
        elif method == "template.export":
            result = _template_export(params)
        elif method == "template.import":
            result = _template_import(params)
        elif method == "threshold.list":
            result = _threshold_list(params)
        elif method == "threshold.save":
            result = _threshold_save(params)
        elif method == "threshold.balance-breakdown":
            result = _threshold_balance_breakdown(params)
        elif method == "data.query":
            result = _data_query(params)
        elif method == "document.extract_text":
            result = _document_extract_text(params)
        elif method == "engine.cancel":
            result = {"ok": True}
        elif method == "engine.shutdown":
            result = {"ok": True}
            response = {"jsonrpc": "2.0", "id": request_id, "result": result}
            emit(response)
            sys.exit(0)
        else:
            raise ValueError(f"Unknown method: {method}")

        return {"jsonrpc": "2.0", "id": request_id, "result": result}
    except Exception as exc:  # noqa: BLE001 - surfaced through JSON-RPC
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "error": {"code": -32000, "message": str(exc)},
        }


def run_check(task_id: str, params: dict[str, Any]) -> dict[str, Any]:
    files = params.get("files") or []
    voucher_file = find_voucher_file(files)
    if not voucher_file:
        progress(task_id, "导入", "未找到凭证文件，返回导入错误", 100)
        empty_import = ImportResult(
            lines=[],
            import_errors=[{"message": "请至少上传一个凭证 Excel/CSV 文件。"}],
            mapped_columns={},
        )
        return build_check_report(params, empty_import, [])

    progress(task_id, "导入", "读取凭证文件并执行字段映射", 20)
    import_result = import_voucher_file(voucher_file["path"])
    balance_accounts = []
    balance_file = find_file_by_type(files, "balance")
    if balance_file:
        progress(task_id, "导入", "读取科目余额表并识别多行表头", 35)
        try:
            balance_result = import_balance_file(balance_file["path"])
            balance_accounts = balance_result.accounts
            import_result.import_errors.extend(
                {"message": f"余额表：{error.get('message', '导入失败')}", **({"row": error["row"]} if "row" in error else {})}
                for error in balance_result.import_errors
            )
        except Exception as exc:  # noqa: BLE001 - import errors should be reported, not crash the engine
            import_result.import_errors.append({"message": f"余额表：{exc}"})

    if import_result.import_errors and not import_result.lines:
        progress(task_id, "导入", "字段映射或文件解析失败", 100)
        return build_check_report(params, import_result, [])

    progress(task_id, "L1", "执行借贷平衡和摘要完整性检查", 55)
    industry = params.get("industry") or "制造业"
    findings = run_l1_checks(import_result.lines, industry=industry)

    progress(task_id, "L2", "执行纳税人类型、行业和会计准则适配检查", 70)
    findings.extend(
        run_l2_checks(
            import_result.lines,
            params.get("industry") or "制造业",
            params.get("taxpayerType") or "general_vat",
            params.get("accountingStandard") or "enterprise_standard",
            params.get("entityType") or "corporate",
        )
    )

    if balance_accounts:
        progress(task_id, "L3", "执行余额发生额反推检查", 80)
        findings.extend(run_l3_checks(import_result.lines, balance_accounts))

    progress(task_id, "报告", "生成结构化检查报告并附加证据链", 100)
    return build_check_report(params, import_result, findings)


def run_check_combined(task_id: str, params: dict[str, Any]) -> dict[str, Any]:
    """新版本：使用 combinations 路由 + 豁免 + 完备性评分"""
    files = params.get("files") or []
    voucher_file = find_voucher_file(files)
    if not voucher_file:
        progress(task_id, "导入", "未找到凭证文件，返回导入错误", 100)
        empty_import = ImportResult(
            lines=[],
            import_errors=[{"message": "请至少上传一个凭证 Excel/CSV 文件。"}],
            mapped_columns={},
        )
        return build_check_report(params, empty_import, [])

    progress(task_id, "导入", "读取凭证文件并执行字段映射", 20)
    import_result = import_voucher_file(voucher_file["path"])

    balance_accounts = []
    balance_file = find_file_by_type(files, "balance")
    if balance_file:
        progress(task_id, "导入", "读取科目余额表", 30)
        try:
            balance_result = import_balance_file(balance_file["path"])
            balance_accounts = balance_result.accounts
            import_result.import_errors.extend(
                {"message": f"余额表：{error.get('message', '导入失败')}", **({"row": error["row"]} if "row" in error else {})}
                for error in balance_result.import_errors
            )
        except Exception as exc:  # noqa: BLE001 - import errors should be reported, not crash the engine
            import_result.import_errors.append({"message": f"余额表：{exc}"})

    # 银行流水导入（可选）
    bank_statements: list[BankStatementLine] = []
    bank_file = find_file_by_type(files, "bank_statement")
    if bank_file:
        progress(task_id, "导入", "读取银行流水并执行字段映射", 35)
        try:
            bank_result = import_bank_statement_file(bank_file["path"])
            bank_statements = bank_result.statements
            for error in bank_result.import_errors:
                import_result.import_errors.append(
                    {"message": f"银行流水：{error.get('message', '导入失败')}"}
                )
        except Exception as exc:  # noqa: BLE001
            import_result.import_errors.append({"message": f"银行流水：{exc}"})

    if import_result.import_errors and not import_result.lines:
        progress(task_id, "导入", "字段映射或文件解析失败", 100)
        return build_check_report(params, import_result, [])

    industry = params.get("industry") or "制造业"
    taxpayer_type = params.get("taxpayerType") or "general_vat"
    accounting_standard = params.get("accountingStandard") or "enterprise_standard"
    entity_type = params.get("entityType") or "corporate"
    client_rule_overrides = params.get("clientRuleOverrides") or []

    progress(task_id, "配置", "加载豁免库与历史数据", 40)
    exemption_db = params.get("exemptionDbPath")
    exemption_store = ExemptionStore(exemption_db) if exemption_db else None
    enabled_layers = (params.get("options") or {}).get("layers") or ["L1", "L2", "L3"]

    # 自动查找上期历史数据
    history_lines = None
    history_periods: list[list[VoucherLine]] | None = None
    if voucher_file:
        history_data = load_history_data(voucher_file["path"])
        if history_data:
            history_lines, _ = history_data
            history_periods = [history_lines]  # 当前仅取上期，未来可扩展为多期

    progress(task_id, "L1+L2", "按行业-纳税人组合路由规则", 60)
    result = run_combined_checks(
        lines=import_result.lines,
        industry=industry,
        taxpayer_type=taxpayer_type,
        accounting_standard=accounting_standard,
        entity_type=entity_type,
        client_rule_overrides=client_rule_overrides,
        balance_accounts=balance_accounts,
        history_lines=history_lines,
        exemption_store=exemption_store,
        enabled_layers=enabled_layers,
        bank_statements=bank_statements if bank_statements else None,
        history_periods=history_periods if history_periods else None,
    )

    progress(task_id, "报告", "生成结构化检查报告 + 完备性评分 + 解释层", 100)
    enhanced_report = result.report.to_dict()
    findings = enhanced_report.get("findings") or []
    issues = {"HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0}
    for finding in findings:
        severity = finding.get("severity")
        if severity in issues:
            issues[severity] += 1

    score_payload = enhanced_report.get("score") or {}
    score_total = score_payload.get("total", 0) if isinstance(score_payload, dict) else score_payload
    import_summary = enhanced_report.get("import_summary") or {}
    report_dict = {
        "report_id": datetime.now(timezone.utc).strftime("R%Y%m%d%H%M%S"),
        "created_at": datetime.now(timezone.utc).isoformat(),
        "industry": industry,
        "client_name": params.get("clientName") or "",
        "taxpayer_type": taxpayer_type,
        "accounting_standard": accounting_standard,
        "input_files": files,
        "score": int(score_total or 0),
        "issues_by_severity": issues,
        "findings": findings,
        "import_errors": import_summary.get("import_errors") or [],
        "ai_summary": safe_dumps(enhanced_report.get("ai_summary") or {}),
    }

    # 附加 V3 字段
    report_dict["enabled_rule_ids"] = result.enabled_rule_ids
    report_dict["combination_id"] = result.combination.get("id", "")
    report_dict["exempted_count"] = len(result.findings_exempted)
    report_dict["score_breakdown"] = score_payload
    report_dict["enhanced_report"] = enhanced_report
    report_dict["metadata"] = {**(enhanced_report.get("metadata") or {}), "v3": True}
    # 保存数据快照（供 LLM Function Calling 动态查询）
    data_snapshot_path = params.get("dataSnapshotPath") or ""
    report_dict["data_snapshot_path"] = data_snapshot_path
    if data_snapshot_path and import_result.lines:
        try:
            from voucher_checker.checker import save_data_snapshot
            # 构建 file_types 映射
            file_types: dict[str, str] = {}
            for f in files:
                name = (f.get("name") or "").lower()
                ftype = f.get("type") or "unknown"
                file_types[f.get("name") or f.get("path") or ""] = ftype
            source_files = list({ln.source_file for ln in import_result.lines if ln.source_file})
            save_data_snapshot(
                lines=import_result.lines,
                balance_accounts=balance_accounts if balance_accounts else None,
                output_path=data_snapshot_path,
                source_files=source_files,
                file_types=file_types,
                all_files=files,
            )
        except Exception:
            pass  # 快照保存失败不影响主检查流程

    # markdown 报告不在检查时生成，由前端显式调用 report.generate 时再生成
    return report_dict


def preview_import(params: dict[str, Any]) -> dict[str, Any]:
    files = params.get("files") or []
    voucher_file = find_voucher_file(files)
    balance_file = find_file_by_type(files, "balance")
    result: dict[str, Any] = {
        "ok": True,
        "voucher_file": voucher_file,
        "balance_file": balance_file,
        "voucher_line_count": 0,
        "balance_account_count": 0,
        "mapped_columns": {},
        "import_errors": [],
        "warnings": [],
    }

    if not voucher_file:
        result["ok"] = False
        result["import_errors"].append({"message": "请至少选择一个凭证 Excel/CSV 文件。"})
        return result

    # 先读取 Excel 列名，构建字段映射信息（即使导入失败也能展示映射界面）
    try:
        import pandas as pd
        from pathlib import Path as FilePath

        path = FilePath(voucher_file["path"])
        if path.suffix.lower() in {".xlsx", ".xlsm"}:
            raw_frame = pd.read_excel(path, engine="openpyxl")
        elif path.suffix.lower() == ".xls":
            raw_frame = pd.read_excel(path, engine="xlrd")
        else:
            raw_frame = pd.read_csv(path, encoding="utf-8-sig")
        raw_frame = raw_frame.dropna(how="all")
        field_mapping = build_field_mapping_result(list(raw_frame.columns))
        result["field_mapping"] = field_mapping
    except Exception:
        result["field_mapping"] = None

    try:
        voucher_result = import_voucher_file(voucher_file["path"])
    except Exception as exc:  # noqa: BLE001 - surfaced as preview error
        result["ok"] = False
        result["import_errors"].append({"message": str(exc)})
        return result
    result["voucher_line_count"] = len(voucher_result.lines)
    result["mapped_columns"] = voucher_result.mapped_columns
    result["import_errors"].extend(voucher_result.import_errors)

    if not voucher_result.lines:
        result["ok"] = False
        if not voucher_result.import_errors:
            result["import_errors"].append({"message": "凭证文件未读取到可检查的分录。"})

    balance_accounts_for_snapshot = None
    if balance_file:
        try:
            balance_result = import_balance_file(balance_file["path"])
            balance_accounts_for_snapshot = balance_result.accounts
            result["balance_account_count"] = len(balance_result.accounts)
            result["import_errors"].extend(
                {"message": f"余额表：{error.get('message', '导入失败')}", **({"row": error["row"]} if "row" in error else {})}
                for error in balance_result.import_errors
            )
        except Exception as exc:  # noqa: BLE001 - surfaced as preview error
            result["import_errors"].append({"message": f"余额表：{exc}"})
    else:
        result["warnings"].append("未选择余额表文件，本次检查将跳过依赖余额表的 L3 规则。")

    # 银行流水预览
    bank_file = find_file_by_type(files, "bank_statement")
    result["bank_file"] = bank_file
    if bank_file:
        try:
            bank_result = import_bank_statement_file(bank_file["path"])
            result["bank_statement_count"] = len(bank_result.statements)
            for error in bank_result.import_errors:
                result["import_errors"].append(
                    {"message": f"银行流水：{error.get('message', '导入失败')}"}
                )
        except Exception as exc:  # noqa: BLE001
            result["import_errors"].append({"message": f"银行流水：{exc}"})

    # 保存数据快照（导入时就生成，不依赖完整检查）
    data_snapshot_path = params.get("dataSnapshotPath") or ""
    if data_snapshot_path and voucher_result.lines:
        try:
            from voucher_checker.checker import save_data_snapshot
            file_types: dict[str, str] = {}
            for f in files:
                file_types[f.get("name") or f.get("path") or ""] = f.get("type") or "unknown"
            source_files = list({ln.source_file for ln in voucher_result.lines if ln.source_file})
            save_data_snapshot(
                lines=voucher_result.lines,
                balance_accounts=balance_accounts_for_snapshot,
                output_path=data_snapshot_path,
                source_files=source_files,
                file_types=file_types,
                all_files=files,
            )
            result["data_snapshot_path"] = data_snapshot_path
        except Exception:
            pass

    if result["import_errors"]:
        result["ok"] = False
    return result


def _exemption_list(params: dict[str, Any]) -> dict[str, Any]:
    db = params.get("dbPath")
    store = get_exemption_store(db)
    records = store.list(status=params.get("status"))
    return {
        "records": [
            {
                "id": r.id,
                "rule_id": r.rule_id,
                "level": r.level,
                "status": r.status,
                "reason": r.reason,
                "operator": r.operator,
                "scope": r.scope,
                "finding_pattern": r.finding_pattern,
                "created_at": r.created_at,
                "trial_ends_at": r.trial_ends_at,
                "effective_count": r.effective_count,
                "exempt_count": r.exempt_count,
            }
            for r in records
        ],
        "count": len(records),
    }


def _exemption_add(params: dict[str, Any]) -> dict[str, Any]:
    from voucher_checker.exemption import ExemptionRecord

    db = params.get("dbPath")
    store = get_exemption_store(db)
    record = ExemptionRecord(
        rule_id=params.get("ruleId") or params.get("rule_id", ""),
        reason=params.get("reason", ""),
        operator=params.get("operator", ""),
        scope=params.get("scope") or {},
        finding_pattern=params.get("findingPattern") or {},
        level=params.get("level", "rule"),
        status=params.get("status", "trial"),
    )
    record_id = store.add(record)
    return {"id": record_id, "ok": True}


def _exemption_promote(params: dict[str, Any]) -> dict[str, Any]:
    db = params.get("dbPath")
    store = get_exemption_store(db)
    record_id = int(params.get("id", 0))
    ok = store.promote_trial(record_id)
    return {"id": record_id, "promoted": ok}


def _exemption_revoke(params: dict[str, Any]) -> dict[str, Any]:
    db = params.get("dbPath")
    store = get_exemption_store(db)
    record_id = int(params.get("id", 0))
    ok = store.revoke(record_id)
    return {"id": record_id, "revoked": ok}


# ===== 规则管理 =====


def _rule_list(params: dict[str, Any]) -> dict[str, Any]:
    registry = get_rule_registry(params.get("dbPath"))
    payload = registry.reload()  # 每次拉取都重新读 YAML，确保最新
    return payload


def _rule_reload(params: dict[str, Any]) -> dict[str, Any]:
    registry = get_rule_registry(params.get("dbPath"))
    operator = params.get("operator", "system")
    reason = params.get("reason", "manual reload")
    payload = registry.reload()
    payload["operator"] = operator
    payload["reason"] = reason
    return payload


def _rule_update(params: dict[str, Any]) -> dict[str, Any]:
    registry = get_rule_registry(params.get("dbPath"))
    rule_id = params.get("ruleId") or params.get("rule_id", "")
    if not rule_id:
        raise ValueError("缺少 ruleId")
    meta = registry.update(
        rule_id,
        operator=params.get("operator", "system"),
        reason=params.get("reason", ""),
        severity=params.get("severity"),
        status=params.get("status"),
        threshold=params.get("threshold"),
    )
    return {"ok": True, "rule": registry._to_dict(meta)}


def _rule_change_log(params: dict[str, Any]) -> dict[str, Any]:
    registry = get_rule_registry(params.get("dbPath"))
    limit = int(params.get("limit", 100))
    return {"entries": registry.get_change_log(limit=limit)}


# ===== 批量跑账套 =====


def _batch_submit(params: dict[str, Any]) -> dict[str, Any]:
    runner = get_batch_runner(params.get("dbPath"))
    task_id = params.get("taskId") or params.get("task_id") or f"batch-{int(time.time())}"
    books = params.get("accountBooks") or []
    options = params.get("options") or {}

    # 通过 emit() 把进度推到 Node 端
    def emit_progress(task: Any) -> None:
        emit(
            {
                "jsonrpc": "2.0",
                "method": "batch.progress",
                "params": {"task_id": task.task_id, "task": _task_to_dict(task)},
            }
        )

    # 同步执行（调用方等结果；进度靠 batch.progress 异步推）
    task = runner.submit(task_id, books, options, on_progress=emit_progress)
    return {"task_id": task.task_id, "task": _task_to_dict(task)}


def _batch_status(params: dict[str, Any]) -> dict[str, Any]:
    runner = get_batch_runner(params.get("dbPath"))
    task_id = params.get("taskId") or params.get("task_id", "")
    task = runner.get(task_id)
    if task is None:
        return {"task": None, "error": f"任务不存在：{task_id}"}
    return {"task": _task_to_dict(task)}


def _batch_list(params: dict[str, Any]) -> dict[str, Any]:
    runner = get_batch_runner(params.get("dbPath"))
    return {"tasks": runner.list_tasks()}


def _task_to_dict(task: Any) -> dict[str, Any]:
    return {
        "task_id": task.task_id,
        "status": task.status,
        "total": task.total,
        "done": task.done,
        "failed": task.failed,
        "started_at": task.started_at,
        "finished_at": task.finished_at,
        "progress_percent": task.progress_percent,
        "current_account_book": task.current_account_book,
        "overall_score": task.overall_score,
        "issues_total": task.issues_total,
        "per_book": [
            {
                "name": b.name,
                "status": b.status,
                "score": b.score,
                "issues_total": b.issues_total,
                "error_message": b.error_message,
            }
            for b in task.per_book
        ],
    }


def load_history_data(voucher_path: str) -> tuple[list[VoucherLine], list[Any]] | None:
    """从工作空间目录结构中自动查找上一期数据。

    目录结构约定：工作空间/客户名/2026-01/凭证.xls, 余额表.xls
    当前凭证在 2026-02 → 向上找到 2026-01 → 加载其凭证和余额表。
    """
    current_file = Path(voucher_path)
    if not current_file.exists():
        return None

    period_dir = current_file.parent  # 2026-02/
    client_dir = period_dir.parent    # 客户名/
    if not client_dir.is_dir():
        return None

    # 列出所有月份目录，排序取上一个
    period_dirs = sorted(
        [d for d in client_dir.iterdir() if d.is_dir()],
        reverse=True,
    )
    history_dir = None
    for d in period_dirs:
        if d.resolve() < period_dir.resolve():
            history_dir = d
            break

    if not history_dir:
        return None

    # 找历史凭证文件
    voucher_files = list(history_dir.glob("*凭证*.xls*")) + list(history_dir.glob("*voucher*.xls*"))
    if not voucher_files:
        return None
    history_voucher_path = str(voucher_files[0])

    # 找历史余额表文件
    balance_files = list(history_dir.glob("*余额*.xls*")) + list(history_dir.glob("*balance*.xls*"))
    history_balance_path = str(balance_files[0]) if balance_files else None

    try:
        history_voucher = import_voucher_file(history_voucher_path)
        history_balance = None
        if history_balance_path:
            try:
                history_balance = import_balance_file(history_balance_path)
            except Exception:
                pass  # 余额表可选
        return (
            history_voucher.lines,
            history_balance.accounts if history_balance else [],
        )
    except Exception:
        return None


def find_voucher_file(files: list[dict[str, Any]]) -> dict[str, Any] | None:
    for file_info in files:
        if file_info.get("type") == "voucher":
            return file_info
    return files[0] if files else None


def find_file_by_type(files: list[dict[str, Any]], file_type: str) -> dict[str, Any] | None:
    for file_info in files:
        if file_info.get("type") == file_type:
            return file_info
    return None


def run_demo_check(task_id: str, params: dict[str, Any]) -> dict[str, Any]:
    steps: list[tuple[str, str, int]] = [
        ("导入", "读取文件元数据并执行字段映射", 15),
        ("L1", "完成凭证号、日期、借贷平衡和摘要检查", 45),
        ("L2", "完成行业刚性凭证和折旧专项检查", 70),
        ("L3", "完成余额反推缺失凭证检查", 90),
        ("报告", "生成结构化检查报告", 100),
    ]

    for stage, message, percent in steps:
        progress(task_id, stage, message, percent)
        time.sleep(0.08)

    return build_demo_report(params)


def _template_export(params: dict[str, Any]) -> dict[str, Any]:
    """导出科目阈值 Excel 模板"""
    from voucher_checker.anomaly_detection.account_threshold_io import export_account_threshold_template

    industry = params.get("industry") or "制造业"
    output_path = params.get("outputPath") or ""
    if not output_path:
        raise ValueError("缺少 outputPath 参数")

    export_account_threshold_template(industry, output_path)
    return {"ok": True, "path": output_path}


def _template_import(params: dict[str, Any]) -> dict[str, Any]:
    """导入科目阈值覆盖 Excel"""
    from datetime import datetime, timezone
    from voucher_checker.anomaly_detection.account_threshold_io import import_account_threshold_overrides
    from voucher_checker.anomaly_detection.account_classification import clear_client_overrides_cache

    file_path = params.get("filePath") or ""
    industry = params.get("industry") or "制造业"
    output_path = params.get("outputPath") or ""
    if not file_path:
        raise ValueError("缺少 filePath 参数")
    if not output_path:
        raise ValueError("缺少 outputPath 参数")

    result = import_account_threshold_overrides(file_path, industry, output_path)

    # 清除缓存，确保下次检查使用新覆盖
    clear_client_overrides_cache(output_path)

    # 写入导入时间戳
    if result.get("ok"):
        try:
            import json
            with open(output_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            data["imported_at"] = datetime.now(timezone.utc).isoformat()
            with open(output_path, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
        except Exception:
            pass

    return result


def _threshold_list(params: dict[str, Any]) -> dict[str, Any]:
    """返回合并后的科目阈值矩阵（行业默认 + 客户覆盖）"""
    from voucher_checker.anomaly_detection.account_threshold_io import _get_industry_defaults
    from voucher_checker.anomaly_detection.account_classification import _get_client_overrides

    industry = params.get("industry") or "制造业"
    client_overrides_path = params.get("clientOverridesPath") or ""

    defaults = _get_industry_defaults(industry)
    client_overrides = _get_client_overrides(client_overrides_path if client_overrides_path else None)

    # 合并：行业默认值 + 客户覆盖
    merged: dict[str, dict[str, Any]] = {}
    for name, row in defaults.items():
        override = client_overrides.get(name, {})
        merged[name] = dict(row)
        # 用非 None 的覆盖值替换
        for key in ("huanbi_threshold", "tongbi_threshold", "absolute_threshold",
                     "z_warning", "z_alert", "z_critical"):
            if key in override and override[key] is not None:
                merged[name][key] = override[key]

    # 按科目编码排序
    sorted_accounts = sorted(merged.values(), key=lambda a: a.get("code", ""))

    return {
        "accounts": sorted_accounts,
        "industry": industry,
        "account_count": len(sorted_accounts),
        "client_overrides_count": len(client_overrides),
    }


def _threshold_save(params: dict[str, Any]) -> dict[str, Any]:
    """保存客户阈值覆盖到 JSON 文件"""
    import json
    from pathlib import Path
    from datetime import datetime, timezone
    from voucher_checker.anomaly_detection.account_classification import clear_client_overrides_cache

    overrides = params.get("overrides") or {}
    output_path = params.get("outputPath") or ""
    industry = params.get("industry") or "制造业"

    if not output_path:
        raise ValueError("缺少 outputPath 参数")

    output_data = {
        "industry": industry,
        "imported_at": datetime.now(timezone.utc).isoformat(),
        "account_count": len(overrides),
        "overrides": overrides,
    }

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(output_data, f, ensure_ascii=False, indent=2)

    clear_client_overrides_cache(output_path)

    return {"ok": True, "count": len(overrides), "path": output_path}


def _data_query(params: dict[str, Any]) -> dict[str, Any]:
    """通用数据查询——LLM 自行组合参数动态查询已导入数据"""
    from voucher_checker.checker import query_data_snapshot

    snapshot_path = params.get("snapshotPath") or ""
    if not snapshot_path:
        return {"error": "缺少 snapshotPath 参数"}

    return query_data_snapshot(
        snapshot_path=snapshot_path,
        source=params.get("source") or "balance",
        search=params.get("search") or "",
        filter_code_prefix=params.get("filter_code_prefix") or "",
        aggregate=params.get("aggregate") or "list",
        aggregate_field=params.get("aggregate_field") or "",
        top_n=int(params.get("top_n") or 50),
        order_by=params.get("order_by") or "",
        order_dir=params.get("order_dir") or "desc",
    )


def _threshold_balance_breakdown(params: dict[str, Any]) -> dict[str, Any]:
    """导出会计恒等式科目明细 Excel"""
    from voucher_checker.anomaly_detection.account_threshold_io import export_balance_breakdown

    balance_file_path = params.get("balanceFilePath") or ""
    industry = params.get("industry") or "制造业"
    output_path = params.get("outputPath") or ""
    if not balance_file_path:
        raise ValueError("缺少 balanceFilePath 参数")
    if not output_path:
        raise ValueError("缺少 outputPath 参数")

    export_balance_breakdown(balance_file_path, industry, output_path)
    return {"ok": True, "path": output_path}


def serve(readline: Callable[[], str] = sys.stdin.readline) -> None:
    while True:
        line = readline()
        if not line:
            break
        line = line.strip()
        if not line:
            continue

        try:
            request = json.loads(line)
        except json.JSONDecodeError as exc:
            emit(
                {
                    "jsonrpc": "2.0",
                    "id": None,
                    "error": {"code": -32700, "message": f"Parse error: {exc}"},
                }
            )
            continue

        response = handle_request(request)
        if response is not None:
            emit(response)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--ping", action="store_true", help="Run a one-shot engine ping")
    args = parser.parse_args()

    if args.ping:
        response = handle_request({"jsonrpc": "2.0", "id": "cli", "method": "engine.ping"})
        assert response is not None
        print(json.dumps(response["result"], ensure_ascii=False, indent=2))
        return

    serve()


if __name__ == "__main__":
    main()
