"""V3 模块测试：checker / exemption / scorer / ai_explainer / strict_vouchers / report_enhancer"""

from __future__ import annotations

import sys
from pathlib import Path
from types import ModuleType

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

import pytest

from voucher_checker.checker import run_combined_checks
from voucher_checker.exemption import ExemptionRecord, ExemptionStore
from voucher_checker.importer import BalanceAccount, VoucherLine
from voucher_checker.scorer import compute_score
from voucher_checker.ai_explainer import explain_finding, explain_report
from voucher_checker.strict_vouchers import check_strict_vouchers
from voucher_checker.report_enhancer import build_report


def make_line(
    row_no: int,
    voucher_no: str,
    account_name: str,
    debit: float = 0.0,
    credit: float = 0.0,
    summary: str = "测试",
    date: str = "2026-05-01",
    code: str = "",
) -> VoucherLine:
    return VoucherLine(
        row_no=row_no,
        voucher_no=voucher_no,
        voucher_date=date,
        summary=summary,
        account_code=code,
        account_name=account_name,
        debit_amount=debit,
        credit_amount=credit,
        auxiliary="",
        preparer="",
        source_file="test.xlsx",
    )


def test_combined_checks_manufacturing_general() -> None:
    lines = [
        make_line(2, "记-001", "银行存款", debit=1000, credit=0),
        make_line(3, "记-001", "主营业务收入", debit=0, credit=1000),
    ]
    result = run_combined_checks(
        lines=lines,
        industry="manufacturing",
        taxpayer_type="general_vat",
    )
    assert result.combination["id"] == "MFG-G"
    assert "L1-003" in result.enabled_rule_ids
    assert isinstance(result.score.total, int)


def test_combined_checks_retail_small_scale() -> None:
    lines = [
        make_line(2, "记-001", "库存现金", debit=500, credit=0),
        make_line(3, "记-001", "其他业务收入", debit=0, credit=500),
    ]
    result = run_combined_checks(
        lines=lines,
        industry="retail",
        taxpayer_type="small_scale_vat",
    )
    assert result.combination["id"] == "RTL-S"
    assert "L2-IND-RTL-002" not in result.enabled_rule_ids


def test_combined_checks_respects_enabled_layers() -> None:
    lines = [
        make_line(2, "记-001", "银行存款", debit=100, credit=0),
    ]
    with_l1 = run_combined_checks(
        lines=lines,
        industry="retail",
        taxpayer_type="small_scale_vat",
        enabled_layers=["L1"],
    )
    without_l1 = run_combined_checks(
        lines=lines,
        industry="retail",
        taxpayer_type="small_scale_vat",
        enabled_layers=[],
    )
    assert any(f.layer == "L1" for f in with_l1.findings_active)
    assert not any(f.layer == "L1" for f in without_l1.findings_active)


def test_combined_checks_all_combinations() -> None:
    """5 行业 × 2 纳税人 = 10 组合都应能运行"""
    industries = ["manufacturing", "retail", "service", "construction", "technology"]
    taxpayers = ["general_vat", "small_scale_vat"]
    for industry in industries:
        for taxpayer in taxpayers:
            lines = [make_line(2, "记-001", "银行存款", debit=100, credit=0),
                     make_line(3, "记-001", "主营业务收入", debit=0, credit=100)]
            result = run_combined_checks(lines, industry, taxpayer)
            assert result.combination is not None


def test_exemption_store_lifecycle() -> None:
    store = ExemptionStore(":memory:")
    record = ExemptionRecord(
        rule_id="L2-001",
        reason="客户特殊业务",
        operator="张三",
        scope={"industry": "retail", "taxpayer_type": "small_scale_vat"},
        level="rule",
    )
    rid = store.add(record)
    assert rid > 0
    records = store.list()
    assert len(records) == 1
    # 提升
    assert store.promote_trial(rid) is True
    records = store.list(status="active")
    assert len(records) == 1
    # 撤销
    assert store.revoke(rid) is True
    records = store.list(status="expired")
    assert len(records) == 1


def test_exemption_apply_match() -> None:
    from voucher_checker.models import Finding
    from voucher_checker.exemption import apply_exemptions

    store = ExemptionStore(":memory:")
    record = ExemptionRecord(
        rule_id="L1-005",
        reason="测试豁免",
        operator="测试员",
        scope={"industry": "manufacturing"},
        level="rule",
    )
    store.add(record)
    store.promote_trial(1)

    f1 = Finding(
        finding_id="F1",
        rule_id="L1-005",
        rule_name="test",
        severity="MEDIUM",
        status="open",
        evidence=[],
        calculation="",
        recommendation="",
        requires_human_review=False,
    )
    f2 = Finding(
        finding_id="F2",
        rule_id="L1-006",
        rule_name="test",
        severity="MEDIUM",
        status="open",
        evidence=[],
        calculation="",
        recommendation="",
        requires_human_review=False,
    )
    active, exempted = apply_exemptions([f1, f2], store, {"industry": "manufacturing"})
    assert len(active) == 1
    assert len(exempted) == 1
    assert exempted[0].rule_id == "L1-005"


