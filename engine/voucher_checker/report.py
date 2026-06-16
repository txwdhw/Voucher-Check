from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from .models import CheckReport, Finding
from .importer import ImportResult


def build_demo_report(params: dict[str, Any]) -> dict[str, Any]:
    files = params.get("files") or []
    industry = params.get("industry") or "manufacturing"
    taxpayer_type = params.get("taxpayerType") or "general_vat"
    accounting_standard = params.get("accountingStandard") or "enterprise_standard"

    findings = [
        Finding(
            finding_id="F-L1-003-001",
            rule_id="L1-003",
            rule_name="借贷平衡检查",
            severity="HIGH",
            status="open",
            voucher_no="记-024",
            voucher_date="2026-06-12",
            account_name="主营业务收入",
            amount=1280.0,
            evidence=["凭证 记-024 借方合计 12,800.00，贷方合计 11,520.00。"],
            calculation="借贷差额 = 12,800.00 - 11,520.00 = 1,280.00，超过 0.01 阈值。",
            recommendation="复核该凭证是否漏录税费、应收账款或收入科目分录。",
            requires_human_review=True,
        ),
        Finding(
            finding_id="F-L2-002-001",
            rule_id="L2-002",
            rule_name="折旧专项检查",
            severity="HIGH",
            status="open",
            account_name="固定资产",
            evidence=["余额表存在固定资产期末余额，但本期未识别到累计折旧贷方发生额。"],
            calculation="固定资产余额 > 0 且累计折旧本期贷方发生额 = 0。",
            recommendation="确认当月是否应计提折旧；如需计提，补录折旧费用借方和累计折旧贷方。",
            requires_human_review=True,
        ),
        Finding(
            finding_id="F-L1-005-001",
            rule_id="L1-005",
            rule_name="摘要完整性检查",
            severity="MEDIUM",
            status="open",
            evidence=["抽样发现部分分录摘要为空。"],
            calculation="空摘要占比超过 5% 的内控阈值。",
            recommendation="补充摘要，确保凭证业务背景可追溯。",
            requires_human_review=False,
        ),
    ]

    issues = {"HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0}
    for finding in findings:
        issues[finding.severity] += 1

    score = max(0, 100 - issues["HIGH"] * 12 - issues["MEDIUM"] * 5 - issues["LOW"] * 2)

    report_dict = CheckReport(
        report_id=datetime.now(timezone.utc).strftime("R%Y%m%d%H%M%S"),
        created_at=datetime.now(timezone.utc).isoformat(),
        industry=industry,
        taxpayer_type=taxpayer_type,
        accounting_standard=accounting_standard,
        input_files=files,
        score=score,
        issues_by_severity=issues,
        findings=findings,
        import_errors=[],
        ai_summary=None,
    ).to_dict()
    report_dict["markdown_report"] = generate_markdown_report(report_dict)
    return report_dict


def build_check_report(
    params: dict[str, Any],
    import_result: ImportResult,
    findings: list[Finding],
) -> dict[str, Any]:
    files = params.get("files") or []
    industry = params.get("industry") or "manufacturing"
    taxpayer_type = params.get("taxpayerType") or "general_vat"
    accounting_standard = params.get("accountingStandard") or "enterprise_standard"
    issues = {"HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0}

    for finding in findings:
        issues[finding.severity] += 1

    score = max(0, 100 - issues["HIGH"] * 12 - issues["MEDIUM"] * 5 - issues["LOW"] * 2)
    import_errors = list(import_result.import_errors)

    if not import_result.lines and not import_errors:
        import_errors.append({"message": "未读取到可检查的凭证分录。"})

    report_dict = CheckReport(
        report_id=datetime.now(timezone.utc).strftime("R%Y%m%d%H%M%S"),
        created_at=datetime.now(timezone.utc).isoformat(),
        industry=industry,
        taxpayer_type=taxpayer_type,
        accounting_standard=accounting_standard,
        input_files=files,
        score=score if not import_errors else min(score, 60),
        issues_by_severity=issues,
        findings=findings,
        import_errors=import_errors,
        ai_summary=None,
    ).to_dict()
    report_dict["markdown_report"] = generate_markdown_report(report_dict)
    return report_dict


def generate_markdown_report(report: dict[str, Any]) -> str:
    issues = report.get("issues_by_severity") or {}
    findings = report.get("findings") or []
    import_errors = report.get("import_errors") or []
    input_files = report.get("input_files") or []

    lines = [
        "# 凭证检查报告",
        "",
        "## 一、检查概览",
        "",
        f"- 报告编号：{report.get('report_id', '')}",
        f"- 生成时间：{report.get('created_at', '')}",
        f"- 行业：{report.get('industry', '')}",
        f"- 纳税人类型：{format_taxpayer_type(report.get('taxpayer_type', 'general_vat'))}",
        f"- 会计准则/制度：{format_accounting_standard(report.get('accounting_standard', 'enterprise_standard'))}",
        f"- 完整性评分：{report.get('score', 0)}/100",
        f"- 风险统计：高 {issues.get('HIGH', 0)}，中 {issues.get('MEDIUM', 0)}，低 {issues.get('LOW', 0)}，提示 {issues.get('INFO', 0)}",
        "",
    ]

    lines.extend(render_input_files(input_files))
    lines.extend(render_import_errors(import_errors))
    lines.extend(render_finding_summary(findings))
    lines.extend(render_finding_details(findings))
    lines.extend(render_review_actions(findings, import_errors))

    return "\n".join(lines).strip() + "\n"


def render_input_files(input_files: list[dict[str, Any]]) -> list[str]:
    lines = ["## 二、输入文件", ""]
    if not input_files:
        return lines + ["- 未记录输入文件。", ""]

    for file_info in input_files:
        name = file_info.get("name") or file_info.get("path") or "未命名文件"
        file_type = file_info.get("type") or "unknown"
        path = file_info.get("path") or ""
        lines.append(f"- `{file_type}` {name}  ")
        if path:
            lines.append(f"  路径：`{path}`")
    lines.append("")
    return lines


def render_import_errors(import_errors: list[dict[str, Any]]) -> list[str]:
    lines = ["## 三、导入问题", ""]
    if not import_errors:
        return lines + ["- 未发现导入错误。", ""]

    for error in import_errors:
        location = f"第 {error['row']} 行" if error.get("row") else "文件级"
        field = f" 字段：{error['field']}" if error.get("field") else ""
        lines.append(f"- {location}{field}：{error.get('message', '')}")
    lines.append("")
    return lines


def render_finding_summary(findings: list[dict[str, Any]]) -> list[str]:
    lines = ["## 四、问题清单", ""]
    if not findings:
        return lines + ["- 当前规则范围内未发现异常。", ""]

    lines.extend(
        [
            "| 序号 | 层级 | 严重程度 | 规则 | 问题 | 凭证/科目 |",
            "|---:|---|---|---|---|---|",
        ]
    )
    for index, finding in enumerate(findings, start=1):
        subject = finding.get("voucher_no") or finding.get("account_name") or "-"
        lines.append(
            "| {index} | {layer} | {severity} | {rule_id} | {title} | {subject} |".format(
                index=index,
                layer=finding.get("layer") or infer_layer_from_rule_id(finding.get("rule_id", "")),
                severity=finding.get("severity", ""),
                rule_id=finding.get("rule_id", ""),
                title=escape_table_text(finding.get("title") or finding.get("rule_name") or ""),
                subject=escape_table_text(subject),
            )
        )
    lines.append("")
    return lines


def render_finding_details(findings: list[dict[str, Any]]) -> list[str]:
    lines = ["## 五、证据链明细", ""]
    if not findings:
        return lines + ["- 无需列示。", ""]

    for index, finding in enumerate(findings, start=1):
        title = finding.get("title") or finding.get("rule_name") or finding.get("rule_id") or f"问题 {index}"
        lines.extend(
            [
                f"### {index}. {title}",
                "",
                f"- 规则 ID：{finding.get('rule_id', '')}",
                f"- 层级：{finding.get('layer') or infer_layer_from_rule_id(finding.get('rule_id', ''))}",
                f"- 严重程度：{finding.get('severity', '')}",
                f"- 状态：{finding.get('status', '')}",
            ]
        )
        if finding.get("voucher_no"):
            lines.append(f"- 凭证号：{finding.get('voucher_no')}")
        if finding.get("voucher_date"):
            lines.append(f"- 凭证日期：{finding.get('voucher_date')}")
        if finding.get("account_name"):
            lines.append(f"- 科目：{finding.get('account_name')}")
        if finding.get("amount") is not None:
            lines.append(f"- 金额：{finding.get('amount'):,.2f}")

        lines.extend(["", "**证据：**"])
        for evidence in finding.get("evidence") or []:
            lines.append(f"- {evidence}")

        lines.extend(["", "**计算过程：**", "", finding.get("calculation") or "未提供。", ""])

        refs = finding.get("source_refs") or []
        if refs:
            lines.extend(["**来源定位：**", ""])
            for ref in refs[:10]:
                location = []
                if ref.get("source_file"):
                    location.append(f"文件 `{ref['source_file']}`")
                if ref.get("row_no"):
                    location.append(f"第 {ref['row_no']} 行")
                if ref.get("voucher_no"):
                    location.append(f"凭证 {ref['voucher_no']}")
                if ref.get("account_name"):
                    location.append(f"科目 {ref['account_name']}")
                lines.append(f"- {'，'.join(location)}")
            lines.append("")

        lines.extend(["**复核建议：**", "", finding.get("recommendation") or "请结合原始凭证和业务背景复核。", ""])

    return lines


def render_review_actions(findings: list[dict[str, Any]], import_errors: list[dict[str, Any]]) -> list[str]:
    lines = ["## 六、建议处理顺序", ""]
    if import_errors:
        lines.append("1. 先修正导入错误，确保字段、日期和金额被正确识别。")
    high_count = sum(1 for finding in findings if finding.get("severity") == "HIGH")
    medium_count = sum(1 for finding in findings if finding.get("severity") == "MEDIUM")
    if high_count:
        lines.append(f"{len(lines) - 1}. 优先复核 {high_count} 个高风险问题，尤其是借贷不平、缺失凭证和重大金额异常。")
    if medium_count:
        lines.append(f"{len(lines) - 1}. 复核 {medium_count} 个中风险问题，确认是否需要补充资料或调整凭证。")
    if not import_errors and not findings:
        lines.append("1. 当前规则范围内未发现异常，可结合业务背景继续执行 L2/L3 复核。")
    lines.append("")
    return lines


def infer_layer_from_rule_id(rule_id: str) -> str:
    if rule_id.startswith(("L1", "F-L1")):
        return "L1"
    if rule_id.startswith(("L2", "F-L2")):
        return "L2"
    if rule_id.startswith(("L3", "F-L3")):
        return "L3"
    return ""


def escape_table_text(value: Any) -> str:
    return str(value).replace("|", "\\|").replace("\n", " ")


def format_taxpayer_type(value: Any) -> str:
    labels = {
        "general_vat": "一般纳税人",
        "small_scale_vat": "小规模纳税人",
        "non_vat": "非增值税纳税主体",
    }
    return labels.get(str(value), str(value))


def format_accounting_standard(value: Any) -> str:
    labels = {
        "enterprise_standard": "企业会计准则",
        "small_business_standard": "小企业会计准则",
        "business_entity_standard": "事业单位会计制度",
    }
    return labels.get(str(value), str(value))
