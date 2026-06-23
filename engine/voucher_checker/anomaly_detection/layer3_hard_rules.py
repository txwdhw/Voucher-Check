"""第三层：业务规则硬约束（R001-R012）

基于会计逻辑和勾稽关系，不依赖阈值，100%触发即告警。
"""

from __future__ import annotations

import calendar
from collections import defaultdict
from datetime import date
from functools import lru_cache
from typing import Any

import yaml
from pathlib import Path

from ..importer import VoucherLine, BalanceAccount
from ..models import Finding
from .models import AnomalyCapability, BankStatementLine
from .account_classification import find_account_profile, get_accounts_by_category


_CONFIG_DIR = Path(__file__).parent.parent / "config" / "anomaly_detection"


def run_hard_rules(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None,
    bank_statements: list[BankStatementLine] | None,
    config: dict[str, Any],
    capability: AnomalyCapability,
    industry: str = "制造业",
) -> list[Finding]:
    """运行全部硬约束规则。根据数据可用性自动跳过不适用的规则。"""
    findings: list[Finding] = []

    # R001: 会计恒等式（需余额表）
    if balance_accounts:
        findings.extend(check_accounting_equation(balance_accounts, industry))

    # R002: 余额方向异常（需余额表 + 凭证行用于追踪凭证号）
    if balance_accounts:
        findings.extend(check_balance_direction(lines, balance_accounts, industry))

    # R003: 大额红字冲销（仅需凭证）
    findings.extend(check_large_red_ink(lines))

    # R004: 期末异常结转（仅需凭证）
    findings.extend(check_period_end_carry(lines, industry))

    # R005: 增值税勾稽（仅需凭证）
    findings.extend(check_vat_output_linkage(lines))

    # R006: 所得税勾稽（需凭证）
    findings.extend(check_income_tax_linkage(lines))

    # R007: 折旧一致性（需余额表）
    if balance_accounts:
        findings.extend(check_depreciation_consistency(balance_accounts))

    # R008: 薪酬费用匹配（需凭证 + 余额表）
    if balance_accounts:
        findings.extend(check_payroll_expense_match(lines, balance_accounts))

    # R009: 银企对账（需银行流水）
    if bank_statements and balance_accounts:
        findings.extend(check_bank_reconciliation(lines, balance_accounts, bank_statements))

    # R010: 往来科目异常（需余额表 + 凭证）
    if balance_accounts:
        findings.extend(check_related_party_balances(lines, balance_accounts))

    # R011: 存货成本匹配（需余额表 + 凭证）
    if balance_accounts:
        findings.extend(check_inventory_cost_match(lines, balance_accounts))

    # R012: 费用资本化异常（需凭证 + 余额表）
    if balance_accounts:
        findings.extend(check_expense_capitalization(lines, balance_accounts))

    return findings


# ============================================================
# R001: 会计恒等式
# ============================================================