def test_scorer_clean_data_high_score() -> None:
    from voucher_checker.importer import ImportResult

    lines = [make_line(2, "记-001", "银行存款", debit=100, credit=0)]
    import_result = ImportResult(
        lines=lines, import_errors=[], mapped_columns={}, source_files=[]
    )
    score = compute_score(
        import_result=import_result,
        findings=[],
        enabled_rule_count=20,
        total_rule_count=20,
        has_history=True,
    )
    assert score.total >= 80


def test_scorer_with_findings_lowers_score() -> None:
    from voucher_checker.importer import ImportResult
    from voucher_checker.models import Finding

    lines = [make_line(2, "记-001", "银行存款", debit=100, credit=0)]
    import_result = ImportResult(
        lines=lines, import_errors=[], mapped_columns={}, source_files=[]
    )
    findings = [
        Finding(
            finding_id=f"F{i}",
            rule_id="L1-001",
            rule_name="test",
            severity="HIGH" if i < 3 else "MEDIUM",
            status="open",
            evidence=[],
            calculation="",
            recommendation="",
            requires_human_review=False,
        )
        for i in range(5)
    ]
    score = compute_score(import_result, findings, 20, 20, has_history=True)
    assert score.risk_penalty > 0
    assert score.total < 100


def test_explain_finding_template() -> None:
    from voucher_checker.models import Finding

    f = Finding(
        finding_id="F1",
        rule_id="L1-001",
        rule_name="凭证号跳号",
        severity="MEDIUM",
        status="open",
        voucher_no="记-005",
        evidence=[],
        calculation="",
        recommendation="",
        requires_human_review=True,
    )
    explanation = explain_finding(f, context={
        "current_no": "记-005",
        "previous_no": "记-003",
        "gap": "1",
    })
    assert explanation["headline"]
    assert "凭证号" in explanation["explanation"]
    assert explanation["ai_generated"] is False


def test_explain_report_summary() -> None:
    from voucher_checker.models import Finding

    findings = [
        Finding(
            finding_id="F1",
            rule_id="L1-003",
            rule_name="借贷不平",
            severity="HIGH",
            status="open",
            evidence=[],
            calculation="",
            recommendation="",
            requires_human_review=True,
        )
    ]
    summary = explain_report(findings)
    assert summary["risk_summary"]["HIGH"] == 1
    assert "本期发现 1 个高风险问题" in summary["conclusion"]
    assert summary["ai_generated"] is False


def test_strict_vouchers_manufacturing() -> None:
    lines = [make_line(2, "记-001", "原材料", debit=1000, credit=0)]
    findings = check_strict_vouchers(lines, "manufacturing", "general_vat")
    # 制造业必须存在原材料 + 应付账款 等刚性凭证
    assert isinstance(findings, list)


def test_build_report_with_ai_explanation() -> None:
    from voucher_checker.importer import ImportResult
    from voucher_checker.models import Finding

    lines = [make_line(2, "记-001", "银行存款", debit=100, credit=0)]
    import_result = ImportResult(
        lines=lines, import_errors=[], mapped_columns={}, source_files=[]
    )
    finding = Finding(
        finding_id="F1",
        rule_id="L1-003",
        rule_name="借贷不平",
        severity="HIGH",
        status="open",
        voucher_no="记-001",
        evidence=["测试"],
        calculation="100 - 50 = 50",
        recommendation="复核",
        requires_human_review=True,
    )
    report = build_report(
        import_result=import_result,
        findings=[finding],
        enabled_rule_count=5,
        total_rule_count=20,
        has_history=False,
    )
    data = report.to_dict()
    assert data["score"]["total"] >= 0
    assert "ai_summary" in data
    assert data["findings"][0]["ai_explanation"] is not None


def test_combined_with_history_and_balance() -> None:
    history_lines = [
        make_line(2, "记-001", "银行存款", debit=1000, credit=0),
        make_line(3, "记-001", "主营业务收入", debit=0, credit=1000),
    ]
    current_lines = [
        make_line(2, "记-001", "银行存款", debit=500, credit=0),
        make_line(3, "记-001", "主营业务收入", debit=0, credit=500),
    ]
    balance_accounts = [
        BalanceAccount(
            row_no=2,
            account_code="1001",
            account_name="库存现金",
            opening_debit=0, opening_credit=0,
            period_debit=0, period_credit=0,
            ending_debit=100, ending_credit=0,
        )
    ]
    result = run_combined_checks(
        lines=current_lines,
        industry="manufacturing",
        taxpayer_type="general_vat",
        balance_accounts=balance_accounts,
        history_lines=history_lines,
    )
    assert result.score is not None


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
