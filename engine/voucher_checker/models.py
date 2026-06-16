from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

Severity = Literal["HIGH", "MEDIUM", "LOW", "INFO"]
FindingStatus = Literal["open", "confirmed", "ignored", "waived", "review_required"]
FindingLayer = Literal["L1", "L2", "L3"]


@dataclass
class Finding:
    finding_id: str
    rule_id: str
    rule_name: str
    severity: Severity
    status: FindingStatus
    evidence: list[str]
    calculation: str
    recommendation: str
    requires_human_review: bool
    layer: FindingLayer = "L1"
    title: str | None = None
    source_refs: list[dict] = field(default_factory=list)
    voucher_no: str | None = None
    voucher_date: str | None = None
    account_name: str | None = None
    amount: float | None = None
    ai_explanation: dict | None = None

    def to_dict(self) -> dict:
        return {
            "finding_id": self.finding_id,
            "rule_id": self.rule_id,
            "rule_name": self.rule_name,
            "layer": self.layer,
            "title": self.title or self.rule_name,
            "severity": self.severity,
            "status": self.status,
            "voucher_no": self.voucher_no,
            "voucher_date": self.voucher_date,
            "account_name": self.account_name,
            "amount": self.amount,
            "source_refs": self.source_refs,
            "evidence": self.evidence,
            "calculation": self.calculation,
            "recommendation": self.recommendation,
            "requires_human_review": self.requires_human_review,
            "ai_explanation": self.ai_explanation,
        }


@dataclass
class CheckReport:
    report_id: str
    created_at: str
    industry: str
    taxpayer_type: str
    accounting_standard: str
    input_files: list[dict]
    score: int
    issues_by_severity: dict[str, int]
    findings: list[Finding] = field(default_factory=list)
    import_errors: list[dict] = field(default_factory=list)
    ai_summary: str | None = None

    def to_dict(self) -> dict:
        return {
            "report_id": self.report_id,
            "created_at": self.created_at,
            "industry": self.industry,
            "taxpayer_type": self.taxpayer_type,
            "accounting_standard": self.accounting_standard,
            "input_files": self.input_files,
            "score": self.score,
            "issues_by_severity": self.issues_by_severity,
            "findings": [finding.to_dict() for finding in self.findings],
            "import_errors": self.import_errors,
            "ai_summary": self.ai_summary,
        }