def check_accounting_equation(balance_accounts: list[BalanceAccount], industry: str = "") -> list[Finding]:
    """校验 资产 = 负债 + 所有者权益

    基于财会[2019]6号附件2最新资产负债表格式，按科目编码第1位强制分类：
    - 1xxx = 资产（含备抵科目，ending_debit - ending_credit 自动得负值扣减）
    - 2xxx = 负债
    - 3xxx = 共同类（按余额方向：借→资产，贷→负债）
    - 4xxx = 所有者权益
    - 5xxx = 成本类（月末可能有在产品余额，归入存货）
    - 6xxx = 损益类（不计入恒等式）

    仅取4位1级科目，6位2级科目和更长明细科目已汇总到1级，跳过避免重复计算。
    资产必须精确等于负债+所有者权益，一分钱差异都不能有（容差=0）。

    新准则科目（CAS22/CAS14/CAS21）均已纳入编码分类体系。
    """
    if not balance_accounts:
        return []

    assets = 0.0
    liabilities = 0.0
    equity = 0.0
    count_asset = 0
    count_liability = 0
    count_equity = 0
    count_cost = 0       # 5xxx成本类(归入资产)
    skipped_2nd_level = 0  # 6位2级科目
    skipped_detail = 0     # 长编码明细科目
    skipped_pl = 0         # 损益类(6xxx)
    skipped_unknown = 0    # 无法识别的编码

    for acc in balance_accounts:
        code = (acc.account_code or "").strip()
        if not code:
            skipped_unknown += 1
            continue

        # 只取4位1级科目，跳过2级/明细级（避免同一金额重复计算）
        if len(code) != 4:
            if 4 < len(code) <= 6:
                skipped_2nd_level += 1
            else:
                skipped_detail += 1
            continue

        prefix = code[0]
        debit = acc.ending_debit
        credit = acc.ending_credit

        if prefix == "1":
            # 资产类：借方为正，贷方为负（备抵科目如1231坏账准备/1602累计折旧自动扣减）
            assets += debit - credit
            count_asset += 1
        elif prefix == "2":
            # 负债类：贷方为正
            liabilities += credit - debit
            count_liability += 1
        elif prefix == "3":
            # 共同类：按余额方向分摊
            net = debit - credit
            if net > 0:
                assets += net
                count_asset += 1
            else:
                liabilities += abs(net)
                count_liability += 1
        elif prefix == "4":
            # 所有者权益类：贷方为正（4201库存股为借方余额→自动为负/扣减）
            equity += credit - debit
            count_equity += 1
        elif prefix == "5":
            # 成本类：月末可能有余额，归入存货（资产）
            assets += debit - credit
            count_cost += 1
        elif prefix == "6":
            # 损益类：不计入资产负债表等式
            skipped_pl += 1
        else:
            skipped_unknown += 1

    # 容差=0，必须精确相等
    diff = assets - (liabilities + equity)
    if abs(diff) < 0.005:  # 浮点精度，0.005元以下视为0
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            finding_id="F-L3-ANOM-R001",
            rule_id="L3-ANOM-R001",
            rule_name="会计恒等式校验",
            title=f"资产负债表不平衡：资产 {assets:,.2f} ≠ 负债 {liabilities:,.2f} + 所有者权益 {equity:,.2f}",
            layer="L3",
            severity="HIGH",
            status="review_required",
            evidence=[
                f"资产总计：{assets:,.2f}（{count_asset}个资产科目 + {count_cost}个成本科目）",
                f"负债合计：{liabilities:,.2f}（{count_liability}个负债科目）",
                f"所有者权益合计：{equity:,.2f}（{count_equity}个权益科目）",
                f"差额：{diff:,.2f}",
                f"（仅统计4位1级科目：跳过2级{skipped_2nd_level}个、明细{skipped_detail}个、损益类{skipped_pl}个、未识别{skipped_unknown}个）",
                "⚠ 此处为科目余额表汇总校验，不关联具体凭证。请导出恒等式明细Excel逐科目排查。",
            ],
            calculation=f"资产 ({assets:,.2f}) - (负债 ({liabilities:,.2f}) + 权益 ({equity:,.2f})) = {diff:,.2f}",
            recommendation="点击下方「导出恒等式明细」按钮生成Excel，逐科目比对：1) 科目余额表中资产/负债/权益各科目余额是否完整 2) 备抵科目(坏账准备/累计折旧等)是否在贷方 3) 是否有科目编码首位分类异常。R001不关联单张凭证——这是整个科目余额表的汇总平衡校验。",
            requires_human_review=True,
        )
    )
    return findings


# ============================================================
# R002: 科目余额方向异常
# ============================================================

# 资产类备抵科目——编码虽以1开头，但正常余额在贷方
_CONTRA_ASSET_CODES: set[str] = {
    "1231",  # 坏账准备
    "1407",  # 商品进销差价
    "1471",  # 存货跌价准备
    "1476",  # 合同资产减值准备
    "1502",  # 债权投资减值准备
    "1512",  # 长期股权投资减值准备
    "1602",  # 累计折旧
    "1603",  # 固定资产减值准备
    "1612",  # 使用权资产累计折旧
    "1613",  # 使用权资产减值准备
    "1702",  # 累计摊销
    "1703",  # 无形资产减值准备
}


