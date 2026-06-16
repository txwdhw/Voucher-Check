"""通用工具函数

包括：关键词匹配、文本归一化、ID 生成、源引用等。
"""

from __future__ import annotations

import re
from collections import defaultdict
from typing import Any, Iterable

from .importer import VoucherLine
from .models import Finding


def contains_any(value: str, keywords: Iterable[str]) -> bool:
    """value 是否包含 keywords 中任一关键词"""
    return any(keyword in value for keyword in keywords)


def contains_all(value: str, keywords: Iterable[str]) -> bool:
    """value 是否包含 keywords 中所有关键词"""
    return all(keyword in value for keyword in keywords)


def join_text(lines: Iterable[VoucherLine]) -> str:
    """拼接所有行的摘要和科目名"""
    return " ".join(f"{line.summary} {line.account_name}" for line in lines)


def join_account_names(lines: Iterable[VoucherLine]) -> str:
    return " ".join(line.account_name for line in lines)


def join_summaries(lines: Iterable[VoucherLine]) -> str:
    return " ".join(line.summary for line in lines)


def group_by_voucher(lines: list[VoucherLine]) -> dict[str, list[VoucherLine]]:
    grouped: dict[str, list[VoucherLine]] = defaultdict(list)
    for line in lines:
        grouped[line.voucher_no].append(line)
    return dict(grouped)


def group_by_account(lines: list[VoucherLine]) -> dict[str, list[VoucherLine]]:
    grouped: dict[str, list[VoucherLine]] = defaultdict(list)
    for line in lines:
        grouped[line.account_name].append(line)
    return dict(grouped)


def has_revenue(lines: Iterable[VoucherLine], revenue_keywords: Iterable[str]) -> bool:
    """是否存在收入类贷方分录"""
    return any(
        line.credit_amount > 0 and contains_any(line.account_name, revenue_keywords)
        for line in lines
    )


def source_refs(lines: list[VoucherLine]) -> list[dict[str, Any]]:
    """生成 source_refs 列表"""
    return [
        {
            "source_file": line.source_file,
            "row_no": line.row_no,
            "voucher_no": line.voucher_no,
            "voucher_date": line.voucher_date,
            "account_name": line.account_name,
        }
        for line in lines
    ]


def row_list(lines: list[VoucherLine]) -> str:
    return ", ".join(str(line.row_no) for line in lines)


def is_red_ink_voucher(lines: list[VoucherLine]) -> bool:
    """判断是否是红字冲销凭证"""
    for line in lines:
        if line.debit_amount < 0 or line.credit_amount < 0:
            return True
        if "红字" in line.summary or "冲销" in line.summary:
            return True
    return False


def safe_round(value: float, digits: int = 2) -> float:
    return round(value, digits)


def parse_voucher_number(voucher_no: str) -> tuple[str, int] | None:
    """解析凭证号，分离前缀和数字"""
    match = re.match(r"^(.*?)(\d+)$", voucher_no.strip())
    if not match:
        return None
    return match.group(1), int(match.group(2))


def format_amount(value: float) -> str:
    return f"{value:,.2f}"


def build_finding(
    finding_id: str,
    rule_id: str,
    rule_name: str,
    severity: str,
    evidence: list[str],
    calculation: str,
    recommendation: str,
    title: str | None = None,
    layer: str = "L1",
    status: str = "open",
    voucher_no: str | None = None,
    voucher_date: str | None = None,
    account_name: str | None = None,
    amount: float | None = None,
    requires_human_review: bool = True,
    source_refs_list: list[dict[str, Any]] | None = None,
) -> Finding:
    """构造 Finding 的便捷函数"""
    return Finding(
        finding_id=finding_id,
        rule_id=rule_id,
        rule_name=rule_name,
        severity=severity,  # type: ignore[arg-type]
        status=status,  # type: ignore[arg-type]
        layer=layer,  # type: ignore[arg-type]
        title=title or rule_name,
        evidence=evidence,
        calculation=calculation,
        recommendation=recommendation,
        requires_human_review=requires_human_review,
        source_refs=source_refs_list or [],
        voucher_no=voucher_no,
        voucher_date=voucher_date,
        account_name=account_name,
        amount=amount,
    )
