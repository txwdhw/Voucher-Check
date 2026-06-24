"""检查编排器

负责：
1. 加载组合配置（combinations）
2. 按组合过滤出启用的规则
3. 调用 L1 / L2 / L3 / SV 规则的 check 函数
4. 应用豁免
5. 计算评分
6. 生成完整报告
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from .config import (
    get_combination,
    load_account_aliases,
    load_combinations,
    load_l1_rules,
    load_l2_industry_rules,
    load_l2_tax_rules,
    load_l3_rules,
    load_strict_vouchers,
    load_thresholds,
)
from .exemption import ExemptionStore, apply_exemptions, filter_disabled_rules
from .importer import BalanceAccount, VoucherLine
from .models import Finding
from .report_enhancer import Report, build_report
from .rule_adapters import RULE_ADAPTERS
from .rules_l3 import run_l3_checks
from .anomaly_detection import run_anomaly_checks
from .anomaly_detection.models import BankStatementLine
from .scorer import ScoreBreakdown
from .strict_vouchers import check_strict_vouchers


# 规则函数注册表 - 来自 rule_adapters
RULE_REGISTRY: dict[str, Any] = RULE_ADAPTERS


@dataclass
class CheckerResult:
    """检查结果"""
    findings: list[Finding]
    findings_active: list[Finding]
    findings_exempted: list[Finding]
    score: ScoreBreakdown
    report: Report
    combination: dict[str, Any]
    enabled_rule_ids: list[str] = field(default_factory=list)


def run_combined_checks(
    lines: list[VoucherLine],
    industry: str,
    taxpayer_type: str,
    accounting_standard: str = "enterprise_standard",
    entity_type: str = "corporate",
    client_rule_overrides: list[dict[str, Any]] | None = None,
    balance_accounts: list[BalanceAccount] | None = None,
    history_lines: list[VoucherLine] | None = None,
    exemption_store: ExemptionStore | None = None,
    alias: dict[str, str] | None = None,
    thresholds: dict[str, Any] | None = None,
    enabled_layers: list[str] | None = None,
    bank_statements: list[BankStatementLine] | None = None,
    history_periods: list[list[VoucherLine]] | None = None,
) -> CheckerResult:
    """主入口：运行一次完整的凭证检查"""
    layer_set = {layer.upper() for layer in (enabled_layers if enabled_layers is not None else ["L1", "L2", "L3"])}
    combination = get_combination(industry, taxpayer_type)
    if not combination:
        all_combos = load_combinations()
        combinations_list = all_combos.get("combinations", [])
        combination = combinations_list[0] if combinations_list else {}

    enabled_rule_ids: list[str] = combination.get("enabled_rule_ids", [])
    severity_overrides: dict[str, str] = combination.get("severity_overrides", {})
    l3_enabled: bool = combination.get("l3_enabled", True)

    thresholds = thresholds or load_thresholds()
    alias = alias or load_account_aliases(accounting_standard)

    findings: list[Finding] = []

    # 构建客户规则覆盖索引
    override_index: dict[str, dict[str, Any]] = {}
    if client_rule_overrides:
        for o in client_rule_overrides:
            override_index[o.get("rule_id", "")] = o

    # L1 - 数据面规则
    if "L1" in layer_set:
        l1_rules_dict = load_l1_rules()
        l1_rules = _iter_rules(l1_rules_dict)
        for rule in l1_rules:
            if rule["rule_id"] not in enabled_rule_ids:
                continue
            override = override_index.get(rule["rule_id"])
            if override and override.get("enabled") is False:
                continue  # 客户禁用了此规则
            # 注入行业参数和客户覆盖，供适配器按行业差异化阈值
            rule_with_industry = dict(rule)
            rule_with_industry.setdefault("params", {})
            rule_with_industry["params"]["industry"] = industry
            if override:
                rule_with_industry["params"]["client_override"] = override
            findings.extend(_run_rule(rule_with_industry, lines, thresholds, alias))

    # L2 - 行业 + 税务
    if "L2" in layer_set:
        l2_industry_dict = load_l2_industry_rules()
        l2_tax_dict = load_l2_tax_rules()
        l2_rules = _iter_rules(l2_industry_dict) + _iter_rules(l2_tax_dict)
        for rule in l2_rules:
            if rule["rule_id"] not in enabled_rule_ids:
                continue
            override = override_index.get(rule["rule_id"])
            if override and override.get("enabled") is False:
                continue
            rule_with_override = dict(rule)
            if override:
                rule_with_override.setdefault("params", {})
                rule_with_override["params"]["client_override"] = override
            findings.extend(_run_rule(rule_with_override, lines, thresholds, alias))

    # L3 - 推理（如果开启）
    if "L3" in layer_set and l3_enabled and balance_accounts:
        l3_rules_dict = load_l3_rules()
        l3_rules = _iter_rules(l3_rules_dict)
        if l3_rules:
            findings.extend(
                run_l3_checks(
                    lines,
                    accounts=balance_accounts,
                    history_lines=history_lines,
                    config=l3_rules[0].get("params", {}),
                    industry=industry,
                )
            )

        # 异常检测（独立的阈值+联动体系，默认关闭）
        try:
            anomaly_findings = run_anomaly_checks(
                lines=lines,
                balance_accounts=balance_accounts,
                history_lines=history_lines,
                history_periods=history_periods,
                bank_statements=bank_statements,
                industry=industry,
                taxpayer_type=taxpayer_type,
            )
            findings.extend(anomaly_findings)
        except Exception:
            pass  # 异常检测失败不影响主检查流程

    # 应用组合级别的严重等级覆盖
    for f in findings:
        if f.rule_id in severity_overrides:
            f.severity = severity_overrides[f.rule_id]  # type: ignore[assignment]

    # 应用客户级别的严重等级覆盖（优先级高于组合级别）
    for f in findings:
        client_override = override_index.get(f.rule_id)
        if client_override and "severity" in client_override:
            f.severity = client_override["severity"]  # type: ignore[assignment]

    # SV - 行业刚性凭证
    if "L2" in layer_set:
        sv_findings = check_strict_vouchers(lines, industry, taxpayer_type)
        findings.extend(sv_findings)

    # 应用豁免
    if exemption_store is not None:
        context = {
            "industry": industry,
            "taxpayer_type": taxpayer_type,
            "accounting_standard": accounting_standard,
            "entity_type": entity_type,
        }
        active, exempted = apply_exemptions(findings, exemption_store, context)
    else:
        active, exempted = findings, []

    # 构造报告
    from .importer import ImportResult

    import_result = ImportResult(
        lines=lines,
        import_errors=[],
        mapped_columns={},
        source_files=list({ln.source_file for ln in lines}),
    )

    report = build_report(
        import_result=import_result,
        findings=active,
        client={
            "industry": industry,
            "taxpayer_type": taxpayer_type,
            "accounting_standard": accounting_standard,
            "entity_type": entity_type,
        },
        enabled_rule_count=len(enabled_rule_ids),
        total_rule_count=len(enabled_rule_ids) + 10,
        has_history=bool(history_lines),
        metadata={"combination_id": combination.get("id", "")},
    )

    return CheckerResult(
        findings=findings,
        findings_active=active,
        findings_exempted=exempted,
        score=report.score,
        report=report,
        combination=combination,
        enabled_rule_ids=enabled_rule_ids,
    )


def _read_excel_sheets(file_path: str) -> dict[str, list[list[str]]]:
    """读取 Excel/CSV 文件的所有 Sheet，返回 {sheet_name: [[cell_str, ...], ...]}。

    用 pandas 读，兼容 .xls / .xlsx / .xlsm / .csv。
    每个单元格截断到 500 字符，空行跳过。
    """
    import pandas as pd
    import sys
    from pathlib import Path

    path = Path(file_path)
    suffix = path.suffix.lower()
    sheets: dict[str, list[list[str]]] = {}

    if not path.exists():
        return sheets

    try:
        if suffix == ".csv":
            df = pd.read_csv(path, encoding="utf-8-sig", dtype=str).dropna(how="all")
            cols = [str(c) for c in df.columns]
            rows = [[_safe_cell(v) for v in row] for _, row in df.iterrows()]
            sheets["Sheet1"] = [cols] + rows
            return sheets

        # 不指定 engine，让 pandas 自动选择（xlrd / openpyxl / calamine）
        xls = pd.ExcelFile(path)
        for sheet_name in xls.sheet_names:
            df = pd.read_excel(xls, sheet_name=sheet_name, dtype=str).dropna(how="all")
            if df.empty:
                continue
            cols = [str(c) for c in df.columns]
            rows = [[_safe_cell(v) for v in row] for _, row in df.iterrows()]
            sheets[sheet_name] = [cols] + rows
    except Exception as exc:
        print(f"[engine] _read_excel_sheets failed for {path.name}: {exc}", file=sys.stderr)

    return sheets


def _safe_cell(value: Any) -> str:
    """安全转字符串，截断长文本，去除换行"""
    if value is None:
        return ""
    s = str(value).replace("\n", " ").replace("\r", "")
    if s.lower() == "nan":
        return ""
    return s[:500] if len(s) > 500 else s


def _infer_file_purpose(filename: str) -> str:
    """根据文件名推断文件用途标签"""
    lower = filename.lower()
    if "资产" in lower and "负债" in lower:
        return "资产负债表"
    if "利润" in lower:
        return "利润表"
    if "现金流" in lower or "现金" in lower:
        return "现金流量表"
    if "余额" in lower:
        return "科目余额表"
    if "凭证" in lower:
        return "记账凭证"
    if "明细" in lower:
        return "明细账"
    if "银行" in lower or "流水" in lower:
        return "银行流水"
    if "应收" in lower:
        return "应收账款表"
    if "应付" in lower:
        return "应付账款表"
    if "存货" in lower or "库存" in lower:
        return "存货/库存表"
    if "固定资产" in lower:
        return "固定资产表"
    if "工资" in lower or "薪酬" in lower:
        return "工资薪酬表"
    if "税金" in lower or "税务" in lower:
        return "税金表"
    if "费用" in lower:
        return "费用明细表"
    return "数据文件"


def _build_file_manifest(
    files: list[dict[str, Any]],
    raw_sheets: dict[str, dict[str, list[list[str]]]],
) -> list[dict[str, Any]]:
    """构建文件清单索引——让 LLM 快速了解有哪些数据、每个文件的 Sheet/列/行数。

    返回紧凑的清单，不包含实际数据行。
    """
    manifest: list[dict[str, Any]] = []
    for f in files:
        name = f.get("name", "")
        entry: dict[str, Any] = {
            "name": name,
            "path": f.get("path", ""),
            "type": f.get("type", "unknown"),
            "purpose": _infer_file_purpose(name),
            "sheets": [],
        }
        sheets = raw_sheets.get(name, {})
        for sheet_name, rows in sheets.items():
            header = rows[0] if rows else []
            data_rows = len(rows) - 1 if rows else 0  # 减去表头行
            # 前5行样本（不含表头）
            sample = rows[1:6] if len(rows) > 1 else []
            entry["sheets"].append({
                "name": sheet_name,
                "columns": header,
                "column_count": len(header),
                "data_rows": data_rows,
                "sample_rows": sample,
            })
        manifest.append(entry)
    return manifest


def _compute_summary(
    balance_accounts: list[BalanceAccount],
) -> dict[str, Any]:
    """预计算财务指标汇总：资产/负债/权益总计 + Top20 科目"""
    accounts_data: list[dict[str, Any]] = []
    for acc in balance_accounts:
        code = (acc.account_code or "").strip()
        accounts_data.append({
            "code": code,
            "name": (acc.account_name or "").strip(),
            "ending_debit": acc.ending_debit or 0,
            "ending_credit": acc.ending_credit or 0,
            "period_debit": acc.period_debit or 0,
            "period_credit": acc.period_credit or 0,
        })

    # 按科目编码前缀分类汇总
    def _sum_by_prefix(prefix: str, field: str) -> float:
        return sum(a[field] for a in accounts_data if a["code"].startswith(prefix))  # type: ignore[arg-type]

    total_assets = _sum_by_prefix("1", "ending_debit") - _sum_by_prefix("1", "ending_credit")
    total_liabilities = _sum_by_prefix("2", "ending_credit") - _sum_by_prefix("2", "ending_debit")
    total_equity = _sum_by_prefix("4", "ending_credit") - _sum_by_prefix("4", "ending_debit")
    # 成本类（5开头）期末一般结转为0
    total_cost = _sum_by_prefix("5", "period_debit") - _sum_by_prefix("5", "period_credit")
    total_revenue = _sum_by_prefix("6", "period_debit") - _sum_by_prefix("6", "period_credit")

    # Top 20 科目（按期末余额绝对值排序）
    for a in accounts_data:
        a["ending_balance"] = a["ending_debit"] - a["ending_credit"]
        a["abs_balance"] = abs(a["ending_balance"])
    top20 = sorted(accounts_data, key=lambda a: a["abs_balance"], reverse=True)[:20]
    for a in top20:
        del a["abs_balance"]

    return {
        "total_assets": round(total_assets, 2),
        "total_liabilities": round(total_liabilities, 2),
        "total_equity": round(total_equity, 2),
        "total_cost": round(total_cost, 2),
        "total_revenue": round(total_revenue, 2),
        "account_count": len(accounts_data),
        "top20_accounts": top20,
    }


def _search_raw_sheets(
    raw_sheets: dict[str, dict[str, list[list[str]]]],
    search: str = "",
    filter_file: str = "",
    top_n: int = 50,
) -> dict[str, Any]:
    """在所有原始 Sheet 中全文搜索关键词。

    返回匹配的文件/Sheet/行，按匹配度排序。
    支持：模糊匹配、按文件名过滤。
    """
    results: list[dict[str, Any]] = []
    search_lower = search.lower() if search else ""

    for filename, sheets in raw_sheets.items():
        if filter_file and filter_file.lower() not in filename.lower():
            continue
        for sheet_name, rows in sheets.items():
            if not rows:
                continue
            header = rows[0]
            data_rows = rows[1:] if len(rows) > 1 else []

            if not search_lower:
                # 无搜索词时返回该 Sheet 的前 top_n 行（含表头）
                # 注意：每 Sheet 只取前 top_n，且总结果不超过 top_n * 5
                for i, row in enumerate(data_rows[:top_n]):
                    results.append({
                        "file": filename,
                        "sheet": sheet_name,
                        "row_index": i + 2,  # Excel 行号（1-based + 表头）
                        "data": dict(zip(header, row)),
                    })
                    if len(results) >= top_n * 5:
                        break
                if len(results) >= top_n * 5:
                    break
                continue

            # 有搜索词：逐行匹配
            for i, row in enumerate(data_rows):
                row_text = " ".join(str(c).lower() for c in row)
                if search_lower in row_text:
                    results.append({
                        "file": filename,
                        "sheet": sheet_name,
                        "row_index": i + 2,
                        "data": dict(zip(header, row)),
                        "_match_score": _calc_match_score(search_lower, row_text),
                    })
                    if len(results) >= top_n * 5:  # 内部上限，避免结果爆炸
                        break
            if len(results) >= top_n * 5:
                break
        if len(results) >= top_n * 5:
            break

    # 按匹配分数排序（精确匹配优先）
    if search_lower and results:
        results.sort(key=lambda r: r.get("_match_score", 0), reverse=True)
        for r in results:
            r.pop("_match_score", None)  # 清理内部字段

    displayed = results[:top_n]
    return {
        "search": search,
        "total_matches": len(results),
        "returned": len(displayed),
        "rows": displayed,
    }


def _calc_match_score(search_term: str, row_text: str) -> int:
    """计算匹配分数：完全匹配 > 词首匹配 > 包含匹配"""
    score = 0
    # 每个词独立加分
    for term in search_term.split():
        if term in row_text:
            score += 1
            # 完全匹配整个单元格
            if f" {term} " in f" {row_text} ":
                score += 2
    return score


def save_data_snapshot(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None,
    output_path: str,
    source_files: list[str],
    file_types: dict[str, str] | None = None,
    all_files: list[dict[str, Any]] | None = None,
) -> str:
    """保存导入数据快照为 JSON，供 LLM Function Calling 动态查询。

    包含：科目余额表明细、凭证行、文件清单。
    """
    import json
    from pathlib import Path

    snapshot: dict[str, Any] = {
        "files": [],
        "balance_accounts": [],
        "voucher_lines": [],
    }

    # 文件清单（合并 source_files + all_files，去重）
    types = file_types or {}
    seen_names: set[str] = set()
    all_paths_for_list: list[str] = list(source_files)
    if all_files:
        for finfo in all_files:
            fp = finfo.get("path") or finfo.get("name") or ""
            if fp and fp not in all_paths_for_list:
                all_paths_for_list.append(fp)
    for fp in all_paths_for_list:
        name = Path(fp).name
        if name in seen_names:
            continue
        seen_names.add(name)
        snapshot["files"].append({
            "name": name,
            "path": fp,
            "type": types.get(name, types.get(fp, "unknown")),
        })

    # 科目余额表
    if balance_accounts:
        for acc in balance_accounts:
            snapshot["balance_accounts"].append({
                "code": (acc.account_code or "").strip(),
                "name": (acc.account_name or "").strip(),
                "opening_debit": acc.opening_debit or 0,
                "opening_credit": acc.opening_credit or 0,
                "period_debit": acc.period_debit or 0,
                "period_credit": acc.period_credit or 0,
                "ending_debit": acc.ending_debit or 0,
                "ending_credit": acc.ending_credit or 0,
            })

    # 凭证行（仅保存关键字段，避免文件过大）
    for line in lines:
        snapshot["voucher_lines"].append({
            "voucher_no": (line.voucher_no or "").strip(),
            "voucher_date": str(line.voucher_date or ""),
            "account_code": (line.account_code or "").strip(),
            "account_name": (line.account_name or "").strip(),
            "debit": line.debit_amount or 0,
            "credit": line.credit_amount or 0,
            "summary": (line.summary or "").strip()[:200],
        })

    # ── 原始 Sheet 数据（Python 直接读 Excel，LLM 可看到完整文件内容）──
    raw_sheets: dict[str, dict[str, list[list[str]]]] = {}
    for fp in all_paths_for_list:
        if Path(fp).suffix.lower() in {".xlsx", ".xls", ".xlsm", ".csv"}:
            name = Path(fp).name
            sheets = _read_excel_sheets(fp)
            if sheets:
                raw_sheets[name] = sheets
    if raw_sheets:
        snapshot["raw_sheets"] = raw_sheets

    # ── 文件清单/索引（供 LLM 快速了解有哪些数据可用）──
    snapshot["_manifest"] = _build_file_manifest(snapshot["files"], raw_sheets)

    # ── 预计算汇总（资产/负债/权益总计 + Top20 科目）──
    if balance_accounts:
        snapshot["_summary"] = _compute_summary(balance_accounts)

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(snapshot, f, ensure_ascii=False, indent=2)
    return output_path


# 数据快照内存缓存（避免每次查询都从磁盘加载）
_snapshot_cache: dict[str, dict[str, Any]] = {}


def query_data_snapshot(
    snapshot_path: str,
    source: str = "balance",
    search: str = "",
    filter_code_prefix: str = "",
    aggregate: str = "list",
    aggregate_field: str = "",
    top_n: int = 50,
    order_by: str = "",
    order_dir: str = "desc",
) -> dict[str, Any]:
    """通用数据查询——LLM 自行组合参数查询已保存的数据快照。

    快照数据缓存在内存中，首次加载后后续查询毫秒级响应。
    """
    import json

    # 内存缓存（避免每次查询都从磁盘读大文件）
    if snapshot_path not in _snapshot_cache:
        try:
            import os
            mtime = os.path.getmtime(snapshot_path)
            with open(snapshot_path, "r", encoding="utf-8") as f:
                _snapshot_cache[snapshot_path] = {
                    "data": json.load(f),
                    "mtime": mtime,
                }
        except Exception:
            return {"error": f"数据快照不存在或无法读取：{snapshot_path}"}
    else:
        # 检查文件是否更新
        try:
            import os
            mtime = os.path.getmtime(snapshot_path)
            if mtime != _snapshot_cache[snapshot_path]["mtime"]:
                with open(snapshot_path, "r", encoding="utf-8") as f:
                    _snapshot_cache[snapshot_path] = {
                        "data": json.load(f),
                        "mtime": mtime,
                    }
        except Exception:
            pass  # 文件被删则继续用缓存

    data = _snapshot_cache[snapshot_path]["data"]

    # 选择数据源
    if source == "summary":
        # 预计算汇总——直接返回，无需遍历
        summary = data.get("_summary", {})
        return summary if summary else {"error": "快照中无预计算汇总数据"}
    elif source == "manifest":
        # 文件清单索引——让 LLM 了解有哪些数据可用
        manifest = data.get("_manifest", [])
        return {"total": len(manifest), "files": manifest}
    elif source == "raw":
        # 搜索原始 Sheet 数据——全文本搜索所有 Excel 文件内容
        return _search_raw_sheets(
            data.get("raw_sheets", {}),
            search=search,
            filter_file=filter_code_prefix or "",  # 复用 filter_code_prefix 作为文件名过滤
            top_n=top_n,
        )
    elif source == "balance":
        rows: list[dict[str, Any]] = data.get("balance_accounts", [])
    elif source == "voucher":
        rows = data.get("voucher_lines", [])
    elif source == "files":
        return {"total": len(data.get("files", [])), "files": data.get("files", [])}
    else:
        return {"error": f"未知数据源：{source}，可选 manifest/raw/balance/voucher/files/summary"}

    # 过滤
    if filter_code_prefix:
        rows = [r for r in rows if str(r.get("code", "")).startswith(filter_code_prefix)]
    if search:
        search_lower = search.lower()
        rows = [r for r in rows if
            search_lower in str(r.get("name", "")).lower() or
            search_lower in str(r.get("code", "")).lower() or
            search_lower in str(r.get("voucher_no", "")).lower() or
            search_lower in str(r.get("summary", "")).lower()
        ]

    total = len(rows)

    # 排序
    if order_by:
        reverse = order_dir == "desc"
        try:
            rows.sort(key=lambda r: r.get(order_by, 0) or 0, reverse=reverse)
        except Exception:
            pass  # 排序列不存在则跳过

    # 聚合
    if aggregate == "sum":
        if not aggregate_field:
            return {"error": "聚合模式需要指定 aggregate_field"}
        total_val = sum(r.get(aggregate_field, 0) or 0 for r in rows)
        return {"aggregate": "sum", "field": aggregate_field, "value": round(total_val, 2), "count": total}

    elif aggregate == "count":
        return {"aggregate": "count", "value": total}

    elif aggregate == "list":
        result_rows = rows[:max(1, min(top_n, 200))]
        # 截断大字段
        for r in result_rows:
            if "summary" in r and len(str(r["summary"])) > 100:
                r["summary"] = str(r["summary"])[:100] + "..."
        return {"total": total, "returned": len(result_rows), "rows": result_rows}

    elif aggregate == "top":
        result_rows = rows[:max(1, min(top_n, 200))]
        return {"total": total, "returned": len(result_rows), "rows": result_rows}

    else:
        return {"error": f"未知聚合模式：{aggregate}，可选 sum/count/list/top"}


def _run_rule(
    rule: dict[str, Any],
    lines: list[VoucherLine],
    thresholds: dict[str, Any],
    alias: dict[str, str],
) -> list[Finding]:
    """运行单条规则"""
    func_name = rule.get("function")
    func = RULE_REGISTRY.get(func_name)
    if not func:
        return []

    layer = rule.get("layer", "L1").lower().replace("-", "_")
    params = rule.get("params", {})
    merged_params = _merge_threshold(params, thresholds, layer, rule["rule_id"])

    try:
        return func(lines, merged_params, alias)
    except TypeError as exc:
        # 兼容不同的函数签名
        if "alias" in str(exc):
            return func(lines, merged_params)
        raise


def _iter_rules(rules_data: Any) -> list[dict[str, Any]]:
    """统一的规则迭代器

    兼容：
    - 列表结构 [{rule_id: ...}, ...]
    - 字典结构 {rule_id: {...}, ...}
    - 包裹在 {rules: [...]}/{rules: {...}} 里的结构
    """
    if not rules_data:
        return []
    if isinstance(rules_data, list):
        return [r for r in rules_data if isinstance(r, dict)]
    if isinstance(rules_data, dict):
        # 取 rules 包裹
        if "rules" in rules_data and isinstance(rules_data["rules"], (list, dict)):
            return _iter_rules(rules_data["rules"])
        # 直接 {rule_id: {...}}
        out: list[dict[str, Any]] = []
        for key, value in rules_data.items():
            if isinstance(value, dict):
                v = dict(value)
                v.setdefault("rule_id", key)
                out.append(v)
        return out
    return []


def _merge_threshold(
    params: dict[str, Any],
    thresholds: dict[str, Any],
    layer: str,
    rule_id: str,
) -> dict[str, Any]:
    """合并规则 params 和全局 thresholds，客户级别阈值优先级最高"""
    merged = dict(params)
    layer_cfg = thresholds.get(layer, {})
    if isinstance(layer_cfg, dict):
        # 尝试不同的 key 命名
        for key in (rule_id.lower(), rule_id.lower().replace("-", "_")):
            rule_cfg = layer_cfg.get(key, {})
            if isinstance(rule_cfg, dict):
                for k, v in rule_cfg.items():
                    if k not in merged:
                        merged[k] = v
                break

    # 客户级别阈值覆盖（优先级最高）
    client_override = merged.pop("client_override", None)
    if isinstance(client_override, dict) and "threshold" in client_override:
        client_threshold = client_override["threshold"]
        # 规则主阈值 key 映射（按 rule_id → 对应 params key）
        _THRESHOLD_KEYS: dict[str, str] = {
            "L1-001": "gap_threshold",
            "L1-003": "tolerance",
            "L1-004": "amount_threshold",
            "L1-005": "empty_ratio_threshold",
            "L1-006": "amount_multiple",
            "L2-TAX-G-001": "variance_threshold",
            "L2-IND-MFG-002": "variance_threshold",
            "L2-IND-CON-001": "variance_threshold",
        }
        primary_key = _THRESHOLD_KEYS.get(rule_id)
        if primary_key and primary_key in merged:
            merged[primary_key] = client_threshold

    return merged