def check_balance_direction(lines: list[VoucherLine], balance_accounts: list[BalanceAccount], industry: str = "") -> list[Finding]:
    """检查各科目期末余额方向是否符合会计原理

    按科目编码判定: 1xxx=资产(借方)/2xxx=负债(贷方)/4xxx=权益(贷方)
    资产类备抵科目(坏账准备/累计折旧/累计摊销等)正常余额在贷方，已排除误报。
    """
    findings: list[Finding] = []

    for acc in balance_accounts:
        name = acc.account_name.strip() if acc.account_name else ""
        code = (acc.account_code or "").strip()
        if not name:
            continue

        # 仅检查4位1级科目
        if len(code) != 4:
            continue

        # 按科目编码判定类别和正常余额方向
        prefix = code[0]
        is_contra = code in _CONTRA_ASSET_CODES
        expected_dir: str | None = None
        cat_label: str = "其他"
        if prefix == "1":
            if is_contra:
                # 备抵科目（累计折旧/坏账准备等），正常余额在贷方
                expected_dir = "credit"
                cat_label = "资产类(备抵)"
            else:
                expected_dir = "debit"
                cat_label = "资产类"
        elif prefix == "2":
            expected_dir = "credit"
            cat_label = "负债类"
        elif prefix == "4":
            expected_dir = "credit"
            cat_label = "所有者权益类"

        if not expected_dir:
            continue

        ending_debit = acc.ending_debit or 0
        ending_credit = acc.ending_credit or 0
        period_debit = acc.period_debit or 0
        period_credit = acc.period_credit or 0
        opening_debit = acc.opening_debit or 0
        opening_credit = acc.opening_credit or 0
        net = ending_debit - ending_credit

        if abs(net) < 100:
            continue  # 接近零的不检查

        actual_dir = "debit" if net > 0 else "credit"

        if actual_dir != expected_dir:
            dir_label = {"debit": "借方", "credit": "贷方"}
            has_period_activity = period_debit > 0 or period_credit > 0

            # 从凭证行中找出涉及该科目异常方向的凭证号
            related_vouchers: set[str] = set()
            if has_period_activity:
                for line in lines:
                    line_name = line.account_name.strip()
                    name_match = (
                        line_name == name or
                        name in line_name or
                        line_name in name
                    )
                    if name_match and (
                        (actual_dir == "credit" and line.credit_amount > 0) or
                        (actual_dir == "debit" and line.debit_amount > 0)
                    ):
                        related_vouchers.add(line.voucher_no)

            # 根据本期是否有发生额，构建不同的证据和建议
            if has_period_activity:
                voucher_list = sorted(related_vouchers)[:10]
                voucher_str = "、".join(voucher_list) if voucher_list else ""
                voucher_evidence = (
                    f"涉及凭证（{len(voucher_list)}张）：{voucher_str}"
                    if voucher_list
                    else f"本期发生额：借{period_debit:,.2f} / 贷{period_credit:,.2f}（未匹配到具体凭证号）"
                )
                if is_contra:
                    recommendation = (
                        f"本期有发生额，该科目为资产备抵科目，正常余额在贷方，当前出现借方余额属异常。"
                        f"可能原因：1) 相关资产已处置但未同步转销备抵科目（如固定资产出售后未转销累计折旧）"
                        f"2) 计提分录方向错误 3) 前期差错更正。请核查以上凭证。"
                    )
                else:
                    recommendation = (
                        f"本期有发生额，请核查以上凭证的借贷方向是否正确。"
                        f"可能原因：1) 记账方向错误（借/贷记反）2) 期末结转遗漏 "
                        f"3) {cat_label}科目出现反向余额属于正常重分类（如应收账款贷方→应重分类至预收账款/合同负债）。"
                    )
            else:
                opening_net = opening_debit - opening_credit
                voucher_evidence = (
                    f"本期无发生额（借{period_debit:,.2f} / 贷{period_credit:,.2f}），"
                    f"期末余额来自期初余额（借{opening_debit:,.2f} / 贷{opening_credit:,.2f}）。"
                )
                if is_contra:
                    recommendation = (
                        f"本期无发生额，该科目为资产备抵科目（正常余额在贷方），当前出现借方余额为历史累计数。建议："
                        f"1) 检查期初余额结转是否正确 2) 相关资产是否已处置但备抵科目未同步转销 "
                        f"3) 如属已知历史问题，可在豁免中心添加豁免。"
                    )
                else:
                    recommendation = (
                        f"本期无发生额，期末反向余额为历史累计数，不涉及本期凭证。建议："
                        f"1) 检查期初余额结转是否正确 "
                        f"2) {cat_label}科目出现反向余额应评估是否需要重分类（如应收账款贷方→预收账款/合同负债）"
                        f"3) 如属已知历史问题，可在豁免中心添加豁免。"
                    )

            findings.append(
                Finding(
                    finding_id=f"F-L3-ANOM-R002-{name[:8]}",
                    rule_id="L3-ANOM-R002",
                    rule_name="科目余额方向异常",
                    title=f"{name} 为{cat_label}科目，正常余额应在{dir_label[expected_dir]}，当前余额在{dir_label[actual_dir]}",
                    layer="L3",
                    severity="HIGH",
                    status="review_required",
                    account_name=name,
                    amount=abs(net),
                    evidence=[
                        f"科目「{name}」({code}) 期末{'借方' if ending_debit > 0 else '贷方'}余额 {abs(net):,.2f}。",
                        f"该科目属于{cat_label}，正常余额应在{dir_label[expected_dir]}。",
                        voucher_evidence,
                    ],
                    calculation=f"期末余额 = {ending_debit:,.2f}(借) - {ending_credit:,.2f}(贷) = {net:,.2f}",
                    recommendation=recommendation,
                    requires_human_review=True,
                )
            )

    return findings


