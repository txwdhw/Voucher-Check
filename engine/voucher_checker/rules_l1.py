from __future__ import annotations

import re
from collections import defaultdict
from datetime import date

from .importer import VoucherLine
from .models import Finding


def debit_credit_difference(total_debit: float, total_credit: float) -> float:
    return round(total_debit - total_credit, 2)


def is_unbalanced(total_debit: float, total_credit: float, tolerance: float = 0.01) -> bool:
    return abs(debit_credit_difference(total_debit, total_credit)) > tolerance


def check_voucher_sequence(lines: list[VoucherLine], severity: str = "LOW") -> list[Finding]:
    ordered_vouchers = unique_vouchers_in_order(lines)
    parsed = [(voucher_no, parse_voucher_number(voucher_no)) for voucher_no in ordered_vouchers]
    parsed = [(voucher_no, result) for voucher_no, result in parsed if result is not None]
    if len(parsed) < 2:
        return []

    findings: list[Finding] = []
    for index, ((previous_no, previous), (current_no, current)) in enumerate(zip(parsed, parsed[1:]), start=1):
        previous_prefix, previous_number = previous
        current_prefix, current_number = current
        if previous_prefix != current_prefix:
            continue
        gap = current_number - previous_number
        if gap <= 1:
            continue

        current_lines = [line for line in lines if line.voucher_no == current_no]
        findings.append(
            Finding(
                finding_id=f"F-L1-001-{index:03d}",
                rule_id="L1-001",
                rule_name="凭证号连续性检查",
                title="凭证号存在跳号",
                layer="L1",
                severity=severity,
                status="open",
                voucher_no=current_no,
                voucher_date=current_lines[0].voucher_date if current_lines else None,
                evidence=[f"凭证号从 {previous_no} 跳到 {current_no}，中间缺少 {gap - 1} 个编号。"],
                calculation=f"{current_number} - {previous_number} = {gap}，大于连续编号允许间隔 1。",
                recommendation="复核凭证导出范围是否完整，或确认中间凭证号是否作废、删除、未导出。",
                requires_human_review=True,
                source_refs=source_refs(current_lines),
            )
        )

    return findings


def check_non_contiguous_voucher_no(lines: list[VoucherLine]) -> list[Finding]:
    seen: set[str] = set()
    closed: set[str] = set()
    current_no = ""
    repeated: dict[str, list[VoucherLine]] = defaultdict(list)

    for line in lines:
        if line.voucher_no != current_no:
            if current_no:
                closed.add(current_no)
            current_no = line.voucher_no
        if line.voucher_no in closed:
            repeated[line.voucher_no].append(line)
        seen.add(line.voucher_no)

    findings: list[Finding] = []
    for index, (voucher_no, repeated_lines) in enumerate(repeated.items(), start=1):
        findings.append(
            Finding(
                finding_id=f"F-L1-001R-{index:03d}",
                rule_id="L1-001R",
                rule_name="凭证号非连续重复检查",
                title="同一凭证号在明细中非连续出现",
                layer="L1",
                severity="LOW",
                status="open",
                voucher_no=voucher_no,
                voucher_date=repeated_lines[0].voucher_date,
                evidence=[f"凭证号 {voucher_no} 在文件中分散出现，后续行号示例：{row_list(repeated_lines)}。"],
                calculation="同一凭证号正常应连续成组出现；该凭证号在其他凭证号之后再次出现。",
                recommendation="复核原始文件排序、导出逻辑，确认是否存在重复导出或凭证号录入异常。",
                requires_human_review=True,
                source_refs=source_refs(repeated_lines),
            )
        )

    return findings


def check_voucher_date_order(lines: list[VoucherLine]) -> list[Finding]:
    findings: list[Finding] = []
    ordered_first_lines: list[VoucherLine] = []
    seen: set[str] = set()
    for line in lines:
        if line.voucher_no in seen:
            continue
        seen.add(line.voucher_no)
        ordered_first_lines.append(line)

    previous_line: VoucherLine | None = None
    previous_date: date | None = None
    for index, line in enumerate(ordered_first_lines, start=1):
        current_date = parse_iso_date(line.voucher_date)
        if current_date is None:
            continue
        if previous_date is not None and previous_line is not None and current_date < previous_date:
            findings.append(
                Finding(
                    finding_id=f"F-L1-002-{index:03d}",
                    rule_id="L1-002",
                    rule_name="日期顺序检查",
                    title="凭证日期早于前一张凭证",
                    layer="L1",
                    severity="LOW",
                    status="open",
                    voucher_no=line.voucher_no,
                    voucher_date=line.voucher_date,
                    evidence=[
                        f"凭证 {previous_line.voucher_no} 日期为 {previous_line.voucher_date}，后续凭证 {line.voucher_no} 日期为 {line.voucher_date}。"
                    ],
                    calculation=f"{line.voucher_date} 早于前一张凭证日期 {previous_line.voucher_date}。",
                    recommendation="复核凭证日期或凭证排序，确认是否存在跨期录入、补录或导出排序异常。",
                    requires_human_review=True,
                    source_refs=source_refs([previous_line, line]),
                )
            )
        previous_line = line
        previous_date = current_date

    return findings


