from voucher_checker.importer import VoucherLine
from voucher_checker.rules_l2 import (
    check_business_entity_accounting_standard,
    check_general_vat_revenue_without_output_tax,
    check_manufacturing_cost_chain,
    check_retail_cash_pos,
    check_retail_gift_card,
    check_retail_sales_allowance,
    check_small_scale_filing_period,
    check_small_scale_output_tax_account,
    check_small_scale_price_tax_combined,
    check_small_scale_quarterly_filing,
    check_small_scale_reduced_rate_eligibility,
    check_small_scale_tax_exempt,
    check_small_scale_vat_detail_accounts,
    run_l2_checks,
)


def line(
    row_no: int,
    voucher_no: str,
    account_name: str,
    debit: float,
    credit: float,
    summary: str = "测试",
) -> VoucherLine:
    return VoucherLine(
        row_no=row_no,
        voucher_no=voucher_no,
        voucher_date="2026-06-01",
        summary=summary,
        account_code="",
        account_name=account_name,
        debit_amount=debit,
        credit_amount=credit,
        auxiliary="",
        preparer="",
        source_file="voucher.xlsx",
    )


def test_small_scale_vat_flags_input_output_tax_detail_accounts() -> None:
    findings = check_small_scale_vat_detail_accounts(
        [line(2, "记-001", "应交税费-应交增值税-进项税额", 60, 0)],
        "small_scale_vat",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-001"
    assert findings[0].layer == "L2"
    assert findings[0].severity == "HIGH"
    assert findings[0].source_refs[0]["row_no"] == 2


def test_general_vat_flags_revenue_without_output_tax_account() -> None:
    findings = check_general_vat_revenue_without_output_tax(
        [
            line(2, "记-001", "银行存款", 1000, 0),
            line(3, "记-001", "主营业务收入", 0, 1000),
        ],
        "general_vat",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-002"
    assert findings[0].status == "review_required"
    assert findings[0].amount == 1000


def test_general_vat_skips_tax_exempt_revenue_summary() -> None:
    findings = check_general_vat_revenue_without_output_tax(
        [
            line(2, "记-001", "银行存款", 1000, 0, summary="免税收入"),
            line(3, "记-001", "主营业务收入", 0, 1000, summary="免税收入"),
        ],
        "general_vat",
    )

    assert findings == []


def test_manufacturing_revenue_without_cost_chain_requires_review() -> None:
    findings = check_manufacturing_cost_chain(
        [
            line(2, "记-001", "应收账款", 1000, 0),
            line(3, "记-001", "主营业务收入", 0, 1000),
        ],
        "manufacturing",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-004"
    assert findings[0].severity == "MEDIUM"


def test_business_entity_standard_flags_corporate_profit_accounts() -> None:
    findings = check_business_entity_accounting_standard(
        [line(2, "记-001", "本年利润", 100, 0)],
        "business_entity_standard",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-007"


def test_small_scale_output_tax_account_detects_sales_tax_detail() -> None:
    findings = check_small_scale_output_tax_account(
        [line(2, "记-001", "应交税费-应交增值税-销项税额", 0, 60)],
        "small_scale_vat",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-TAX-S-002"


def test_small_scale_price_tax_combined_flags_separated_vat_account() -> None:
    findings = check_small_scale_price_tax_combined(
        [
            line(2, "记-001", "银行存款", 1030, 0),
            line(3, "记-001", "主营业务收入", 0, 1000),
            line(4, "记-001", "应交税费-应交增值税", 0, 30),
        ],
        "small_scale_vat",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-TAX-S-003"
    assert findings[0].severity == "INFO"


def test_small_scale_reduced_rate_flags_ineligible_business_keyword() -> None:
    findings = check_small_scale_reduced_rate_eligibility(
        [
            line(2, "记-001", "银行存款", 1010, 0, summary="不动产租赁收入减按1%"),
            line(3, "记-001", "主营业务收入", 0, 1000, summary="不动产租赁收入减按1%"),
        ],
        "small_scale_vat",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-TAX-S-004"


def test_small_scale_filing_period_flags_month_end_without_settlement() -> None:
    findings = check_small_scale_filing_period(
        [
            line(2, "记-001", "主营业务收入", 0, 1000, summary="销售收入"),
            line(3, "记-001", "应交税费-应交增值税", 0, 30, summary="销售收入"),
            line(4, "记-002", "银行存款", 100, 0, summary="其他",),
        ],
        "small_scale_vat",
    )

    assert len(findings) == 0

    month_end = line(5, "记-003", "应交税费-应交增值税", 0, 10)
    month_end.voucher_date = "2026-06-30"
    findings = check_small_scale_filing_period([month_end], "small_scale_vat")

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-TAX-S-005"


def test_small_scale_quarterly_filing_skips_when_settlement_keyword_exists() -> None:
    tax_line = line(2, "记-001", "应交税费-应交增值税", 0, 30, summary="销售税费")
    tax_line.voucher_date = "2026-06-30"
    settlement = line(3, "记-002", "应交税费-应交增值税", 30, 0, summary="季度缴纳增值税")
    settlement.voucher_date = "2026-06-30"

    findings = check_small_scale_quarterly_filing([tax_line, settlement], "small_scale_vat")

    assert findings == []


def test_small_scale_tax_exempt_requires_supporting_tax_treatment() -> None:
    findings = check_small_scale_tax_exempt(
        [
            line(2, "记-001", "银行存款", 1000, 0, summary="小微免税销售"),
            line(3, "记-001", "主营业务收入", 0, 1000, summary="小微免税销售"),
        ],
        "small_scale_vat",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-TAX-S-008"


def test_retail_gift_card_requires_advance_receipt_credit() -> None:
    findings = check_retail_gift_card(
        [
            line(2, "记-001", "银行存款", 1000, 0, summary="会员储值卡充值"),
            line(3, "记-001", "主营业务收入", 0, 1000, summary="会员储值卡充值"),
        ],
        "retail",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-IND-RTL-004"


def test_retail_cash_pos_requires_collection_debit() -> None:
    findings = check_retail_cash_pos(
        [
            line(2, "记-001", "应收账款", 1000, 0, summary="门店POS销售"),
            line(3, "记-001", "主营业务收入", 0, 1000, summary="门店POS销售"),
        ],
        "retail",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-IND-RTL-005"


def test_retail_sales_allowance_requires_counterparty_account() -> None:
    findings = check_retail_sales_allowance(
        [
            line(2, "记-001", "主营业务收入", 100, 0, summary="销售折让"),
            line(3, "记-001", "销售折让", 0, 100, summary="销售折让"),
        ],
        "retail",
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L2-IND-RTL-S-006"


def test_run_l2_checks_combines_taxpayer_industry_and_standard_rules() -> None:
    findings = run_l2_checks(
        [
            line(2, "记-001", "应交税费-应交增值税-销项税额", 0, 60),
            line(3, "记-002", "主营业务收入", 0, 1000),
        ],
        industry="manufacturing",
        taxpayer_type="small_scale_vat",
        accounting_standard="enterprise_standard",
    )

    assert {finding.rule_id for finding in findings} == {"L2-001", "L2-TAX-S-002", "L2-004"}