# ============================================================
# R003: 大额红字冲销
# ============================================================

def check_large_red_ink(lines: list[VoucherLine]) -> list[Finding]:
    """检测大额红字（负金额）分录"""
    findings: list[Finding] = []
    threshold = 50000.0

    red_lines = [
        line for line in lines
        if line.debit_amount < -threshold or line.credit_amount < -threshold
    ]

    if not red_lines:
        return findings

    # 统计同一科目同一方向的红字次数
    red_freq: dict[tuple[str, str], list[VoucherLine]] = defaultdict(list)
    for line in red_lines:
        direction = "debit" if line.debit_amount < -threshold else "credit"
        key = (line.account_name.strip(), direction)
        red_freq[key].append(line)

    for (account_name, direction), entries in red_freq.items():
        total = sum(
            abs(min(line.debit_amount, line.credit_amount))
            for line in entries
        )
        max_amount = max(
            abs(min(line.debit_amount, line.credit_amount))
            for line in entries
        )
        severity = "HIGH" if len(entries) >= 5 else "MEDIUM"

        findings.append(
            Finding(
                finding_id=f"F-L3-ANOM-R003-{account_name[:8]}",
                rule_id="L3-ANOM-R003",
                rule_name="大额红字冲销",
                title=f"发现 {len(entries)} 笔大额红字冲销，合计 {total:,.2f} 元",
                layer="L3",
                severity=severity,
                status="review_required",
                account_name=account_name,
                amount=total,
                evidence=[
                    f"科目「{account_name}」{direction}方向发现 {len(entries)} 笔大额红字（单笔 > {threshold:,.0f} 元）。",
                    f"合计金额 {total:,.2f} 元，单笔最大 {max_amount:,.2f} 元。",
                ],
                calculation=f"红字笔数 = {len(entries)}，合计 = {total:,.2f}",
                recommendation="逐笔复核红字冲销业务背景：1) 是否有真实退货/折让依据 2) 是否涉及关联交易 3) 冲销时间是否集中在季末/年末。取得对应合同变更、退货单据或税务红字发票。",
                requires_human_review=True,
            )
        )

    return findings


# ============================================================
# R004: 期末异常结转
# ============================================================

def check_period_end_carry(lines: list[VoucherLine], industry: str = "") -> list[Finding]:
    """检查损益类科目月末是否结转"""
    findings: list[Finding] = []

    if not lines:
        return findings

    # 取最晚凭证日期
    latest = _latest_date(lines)
    if latest is None:
        return findings

    last_day = calendar.monthrange(latest.year, latest.month)[1]
    if latest.day != last_day:
        return findings  # 非月末最后一天，不检查

    # 统计损益类科目净发生额
    pnl_categories = {"revenue", "expense", "cost"}
    pnl_agg: dict[str, float] = defaultdict(float)
    for line in lines:
        name = line.account_name.strip()
        if not name:
            continue
        profile = find_account_profile(name, industry)
        if profile.category in pnl_categories:
            net = line.credit_amount - line.debit_amount
            pnl_agg[name] += net

    # 月末仍未结转至本年利润
    for name, net in pnl_agg.items():
        if abs(net) > 1000:  # 容差 1000 元
            findings.append(
                Finding(
                    finding_id=f"F-L3-ANOM-R004-{name[:8]}",
                    rule_id="L3-ANOM-R004",
                    rule_name="期末异常结转",
                    title=f"{name} 月末存在余额 {net:,.2f}，损益类科目期末应结转清零",
                    layer="L3",
                    severity="MEDIUM",
                    status="review_required",
                    account_name=name,
                    amount=abs(net),
                    evidence=[
                        f"科目「{name}」期末余额 {net:,.2f}。",
                        f"最晚凭证日期为 {latest.isoformat()}（自然月末）。",
                    ],
                    calculation=f"损益类科目发生额净额 = {net:,.2f}，未结转为0",
                    recommendation=f"确认 {name} 是否已完成月末结转至「本年利润」。若凭证导出未包含月末结转凭证，应补充后重跑。",
                    requires_human_review=True,
                )
            )

    return findings


