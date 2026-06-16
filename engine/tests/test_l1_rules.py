from voucher_checker.importer import VoucherLine
from voucher_checker.rules_l1 import (
    check_amount_direction,
    check_non_contiguous_voucher_no,
    check_same_voucher_date_consistency,
    check_single_line_voucher,
    check_voucher_date_order,
    check_voucher_sequence,
    debit_credit_difference,
    is_unbalanced,
)


def line(
    row_no: int,
    voucher_no: str,
    debit: float,
    credit: float,
    voucher_date: str = "2026-06-01",
    account_name: str = "银行存款",
) -> VoucherLine:
    return VoucherLine(
        row_no=row_no,
        voucher_no=voucher_no,
        voucher_date=voucher_date,
        summary="测试",
        account_code="",
        account_name=account_name,
        debit_amount=debit,
        credit_amount=credit,
        auxiliary="",
        preparer="",
        source_file="voucher.xlsx",
    )


def test_debit_credit_difference_rounds_to_cents() -> None:
    assert debit_credit_difference(100.006, 80.0) == 20.01


def test_is_unbalanced_respects_tolerance() -> None:
    assert is_unbalanced(100.02, 100.0)
    assert not is_unbalanced(100.004, 100.0)


def test_check_voucher_sequence_detects_gap() -> None:
    findings = check_voucher_sequence(
        [
            line(2, "记-001", 100, 0),
            line(3, "记-001", 0, 100),
            line(4, "记-003", 200, 0),
            line(5, "记-003", 0, 200),
        ]
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L1-001"
    assert findings[0].layer == "L1"
    assert findings[0].source_refs[0]["voucher_no"] == "记-003"


def test_check_non_contiguous_voucher_no_detects_reappeared_number() -> None:
    findings = check_non_contiguous_voucher_no(
        [
            line(2, "记-001", 100, 0),
            line(3, "记-002", 200, 0),
            line(4, "记-001", 0, 100),
        ]
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L1-001R"


def test_check_voucher_date_order_detects_reverse_date() -> None:
    findings = check_voucher_date_order(
        [
            line(2, "记-001", 100, 0, voucher_date="2026-06-02"),
            line(3, "记-002", 200, 0, voucher_date="2026-06-01"),
        ]
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L1-002"


def test_check_same_voucher_date_consistency_detects_multiple_dates() -> None:
    findings = check_same_voucher_date_consistency(
        [
            line(2, "记-001", 100, 0, voucher_date="2026-06-01"),
            line(3, "记-001", 0, 100, voucher_date="2026-06-02"),
        ]
    )

    assert len(findings) == 1
    assert findings[0].rule_id == "L1-002D"


def test_check_single_line_voucher_detects_single_entry() -> None:
    findings = check_single_line_voucher([line(2, "记-001", 100, 0)])

    assert len(findings) == 1
    assert findings[0].rule_id == "L1-004"


def test_check_amount_direction_detects_zero_and_double_sided_amounts() -> None:
    findings = check_amount_direction(
        [
            line(2, "记-001", 0, 0),
            line(3, "记-002", 100, 20),
        ]
    )

    assert [finding.rule_id for finding in findings] == ["L1-006", "L1-006"]
