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


def save_data_snapshot(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None,
    output_path: str,
    source_files: list[str],
    file_types: dict[str, str] | None = None,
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

    # 文件清单
    types = file_types or {}
    for fp in source_files:
        name = Path(fp).name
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

    # ── 预计算关键财务指标（供 LLM 直接查询，无需遍历明细）──
    summary: dict[str, Any] = {
        "balance_sheet": {},
        "key_accounts": [],
        "top_debit_accounts": [],
        "top_credit_accounts": [],
    }

    if balance_accounts:
        # 按编码第1位分类汇总
        total_assets = 0.0
        total_liabilities = 0.0
        total_equity = 0.0
        account_list: list[dict[str, Any]] = []

        for acc in balance_accounts:
            code = (acc.account_code or "").strip()
            name = (acc.account_name or "").strip()
            if not code or len(code) < 1:
                continue
            prefix = code[0]
            ending_debit = acc.ending_debit or 0
            ending_credit = acc.ending_credit or 0

            if prefix == "1":
                total_assets += ending_debit - ending_credit
            elif prefix == "2":
                total_liabilities += ending_credit - ending_debit
            elif prefix == "4":
                total_equity += ending_credit - ending_debit

            # 构建科目摘要（仅1级科目）
            if len(code) == 4:
                net = ending_debit - ending_credit if prefix == "1" else ending_credit - ending_debit
                account_list.append({
                    "code": code,
                    "name": name,
                    "ending_debit": ending_debit,
                    "ending_credit": ending_credit,
                    "net_balance": round(net, 2),
                })

        summary["balance_sheet"] = {
            "assets_total": round(total_assets, 2),
            "liabilities_total": round(total_liabilities, 2),
            "equity_total": round(total_equity, 2),
            "is_balanced": abs(total_assets - (total_liabilities + total_equity)) < 0.01,
            "difference": round(total_assets - (total_liabilities + total_equity), 2),
        }

        # 前10大科目（按净值绝对值）
        sorted_accounts = sorted(account_list, key=lambda a: abs(a["net_balance"]), reverse=True)
        summary["key_accounts"] = sorted_accounts[:20]

        # 借方/贷方Top10
        summary["top_debit_accounts"] = sorted(account_list, key=lambda a: a["ending_debit"], reverse=True)[:10]
        summary["top_credit_accounts"] = sorted(account_list, key=lambda a: a["ending_credit"], reverse=True)[:10]

    snapshot["_summary"] = summary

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
    elif source == "balance":
        rows: list[dict[str, Any]] = data.get("balance_accounts", [])
    elif source == "voucher":
        rows = data.get("voucher_lines", [])
    elif source == "files":
        return {"total": len(data.get("files", [])), "files": data.get("files", [])}
    else:
        return {"error": f"未知数据源：{source}，可选 balance/voucher/files"}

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