# ============================================================
# R005: 增值税销项税额勾稽
# ============================================================

def check_vat_output_linkage(lines: list[VoucherLine]) -> list[Finding]:
    """校验销项税额与收入的勾稽关系"""
    findings: list[Finding] = []

    # 聚合销项税额和收入
    output_tax = 0.0
    revenue = 0.0
    for line in lines:
        if "销项税额" in line.account_name:
            output_tax += line.credit_amount
        if line.credit_amount > 0 and _is_revenue(line.account_name):
            revenue += line.credit_amount

    if revenue == 0 or output_tax == 0:
        return findings

    # 默认 13% 税率估算
    expected_tax = revenue * 0.13
    if expected_tax == 0:
        return findings

    deviation = abs(output_tax - expected_tax) / expected_tax * 100
    if deviation <= 5:
        return findings

    findings.append(
        Finding(
            finding_id="F-L3-ANOM-R005",
            rule_id="L3-ANOM-R005",
            rule_name="增值税销项税额勾稽",
            title=f"销项税额与收入勾稽偏离 {deviation:.1f}%",
            layer="L3",
            severity="MEDIUM",
            status="review_required",
            evidence=[
                f"账面销项税额：{output_tax:,.2f}",
                f"账面收入（贷方合计）：{revenue:,.2f}",
                f"按 13% 估算销项税额：{expected_tax:,.2f}",
                f"偏离度：{deviation:.1f}%",
            ],
            calculation=f"|{output_tax:,.2f} - {expected_tax:,.2f}| / {expected_tax:,.2f} = {deviation:.1f}% > 5%",
            recommendation="逐项排查：1) 是否存在免税/零税率/简易计税收入 2) 是否存在未开票收入少计提销项税 3) 税率适用是否正确（13%/9%/6%）。",
            requires_human_review=True,
        )
    )
    return findings


# ============================================================
# R006: 所得税费用勾稽
# ============================================================

def check_income_tax_linkage(lines: list[VoucherLine]) -> list[Finding]:
    """校验所得税费用与利润总额的勾稽关系"""
    findings: list[Finding] = []

    income_tax_debit = 0.0
    profit_credit = 0.0
    for line in lines:
        if "所得税费用" in line.account_name:
            income_tax_debit += line.debit_amount
        if "本年利润" in line.account_name:
            profit_credit += (line.credit_amount - line.debit_amount)

    if profit_credit <= 0 or income_tax_debit == 0:
        return findings

    effective_rate = income_tax_debit / profit_credit * 100
    # 与 25% 法定税率比较
    deviation = abs(effective_rate - 25)

    if deviation <= 5:
        return findings

    findings.append(
        Finding(
            finding_id="F-L3-ANOM-R006",
            rule_id="L3-ANOM-R006",
            rule_name="所得税费用勾稽",
            title=f"所得税实际税率 {effective_rate:.1f}%，与法定税率 25% 偏离 {deviation:.1f} 个百分点",
            layer="L3",
            severity="MEDIUM",
            status="review_required",
            amount=income_tax_debit,
            evidence=[
                f"账面所得税费用：{income_tax_debit:,.2f}",
                f"账面利润（本年利润净额）：{profit_credit:,.2f}",
                f"实际税率：{effective_rate:.1f}%",
            ],
            calculation=f"实际税率 = {income_tax_debit:,.2f} / {profit_credit:,.2f} = {effective_rate:.1f}%",
            recommendation="确认：1) 是否适用优惠税率（小型微利/高新技术）2) 是否存在永久性差异或暂时性差异 3) 所得税计提金额是否正确。",
            requires_human_review=True,
        )
    )
    return findings


