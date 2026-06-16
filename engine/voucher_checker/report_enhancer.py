"""报告增强

提供：
1. 按凭证、科目、规则三个维度分组
2. 完整性评分
3. 解释层（模板化）
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from typing import Any

from .ai_explainer import explain_finding, explain_report
from .importer import ImportResult
from .models import Finding
from .scorer import ScoreBreakdown, compute_score


@dataclass
class Report:
    """完整检查报告"""
    client: dict[str, Any]
    import_summary: dict[str, Any]
    score: ScoreBreakdown
    findings: list[Finding]
    findings_by_severity: dict[str, list[Finding]]
    findings_by_rule: dict[str, list[Finding]]
    findings_by_voucher: dict[str, list[Finding]]
    ai_summary: dict[str, Any]
    metadata: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "client": self.client,
            "import_summary": self.import_summary,
            "score": self.score.to_dict(),
            "findings": [f.to_dict() for f in self.findings],
            "findings_by_severity": {
                sev: [f.to_dict() for f in items]
                for sev, items in self.findings_by_severity.items()
            },
            "findings_by_rule": {
                rid: [f.to_dict() for f in items]
                for rid, items in self.findings_by_rule.items()
            },
            "findings_by_voucher": {
                vno: [f.to_dict() for f in items]
                for vno, items in self.findings_by_voucher.items()
            },
            "ai_summary": self.ai_summary,
            "metadata": self.metadata,
        }


def build_report(
    import_result: ImportResult,
    findings: list[Finding],
    client: dict[str, Any] | None = None,
    enabled_rule_count: int = 0,
    total_rule_count: int = 0,
    has_history: bool = False,
    metadata: dict[str, Any] | None = None,
) -> Report:
    """生成完整报告"""
    score = compute_score(
        import_result=import_result,
        findings=findings,
        enabled_rule_count=enabled_rule_count,
        total_rule_count=total_rule_count,
        has_history=has_history,
    )

    # 按严重等级分组
    by_severity: dict[str, list[Finding]] = defaultdict(list)
    for f in findings:
        by_severity[f.severity].append(f)

    # 按规则分组
    by_rule: dict[str, list[Finding]] = defaultdict(list)
    for f in findings:
        by_rule[f.rule_id].append(f)

    # 按凭证分组
    by_voucher: dict[str, list[Finding]] = defaultdict(list)
    for f in findings:
        if f.voucher_no:
            by_voucher[f.voucher_no].append(f)

    # AI 摘要
    ai_summary = explain_report(findings)

    # 给每条 finding 附解释
    for f in findings:
        if not f.to_dict().get("ai_explanation"):
            f.ai_explanation = explain_finding(f)

    return Report(
        client=client or {},
        import_summary={
            "total_lines": len(import_result.lines),
            "import_errors": import_result.import_errors,
            "source_files": import_result.source_files,
        },
        score=score,
        findings=findings,
        findings_by_severity=dict(by_severity),
        findings_by_rule=dict(by_rule),
        findings_by_voucher=dict(by_voucher),
        ai_summary=ai_summary,
        metadata=metadata or {},
    )