def check_same_voucher_date_consistency(lines: list[VoucherLine]) -> list[Finding]:
    grouped = group_by_voucher(lines)
    findings: list[Finding] = []

    for index, (voucher_no, voucher_lines) in enumerate(grouped.items(), start=1):
        dates = sorted({line.voucher_date for line in voucher_lines if line.voucher_date})
        if len(dates) <= 1:
            continue
        findings.append(
            Finding(
                finding_id=f"F-L1-002D-{index:03d}",
                rule_id="L1-002D",
                rule_name="同一凭证日期一致性检查",
                title="同一凭证存在多个日期",
                layer="L1",
                severity="LOW",
                status="open",
                voucher_no=voucher_no,
                voucher_date=dates[0],
                evidence=[f"凭证 {voucher_no} 下存在多个日期：{', '.join(dates)}。"],
                calculation=f"同一凭证号下识别到 {len(dates)} 个不同日期。",
                recommendation="复核凭证号或日期字段，确认是否把不同凭证合并到同一凭证号。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines),
            )
        )

    return findings


def check_debit_credit_balance(lines: list[VoucherLine]) -> list[Finding]:
    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        total_debit = round(sum(line.debit_amount for line in voucher_lines), 2)
        total_credit = round(sum(line.credit_amount for line in voucher_lines), 2)

        if not is_unbalanced(total_debit, total_credit):
            continue

        diff = debit_credit_difference(total_debit, total_credit)
        first_line = voucher_lines[0]
        findings.append(
            Finding(
                finding_id=f"F-L1-003-{index:03d}",
                rule_id="L1-003",
                rule_name="借贷平衡检查",
                title="单张凭证借贷不平",
                layer="L1",
                severity="HIGH",
                status="open",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                amount=abs(diff),
                evidence=[f"凭证 {voucher_no} 借方合计 {total_debit:,.2f}，贷方合计 {total_credit:,.2f}。"],
                calculation=f"借贷差额 = {total_debit:,.2f} - {total_credit:,.2f} = {diff:,.2f}，超过 0.01 阈值。",
                recommendation="复核该凭证是否漏录分录、方向录反或金额录错。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines),
            )
        )

    return findings


def check_single_line_voucher(lines: list[VoucherLine], industry: str = "manufacturing") -> list[Finding]:
    findings: list[Finding] = []
    severity = "INFO" if industry == "construction" else "LOW"
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        if len(voucher_lines) != 1:
            continue
        line = voucher_lines[0]
        findings.append(
            Finding(
                finding_id=f"F-L1-004-{index:03d}",
                rule_id="L1-004",
                rule_name="分录行数检查",
                title="单张凭证只有一行分录",
                layer="L1",
                severity=severity,
                status="open",
                voucher_no=voucher_no,
                voucher_date=line.voucher_date,
                account_name=line.account_name,
                amount=max(line.debit_amount, line.credit_amount),
                evidence=[f"凭证 {voucher_no} 仅识别到 1 行分录，行号：{line.row_no}。"],
                calculation="单张会计凭证通常至少包含借贷两方分录。",
                recommendation="复核文件导出范围，确认该凭证是否缺少对应借方或贷方分录。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines),
            )
        )

    return findings


def check_summary_completeness(lines: list[VoucherLine], threshold: float = 0.30) -> list[Finding]:
    if not lines:
        return []

    blank_lines = [line for line in lines if not line.summary.strip()]
    blank_ratio = len(blank_lines) / len(lines)
    if blank_ratio <= threshold:
        return []

    return [
        Finding(
            finding_id="F-L1-005-001",
            rule_id="L1-005",
            rule_name="摘要完整性检查",
            title="摘要为空比例偏高",
            layer="L1",
            severity="LOW",
            status="open",
            evidence=[f"共 {len(lines)} 行分录，其中 {len(blank_lines)} 行摘要为空。示例行号：{row_list(blank_lines[:8])}。"],
            calculation=f"空摘要占比 = {len(blank_lines)} / {len(lines)} = {blank_ratio:.2%}，超过 {threshold:.0%} 阈值。",
            recommendation="补充摘要，确保凭证业务背景可追溯；若模板无摘要列，请补充字段映射。",
            requires_human_review=False,
            source_refs=source_refs(blank_lines[:20]),
        )
    ]