# ============================================================
# R007: 折旧摊销一致性
# ============================================================

def check_depreciation_consistency(
    balance_accounts: list[BalanceAccount],
) -> list[Finding]:
    """检查累计折旧/累计摊销月度变动的一致性"""
    findings: list[Finding] = []

    for acc in balance_accounts:
        name = acc.account_name.strip() if acc.account_name else ""
        if "累计折旧" not in name and "累计摊销" not in name:
            continue

        # 本期应有贷方发生（计提折旧/摊销）
        period_credit = acc.period_credit or 0
        period_debit = acc.period_debit or 0

        # 贷方发生为负或为零 → 本期未计提
        if period_credit < 100 and acc.ending_debit and acc.ending_debit > 0:
            findings.append(
                Finding(
                    finding_id=f"F-L3-ANOM-R007-{name[:8]}",
                    rule_id="L3-ANOM-R007",
                    rule_name="折旧摊销一致性",
                    title=f"{name} 期末有余额但本期未识别到计提（贷方发生为零）",
                    layer="L3",
                    severity="LOW",
                    status="review_required",
                    account_name=name,
                    evidence=[
                        f"科目「{name}」期末余额 {max(acc.ending_debit, acc.ending_credit):,.2f}。",
                        f"本期贷方发生额 {period_credit:,.2f}（应为本期计提额）。",
                    ],
                    calculation=f"期末余额 > 0 但本期贷方发生 = {period_credit:,.2f}",
                    recommendation=f"确认本期是否需要计提{name}。如固定资产/无形资产无新增或处置，月度计提应相对稳定。",
                    requires_human_review=True,
                )
            )

    return findings


# ============================================================
# R008: 薪酬与费用匹配
# ============================================================

def check_payroll_expense_match(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount],
) -> list[Finding]:
    """检查应付职工薪酬计提与费用科目的匹配"""
    findings: list[Finding] = []

    # 应付职工薪酬贷方（计提）
    payroll_credit = 0.0
    for acc in balance_accounts:
        if "应付职工薪酬" in (acc.account_name or ""):
            payroll_credit += acc.period_credit or 0

    if payroll_credit < 10000:
        return findings

    # 费用科目中工资相关借方
    salary_expense_accounts = {"管理费用", "销售费用", "生产成本", "制造费用", "研发费用"}
    salary_debit = 0.0
    salary_keywords = ("工资", "薪酬", "奖金", "津贴", "社保", "公积金", "职工福利")
    for line in lines:
        name = line.account_name.strip()
        for kw in salary_keywords:
            if kw in line.summary or kw in name:
                if any(exp in name for exp in salary_expense_accounts):
                    salary_debit += line.debit_amount
                    break

    if salary_debit == 0:
        return findings

    diff_pct = abs(payroll_credit - salary_debit) / payroll_credit * 100
    if diff_pct <= 10:
        return findings

    findings.append(
        Finding(
            finding_id="F-L3-ANOM-R008",
            rule_id="L3-ANOM-R008",
            rule_name="薪酬与费用匹配",
            title=f"应付职工薪酬计提 {payroll_credit:,.2f} 与费用中工资 {salary_debit:,.2f} 差异 {diff_pct:.1f}%",
            layer="L3",
            severity="MEDIUM",
            status="review_required",
            evidence=[
                f"应付职工薪酬本期贷方计提：{payroll_credit:,.2f}",
                f"费用科目中工资相关借方合计：{salary_debit:,.2f}",
                f"差异率：{diff_pct:.1f}%",
            ],
            calculation=f"|{payroll_credit:,.2f} - {salary_debit:,.2f}| / {payroll_credit:,.2f} = {diff_pct:.1f}% > 10%",
            recommendation="核对工资计提与费用确认是否匹配。可能原因：1) 工资跨部门分摊未完整 2) 部分工资计入资产成本而非费用 3) 计提基数与费用口径不一致。",
            requires_human_review=True,
        )
    )
    return findings


# ============================================================
# R009: 银行日记账与对账单匹配
# ============================================================

