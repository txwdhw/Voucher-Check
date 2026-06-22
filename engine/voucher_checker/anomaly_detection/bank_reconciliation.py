"""银行对账工具

提供银行流水与凭证行的匹配/对账辅助函数。
主对账逻辑 R009 在 layer3_hard_rules.py 中实现，此模块提供底层匹配工具。
"""

from __future__ import annotations

from ..importer import VoucherLine
from .models import BankStatementLine


def match_by_amount(
    bank_line: BankStatementLine,
    voucher_lines: list[VoucherLine],
    tolerance: float = 0.01,
) -> list[VoucherLine]:
    """按金额匹配：在凭证行中查找与银行流水金额一致的分录。

    tolerance: 容差（元），默认 0.01 表示精确匹配
    """
    amount = bank_line.amount
    matches: list[VoucherLine] = []
    for line in voucher_lines:
        if (
            abs(line.debit_amount - amount) <= tolerance
            or abs(line.credit_amount - amount) <= tolerance
        ):
            matches.append(line)
    return matches


def match_by_date_and_amount(
    bank_line: BankStatementLine,
    voucher_lines: list[VoucherLine],
    date_tolerance_days: int = 2,
    amount_tolerance: float = 1.0,
) -> list[VoucherLine]:
    """按日期+金额匹配：日期在 N 天内且金额一致。

    这是最常用的匹配模式（银行到账日与管理记账日可能差1-2天）。
    """
    from datetime import date, timedelta

    try:
        bank_date = date.fromisoformat(bank_line.transaction_date[:10])
    except (ValueError, TypeError):
        return []

    amount = bank_line.amount
    matches: list[VoucherLine] = []
    date_range = timedelta(days=date_tolerance_days)

    for line in voucher_lines:
        try:
            line_date = date.fromisoformat(line.voucher_date[:10])
        except (ValueError, TypeError):
            continue

        if abs((line_date - bank_date).days) > date_tolerance_days:
            continue

        if (
            abs(line.debit_amount - amount) <= amount_tolerance
            or abs(line.credit_amount - amount) <= amount_tolerance
        ):
            matches.append(line)

    return matches


def match_by_counterparty(
    bank_line: BankStatementLine,
    voucher_lines: list[VoucherLine],
) -> list[VoucherLine]:
    """按对方户名关键词匹配"""
    counterparty = bank_line.counterparty
    if not counterparty:
        return []

    matches: list[VoucherLine] = []
    for line in voucher_lines:
        if counterparty in line.summary or counterparty in line.account_name:
            matches.append(line)
    return matches


def compute_bank_period_totals(
    statements: list[BankStatementLine],
) -> dict[str, float]:
    """按账号汇总银行流水期间发生额"""
    totals: dict[str, dict[str, float]] = {}
    for s in statements:
        acct = s.bank_account_no
        if acct not in totals:
            totals[acct] = {"debit": 0.0, "credit": 0.0}
        if s.direction == "借方":
            totals[acct]["debit"] += s.amount
        elif s.direction == "贷方":
            totals[acct]["credit"] += s.amount

    # 展平
    result: dict[str, float] = {}
    for acct, amounts in totals.items():
        result[f"{acct}_借方"] = amounts["debit"]
        result[f"{acct}_贷方"] = amounts["credit"]
    return result