def check_amount_direction(lines: list[VoucherLine]) -> list[Finding]:
    invalid_lines = [
        line
        for line in lines
        if (line.debit_amount == 0 and line.credit_amount == 0) or (line.debit_amount != 0 and line.credit_amount != 0)
    ]
    findings: list[Finding] = []

    for index, line in enumerate(invalid_lines, start=1):
        both_zero = line.debit_amount == 0 and line.credit_amount == 0
        findings.append(
            Finding(
                finding_id=f"F-L1-006-{index:03d}",
                rule_id="L1-006",
                rule_name="分录金额方向检查",
                title="分录金额方向异常",
                layer="L1",
                severity="MEDIUM",
                status="open",
                voucher_no=line.voucher_no,
                voucher_date=line.voucher_date,
                account_name=line.account_name,
                amount=max(abs(line.debit_amount), abs(line.credit_amount)),
                evidence=[
                    f"行 {line.row_no} 借方金额 {line.debit_amount:,.2f}，贷方金额 {line.credit_amount:,.2f}。"
                ],
                calculation="借贷金额均为 0。" if both_zero else "同一分录行借方和贷方同时存在金额。",
                recommendation="复核该分录金额方向，确认是否存在空行、导入错误或借贷方向拆分异常。",
                requires_human_review=True,
                source_refs=source_refs([line]),
            )
        )

    return findings


def check_empty_summary(lines: list[VoucherLine], params: dict | None = None) -> list[Finding]:
    """检查空摘要行（按行级别，独立于汇总比例检查）

    params:
        max_blank_rows: 允许的最大空摘要行数（绝对值）
        max_blank_ratio: 允许的空摘要比例上限
    """
    params = params or {}
    max_blank_rows = params.get("max_blank_rows", 100)
    max_blank_ratio = params.get("max_blank_ratio", 1.01)  # 默认不限制

    if not lines:
        return []

    blank_lines = [line for line in lines if not line.summary.strip()]
    blank_count = len(blank_lines)
    ratio = blank_count / len(lines)

    if blank_count > max_blank_rows and ratio > max_blank_ratio:
        return [
            Finding(
                finding_id="F-L1-005B-001",
                rule_id="L1-005B",
                rule_name="空摘要行检查",
                title="空摘要行数过多",
                layer="L1",
                severity="LOW",
                status="open",
                evidence=[
                    f"共 {len(lines)} 行分录，其中 {blank_count} 行摘要为空（占比 {ratio:.2%}）。",
                    f"行号示例：{row_list(blank_lines[:8])}。",
                ],
                calculation=f"空摘要 {blank_count} 行，超过 {max_blank_rows} 行阈值。",
                recommendation="在摘要列补充业务背景描述。",
                requires_human_review=False,
                source_refs=source_refs(blank_lines[:20]),
            )
        ]
    return []


def check_amount_reasonableness(
    lines: list[VoucherLine],
    multiple: float = 10,
    min_amount: float = 10000,
) -> list[Finding]:
    """金额合理性检查

    规则：单笔分录金额超过所有分录平均金额 N 倍 + 超过 min_amount 时告警。
    """
    amounts = [abs(line.debit_amount) or abs(line.credit_amount) for line in lines]
    amounts = [a for a in amounts if a > 0]
    if not amounts or len(amounts) < 3:
        return []

    avg = sum(amounts) / len(amounts)
    threshold = max(avg * multiple, min_amount)
    findings: list[Finding] = []

    for index, line in enumerate(lines, start=1):
        amount = max(abs(line.debit_amount), abs(line.credit_amount))
        if amount < threshold:
            continue
        findings.append(
            Finding(
                finding_id=f"F-L1-007-{index:03d}",
                rule_id="L1-007",
                rule_name="金额合理性检查",
                title=f"分录金额 {amount:,.2f} 远高于本期平均",
                layer="L1",
                severity="MEDIUM",
                status="open",
                voucher_no=line.voucher_no,
                voucher_date=line.voucher_date,
                account_name=line.account_name,
                amount=amount,
                evidence=[
                    f"行 {line.row_no} 金额 {amount:,.2f}，本期平均 {avg:,.2f}，倍数 {amount/avg:.1f}。",
                ],
                calculation=f"金额 = {amount:,.2f}，阈值 = {threshold:,.2f}（平均 {avg:,.2f} × {multiple} 倍）。",
                recommendation="复核该分录金额的合理性，确认是否有大额一次性业务或录入错误。",
                requires_human_review=True,
                source_refs=source_refs([line]),
            )
        )
    return findings