def check_bank_reconciliation(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount],
    bank_statements: list[BankStatementLine],
) -> list[Finding]:
    """银企对账：比较银行存款账面发生额与银行对账单"""
    findings: list[Finding] = []

    if not bank_statements:
        return findings

    # 账面银行存款
    for acc in balance_accounts:
        name = acc.account_name.strip() if acc.account_name else ""
        if "银行存款" not in name:
            continue

        book_debit = acc.period_debit or 0
        book_credit = acc.period_credit or 0

        # 银行对账单聚合
        bank_debit = sum(
            s.amount for s in bank_statements
            if s.direction in ("借方", "debit", "收入")
        )
        bank_credit = sum(
            s.amount for s in bank_statements
            if s.direction in ("贷方", "credit", "支出")
        )

        if book_debit == 0 and book_credit == 0:
            continue

        diff_debit = abs(book_debit - bank_debit)
        diff_debit_pct = diff_debit / max(book_debit, bank_debit, 1) * 100

        if diff_debit_pct > 5:
            findings.append(
                Finding(
                    finding_id=f"F-L3-ANOM-R009-{name[:8]}",
                    rule_id="L3-ANOM-R009",
                    rule_name="银行日记账与对账单匹配",
                    title=f"{name} 借方：账面 {book_debit:,.2f} vs 银行 {bank_debit:,.2f}，差异 {diff_debit_pct:.1f}%",
                    layer="L3",
                    severity="HIGH",
                    status="review_required",
                    account_name=name,
                    amount=diff_debit,
                    evidence=[
                        f"账面借方发生额：{book_debit:,.2f}，贷方：{book_credit:,.2f}",
                        f"银行对账单借方（收入）：{bank_debit:,.2f}，贷方（支出）：{bank_credit:,.2f}",
                    ],
                    calculation=f"差异率 = |{book_debit:,.2f} - {bank_debit:,.2f}| / max({book_debit:,.2f}, {bank_debit:,.2f}) = {diff_debit_pct:.1f}%",
                    recommendation="编制银行存款余额调节表，逐笔核对：1) 未达账项（企业已记银行未记、银行已记企业未记）2) 记账错误 3) 跨期入账。",
                    requires_human_review=True,
                )
            )

    return findings


# ============================================================
# R010: 往来科目余额异常
# ============================================================

def check_related_party_balances(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount],
) -> list[Finding]:
    """检查其他应收款/其他应付款占收入比例"""
    findings: list[Finding] = []

    # 计算营业收入
    revenue = sum(
        line.credit_amount for line in lines
        if _is_revenue(line.account_name)
    )
    if revenue == 0:
        return findings

    # 检查往来科目余额
    monitored = {"其他应收款", "其他应付款"}
    for acc in balance_accounts:
        name = acc.account_name.strip() if acc.account_name else ""
        if name not in monitored:
            continue

        ending = max(acc.ending_debit, acc.ending_credit)
        ratio = ending / revenue * 100

        if ratio > 20 and ending > 50000:
            findings.append(
                Finding(
                    finding_id=f"F-L3-ANOM-R010-{name[:8]}",
                    rule_id="L3-ANOM-R010",
                    rule_name="往来科目余额异常",
                    title=f"{name} 余额 {ending:,.2f} 占营业收入 {ratio:.1f}%，超过 20% 预警线",
                    layer="L3",
                    severity="MEDIUM",
                    status="review_required",
                    account_name=name,
                    amount=ending,
                    evidence=[
                        f"科目「{name}」期末余额 {ending:,.2f}。",
                        f"营业收入合计 {revenue:,.2f}。",
                        f"占比 {ratio:.1f}%（预警线 20%）。",
                    ],
                    calculation=f"占比 = {ending:,.2f} / {revenue:,.2f} = {ratio:.1f}% > 20%",
                    recommendation=f"往来款项挂账金额过大，核查：1) 是否存在关联方资金占用 2) 是否长期未清理的异常往来 3) 是否需要计提坏账准备。",
                    requires_human_review=True,
                )
            )

    return findings


# ============================================================
# R011: 存货与成本匹配
# ============================================================

def check_inventory_cost_match(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount],
) -> list[Finding]:
    """检查营业成本与存货的匹配关系"""
    findings: list[Finding] = []

    # 聚合存货余额
    inventory_keywords = ("原材料", "库存商品", "在产品", "生产成本")
    total_inventory = 0.0
    for acc in balance_accounts:
        name = acc.account_name.strip() if acc.account_name else ""
        if any(kw in name for kw in inventory_keywords):
            total_inventory += max(acc.ending_debit, acc.ending_credit)

    # 聚合营业成本
    cogs = sum(
        line.debit_amount for line in lines
        if _is_cost(line.account_name)
    )

    if cogs == 0 or total_inventory == 0:
        return findings

    # 简单比率：营业成本 / 存货（月度近似周转率）
    ratio = cogs / total_inventory
    # 正常范围 0.5-3.0（月度）
    if 0.5 <= ratio <= 3.0:
        return findings

    findings.append(
        Finding(
            finding_id="F-L3-ANOM-R011",
            rule_id="L3-ANOM-R011",
            rule_name="存货与成本匹配",
            title=f"营业成本/存货比率 {ratio:.2f}，超出正常区间 [0.5, 3.0]",
            layer="L3",
            severity="MEDIUM",
            status="review_required",
            evidence=[
                f"营业成本（本期借方）：{cogs:,.2f}",
                f"存货期末余额：{total_inventory:,.2f}",
                f"比率：{ratio:.2f}",
            ],
            calculation=f"营业成本/存货 = {cogs:,.2f} / {total_inventory:,.2f} = {ratio:.2f}",
            recommendation="检查：1) 成本结转是否完整 2) 存货盘点是否准确 3) 是否存在大额存货积压或快速消耗。",
            requires_human_review=True,
        )
    )
    return findings


# ============================================================
# R012: 费用资本化异常
# ============================================================

def check_expense_capitalization(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount],
) -> list[Finding]:
    """检查在建工程/无形资产新增是否缺失资本化凭证依据"""
    findings: list[Finding] = []

    # 查找在建工程/无形资产本期借方大增（新增）
    cap_accounts = ("在建工程", "无形资产", "研发支出")
    for acc in balance_accounts:
        name = acc.account_name.strip() if acc.account_name else ""
        if not any(kw in name for kw in cap_accounts):
            continue

        debit = acc.period_debit or 0
        if debit < 50000:
            continue

        # 检查凭证中是否有对应资本化关键词
        cap_keywords = ("采购", "建设", "开发", "安装", "改造", "装修", "购置", "工程")
        has_cap_voucher = any(
            any(kw in line.summary for kw in cap_keywords)
            for line in lines
            if name in line.account_name
        )

        if not has_cap_voucher:
            findings.append(
                Finding(
                    finding_id=f"F-L3-ANOM-R012-{name[:8]}",
                    rule_id="L3-ANOM-R012",
                    rule_name="费用资本化异常",
                    title=f"{name} 本期借方增加 {debit:,.2f}，但凭证摘要未识别到资本化依据",
                    layer="L3",
                    severity="MEDIUM",
                    status="review_required",
                    account_name=name,
                    amount=debit,
                    evidence=[
                        f"科目「{name}」本期借方发生额 {debit:,.2f}。",
                        "凭证摘要未命中采购、建设、开发、安装、改造、装修、购置、工程等资本化关键词。",
                    ],
                    calculation="资产类科目借方大增但缺少资本化凭证支撑",
                    recommendation="确保在建工程/无形资产的新增有对应的合同、发票、验收单等原始凭证支撑，避免将费用性支出错误计入资产科目。",
                    requires_human_review=True,
                )
            )

    return findings


# ============================================================
# 辅助函数
# ============================================================

def _is_revenue(account_name: str) -> bool:
    revenue_kw = ("主营业务收入", "其他业务收入", "营业收入", "销售收入", "服务收入")
    return any(kw in account_name for kw in revenue_kw)


def _is_cost(account_name: str) -> bool:
    cost_kw = ("主营业务成本", "其他业务成本", "营业成本", "销售成本")
    return any(kw in account_name for kw in cost_kw)


def _latest_date(lines: list[VoucherLine]) -> date | None:
    parsed: list[date] = []
    for line in lines:
        try:
            parsed.append(date.fromisoformat(line.voucher_date[:10]))
        except (ValueError, TypeError):
            continue
    return max(parsed) if parsed else None