def check_account_balance(lines: list[VoucherLine]) -> list[Finding]:
    """简化版的科目借贷净额检查：单条分录的借方≠贷方+剩余

    主要针对常见科目：现金/银行存款/应收账款 借方远大于贷方时，给出提示。
    """
    targets = ("库存现金", "银行存款", "现金", "应收账款", "预付账款")
    findings: list[Finding] = []
    for index, line in enumerate(lines, start=1):
        if not any(t in line.account_name for t in targets):
            continue
        if line.debit_amount <= 0:
            continue
        ratio = line.credit_amount / line.debit_amount if line.debit_amount else 0
        if ratio == 0 and line.debit_amount > 100000:
            findings.append(
                Finding(
                    finding_id=f"F-L1-008-{index:03d}",
                    rule_id="L1-008",
                    rule_name="科目余额方向检查",
                    title=f"{line.account_name} 借方金额较大但无对应贷方",
                    layer="L1",
                    severity="LOW",
                    status="open",
                    voucher_no=line.voucher_no,
                    voucher_date=line.voucher_date,
                    account_name=line.account_name,
                    amount=line.debit_amount,
                    evidence=[f"行 {line.row_no} 借方 {line.debit_amount:,.2f}，贷方 0.00。"],
                    calculation=f"借方金额 {line.debit_amount:,.2f}，超过 100,000 阈值。",
                    recommendation="确认是否漏录对端分录，或确实为单边入账（如付款未到票）。",
                    requires_human_review=True,
                    source_refs=source_refs([line]),
                )
            )
    return findings


def run_l1_checks(lines: list[VoucherLine], industry: str = "manufacturing") -> list[Finding]:
    """运行 L1 数据质量检查。

    industry 用于行业差异化阈值：
    - 制造业：金额倍数 10x
    - 服务业/科技：金额倍数 20x
    - 建筑业：金额倍数 50x，单行分录不告警（INFO）
    """
    findings: list[Finding] = []
    findings.extend(check_voucher_sequence(lines, severity="LOW"))
    findings.extend(check_non_contiguous_voucher_no(lines))
    findings.extend(check_voucher_date_order(lines))
    findings.extend(check_same_voucher_date_consistency(lines))
    findings.extend(check_debit_credit_balance(lines))
    findings.extend(check_single_line_voucher(lines, industry=industry))
    findings.extend(check_summary_completeness(lines, threshold=0.30))
    findings.extend(check_amount_direction(lines))
    return findings


def run_l1_checks_with_config(
    lines: list[VoucherLine],
    config: dict | None = None,
    alias: dict | None = None,
) -> list[Finding]:
    """根据配置运行 L1 检查"""
    config = config or {}
    findings: list[Finding] = []

    if config.get("L1-001", True):
        findings.extend(check_non_contiguous_voucher_no(lines))
    if config.get("L1-001B", True):
        findings.extend(check_voucher_sequence(lines))
    if config.get("L1-002", True):
        findings.extend(check_voucher_date_order(lines))
    if config.get("L1-002D", True):
        findings.extend(check_same_voucher_date_consistency(lines))
    if config.get("L1-003", True):
        findings.extend(check_debit_credit_balance(lines))
    if config.get("L1-004", True):
        findings.extend(check_single_line_voucher(lines))
    if config.get("L1-005", True):
        threshold = config.get("L1-005_threshold", 0.05)
        findings.extend(check_summary_completeness(lines, threshold=threshold))
    if config.get("L1-005B", True):
        findings.extend(check_empty_summary(lines, config.get("L1-005B_params", {})))
    if config.get("L1-006", True):
        findings.extend(check_amount_direction(lines))
    if config.get("L1-007", True):
        multiple = config.get("L1-007_multiple", 10)
        findings.extend(check_amount_reasonableness(lines, multiple=multiple))
    if config.get("L1-008", True):
        findings.extend(check_account_balance(lines))
    return findings


def group_by_voucher(lines: list[VoucherLine]) -> dict[str, list[VoucherLine]]:
    grouped: dict[str, list[VoucherLine]] = defaultdict(list)
    for line in lines:
        grouped[line.voucher_no].append(line)
    return dict(grouped)


def unique_vouchers_in_order(lines: list[VoucherLine]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for line in lines:
        if line.voucher_no in seen:
            continue
        seen.add(line.voucher_no)
        ordered.append(line.voucher_no)
    return ordered


def parse_voucher_number(voucher_no: str) -> tuple[str, int] | None:
    match = re.match(r"^(.*?)(\d+)$", voucher_no.strip())
    if not match:
        return None
    return match.group(1), int(match.group(2))


def parse_iso_date(value: str) -> date | None:
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def source_refs(lines: list[VoucherLine]) -> list[dict]:
    refs = []
    for line in lines:
        refs.append(
            {
                "source_file": line.source_file,
                "row_no": line.row_no,
                "voucher_no": line.voucher_no,
                "voucher_date": line.voucher_date,
                "account_name": line.account_name,
            }
        )
    return refs


def row_list(lines: list[VoucherLine]) -> str:
    return ", ".join(str(line.row_no) for line in lines)
