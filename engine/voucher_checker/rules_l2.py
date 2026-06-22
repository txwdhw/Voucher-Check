from __future__ import annotations

from collections import defaultdict
from datetime import date
import calendar
import re
from typing import Iterable

from .importer import VoucherLine
from .models import Finding


TAX_EXEMPT_KEYWORDS = ("免税", "不征税", "零税率", "出口", "简易计税")
REVENUE_KEYWORDS = ("主营业务收入", "其他业务收入", "销售收入", "营业收入", "服务收入")
VAT_DETAIL_KEYWORDS = ("进项税额", "销项税额", "进项税额转出", "已交税金", "减免税款", "出口退税")
VAT_ACCOUNT_KEYWORDS = ("应交税费", "应交增值税", "未交增值税", "销项税额", "简易计税")
SMALL_SCALE_VAT_ACCOUNT_KEYWORDS = ("应交税费", "应交增值税", "未交增值税")
TAX_SETTLEMENT_KEYWORDS = ("结转", "缴纳", "缴税", "已交", "减免", "转出未交", "未交增值税")
REDUCED_RATE_KEYWORDS = ("减按1%", "减按 1%", "1%征收率", "1% 征收率", "按1%", "按 1%")
TAX_EXEMPT_SUPPORT_KEYWORDS = ("营业外收入", "其他收益", "政府补助", "减免税款", "应交税费", "减免")
PRODUCTION_COST_KEYWORDS = ("生产成本", "制造费用", "原材料", "库存商品", "主营业务成本")
RETAIL_COST_KEYWORDS = ("库存商品", "主营业务成本", "商品进销差价", "发出商品")
RETAIL_COLLECTION_KEYWORDS = ("库存现金", "现金", "银行存款", "POS", "微信", "支付宝", "收银", "银联")
RETAIL_GIFT_CARD_KEYWORDS = ("购物卡", "储值卡", "充值卡", "会员卡", "预付卡")
RETAIL_ALLOWANCE_KEYWORDS = ("销售折让", "折让", "折扣", "退货", "退款", "红字")
ADVANCE_RECEIPT_KEYWORDS = ("预收账款", "合同负债", "预收款")
RECEIVABLE_OR_CASH_KEYWORDS = ("应收账款", "银行存款", "库存现金", "现金", "微信", "支付宝", "POS")
CONSTRUCTION_ACCOUNT_KEYWORDS = ("工程施工", "工程结算", "合同履约成本", "合同结算", "机械作业")
BUSINESS_ENTITY_CORPORATE_KEYWORDS = ("主营业务收入", "主营业务成本", "本年利润", "利润分配", "所得税费用")
SMALL_BUSINESS_UNCOMMON_KEYWORDS = ("公允价值变动损益", "其他综合收益", "递延所得税资产", "递延所得税负债")


def run_l2_checks(
    lines: list[VoucherLine],
    industry: str,
    taxpayer_type: str,
    accounting_standard: str,
    entity_type: str = "corporate",
) -> list[Finding]:
    findings: list[Finding] = []
    # --- 增值税层面 ---
    findings.extend(check_small_scale_vat_detail_accounts(lines, taxpayer_type))
    findings.extend(check_small_scale_output_tax_account(lines, taxpayer_type))
    findings.extend(check_small_scale_price_tax_combined(lines, taxpayer_type))
    findings.extend(check_small_scale_reduced_rate_eligibility(lines, taxpayer_type))
    findings.extend(check_small_scale_filing_period(lines, taxpayer_type))
    findings.extend(check_small_scale_quarterly_filing(lines, taxpayer_type))
    findings.extend(check_small_scale_tax_exempt(lines, taxpayer_type))
    findings.extend(check_small_scale_proxy_invoice(lines, taxpayer_type))
    findings.extend(check_general_vat_revenue_without_output_tax(lines, taxpayer_type))
    findings.extend(check_general_vat_input_tax_compliance(lines, taxpayer_type))
    findings.extend(check_general_vat_input_transfer(lines, taxpayer_type))
    findings.extend(check_general_vat_tax_reduction(lines, taxpayer_type))
    findings.extend(check_general_vat_deemed_sales(lines, taxpayer_type))
    findings.extend(check_general_vat_invoice_mismatch(lines, taxpayer_type))
    findings.extend(check_general_vat_tax_obligation_timing(lines, taxpayer_type))
    findings.extend(check_general_vat_extracharges(lines, taxpayer_type))
    findings.extend(check_general_vat_differential(lines, taxpayer_type))
    findings.extend(check_general_vat_period_end_carry(lines, taxpayer_type))
    findings.extend(check_non_vat_subject_uses_vat_accounts(lines, taxpayer_type))
    # --- 行业层面 ---
    findings.extend(check_manufacturing_cost_chain(lines, industry))
    findings.extend(check_manufacturing_inventory(lines, industry))
    findings.extend(check_mfg_overhead_components(lines, industry))
    findings.extend(check_mfg_consignment(lines, industry))
    findings.extend(check_mfg_estimated_reversal(lines, industry))
    findings.extend(check_mfg_consumption_tax(lines, industry, taxpayer_type))
    findings.extend(check_mfg_export_rebate(lines, industry, taxpayer_type))
    findings.extend(check_retail_cost_chain(lines, industry))
    findings.extend(check_service_revenue_cost_match(lines, industry))
    findings.extend(check_service_revenue_recognition(lines, industry))
    findings.extend(check_service_cross_period_revenue(lines, industry))
    findings.extend(check_service_salary_ratio(lines, industry))
    findings.extend(check_service_agency_transactions(lines, industry, taxpayer_type))
    findings.extend(check_service_certification_vat(lines, industry, taxpayer_type))
    findings.extend(check_service_small_scale_rate_restriction(lines, industry, taxpayer_type))
    findings.extend(check_non_construction_project_accounts(lines, industry))
    # --- 会计准则层面 ---
    findings.extend(check_business_entity_accounting_standard(lines, accounting_standard))
    findings.extend(check_small_business_accounting_standard(lines, accounting_standard))
    # --- 纳税实体类型（所得税层面）---
    findings.extend(check_owner_salary_deductibility(lines, entity_type))
    findings.extend(check_income_tax_accounting(lines, entity_type))
    findings.extend(check_shareholder_loan_year_end(lines, entity_type))
    findings.extend(check_partnership_income_tax(lines, entity_type))
    findings.extend(check_small_low_profit_conditions(lines, entity_type, taxpayer_type))
    findings.extend(check_high_tech_tax_rate(lines, entity_type))
    findings.extend(check_high_tech_rd_deduction(lines, entity_type))
    return findings


def check_small_scale_vat_detail_accounts(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "small_scale_vat":
        return []

    suspicious_lines = [line for line in lines if contains_any(line.account_name, VAT_DETAIL_KEYWORDS)]
    findings: list[Finding] = []
    for index, line in enumerate(suspicious_lines, start=1):
        findings.append(
            Finding(
                finding_id=f"F-L2-001-{index:03d}",
                rule_id="L2-001",
                rule_name="小规模纳税人增值税明细科目检查",
                title="小规模纳税人使用了一般纳税人口径的进销项明细科目",
                layer="L2",
                severity="HIGH",
                status="review_required",
                voucher_no=line.voucher_no,
                voucher_date=line.voucher_date,
                account_name=line.account_name,
                amount=max(abs(line.debit_amount), abs(line.credit_amount)),
                evidence=[f"凭证 {line.voucher_no} 第 {line.row_no} 行科目为「{line.account_name}」。"],
                calculation="客户纳税人类型为小规模纳税人，但科目名称包含进项税额、销项税额等一般纳税人常用明细。",
                recommendation="复核客户纳税人资格和科目设置。小规模纳税人通常不按进项税额、销项税额分设明细；如期间已转为一般纳税人，应调整客户基础信息或拆分检查期间。",
                requires_human_review=True,
                source_refs=source_refs([line]),
            )
        )
    return findings


def check_general_vat_revenue_without_output_tax(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "general_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        revenue_lines = [
            line
            for line in voucher_lines
            if line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
        ]
        if not revenue_lines:
            continue
        if contains_any(join_text(voucher_lines), TAX_EXEMPT_KEYWORDS):
            continue
        if any(contains_any(line.account_name, VAT_ACCOUNT_KEYWORDS) for line in voucher_lines):
            continue

        first_line = revenue_lines[0]
        revenue_amount = round(sum(line.credit_amount for line in revenue_lines), 2)
        findings.append(
            Finding(
                finding_id=f"F-L2-002-{index:03d}",
                rule_id="L2-002",
                rule_name="一般纳税人收入凭证销项税匹配检查",
                title="一般纳税人确认收入时未在同张凭证识别到增值税销项或应交税费科目",
                layer="L2",
                severity="MEDIUM",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                amount=revenue_amount,
                evidence=[f"凭证 {voucher_no} 存在贷方收入 {revenue_amount:,.2f}，但同张凭证未识别到应交税费、销项税额或简易计税相关科目。"],
                calculation="收入贷方发生额 > 0，且同凭证税费科目命中数 = 0；摘要未命中免税、不征税、零税率、出口、简易计税等排除关键词。",
                recommendation="结合发票、合同和纳税申报口径复核。若属于免税、不征税、零税率、出口或简易计税业务，应在摘要或辅助资料中补充依据；若为正常应税销售，需确认是否漏记销项税额。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines),
            )
        )
    return findings


def check_small_scale_output_tax_account(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "small_scale_vat":
        return []

    suspicious_lines = [line for line in lines if "销项税额" in line.account_name]
    findings: list[Finding] = []
    for index, line in enumerate(suspicious_lines, start=1):
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-S-002-{index:03d}",
                rule_id="L2-TAX-S-002",
                rule_name="小规模销项税科目错用",
                title="小规模纳税人使用了销项税额明细科目",
                layer="L2",
                severity="HIGH",
                status="review_required",
                voucher_no=line.voucher_no,
                voucher_date=line.voucher_date,
                account_name=line.account_name,
                amount=max(abs(line.debit_amount), abs(line.credit_amount)),
                evidence=[f"凭证 {line.voucher_no} 第 {line.row_no} 行科目为「{line.account_name}」。"],
                calculation="客户纳税人类型为小规模纳税人，但科目名称包含「销项税额」明细。",
                recommendation="复核科目体系是否误用一般纳税人口径。小规模纳税人通常使用「应交税费-应交增值税」，不应分设销项税额明细。",
                requires_human_review=True,
                source_refs=source_refs([line]),
            )
        )
    return findings


def check_small_scale_price_tax_combined(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "small_scale_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        revenue_lines = [
            line
            for line in voucher_lines
            if line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
        ]
        if not revenue_lines:
            continue
        tax_lines = [
            line
            for line in voucher_lines
            if line.credit_amount > 0 and contains_any(line.account_name, SMALL_SCALE_VAT_ACCOUNT_KEYWORDS)
        ]
        if not tax_lines:
            continue
        if any("销项税额" in line.account_name for line in tax_lines):
            continue

        revenue_amount = round(sum(line.credit_amount for line in revenue_lines), 2)
        tax_amount = round(sum(line.credit_amount for line in tax_lines), 2)
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-S-003-{index:03d}",
                rule_id="L2-TAX-S-003",
                rule_name="小规模价税合并复核",
                title="小规模收入凭证存在收入与增值税分列线索",
                layer="L2",
                severity="INFO",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=revenue_lines[0].voucher_date,
                account_name=revenue_lines[0].account_name,
                amount=revenue_amount,
                evidence=[
                    f"凭证 {voucher_no} 同时存在贷方收入 {revenue_amount:,.2f} 和贷方应交增值税相关金额 {tax_amount:,.2f}。"
                ],
                calculation="小规模纳税人收入通常按价税合计确认；凭证中若将收入与应交增值税分列，需要结合发票、合同和企业核算政策复核。",
                recommendation="复核该凭证是否按小规模价税合计口径入账。若企业内部先分离税额再结转，应保留发票和计税依据；若误按一般纳税人口径处理，应调整收入与税费确认方式。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_small_scale_reduced_rate_eligibility(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "small_scale_vat":
        return []

    findings: list[Finding] = []
    ineligible_keywords = ("不动产销售", "不动产租赁", "建筑", "鉴证咨询", "娱乐", "转让土地使用权")
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)
        if not contains_any(text, REDUCED_RATE_KEYWORDS):
            continue
        # 方向锁：我方应为服务提供方（有收入贷方），排除采购场景
        has_revenue = any(
            line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
            for line in voucher_lines
        )
        if not has_revenue:
            continue
        matched = [keyword for keyword in ineligible_keywords if keyword in text]
        if not matched:
            continue
        first_line = voucher_lines[0]
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-S-004-{index:03d}",
                rule_id="L2-TAX-S-004",
                rule_name="小规模 1% 征收率适用性复核",
                title="减按 1% 线索同时命中需复核的业务类型",
                layer="L2",
                severity="MEDIUM",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                evidence=[f"凭证 {voucher_no} 摘要或科目命中减按 1% 线索，并命中业务关键词：{', '.join(matched)}。"],
                calculation="凭证文本同时包含减按 1%/1% 征收率线索和特定业务类型关键词；该判断只能提示复核，最终适用性需以当期政策、发票和申报表为准。",
                recommendation="复核业务实质、发票税率/征收率和当期小规模税收优惠政策。若该业务确可适用减按政策，应在底稿中保留政策依据和发票证据。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_small_scale_filing_period(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "small_scale_vat":
        return []
    if not _has_small_scale_vat_activity(lines):
        return []

    latest = _latest_voucher_date(lines)
    if latest is None or latest.day != calendar.monthrange(latest.year, latest.month)[1]:
        return []
    if _has_tax_settlement(lines):
        return []

    activity_lines = _small_scale_vat_activity_lines(lines)
    return [
        Finding(
            finding_id="F-L2-TAX-S-005-001",
            rule_id="L2-TAX-S-005",
            rule_name="小规模增值税申报口径复核",
            title="月末存在应交增值税活动但未识别到结转或缴纳线索",
            layer="L2",
            severity="LOW",
            status="review_required",
            voucher_date=latest.isoformat(),
            account_name=activity_lines[0].account_name if activity_lines else None,
            evidence=[f"检查期间最晚凭证日期为 {latest.isoformat()}，且存在应交增值税相关发生额，但未命中结转、缴纳、减免等处理关键词。"],
            calculation="最晚凭证日为自然月末；应交增值税相关科目发生额 > 0；全量凭证文本未命中结转/缴纳/减免处理线索。",
            recommendation="复核导出期间是否包含月末税费处理凭证，并与增值税申报表核对。若为季度申报且月末不做处理，可将本条作为提示或设置豁免。",
            requires_human_review=True,
            source_refs=source_refs(activity_lines[:10]),
        )
    ]


def check_small_scale_quarterly_filing(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "small_scale_vat":
        return []
    if not _has_small_scale_vat_activity(lines):
        return []

    latest = _latest_voucher_date(lines)
    if latest is None:
        return []
    is_quarter_end = latest.month in (3, 6, 9, 12) and latest.day == calendar.monthrange(latest.year, latest.month)[1]
    if not is_quarter_end or _has_tax_settlement(lines):
        return []

    activity_lines = _small_scale_vat_activity_lines(lines)
    return [
        Finding(
            finding_id="F-L2-TAX-S-006-001",
            rule_id="L2-TAX-S-006",
            rule_name="小规模季度申报合规复核",
            title="季度末存在应交增值税活动但未识别到季度结转或缴纳线索",
            layer="L2",
            severity="LOW",
            status="review_required",
            voucher_date=latest.isoformat(),
            account_name=activity_lines[0].account_name if activity_lines else None,
            evidence=[f"检查期间最晚凭证日期为季度末 {latest.isoformat()}，存在应交增值税相关发生额，但未命中结转、缴纳、减免等处理关键词。"],
            calculation="最晚凭证日为自然季度末；应交增值税相关科目发生额 > 0；全量凭证文本未命中季度税费处理线索。",
            recommendation="复核季度申报表、缴税凭证和账务结转凭证是否已纳入本次检查。若凭证导出未覆盖申报处理日，应补充后重跑或在报告中说明范围限制。",
            requires_human_review=True,
            source_refs=source_refs(activity_lines[:10]),
        )
    ]


def check_small_scale_tax_exempt(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "small_scale_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)
        if not contains_any(text, ("免税", "小微", "月10万", "季30万")):
            continue
        has_revenue_line = any(
            line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
            for line in voucher_lines
        )
        if not has_revenue_line:
            continue
        if contains_any(text, TAX_EXEMPT_SUPPORT_KEYWORDS):
            continue
        first_line = voucher_lines[0]
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-S-008-{index:03d}",
                rule_id="L2-TAX-S-008",
                rule_name="小规模免税项目复核",
                title="免税收入线索缺少税费或减免处理说明",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                evidence=[f"凭证 {voucher_no} 命中免税/小微/月10万/季30万等关键词并存在收入贷方，但未识别到营业外收入、其他收益、政府补助、减免税款或应交税费说明。"],
                calculation="凭证文本存在免税线索和收入确认线索，但缺少税费减免、补助或申报处理相关科目/摘要证据。",
                recommendation="结合增值税申报表、免税政策依据和发票信息复核。若确属小规模免税收入，应在摘要或底稿中补充免税依据和税费处理说明。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_non_vat_subject_uses_vat_accounts(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    if taxpayer_type != "non_vat":
        return []

    suspicious_lines = [line for line in lines if contains_any(line.account_name, VAT_ACCOUNT_KEYWORDS)]
    if not suspicious_lines:
        return []

    sample = suspicious_lines[:10]
    return [
        Finding(
            finding_id="F-L2-003-001",
            rule_id="L2-003",
            rule_name="非增值税主体税费科目检查",
            title="非增值税纳税主体出现增值税相关科目",
            layer="L2",
            severity="HIGH",
            status="review_required",
            account_name=sample[0].account_name,
            evidence=[f"识别到 {len(suspicious_lines)} 行增值税相关科目，示例行号：{row_list(sample)}。"],
            calculation="客户纳税人类型为非增值税纳税主体，但科目名称命中应交税费、应交增值税、销项税额等关键词。",
            recommendation="复核客户基础信息是否选择错误，或确认该主体是否实际存在应税业务、代扣代缴、历史税款清缴等特殊情形。",
            requires_human_review=True,
            source_refs=source_refs(sample),
        )
    ]


def check_manufacturing_cost_chain(lines: list[VoucherLine], industry: str) -> list[Finding]:
    if industry != "manufacturing" or not has_revenue(lines):
        return []
    if any(contains_any(line.account_name, PRODUCTION_COST_KEYWORDS) for line in lines):
        return []

    revenue_lines = [line for line in lines if contains_any(line.account_name, REVENUE_KEYWORDS)]
    return [
        Finding(
            finding_id="F-L2-004-001",
            rule_id="L2-004",
            rule_name="制造业收入成本链条检查",
            title="制造业账套存在收入但未识别到生产、存货或主营业务成本科目",
            layer="L2",
            severity="MEDIUM",
            status="review_required",
            account_name=revenue_lines[0].account_name if revenue_lines else None,
            evidence=["当前期间存在收入类科目，但未识别到生产成本、制造费用、原材料、库存商品或主营业务成本等制造业成本链条科目。"],
            calculation="行业 = 制造业；收入类科目命中数 > 0；制造业成本链条科目命中数 = 0。",
            recommendation="复核凭证导出范围是否完整。若本期有销售，通常应能追溯存货、生产成本归集或成本结转；若仅导出了部分凭证，应补充成本、存货和结转凭证后重跑检查。",
            requires_human_review=True,
            source_refs=source_refs(revenue_lines[:10]),
        )
    ]


def check_retail_cost_chain(lines: list[VoucherLine], industry: str) -> list[Finding]:
    if industry != "retail" or not has_revenue(lines):
        return []
    if any(contains_any(line.account_name, RETAIL_COST_KEYWORDS) for line in lines):
        return []

    revenue_lines = [line for line in lines if contains_any(line.account_name, REVENUE_KEYWORDS)]
    return [
        Finding(
            finding_id="F-L2-005-001",
            rule_id="L2-005",
            rule_name="零售业收入成本链条检查",
            title="零售业账套存在收入但未识别到库存商品或销售成本科目",
            layer="L2",
            severity="MEDIUM",
            status="review_required",
            account_name=revenue_lines[0].account_name if revenue_lines else None,
            evidence=["当前期间存在收入类科目，但未识别到库存商品、主营业务成本、商品进销差价或发出商品等零售业成本链条科目。"],
            calculation="行业 = 零售业；收入类科目命中数 > 0；零售业成本链条科目命中数 = 0。",
            recommendation="复核是否漏导库存和成本结转凭证。若采用月末集中结转成本，应确认检查期间包含月末结转凭证。",
            requires_human_review=True,
            source_refs=source_refs(revenue_lines[:10]),
        )
    ]


def check_retail_gift_card(lines: list[VoucherLine], industry: str) -> list[Finding]:
    if industry != "retail":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)
        if not contains_any(text, RETAIL_GIFT_CARD_KEYWORDS):
            continue
        has_advance_credit = any(
            line.credit_amount > 0 and contains_any(line.account_name, ADVANCE_RECEIPT_KEYWORDS)
            for line in voucher_lines
        )
        if has_advance_credit:
            continue
        findings.append(
            Finding(
                finding_id=f"F-L2-IND-RTL-004-{index:03d}",
                rule_id="L2-IND-RTL-004",
                rule_name="零售业购物卡/预收账款检查",
                title="购物卡或储值卡业务未识别到预收账款/合同负债贷方",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                account_name=next((line.account_name for line in voucher_lines), ""),
                evidence=[f"凭证 {voucher_no} 摘要或科目命中购物卡/储值卡/充值卡关键词，但同凭证未识别到预收账款或合同负债贷方。"],
                calculation="购物卡、储值卡或充值卡收款通常不应立即确认为销售收入，应先计入预收账款或合同负债。",
                recommendation="复核该业务是否为发卡/充值环节。若是，应确认是否需要贷记预收账款或合同负债；若已消费核销，应在摘要中说明核销依据。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_retail_cash_pos(lines: list[VoucherLine], industry: str) -> list[Finding]:
    if industry != "retail":
        return []

    findings: list[Finding] = []
    retail_scene_keywords = ("门店", "零售", "收银", "POS", "微信", "支付宝", "银联")
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)
        has_retail_revenue = any(
            line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
            for line in voucher_lines
        )
        if not has_retail_revenue or not contains_any(text, retail_scene_keywords):
            continue
        has_collection_debit = any(
            line.debit_amount > 0 and contains_any(line.account_name, RETAIL_COLLECTION_KEYWORDS)
            for line in voucher_lines
        )
        if has_collection_debit:
            continue
        findings.append(
            Finding(
                finding_id=f"F-L2-IND-RTL-005-{index:03d}",
                rule_id="L2-IND-RTL-005",
                rule_name="零售业现金/POS 收款识别",
                title="零售收款场景未识别到现金、银行或第三方支付借方",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                account_name=next((line.account_name for line in voucher_lines if contains_any(line.account_name, REVENUE_KEYWORDS)), ""),
                evidence=[f"凭证 {voucher_no} 命中门店/零售/收银/POS/微信/支付宝等零售收款关键词，并存在收入贷方，但未识别到现金、银行存款或第三方支付借方。"],
                calculation="零售收款凭证通常应有库存现金、银行存款、POS、微信或支付宝等收款科目借方。",
                recommendation="复核是否漏记收款科目，或该凭证是否只是收入结转、平台挂账而非实际收款。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_retail_sales_allowance(lines: list[VoucherLine], industry: str) -> list[Finding]:
    if industry != "retail":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)
        if not contains_any(text, RETAIL_ALLOWANCE_KEYWORDS):
            continue
        has_counterparty = any(contains_any(line.account_name, RECEIVABLE_OR_CASH_KEYWORDS) for line in voucher_lines)
        if has_counterparty:
            continue
        findings.append(
            Finding(
                finding_id=f"F-L2-IND-RTL-S-006-{index:03d}",
                rule_id="L2-IND-RTL-S-006",
                rule_name="零售业小规模销售折让检查",
                title="销售折让/退货凭证未识别到应收或收款冲减科目",
                layer="L2",
                severity="MEDIUM",
                status="review_required",
                voucher_no=voucher_no,
                account_name=next((line.account_name for line in voucher_lines), ""),
                evidence=[f"凭证 {voucher_no} 摘要或科目命中销售折让、折扣、退货、退款或红字关键词，但未识别到应收账款、银行存款、现金或第三方支付科目。"],
                calculation="销售折让或退货通常需要冲减应收、银行、现金或第三方支付往来。",
                recommendation="复核是否漏记客户退款/应收冲减分录；若是仅内部价格调整，应补充摘要说明业务背景。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_non_construction_project_accounts(lines: list[VoucherLine], industry: str) -> list[Finding]:
    if industry == "construction":
        return []

    suspicious_lines = [line for line in lines if contains_any(line.account_name, CONSTRUCTION_ACCOUNT_KEYWORDS)]
    if not suspicious_lines:
        return []

    sample = suspicious_lines[:10]
    return [
        Finding(
            finding_id="F-L2-006-001",
            rule_id="L2-006",
            rule_name="行业科目口径匹配检查",
            title="非建筑施工行业出现工程施工或合同结算类科目",
            layer="L2",
            severity="LOW",
            status="review_required",
            account_name=sample[0].account_name,
            evidence=[f"当前行业为 {industry}，但识别到工程施工、工程结算、合同履约成本或合同结算类科目，示例行号：{row_list(sample)}。"],
            calculation="行业 != construction，且科目名称命中建筑施工或项目履约成本关键词。",
            recommendation="复核行业标签是否选择正确。若客户确有工程项目、装修安装或长期履约业务，可保留；否则需关注科目体系是否沿用旧账套或归类不当。",
            requires_human_review=True,
            source_refs=source_refs(sample),
        )
    ]


def check_business_entity_accounting_standard(lines: list[VoucherLine], accounting_standard: str) -> list[Finding]:
    if accounting_standard != "business_entity_standard":
        return []

    suspicious_lines = [line for line in lines if contains_any(line.account_name, BUSINESS_ENTITY_CORPORATE_KEYWORDS)]
    if not suspicious_lines:
        return []

    sample = suspicious_lines[:10]
    return [
        Finding(
            finding_id="F-L2-007-001",
            rule_id="L2-007",
            rule_name="事业单位会计制度科目口径检查",
            title="事业单位账套出现企业利润表口径科目",
            layer="L2",
            severity="MEDIUM",
            status="review_required",
            account_name=sample[0].account_name,
            evidence=[f"会计准则/制度为事业单位会计制度，但识别到主营业务收入、主营业务成本、本年利润、利润分配或所得税费用等企业会计科目，示例行号：{row_list(sample)}。"],
            calculation="会计准则/制度 = business_entity_standard，且科目名称命中企业损益或利润分配科目关键词。",
            recommendation="复核客户适用制度。若客户实际为企业法人，应修改客户基础信息；若确为事业单位，应确认科目映射是否使用了企业账套模板。",
            requires_human_review=True,
            source_refs=source_refs(sample),
        )
    ]


def check_small_business_accounting_standard(lines: list[VoucherLine], accounting_standard: str) -> list[Finding]:
    if accounting_standard != "small_business_standard":
        return []

    suspicious_lines = [line for line in lines if contains_any(line.account_name, SMALL_BUSINESS_UNCOMMON_KEYWORDS)]
    if not suspicious_lines:
        return []

    sample = suspicious_lines[:10]
    return [
        Finding(
            finding_id="F-L2-008-001",
            rule_id="L2-008",
            rule_name="小企业会计准则科目口径检查",
            title="小企业会计准则账套出现复杂准则口径科目",
            layer="L2",
            severity="LOW",
            status="review_required",
            account_name=sample[0].account_name,
            evidence=[f"识别到公允价值变动损益、其他综合收益、递延所得税等复杂准则口径科目，示例行号：{row_list(sample)}。"],
            calculation="会计准则/制度 = small_business_standard，且科目名称命中企业会计准则下更常见的复杂计量科目。",
            recommendation="复核客户是否仍适用小企业会计准则。若确需使用复杂金融资产、公允价值或递延所得税处理，应考虑调整适用准则或在报告中单独说明。",
            requires_human_review=True,
            source_refs=source_refs(sample),
        )
    ]


def group_by_voucher(lines: list[VoucherLine]) -> dict[str, list[VoucherLine]]:
    grouped: dict[str, list[VoucherLine]] = defaultdict(list)
    for line in lines:
        grouped[line.voucher_no].append(line)
    return dict(grouped)


# 行业新增的检查函数
def check_manufacturing_inventory(
    lines: list[VoucherLine],
    params: dict | None = None,
    alias: dict | None = None,
) -> list[Finding]:
    """制造业：存货与生产成本链条检查

    识别原材料/库存商品/生产成本之间的逻辑漏洞：
    - 期末仍有大额原材料，但本期未识别到领用或转出
    - 期末仍有大额库存商品，但本期未识别到销售出库
    """
    findings: list[Finding] = []
    if not lines:
        return findings

    inventory_keywords = ("原材料", "库存商品", "生产成本", "在产品")
    material_lines = [ln for ln in lines if contains_any(ln.account_name, inventory_keywords)]
    if not material_lines:
        return findings

    # 简化：按月统计借方和贷方
    debit_total = sum(ln.debit_amount for ln in material_lines)
    credit_total = sum(ln.credit_amount for ln in material_lines)
    net = debit_total - credit_total

    # 净借方过大 = 进了没出
    if net > 100000 and credit_total == 0:
        findings.append(
            Finding(
                finding_id="F-L2-IND-MFG-001",
                rule_id="L2-IND-MFG-001",
                rule_name="制造业存货链条检查",
                title="存货/生产成本净借方大但无对应贷方",
                layer="L2",
                severity="MEDIUM",
                status="review_required",
                account_name="原材料/库存商品",
                amount=net,
                evidence=[
                    f"制造业行业识别到存货类科目借方合计 {debit_total:,.2f}，贷方合计 {credit_total:,.2f}。",
                ],
                calculation=f"净借方 = 借方 {debit_total:,.2f} - 贷方 {credit_total:,.2f} = {net:,.2f}。",
                recommendation="复核是否存在未结转生产成本、未结转库存商品销售成本或漏录领用出库。",
                requires_human_review=True,
                source_refs=source_refs(material_lines[:10]),
            )
        )
    return findings


def check_retail_promotion(
    lines: list[VoucherLine],
    params: dict | None = None,
    alias: dict | None = None,
) -> list[Finding]:
    """零售业：促销折让检查

    - 摘要中含"促销/折让/折扣"但没有对应销售费用或销售折扣科目
    """
    findings: list[Finding] = []
    promotion_keywords = ("促销", "折让", "折扣", "满减", "买赠")
    sales_expense_keywords = ("销售费用", "销售折扣", "销售折让", "商品进销差价")

    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)
        if not contains_any(text, promotion_keywords):
            continue
        if contains_any(text, sales_expense_keywords):
            continue
        findings.append(
            Finding(
                finding_id=f"F-L2-IND-RTL-001-{index:03d}",
                rule_id="L2-IND-RTL-001",
                rule_name="零售促销折让凭证检查",
                title="促销/折让凭证未识别到销售费用或销售折让科目",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                account_name=next((ln.account_name for ln in voucher_lines), ""),
                evidence=[f"凭证 {voucher_no} 摘要含促销/折让/折扣/满减/买赠关键词，但未识别到销售费用或销售折让科目。"],
                calculation="零售业行业下，促销类业务的折让/折扣应入销售费用或销售折让。",
                recommendation="复核促销业务的科目选择。常见做法：折扣进销售费用，折让进销售折让。",
                requires_human_review=False,
                source_refs=source_refs(voucher_lines[:5]),
            )
        )
    return findings


def check_service_revenue_recognition(
    lines: list[VoucherLine],
    params: dict | None = None,
    alias: dict | None = None,
) -> list[Finding]:
    """服务业：收入确认时点检查

    - 摘要含"预收"或"已开票未确认"
    - 收入科目贷方在服务期前
    - 简化规则：跨期标志摘要集中告警
    """
    findings: list[Finding] = []
    risk_keywords = ("预收", "已开票", "未确认", "未提供", "待摊")
    for index, line in enumerate(lines, start=1):
        if line.credit_amount <= 0:
            continue
        if not contains_any(line.account_name, REVENUE_KEYWORDS):
            continue
        if not contains_any(line.summary, risk_keywords):
            continue
        findings.append(
            Finding(
                finding_id=f"F-L2-IND-SVC-001-{index:03d}",
                rule_id="L2-IND-SVC-001",
                rule_name="服务业收入确认时点检查",
                title="服务收入确认时点可疑",
                layer="L2",
                severity="MEDIUM",
                status="review_required",
                voucher_no=line.voucher_no,
                voucher_date=line.voucher_date,
                account_name=line.account_name,
                amount=line.credit_amount,
                evidence=[f"行 {line.row_no} 摘要 {line.summary}，贷方 {line.credit_amount:,.2f}。"],
                calculation="服务业应在服务已提供时确认收入，关键词提示提前确认风险。",
                recommendation="复核服务期、合同条款、发票时点，确认是否应确认收入或计入合同负债/预收账款。",
                requires_human_review=True,
                source_refs=source_refs([line]),
            )
        )
    return findings


def check_construction_subcontract(
    lines: list[VoucherLine],
    params: dict | None = None,
    alias: dict | None = None,
) -> list[Finding]:
    """建筑业：分包与合同结算检查

    - 工程施工/合同结算科目借方大但未识别到分包结算/应付账款
    """
    findings: list[Finding] = []
    keywords = ("工程施工", "合同结算", "合同履约成本")
    subcontract_keywords = ("应付账款", "应付分包款", "预付账款")
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        if not any(contains_any(ln.account_name, keywords) for ln in voucher_lines):
            continue
        if any(contains_any(ln.account_name, subcontract_keywords) for ln in voucher_lines):
            continue
        text = join_text(voucher_lines)
        if "分包" in text or "劳务" in text:
            continue
        # 仅在工程类借方金额较大时告警
        debit_total = sum(ln.debit_amount for ln in voucher_lines)
        if debit_total < 50000:
            continue
        findings.append(
            Finding(
                finding_id=f"F-L2-IND-CON-001-{index:03d}",
                rule_id="L2-IND-CON-001",
                rule_name="建筑业分包结算检查",
                title="工程类科目借方大但未识别到应付账款或分包款",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                account_name=next((ln.account_name for ln in voucher_lines if contains_any(ln.account_name, keywords)), ""),
                amount=debit_total,
                evidence=[f"凭证 {voucher_no} 借方合计 {debit_total:,.2f}，无应付账款/应付分包款/预付账款配对。"],
                calculation="建筑业分包工程常通过应付账款或预付账款结算，识别不到配对科目。",
                recommendation="复核是否漏录对端应付/预付分录，或属于自营工程无分包。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:5]),
            )
        )
    return findings


def check_technology_rd(
    lines: list[VoucherLine],
    params: dict | None = None,
    alias: dict | None = None,
) -> list[Finding]:
    """科技公司：研发费用加计扣除线索

    - 研发费用科目存在但没有研发领料或人工相关辅助
    - 研发费用借方大但本期没有无形资产或开发支出对应增加
    """
    findings: list[Finding] = []
    rd_keywords = ("研发费用", "研发支出", "开发支出")
    rd_lines = [ln for ln in lines if contains_any(ln.account_name, rd_keywords)]
    if not rd_lines:
        return findings

    debit_total = sum(ln.debit_amount for ln in rd_lines)
    if debit_total < 100000:
        return findings  # 金额太小，不构成风险

    # 检查是否同时存在材料领用、人工分配
    material_keywords = ("原材料", "应付职工薪酬", "工资", "材料")
    has_material = any(contains_any(ln.account_name, material_keywords) for ln in rd_lines)

    if not has_material:
        findings.append(
            Finding(
                finding_id="F-L2-IND-TEC-001",
                rule_id="L2-IND-TEC-001",
                rule_name="科技公司研发费用归集检查",
                title="研发费用金额大但缺少材料/人工归集",
                layer="L2",
                severity="LOW",
                status="review_required",
                account_name="研发费用",
                amount=debit_total,
                evidence=[
                    f"研发费用借方合计 {debit_total:,.2f}，但未识别到原材料领用、应付职工薪酬、工资等归集科目。",
                ],
                calculation="研发费用加计扣除需归集料、工、费，缺一项会削弱加计扣除可追溯性。",
                recommendation="复核研发费用归集的料、工、费是否齐全。完善归集便于研发费用加计扣除申报。",
                requires_human_review=True,
                source_refs=source_refs(rd_lines[:10]),
            )
        )
    return findings


def _small_scale_vat_activity_lines(lines: Iterable[VoucherLine]) -> list[VoucherLine]:
    return [
        line
        for line in lines
        if contains_any(line.account_name, SMALL_SCALE_VAT_ACCOUNT_KEYWORDS)
        and (line.debit_amount > 0 or line.credit_amount > 0)
    ]


def _has_small_scale_vat_activity(lines: Iterable[VoucherLine]) -> bool:
    return bool(_small_scale_vat_activity_lines(lines))


def _has_tax_settlement(lines: Iterable[VoucherLine]) -> bool:
    return contains_any(join_text(lines), TAX_SETTLEMENT_KEYWORDS)


def _latest_voucher_date(lines: Iterable[VoucherLine]) -> date | None:
    parsed: list[date] = []
    for line in lines:
        try:
            parsed.append(date.fromisoformat(line.voucher_date[:10]))
        except ValueError:
            continue
    return max(parsed) if parsed else None


def has_revenue(lines: Iterable[VoucherLine]) -> bool:
    return any(line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS) for line in lines)


def contains_any(value: str, keywords: Iterable[str]) -> bool:
    return any(keyword in value for keyword in keywords)


def join_text(lines: Iterable[VoucherLine]) -> str:
    return " ".join(f"{line.summary} {line.account_name}" for line in lines)


def source_refs(lines: list[VoucherLine]) -> list[dict]:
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


# ============================================================
# 纳税实体类型规则 —— 所得税层面检查
# ============================================================

# 关键词库
OWNER_WITHDRAWAL_KEYWORDS = ("业主提款", "业主往来", "个人提款", "经营者提款")
DIVIDEND_KEYWORDS = ("利润分配", "应付股利", "应付利润", "未分配利润", "分红")
SHAREHOLDER_LOAN_KEYWORDS = ("其他应收款-股东", "其他应收款-个人", "股东借款", "股东往来")
CORP_INCOME_TAX_KEYWORDS = ("所得税费用", "应交企业所得税", "企业所得税")
IIT_BUSINESS_KEYWORDS = ("个人所得税", "经营所得", "应交个人所得税", "个税")
PARTNER_KEYWORDS = ("合伙人提款", "合伙人往来", "合伙人资本", "应付合伙人利润")

SMALL_LOW_PROFIT_REVENUE_THRESHOLD = 30_000_000.0  # 3000万（保守预检值）
SMALL_LOW_PROFIT_INCOME_THRESHOLD = 3_000_000.0    # 300万应税所得


def check_owner_salary_deductibility(lines: list[VoucherLine], entity_type: str) -> list[Finding]:
    """个体工商户 / 个人独资企业：业主本人工资不得税前扣除。

    适用实体：individual_business, sole_proprietorship
    检查逻辑：在"应付职工薪酬"或"管理费用-工资"科目下，如果摘要或辅助核算
              包含"业主""本人""经营者"等关键词，则记为疑点。
    """
    if entity_type not in ("individual_business", "sole_proprietorship"):
        return []

    salary_keywords = ("应付职工薪酬", "管理费用-工资", "应付工资", "工资")
    owner_keywords = ("业主", "本人", "经营者", "投资人", "负责人")
    findings: list[Finding] = []

    for line in lines:
        if not contains_any(line.account_name, salary_keywords):
            continue
        combined = f"{line.summary} {line.auxiliary}"
        if contains_any(combined, owner_keywords):
            findings.append(
                Finding(
                    rule_id="L2-ENTITY-001",
                    rule_name="业主/投资人工资不得税前扣除",
                    severity="HIGH",
                    voucher_no=line.voucher_no,
                    voucher_date=line.voucher_date,
                    account_name=line.account_name,
                    amount=max(line.debit_amount, line.credit_amount),
                    evidence=[
                        f"实体类型：{entity_type}，适用个人所得税（经营所得），业主/投资人自身工资不得在税前扣除。",
                        f"分录行 {line.row_no}：{line.account_name} {max(line.debit_amount, line.credit_amount):,.2f}，摘要/辅助核算包含业主标识。",
                    ],
                    calculation="",
                    recommendation="业主/投资人本人的工资薪金不得作为成本费用在税前扣除，应从应纳税所得额中调增。",
                    requires_human_review=True,
                    source_refs=source_refs([line]),
                )
            )
    return findings


def check_income_tax_accounting(lines: list[VoucherLine], entity_type: str) -> list[Finding]:
    """纳税实体所得税计提方式检查。

    - 个体工商户/个人独资企业/合伙企业：不应使用"所得税费用"（企业所得税科目），
      应使用"个人所得税"或"应交个人所得税"。
    - 法人有限公司：不应出现个人经营所得个税计提。
    """
    findings: list[Finding] = []

    # 缴纳个税经营所得的实体，不应使用企业所得税科目
    if entity_type in ("individual_business", "sole_proprietorship", "partnership"):
        for line in lines:
            if contains_any(line.account_name, CORP_INCOME_TAX_KEYWORDS):
                findings.append(
                    Finding(
                        rule_id="L2-ENTITY-002",
                        rule_name=f"{entity_type} 不应计提企业所得税",
                        severity="HIGH",
                        voucher_no=line.voucher_no,
                        voucher_date=line.voucher_date,
                        account_name=line.account_name,
                        amount=max(line.debit_amount, line.credit_amount),
                        evidence=[
                            f"实体类型：{entity_type}，按税法规定不缴纳企业所得税。",
                            f"分录行 {line.row_no}：{line.account_name} {max(line.debit_amount, line.credit_amount):,.2f}。",
                        ],
                        calculation="",
                        recommendation=f"该实体应缴纳{'个人所得税（经营所得）' if entity_type != 'partnership' else '先分后税（合伙人分别缴纳所得税）'}，请删除企业所得税计提分录。",
                        requires_human_review=True,
                        source_refs=source_refs([line]),
                    )
                )
        return findings

    # 法人有限公司：不应出现经营所得个税
    if entity_type in ("corporate", "small_low_profit"):
        for line in lines:
            if contains_any(line.account_name, IIT_BUSINESS_KEYWORDS):
                findings.append(
                    Finding(
                        rule_id="L2-ENTITY-003",
                        rule_name="法人企业不应计提个人经营所得税",
                        severity="MEDIUM",
                        voucher_no=line.voucher_no,
                        voucher_date=line.voucher_date,
                        account_name=line.account_name,
                        amount=max(line.debit_amount, line.credit_amount),
                        evidence=[
                            f"实体类型：{entity_type}，应缴纳企业所得税而非个人所得税（经营所得）。",
                            f"分录行 {line.row_no}：{line.account_name} {max(line.debit_amount, line.credit_amount):,.2f}。",
                        ],
                        calculation="",
                        recommendation='法人有限公司应使用「所得税费用」科目计提企业所得税（税率25%或小型微利优惠税率），而非个税经营所得科目。',
                        requires_human_review=True,
                        source_refs=source_refs([line]),
                    )
                )

    return findings


def check_shareholder_loan_year_end(lines: list[VoucherLine], entity_type: str) -> list[Finding]:
    """法人有限公司：股东借款年末未归还视同分红检查。

    适用实体：corporate, small_low_profit
    检查逻辑：在"其他应收款-股东"或类似科目下，年末余额较大时提示风险。
    """
    if entity_type not in ("corporate", "small_low_profit"):
        return []

    # 查找股东借款科目的全年发生额
    shareholder_lines = [
        line for line in lines
        if contains_any(line.account_name, SHAREHOLDER_LOAN_KEYWORDS)
    ]
    if not shareholder_lines:
        return []

    # 按科目汇总
    by_account: dict[str, list[VoucherLine]] = defaultdict(list)
    for line in shareholder_lines:
        account = line.account_name.strip()
        by_account[account].append(line)

    findings: list[Finding] = []
    for account, entries in by_account.items():
        total_debit = sum(line.debit_amount for line in entries)
        total_credit = sum(line.credit_amount for line in entries)
        net = total_debit - total_credit
        if net > 10_000:  # 超过1万元才提示
            findings.append(
                Finding(
                    rule_id="L2-ENTITY-004",
                    rule_name="股东借款年末余额检查",
                    severity="HIGH",
                    account_name=account,
                    amount=net,
                    evidence=[
                        f"实体类型：{entity_type}（法人企业）。",
                        f"科目 {account} 全年借方合计 {total_debit:,.2f}，贷方合计 {total_credit:,.2f}，净借方余额 {net:,.2f}。",
                        "根据财税〔2003〕158号文，股东从公司借款年度终了未归还且未用于生产经营的，视同分红。",
                    ],
                    calculation=f"净余额 = 借方 {total_debit:,.2f} - 贷方 {total_credit:,.2f} = {net:,.2f}",
                    recommendation="请在年末前督促股东归还借款，或准备借款用于生产经营的证明材料；否则将视为分红代扣代缴20%个人所得税。",
                    requires_human_review=True,
                    source_refs=source_refs(entries[:10]),
                )
            )
    return findings


def check_partnership_income_tax(lines: list[VoucherLine], entity_type: str) -> list[Finding]:
    """合伙企业先分后税检查。

    适用实体：partnership
    1. 合伙企业账簿中不应出现"所得税费用"（企业层面不缴所得税）。
    2. 合伙人提款应通过"合伙人往来/合伙人提款"核算，而非"应付股利"。
    3. 本年利润应按协议比例计算各合伙人应纳税所得额（提示性）。
    """
    if entity_type != "partnership":
        return []

    findings: list[Finding] = []

    # 检查：凡是涉及"利润分配"或"应付股利"的科目，合伙企业应使用"合伙人往来"
    for line in lines:
        if contains_any(line.account_name, DIVIDEND_KEYWORDS):
            findings.append(
                Finding(
                    rule_id="L2-ENTITY-005",
                    rule_name="合伙企业利润分配科目检查",
                    severity="MEDIUM",
                    voucher_no=line.voucher_no,
                    voucher_date=line.voucher_date,
                    account_name=line.account_name,
                    amount=max(line.debit_amount, line.credit_amount),
                    evidence=[
                        f'实体类型：partnership（合伙企业），适用「先分后税」原则。',
                        f'分录行 {line.row_no}：{line.account_name} {max(line.debit_amount, line.credit_amount):,.2f}。',
                        '合伙企业利润分配应通过「合伙人往来」科目，不应使用「应付股利」等法人企业科目。',
                    ],
                    calculation='',
                    recommendation='将「利润分配」相关科目替换为「合伙人往来/应付合伙人利润」，并按合伙协议约定比例计算各合伙人应纳税所得额。',
                    requires_human_review=True,
                    source_refs=source_refs([line]),
                )
            )

    # 检查是否出现合伙人提款相关科目的异常
    partner_draw_lines = [line for line in lines if contains_any(line.account_name, PARTNER_KEYWORDS)]
    if not partner_draw_lines:
        findings.append(
            Finding(
                rule_id="L2-ENTITY-006",
                rule_name="合伙企业未设置合伙人往来科目",
                severity="INFO",
                evidence=[
                    '实体类型：partnership（合伙企业）。',
                    '未在凭证中发现「合伙人往来」「合伙人提款」等科目。',
                    '合伙企业应当通过合伙人资本账户核算各合伙人的出资、提款和利润分配。',
                ],
                calculation='',
                recommendation='建议设置「合伙人资本-{合伙人姓名}」「合伙人提款」等科目，以便准确核算各合伙人权益和应纳税所得额。',
                requires_human_review=False,
                source_refs=[],
            )
        )

    return findings


def check_small_low_profit_conditions(
    lines: list[VoucherLine], entity_type: str, taxpayer_type: str
) -> list[Finding]:
    """小型微利企业条件预检。

    适用实体：small_low_profit
    1. 优惠税率适用检查：确认纳税人是否使用了正确的优惠税率。
    2. 资产总额/收入规模粗检（基于凭证数据做保守估计）。
    """
    if entity_type != "small_low_profit":
        return []

    findings: list[Finding] = []

    # 统计收入类科目的贷方合计，粗估收入规模
    revenue_lines = [line for line in lines if contains_any(line.account_name, REVENUE_KEYWORDS)]
    total_revenue = sum(line.credit_amount for line in revenue_lines)

    # 统计资产类科目
    asset_keywords = ("固定资产", "在建工程", "无形资产", "存货", "库存商品", "原材料")
    asset_lines = [line for line in lines if contains_any(line.account_name, asset_keywords)]
    total_asset_impact = sum(
        abs(line.debit_amount - line.credit_amount) for line in asset_lines
    )

    if total_revenue > SMALL_LOW_PROFIT_REVENUE_THRESHOLD:
        findings.append(
            Finding(
                rule_id="L2-ENTITY-007",
                rule_name="小型微利企业年收入预检",
                severity="MEDIUM",
                amount=total_revenue,
                evidence=[
                    f"实体类型：small_low_profit（小型微利企业）。",
                    f"凭证中收入类科目贷方合计 {total_revenue:,.2f}，超过3000万元预检线。",
                    "小型微利企业条件之一：年应纳税所得额不超过300万元。收入规模过大可能不符合条件。",
                ],
                calculation=f"收入估算 = ∑收入贷方 = {total_revenue:,.2f}",
                recommendation="请核实该企业年度收入、资产总额和从业人数是否符合小型微利企业认定标准（财税〔2019〕13号及相关延续政策），如不符合应及时调整所得税计提税率。",
                requires_human_review=True,
                source_refs=source_refs(revenue_lines[:10]),
            )
        )

    # 所得税费用税率粗检
    income_tax_lines = [
        line for line in lines
        if contains_any(line.account_name, CORP_INCOME_TAX_KEYWORDS)
    ]
    if income_tax_lines:
        # 找借方发生额
        tax_debit = sum(line.debit_amount for line in income_tax_lines)
        # 找利润总额相关的科目
        profit_keywords = ("本年利润", "利润总额", "净利润")
        profit_lines = [line for line in lines if contains_any(line.account_name, profit_keywords)]
        if profit_lines:
            profit_credit = sum(line.credit_amount for line in profit_lines)
            profit_debit = sum(line.debit_amount for line in profit_lines)
            estimated_profit = profit_credit - profit_debit
            if estimated_profit > 0 and tax_debit > 0:
                # 小型微利企业实际税率约为5%（≤100万档）或10%（100-300万档）
                # 如果按25%计提则明显偏高
                effective_rate = tax_debit / estimated_profit if estimated_profit > 0 else 1.0
                if effective_rate > 0.15:
                    findings.append(
                        Finding(
                            rule_id="L2-ENTITY-008",
                            rule_name="小型微利企业所得税优惠税率检查",
                            severity="HIGH",
                            amount=tax_debit,
                            evidence=[
                                f"实体类型：small_low_profit（小型微利企业）。",
                                f"估算利润总额 {estimated_profit:,.2f}，所得税费用借方 {tax_debit:,.2f}。",
                                f"实际税率约为 {effective_rate:.1%}，超过小型微利企业优惠税率（≤100万部分5%，100-300万部分10%）。",
                            ],
                            calculation=f"实际税率 ≈ 所得税费用 {tax_debit:,.2f} / 利润 {estimated_profit:,.2f} = {effective_rate:.1%}",
                            recommendation="小型微利企业年应纳税所得额≤100万元的部分减按25%计入应纳税所得额并按20%税率计算（实际税负5%）；超过100万至300万部分减按50%计入并按20%税率计算（实际税负10%）。请按优惠税率重新计提。",
                            requires_human_review=True,
                            source_refs=source_refs(income_tax_lines[:5]),
                        )
                    )

    return findings


def check_high_tech_tax_rate(lines: list[VoucherLine], entity_type: str) -> list[Finding]:
    """高新技术企业 15% 优惠税率检查。

    适用实体：high_tech
    检查「所得税费用」科目的有效税率是否接近 15% 而非 25%。
    """
    if entity_type != "high_tech":
        return []

    findings: list[Finding] = []

    income_tax_lines = [
        line for line in lines
        if contains_any(line.account_name, CORP_INCOME_TAX_KEYWORDS)
    ]
    if not income_tax_lines:
        findings.append(
            Finding(
                rule_id="L2-ENTITY-009",
                rule_name="高新技术企业未计提所得税费用",
                severity="INFO",
                evidence=[
                    '实体类型：high_tech（高新技术企业），适用15%优惠税率。',
                    '凭证中未发现「所得税费用」相关分录，可能尚未计提当期所得税。',
                ],
                calculation='',
                recommendation='高新技术企业应按 15% 优惠税率计提当期企业所得税。如已计提但科目名称非标准，请忽略此提示。',
                requires_human_review=False,
                source_refs=[],
            )
        )
        return findings

    # 找利润估算
    profit_keywords = ("本年利润", "利润总额")
    profit_lines = [line for line in lines if contains_any(line.account_name, profit_keywords)]
    if profit_lines:
        profit_credit = sum(line.credit_amount for line in profit_lines)
        profit_debit = sum(line.debit_amount for line in profit_lines)
        estimated_profit = profit_credit - profit_debit

        tax_debit = sum(line.debit_amount for line in income_tax_lines)
        if estimated_profit > 0 and tax_debit > 0:
            effective_rate = tax_debit / estimated_profit
            # 偏离 15% 超过 3 个百分点则告警
            if abs(effective_rate - 0.15) > 0.03:
                severity = "HIGH" if abs(effective_rate - 0.15) > 0.07 else "MEDIUM"
                findings.append(
                    Finding(
                        rule_id="L2-ENTITY-009",
                        rule_name="高新技术企业所得税优惠税率检查",
                        severity=severity,
                        amount=tax_debit,
                        evidence=[
                            '实体类型：high_tech（高新技术企业），适用 15% 优惠税率。',
                            f'估算利润总额 {estimated_profit:,.2f}，所得税费用借方 {tax_debit:,.2f}。',
                            f'实际税率约为 {effective_rate:.1%}，与 15% 存在偏差。',
                        ],
                        calculation=f'实际税率 ≈ 所得税费用 {tax_debit:,.2f} / 利润 {estimated_profit:,.2f} = {effective_rate:.1%}',
                        recommendation='高新技术企业按 15% 税率缴纳企业所得税。请确认是否已取得有效高企证书，并按 15% 计提当期所得税。',
                        requires_human_review=True,
                        source_refs=source_refs(income_tax_lines[:5]),
                    )
                )

    return findings


def check_high_tech_rd_deduction(lines: list[VoucherLine], entity_type: str) -> list[Finding]:
    """高新技术企业研发费用加计扣除提示。

    适用实体：high_tech
    检查是否在「管理费用-研发费用」或「研发支出」科目有发生额，
    如有则提示可享受加计扣除。
    """
    if entity_type != "high_tech":
        return []

    rd_keywords = ("研发费用", "研发支出", "研究开发", "开发支出")
    rd_lines = [line for line in lines if contains_any(line.account_name, rd_keywords)]

    if not rd_lines:
        return []

    rd_total = sum(
        max(line.debit_amount, line.credit_amount) for line in rd_lines
    )

    if rd_total < 1000:
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            rule_id="L2-ENTITY-010",
            rule_name="高新技术企业研发费用加计扣除提示",
            severity="INFO",
            amount=rd_total,
            evidence=[
                '实体类型：high_tech（高新技术企业）。',
                f'凭证中研发相关科目发生额合计 {rd_total:,.2f}。',
                '高新技术企业符合条件的研究开发费用可在税前加计扣除（现行政策 100%）。',
                '制造业企业和科技型中小企业加计扣除比例有特殊优惠。',
            ],
            calculation=f'研发费用合计 = {rd_total:,.2f}',
            recommendation='请确认是否已按规定申报研发费用加计扣除。需准备研发项目立项书、费用明细账、辅助账等备查资料。',
            requires_human_review=False,
            source_refs=source_refs(rd_lines[:10]),
        )
    )

    return findings


# ============================================================
# 制造业 L2 行业规则
# ============================================================

MOH_KEYWORDS = ("工资", "折旧", "水电", "物料消耗", "修理费", "机物料消耗", "动力")
CONSIGN_KEYWORDS = ("委外", "委托加工物资", "委托加工", "外协加工")
ESTIMATE_KEYWORDS = ("暂估", "暂估入库", "估价入库", "暂估入账")
CONSUMER_TAX_KEYWORDS = ("化妆品", "烟", "酒", "小汽车", "电池", "涂料", "成品油", "摩托车", "鞭炮", "焰火", "实木地板", "一次性筷子", "高尔夫球", "游艇", "贵重首饰", "珠宝玉石")
EXPORT_KEYWORDS = ("出口", "FOB", "CIF", "报关单", "出口报关", "外销")


def check_mfg_overhead_components(lines: list[VoucherLine], industry: str) -> list[Finding]:
    """L2-IND-MFG-003：制造费用归集完整性检查。

    制造费用借方应包含"工资/折旧/水电/物料消耗"4 类中至少 2 类。
    """
    if industry != "manufacturing":
        return []

    moh_lines = [line for line in lines if contains_any(line.account_name, ("制造费用",))]
    if not moh_lines:
        return []

    debit_lines = [line for line in moh_lines if line.debit_amount > 0]
    found = set()
    for line in debit_lines:
        for kw in MOH_KEYWORDS:
            if kw in line.summary or kw in line.account_name:
                found.add(kw)
                break

    if len(found) >= 2:
        return []

    findings: list[Finding] = []
    moh_total = sum(line.debit_amount for line in debit_lines)
    findings.append(
        Finding(
            rule_id="L2-IND-MFG-003",
            rule_name="制造费用归集完整性",
            severity="LOW",
            amount=moh_total,
            evidence=[
                f"制造费用借方合计 {moh_total:,.2f}，共 {len(debit_lines)} 行。",
                f"识别到的费用要素：{', '.join(sorted(found)) if found else '（无）'}。",
                "制造费用通常应包含工资、折旧、水电费、物料消耗等至少 2 类要素。",
            ],
            calculation=f"要素覆盖 = {len(found)} / 4",
            recommendation="检查制造费用明细是否完整，特别是折旧计提、水电费分配等是否遗漏。",
            requires_human_review=True,
            source_refs=source_refs(debit_lines[:10]),
        )
    )
    return findings


def check_mfg_consignment(lines: list[VoucherLine], industry: str) -> list[Finding]:
    """L2-IND-MFG-004：委托加工业务识别。

    摘要含"委外"或科目含"委托加工物资"时，必须存在对应的应付款项。
    """
    if industry != "manufacturing":
        return []

    consign_lines = [
        line for line in lines
        if contains_any(line.account_name, CONSIGN_KEYWORDS) or contains_any(line.summary, CONSIGN_KEYWORDS)
    ]
    if not consign_lines:
        return []

    payable_lines = [line for line in lines if contains_any(line.account_name, ("应付账款", "应付加工费", "应付"))]
    findings: list[Finding] = []

    for line in consign_lines[:5]:
        if line.credit_amount > 0:
            findings.append(
                Finding(
                    rule_id="L2-IND-MFG-004",
                    rule_name="委托加工业务完整性",
                    severity="MEDIUM",
                    voucher_no=line.voucher_no,
                    voucher_date=line.voucher_date,
                    account_name=line.account_name,
                    amount=line.credit_amount,
                    evidence=[
                        f"分录行 {line.row_no}：{line.account_name} 贷方 {line.credit_amount:,.2f}。",
                        f"摘要：{line.summary}。",
                        "委托加工物资的加工费应计入对应应付账款或冲减委托加工物资成本。",
                    ],
                    calculation="",
                    recommendation="确认该委托加工业务的加工费是否已入对端科目（如应付账款-委外加工商）。",
                    requires_human_review=True,
                    source_refs=source_refs([line]),
                )
            )

    return findings


def check_mfg_estimated_reversal(lines: list[VoucherLine], industry: str) -> list[Finding]:
    """L2-IND-MFG-005：暂估入账冲回检查。

    摘要含"暂估"的凭证在当月或次月应有红字冲回（对应借贷方向相反）。
    """
    if industry != "manufacturing":
        return []

    estimate_lines = [
        line for line in lines
        if contains_any(line.summary, ESTIMATE_KEYWORDS)
    ]
    if not estimate_lines:
        return []

    # 检查暂估凭证是否有对应的冲回
    reversal_keywords = ("冲回", "红字", "冲销", "回冲")
    reversal_lines = [
        line for line in lines if contains_any(line.summary, reversal_keywords)
    ]

    findings: list[Finding] = []
    for line in estimate_lines[:5]:
        # 找是否在附近有对应的冲回（相同科目、相反方向）
        has_reversal = any(
            rev.account_name == line.account_name
            and (
                (line.debit_amount > 0 and rev.credit_amount > 0)
                or (line.credit_amount > 0 and rev.debit_amount > 0)
            )
            for rev in reversal_lines
        )
        if not has_reversal:
            findings.append(
                Finding(
                    rule_id="L2-IND-MFG-005",
                    rule_name="暂估入账冲回检查",
                    severity="MEDIUM",
                    voucher_no=line.voucher_no,
                    voucher_date=line.voucher_date,
                    account_name=line.account_name,
                    amount=max(line.debit_amount, line.credit_amount),
                    evidence=[
                        f"分录行 {line.row_no}：暂估凭证，{line.account_name} {max(line.debit_amount, line.credit_amount):,.2f}。",
                        f"摘要：{line.summary}。",
                        "暂估入账后应在当月或次月进行红字冲回，否则成本将重复计入。",
                    ],
                    calculation="",
                    recommendation="检查该笔暂估是否已完成冲回。如未冲回，应补做红字冲回分录或确认实际发票是否已到。",
                    requires_human_review=True,
                    source_refs=source_refs([line]),
                )
            )

    return findings


def check_mfg_consumption_tax(lines: list[VoucherLine], industry: str, taxpayer_type: str) -> list[Finding]:
    """L2-IND-MFG-G-006：消费税计提检查（制造业一般纳税人）。

    涉及应税消费品（化妆品/烟酒/小汽车等）的制造企业，
    一般纳税人应计提消费税。
    """
    if industry != "manufacturing" or taxpayer_type != "general_vat":
        return []

    consumer_lines = [
        line for line in lines
        if contains_any(line.summary, CONSUMER_TAX_KEYWORDS) or contains_any(line.account_name, CONSUMER_TAX_KEYWORDS)
    ]
    if not consumer_lines:
        return []

    # 方向锁：我方应为生产/销售方（有收入贷方或库存商品贷方），排除购买应税消费品的场景
    has_sales_or_production = any(
        (line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS))
        or (line.credit_amount > 0 and contains_any(line.account_name, ("库存商品", "产成品")))
        for line in lines
    )
    if not has_sales_or_production:
        return []

    tax_lines = [line for line in lines if "应交消费税" in line.account_name or "消费税" in line.summary]
    if tax_lines:
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            rule_id="L2-IND-MFG-G-006",
            rule_name="制造业消费税计提检查",
            severity="MEDIUM",
            evidence=[
                f"识别到应税消费品相关科目/摘要（{', '.join(set(line.account_name for line in consumer_lines[:3]))}）。",
                "制造业一般纳税人生产销售应税消费品应计提消费税。",
            ],
            calculation="",
            recommendation="确认是否涉及应税消费品生产销售，如涉及应计提「应交税费-应交消费税」。",
            requires_human_review=True,
            source_refs=source_refs(consumer_lines[:5]),
        )
    )
    return findings


def check_mfg_export_rebate(lines: list[VoucherLine], industry: str, taxpayer_type: str) -> list[Finding]:
    """L2-IND-MFG-G-007：出口退税检查（制造业一般纳税人）。

    摘要含"出口"/"FOB"/"报关单"时，应有出口退税相关科目。
    """
    if industry != "manufacturing" or taxpayer_type != "general_vat":
        return []

    export_lines = [
        line for line in lines
        if contains_any(line.summary, EXPORT_KEYWORDS) or contains_any(line.account_name, ("出口销售收入",))
    ]
    if not export_lines:
        return []

    rebate_keywords = ("出口退税", "应收出口退税", "应交税费—应交增值税（出口退税）")
    rebate_lines = [line for line in lines if contains_any(line.account_name, rebate_keywords)]
    if rebate_lines:
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            rule_id="L2-IND-MFG-G-007",
            rule_name="制造业出口退税检查",
            severity="MEDIUM",
            evidence=[
                f"识别到出口相关凭证（{', '.join(set(line.summary[:20] for line in export_lines[:3]))}）。",
                "制造业一般纳税人出口货物应办理出口退税，涉及「应收出口退税」等科目。",
            ],
            calculation="",
            recommendation="确认出口业务是否已办理出口退税申报，并检查「应收出口退税」「应交税费-应交增值税（出口退税）」科目是否入账。",
            requires_human_review=True,
            source_refs=source_refs(export_lines[:5]),
        )
    )
    return findings


# ============================================================
# 服务业 L2 行业规则
# ============================================================

SERVICE_PERIOD_KEYWORDS = ("项目", "服务期", "年费", "会员", "服务周期", "合同期", "预缴", "预付服务")
AGENCY_KEYWORDS = ("代收", "代付", "过路", "代垫", "转付")
CERTIFICATION_KEYWORDS = ("鉴证", "咨询", "审计", "评估", "法律服务", "税务服务")


def check_service_revenue_cost_match(lines: list[VoucherLine], industry: str) -> list[Finding]:
    """L2-IND-SVC-001：主营业务收入与劳务成本配比检查。

    服务业有主营业务收入时，应有对应的主营业务成本或劳务成本。
    """
    if industry != "service":
        return []

    revenue_lines = [
        line for line in lines
        if contains_any(line.account_name, REVENUE_KEYWORDS) and line.credit_amount > 0
    ]
    if not revenue_lines:
        return []

    cost_keywords = ("主营业务成本", "劳务成本", "服务成本")
    cost_lines = [line for line in lines if contains_any(line.account_name, cost_keywords)]

    revenue_total = sum(line.credit_amount for line in revenue_lines)
    cost_total = sum(line.debit_amount for line in cost_lines)

    findings: list[Finding] = []

    if not cost_lines:
        findings.append(
            Finding(
                rule_id="L2-IND-SVC-001",
                rule_name="服务业收入成本配比检查",
                severity="MEDIUM",
                amount=revenue_total,
                evidence=[
                    f"本期主营业务收入 {revenue_total:,.2f}，但未识别到主营业务成本或劳务成本。",
                    "服务业应在确认收入的同时结转对应的劳务成本。",
                ],
                calculation="",
                recommendation="检查服务成本是否已正确归集和结转。如为纯信息服务且无直接成本，可忽略此提示。",
                requires_human_review=True,
                source_refs=source_refs(revenue_lines[:5]),
            )
        )
    elif cost_total / revenue_total < 0.05 and revenue_total > 100000:
        findings.append(
            Finding(
                rule_id="L2-IND-SVC-001",
                rule_name="服务业收入成本配比异常",
                severity="MEDIUM",
                evidence=[
                    f"主营业务收入 {revenue_total:,.2f}，主营业务成本 {cost_total:,.2f}。",
                    f"成本率 = {cost_total / revenue_total:.1%}，低于 5% 预警线。",
                ],
                calculation=f"成本率 = {cost_total:,.2f} / {revenue_total:,.2f} = {cost_total / revenue_total:.1%}",
                recommendation="服务业通常人力成本占比较高，成本率过低可能存在未结转劳务成本的情况。请核实。",
                requires_human_review=True,
                source_refs=source_refs(revenue_lines[:5] + cost_lines[:5]),
            )
        )

    return findings


def check_service_cross_period_revenue(lines: list[VoucherLine], industry: str) -> list[Finding]:
    """L2-IND-SVC-002：跨期收入确认检查。

    摘要含"项目"/"服务期"时，应匹配"预收账款"或"合同负债"。
    """
    if industry != "service":
        return []

    period_revenue_lines = [
        line for line in lines
        if contains_any(line.summary, SERVICE_PERIOD_KEYWORDS) or contains_any(line.account_name, SERVICE_PERIOD_KEYWORDS)
    ]
    if not period_revenue_lines:
        return []

    findings: list[Finding] = []

    # 检查是否有预收/合同负债
    deferred_keywords = ("预收账款", "合同负债", "递延收益")
    deferred_lines = [line for line in lines if contains_any(line.account_name, deferred_keywords)]

    if not deferred_lines:
        # 检查摘要中暗示预收
        for line in period_revenue_lines[:5]:
            if contains_any(line.summary, ("预收", "预缴")):
                findings.append(
                    Finding(
                        rule_id="L2-IND-SVC-002",
                        rule_name="服务业跨期收入确认检查",
                        severity="MEDIUM",
                        voucher_no=line.voucher_no,
                        voucher_date=line.voucher_date,
                        account_name=line.account_name,
                        amount=max(line.debit_amount, line.credit_amount),
                        evidence=[
                            f"分录行 {line.row_no}：摘要含服务期/项目等关键词，但未发现预收账款或合同负债科目。",
                            f"摘要：{line.summary}。",
                            "跨期服务应按履约进度分期确认收入，已收款未履约部分应计入预收账款或合同负债。",
                        ],
                        calculation="",
                        recommendation="检查该服务是否跨期，如已一次性收款但服务未完成，应确认预收账款/合同负债。",
                        requires_human_review=True,
                        source_refs=source_refs([line]),
                    )
                )
                break  # 只报一条

    return findings


def check_service_salary_ratio(lines: list[VoucherLine], industry: str) -> list[Finding]:
    """L2-IND-SVC-003：服务业工资占比异常检查。

    应付职工薪酬贷方发生额 / 主营业务收入 > 80% 时触发。
    """
    if industry != "service":
        return []

    salary_lines = [
        line for line in lines
        if contains_any(line.account_name, ("应付职工薪酬", "应付工资")) and line.credit_amount > 0
    ]
    if not salary_lines:
        return []

    revenue_lines = [
        line for line in lines
        if contains_any(line.account_name, REVENUE_KEYWORDS) and line.credit_amount > 0
    ]
    if not revenue_lines:
        return []

    salary_total = sum(line.credit_amount for line in salary_lines)
    revenue_total = sum(line.credit_amount for line in revenue_lines)
    ratio = salary_total / revenue_total if revenue_total > 0 else 0

    findings: list[Finding] = []
    if ratio > 0.80:
        findings.append(
            Finding(
                rule_id="L2-IND-SVC-003",
                rule_name="服务业工资占比异常",
                severity="LOW",
                evidence=[
                    f"应付职工薪酬贷方合计 {salary_total:,.2f}。",
                    f"主营业务收入 {revenue_total:,.2f}。",
                    f"工资占比 = {ratio:.1%}，超过 80% 预警线。",
                    "服务业为人力密集型行业，但工资占比过高可能表明收入未完整入账或存在虚列工资风险。",
                ],
                calculation=f"工资占比 = {salary_total:,.2f} / {revenue_total:,.2f} = {ratio:.1%}",
                recommendation="核实收入完整性及工资费用的合理性。如属于正常人工密集特征（如保洁、安保），可忽略。",
                requires_human_review=True,
                source_refs=source_refs(salary_lines[:5] + revenue_lines[:5]),
            )
        )
    return findings


def check_service_agency_transactions(lines: list[VoucherLine], industry: str, taxpayer_type: str) -> list[Finding]:
    """L2-IND-SVC-G-004：经纪代理服务识别（服务业一般纳税人）。

    摘要含"代收"/"代付"时，应有"其他应付款"或"其他应收款"对应。
    """
    if industry != "service" or taxpayer_type != "general_vat":
        return []

    agency_lines = [
        line for line in lines
        if contains_any(line.summary, AGENCY_KEYWORDS) or contains_any(line.account_name, AGENCY_KEYWORDS)
    ]
    if not agency_lines:
        return []

    findings: list[Finding] = []
    payable_keywords = ("其他应付款", "其他应收款", "应付账款")
    payable_lines = [line for line in lines if contains_any(line.account_name, payable_keywords)]

    for line in agency_lines[:5]:
        if line.account_name not in payable_keywords:
            findings.append(
                Finding(
                    rule_id="L2-IND-SVC-G-004",
                    rule_name="经纪代理服务过路资金检查",
                    severity="MEDIUM",
                    voucher_no=line.voucher_no,
                    voucher_date=line.voucher_date,
                    account_name=line.account_name,
                    amount=max(line.debit_amount, line.credit_amount),
                    evidence=[
                        f"分录行 {line.row_no}：{line.account_name} {max(line.debit_amount, line.credit_amount):,.2f}。",
                        f"摘要：{line.summary}。",
                        "经纪代理服务中代收代付款项属于过路资金，应通过往来科目核算，不应确认为收入。",
                    ],
                    calculation="",
                    recommendation="确认该笔代收/代付款项是否已通过「其他应付款」等往来科目核算，而非直接确认收入/成本。",
                    requires_human_review=True,
                    source_refs=source_refs([line]),
                )
            )
            break

    return findings


def check_service_certification_vat(lines: list[VoucherLine], industry: str, taxpayer_type: str) -> list[Finding]:
    """L2-IND-SVC-G-005：鉴证咨询差额征税检查（服务业一般纳税人）。

    摘要含"鉴证"/"咨询"的业务应关注差额征税合规性。
    """
    if industry != "service" or taxpayer_type != "general_vat":
        return []

    cert_lines = [
        line for line in lines
        if contains_any(line.summary, CERTIFICATION_KEYWORDS) or contains_any(line.account_name, ("鉴证服务收入", "咨询服务收入"))
    ]
    if not cert_lines:
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            rule_id="L2-IND-SVC-G-005",
            rule_name="鉴证咨询差额征税提示",
            severity="INFO",
            evidence=[
                f"识别到鉴证/咨询类业务凭证（{', '.join(set(line.summary[:30] for line in cert_lines[:3]))}）。",
                "鉴证咨询服务业增值税一般纳税人适用 6% 税率，符合条件的可适用差额征税。",
            ],
            calculation="",
            recommendation="确认是否符合差额征税条件（财税〔2016〕36号附件2），如适用差额征税应在「应交税费-应交增值税（销项税额抵减）」科目中体现。",
            requires_human_review=False,
            source_refs=source_refs(cert_lines[:5]),
        )
    )

    return findings


def check_service_small_scale_rate_restriction(
    lines: list[VoucherLine], industry: str, taxpayer_type: str
) -> list[Finding]:
    """L2-IND-SVC-S-006：服务业小规模 3% 减按 1% 适用性检查。

    服务业小规模可享受 3%→1% 优惠，但建筑设计/娱乐服务/鉴证咨询不适用。
    """
    if industry != "service" or taxpayer_type != "small_scale_vat":
        return []

    restricted_keywords = ("建筑设计", "娱乐服务", "娱乐", "鉴证", "咨询", "审计", "评估", "法律")
    restricted_lines = [
        line for line in lines
        if contains_any(line.account_name, restricted_keywords) or contains_any(line.summary, restricted_keywords)
    ]

    findings: list[Finding] = []
    if restricted_lines:
        # 方向锁：我方应为服务提供方（有收入贷方），排除支付服务费的采购场景
        has_revenue = any(
            line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
            for line in lines
        )
        if not has_revenue:
            return []
        findings.append(
            Finding(
                rule_id="L2-IND-SVC-S-006",
                rule_name="服务业小规模 3%减按1% 限制行业提示",
                severity="MEDIUM",
                evidence=[
                    f"识别到可能受限行业关键词（{', '.join(set(line.summary[:20] for line in restricted_lines[:3]))}）。",
                    "服务业小规模纳税人 3% 征收率减按 1% 的政策不适用于建筑设计、娱乐服务、鉴证咨询等行业。",
                    "这些行业应仍按 3% 征收率计算增值税。",
                ],
                calculation="",
                recommendation="如该企业属于建筑设计/娱乐服务/鉴证咨询行业，不得享受 3% 减按 1% 优惠，应按 3% 全额计税。",
                requires_human_review=True,
                source_refs=source_refs(restricted_lines[:5]),
            )
        )

    return findings


# ============================================================
# 新税务规则：一般纳税人（G-002 ~ G-010）
# ============================================================

def check_general_vat_input_tax_compliance(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-002：一般纳税人进项税抵扣合规。

    进项税借方应有合规凭证依据（专用发票/海关进口/完税凭证/计算抵扣等关键词）。
    方向天然确定（进项税借方 = 我方采购），无需额外方向锁。
    """
    if taxpayer_type != "general_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        input_tax_lines = [
            line for line in voucher_lines
            if line.debit_amount > 0 and ("进项税额" in line.account_name or "进项税" in line.account_name)
        ]
        if not input_tax_lines:
            continue

        # 检查摘要/辅助核算中是否有合规凭证关键词
        compliance_keywords = (
            "专用发票", "海关进口", "完税凭证", "计算抵扣",
            "农产品", "通行费", "国内旅客运输", "扣税凭证",
        )
        text = join_text(voucher_lines)
        if contains_any(text, compliance_keywords):
            continue

        # 排除月末结转进项税的凭证（进项税额结转到转出未交增值税）
        if contains_any(text, ("转出未交", "结转进项", "转出多交")):
            continue

        first_line = input_tax_lines[0]
        tax_debit = round(sum(line.debit_amount for line in input_tax_lines), 2)
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-G-002-{index:03d}",
                rule_id="L2-TAX-G-002",
                rule_name="一般纳税人进项税抵扣合规",
                title="进项税额借方缺少合规抵扣凭证依据",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                amount=tax_debit,
                evidence=[
                    f"凭证 {voucher_no} 存在进项税额借方 {tax_debit:,.2f}，"
                    f"但摘要/辅助核算未命中专用发票、海关进口、完税凭证、计算抵扣等合规凭证关键词。",
                ],
                calculation="进项税额借方发生额 > 0，且全凭证文本未命中合规凭证关键词。",
                recommendation="确认该笔进项税是否有增值税专用发票、海关进口增值税缴款书或符合计算抵扣条件的凭证支撑。如无合规凭证，不得抵扣进项税额。",
                requires_human_review=True,
                source_refs=source_refs(input_tax_lines[:5]),
            )
        )
    return findings


def check_general_vat_input_transfer(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-003：一般纳税人进项税额转出。

    摘要含"转出"/"不得抵扣"时，应有进项税额转出贷方。
    方向锁：排除月末"转出未交增值税"/"转出多交增值税"结转场景。
    """
    if taxpayer_type != "general_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)

        # 方向锁：排除月末结转场景（"转出未交增值税"是正常结转，不是进项转出）
        carry_keywords = ("转出未交增值税", "转出多交增值税", "结转未交", "结转多交")
        if contains_any(text, carry_keywords):
            continue

        # 触发关键词
        trigger_keywords = ("转出", "不得抵扣", "免税项目", "非应税项目", "集体福利", "个人消费")
        if not contains_any(text, trigger_keywords):
            continue

        # 检查是否已有进项税额转出贷方
        has_transfer = any(
            line.credit_amount > 0 and "进项税额转出" in line.account_name
            for line in voucher_lines
        )
        if has_transfer:
            continue

        first_line = voucher_lines[0]
        matched_kw = [kw for kw in trigger_keywords if kw in text]
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-G-003-{index:03d}",
                rule_id="L2-TAX-G-003",
                rule_name="一般纳税人进项税额转出",
                title="摘要提示不得抵扣/转出但未识别到进项税额转出贷方",
                layer="L2",
                severity="MEDIUM",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                evidence=[
                    f"凭证 {voucher_no} 摘要/科目命中（{', '.join(matched_kw)}），"
                    f"但未识别到进项税额转出贷方。",
                ],
                calculation="凭证文本存在进项转出线索，但同凭证未识别进项税额转出科目贷方。",
                recommendation="确认该业务是否需要做进项税额转出。用于免税项目、非应税项目、集体福利或个人消费的进项税额不得抵扣，应做转出处理。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_general_vat_tax_reduction(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-004：一般纳税人减免税核算路径。

    有收入且摘要含免税/零税率时，应有对应减免税款或营业外收入科目。
    方向锁1：必须有收入贷方（我方销售）。
    方向锁2：排除「购买/采购/购入」出现在摘要中（我方采购免税货物）。
    """
    if taxpayer_type != "general_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        # 方向锁1：必须有收入贷方
        revenue_lines = [
            line for line in voucher_lines
            if line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
        ]
        if not revenue_lines:
            continue

        text = join_text(voucher_lines)

        trigger_keywords = ("免税", "不征税", "零税率", "即征即退")
        if not contains_any(text, trigger_keywords):
            continue

        # 方向锁2：排除我方采购场景
        if contains_any(text, ("购买", "采购", "购入", "购进")):
            continue

        # 检查是否有减免核算路径
        reduction_keywords = ("减免税款", "营业外收入", "其他收益", "政府补助")
        if contains_any(text, reduction_keywords):
            continue

        revenue_total = round(sum(line.credit_amount for line in revenue_lines), 2)
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-G-004-{index:03d}",
                rule_id="L2-TAX-G-004",
                rule_name="一般纳税人减免税核算路径",
                title="免税/零税率收入缺少税费减免核算说明",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=revenue_lines[0].voucher_date,
                account_name=revenue_lines[0].account_name,
                amount=revenue_total,
                evidence=[
                    f"凭证 {voucher_no} 存在贷方收入 {revenue_total:,.2f}，"
                    f"摘要/科目命中免税/不征税/零税率/即征即退关键词，"
                    f"但未识别到减免税款、营业外收入、其他收益或政府补助科目。",
                ],
                calculation="贷方收入 > 0；触发关键词命中；减免核算路径关键词未命中。",
                recommendation="确认免税/零税率业务的核算路径。减免的增值税应通过「应交税费—减免税款」或「营业外收入—政府补助」核算。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_general_vat_deemed_sales(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-005：一般纳税人视同销售识别。

    摘要含赠送/对外投资/分配/抵债/员工福利时，应有销项税额。
    方向锁：必须有资产流出（库存商品/原材料贷方）或资金流入（收到对价）或收入贷方，
    表明是我方将货物/服务转移给他人。排除我方收到赠送。
    """
    if taxpayer_type != "general_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)

        trigger_keywords = ("赠送", "对外投资", "分配", "抵债", "员工福利")
        if not contains_any(text, trigger_keywords):
            continue

        # 方向锁1：我方是资产转出方，至少满足以下之一
        has_outflow = any(
            line.credit_amount > 0 and contains_any(
                line.account_name,
                ("库存商品", "原材料", "产成品", "发出商品"),
            )
            for line in voucher_lines
        )
        has_inflow = any(
            line.debit_amount > 0 and contains_any(
                line.account_name,
                ("银行存款", "库存现金", "应收账款", "现金"),
            )
            for line in voucher_lines
        )
        has_revenue = any(
            line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
            for line in voucher_lines
        )

        if not (has_outflow or has_inflow or has_revenue):
            continue  # 可能是我方收到赠送，不触发

        # 方向锁2：排除我方收到赠送
        if contains_any(text, ("收到赠送", "供应商赠送", "接受捐赠", "受赠")):
            continue

        # 检查是否有销项税额
        has_output_tax = any(
            line.credit_amount > 0 and (
                "销项税额" in line.account_name or "进项税额转出" in line.account_name
            )
            for line in voucher_lines
        )
        if has_output_tax:
            continue

        first_line = voucher_lines[0]
        matched_kw = [kw for kw in trigger_keywords if kw in text]
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-G-005-{index:03d}",
                rule_id="L2-TAX-G-005",
                rule_name="一般纳税人视同销售识别",
                title="疑似视同销售行为未计提销项税额",
                layer="L2",
                severity="MEDIUM",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                evidence=[
                    f"凭证 {voucher_no} 摘要命中（{', '.join(matched_kw)}），"
                    f"存在资产流出/资金流入/收入确认线索，但未识别到销项税额或进项税额转出贷方。",
                ],
                calculation="触发关键词命中；方向锁通过（我方为资产转出方）；销项税额/进项税额转出贷方未命中。",
                recommendation="视同销售行为（赠送、对外投资、分配、抵债、员工福利）应按公允价值计提销项税额。请确认是否需要补提。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_general_vat_invoice_mismatch(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-006：一般纳税人收入与开票差异。

    有收入贷方且摘要含"开票"/"发票"时，尝试比较凭证收入与摘要中开票金额。
    凭证层面没有发票结构化数据，仅做粗检；无法提取金额时标记需人工核对。
    方向锁：已有收入贷方判断。
    """
    if taxpayer_type != "general_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        revenue_lines = [
            line for line in voucher_lines
            if line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
        ]
        if not revenue_lines:
            continue

        text = join_text(voucher_lines)
        if not contains_any(text, ("开票", "发票", "开票金额", "发票金额")):
            continue

        revenue_total = round(sum(line.credit_amount for line in revenue_lines), 2)

        # 尝试从摘要中提取开票金额数字
        invoice_amount = None
        for line in voucher_lines:
            m = re.search(r'(?:开票|发票)\D*?(\d[\d,]*\.?\d*)', line.summary)
            if m:
                try:
                    invoice_amount = float(m.group(1).replace(",", ""))
                    break
                except ValueError:
                    continue

        if invoice_amount is None:
            findings.append(
                Finding(
                    finding_id=f"F-L2-TAX-G-006-{index:03d}",
                    rule_id="L2-TAX-G-006",
                    rule_name="一般纳税人收入与开票差异",
                    title="凭证摘要提及开票但无法自动提取开票金额，需人工核对",
                    layer="L2",
                    severity="LOW",
                    status="review_required",
                    voucher_no=voucher_no,
                    voucher_date=revenue_lines[0].voucher_date,
                    account_name=revenue_lines[0].account_name,
                    amount=revenue_total,
                    evidence=[
                        f"凭证 {voucher_no} 贷方收入 {revenue_total:,.2f}，"
                        f"摘要含开票/发票关键词但无法自动提取开票金额。",
                    ],
                    calculation="",
                    recommendation="人工核对凭证收入金额与开票金额是否一致。",
                    requires_human_review=True,
                    source_refs=source_refs(voucher_lines[:5]),
                )
            )
            continue

        diff_ratio = (
            abs(revenue_total - invoice_amount) / max(revenue_total, invoice_amount, 1)
            if max(revenue_total, invoice_amount, 1) > 0 else 0
        )
        if diff_ratio > 0.10:
            findings.append(
                Finding(
                    finding_id=f"F-L2-TAX-G-006-{index:03d}",
                    rule_id="L2-TAX-G-006",
                    rule_name="一般纳税人收入与开票差异",
                    title="凭证收入与开票金额差异超过10%",
                    layer="L2",
                    severity="LOW",
                    status="review_required",
                    voucher_no=voucher_no,
                    voucher_date=revenue_lines[0].voucher_date,
                    account_name=revenue_lines[0].account_name,
                    amount=abs(revenue_total - invoice_amount),
                    evidence=[
                        f"凭证 {voucher_no} 贷方收入 {revenue_total:,.2f}，"
                        f"摘要中开票金额约 {invoice_amount:,.2f}。",
                    ],
                    calculation=(
                        f"差异率 = |{revenue_total:,.2f} - {invoice_amount:,.2f}| "
                        f"/ max({revenue_total:,.2f}, {invoice_amount:,.2f}) = {diff_ratio:.1%}"
                    ),
                    recommendation="核对账载收入与开票金额是否一致。差异可能源于：未开票收入、先开票后确认收入、分期开票或金额录入错误。",
                    requires_human_review=True,
                    source_refs=source_refs(voucher_lines[:5]),
                )
            )

    return findings


def check_general_vat_tax_obligation_timing(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-007：一般纳税人纳税义务时间检查。

    预收账款/合同负债贷方余额过大可能表明已触发纳税义务但未确认收入。
    方向天然正确（预收贷方=收到钱），无需额外方向锁。
    """
    if taxpayer_type != "general_vat":
        return []

    advance_keywords = ("预收账款", "合同负债")
    advance_lines = [line for line in lines if contains_any(line.account_name, advance_keywords)]
    if not advance_lines:
        return []

    advance_credit = round(sum(line.credit_amount for line in advance_lines), 2)

    revenue_lines = [
        line for line in lines
        if contains_any(line.account_name, REVENUE_KEYWORDS) and line.credit_amount > 0
    ]
    revenue_total = round(sum(line.credit_amount for line in revenue_lines), 2)

    if revenue_total == 0:
        return []

    ratio = advance_credit / revenue_total
    if ratio < 0.10 or advance_credit < 50000:
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            finding_id="F-L2-TAX-G-007-001",
            rule_id="L2-TAX-G-007",
            rule_name="一般纳税人纳税义务时间",
            title="预收账款余额占收入比例偏高，需核查纳税义务时间",
            layer="L2",
            severity="LOW",
            status="review_required",
            account_name="预收账款/合同负债",
            amount=advance_credit,
            evidence=[
                f"预收账款/合同负债贷方合计 {advance_credit:,.2f}。",
                f"主营业务收入贷方合计 {revenue_total:,.2f}。",
                f"预收占收入比 = {ratio:.1%}。",
                "采用预收款方式销售货物/服务的，纳税义务发生时间为发出货物/提供服务当天。",
            ],
            calculation=f"预收占比 = {advance_credit:,.2f} / {revenue_total:,.2f} = {ratio:.1%}",
            recommendation="逐笔核查预收款项对应的履约进度。如已完成履约但未转收入，应按税法规定确认收入并申报增值税。",
            requires_human_review=True,
            source_refs=source_refs(advance_lines[:10]),
        )
    )
    return findings


def check_general_vat_extracharges(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-008：一般纳税人价外费用检查。

    价外费用是我方随销售收取的附加费用，属于增值税应税范围。
    方向锁1：排除摘要含"支付"/"缴纳"/"付款"的我方支出场景。
    方向锁2：必须有资金流入（银行存款/库存现金/应收账款借方）。
    """
    if taxpayer_type != "general_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)

        trigger_keywords = (
            "手续费", "违约金", "赔偿", "滞纳金", "补贴",
            "延期付款利息", "延期利息", "包装费", "包装物租金",
        )
        if not contains_any(text, trigger_keywords):
            continue

        # 方向锁1：排除我方支付场景
        pay_keywords = ("支付", "缴纳", "付款", "支出", "缴付")
        if contains_any(text, pay_keywords):
            continue

        # 方向锁2：必须有资金流入（我方收款）
        has_inflow = any(
            line.debit_amount > 0 and contains_any(
                line.account_name,
                ("银行存款", "库存现金", "应收账款", "现金"),
            )
            for line in voucher_lines
        )
        if not has_inflow:
            continue

        # 检查是否已有销项税额
        has_output_tax = any(
            line.credit_amount > 0 and (
                "销项税额" in line.account_name
                or "应交税费—应交增值税" in line.account_name
            )
            for line in voucher_lines
        )
        if has_output_tax:
            continue

        first_line = voucher_lines[0]
        matched_kw = [kw for kw in trigger_keywords if kw in text]
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-G-008-{index:03d}",
                rule_id="L2-TAX-G-008",
                rule_name="一般纳税人价外费用检查",
                title="疑似收取价外费用未计提销项税额",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                evidence=[
                    f"凭证 {voucher_no} 命中价外费用关键词（{', '.join(matched_kw)}），"
                    f"且存在资金流入，但未识别到销项税额贷方。",
                ],
                calculation="价外费用关键词命中；资金流入方向确认（我方收款）；销项税额贷方未命中。",
                recommendation="向购买方收取的价外费用（手续费、违约金、赔偿金、包装费等）属于增值税应税范围，应按对应的货物/服务税率计提销项税额。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:10]),
            )
        )
    return findings


def check_general_vat_differential(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-009：一般纳税人差额征税识别。

    适用差额征税的行业应有对应差额征税科目。
    全量凭证层面检查（差额征税科目通常集中设置在月末）。
    方向锁：全量凭证中必须有收入贷方（我方提供服务）。
    """
    if taxpayer_type != "general_vat":
        return []

    diff_keywords = ("经纪代理", "旅游服务", "劳务派遣", "客运站", "人力资源", "安保服务")
    diff_lines = [
        line for line in lines
        if contains_any(line.summary, diff_keywords) or contains_any(line.account_name, diff_keywords)
    ]
    if not diff_lines:
        return []

    # 方向锁：必须有收入贷方（我方提供服务，而非采购差额征税服务）
    has_revenue = any(
        line.credit_amount > 0 and contains_any(line.account_name, REVENUE_KEYWORDS)
        for line in lines
    )
    if not has_revenue:
        return []

    # 全量检查是否已有差额征税科目
    diff_account_keywords = ("销项税额抵减", "差额征税")
    has_diff_account = any(
        contains_any(line.account_name, diff_account_keywords)
        for line in lines
    )
    if has_diff_account:
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            finding_id="F-L2-TAX-G-009-001",
            rule_id="L2-TAX-G-009",
            rule_name="一般纳税人差额征税识别",
            title="差额征税业务未识别到对应差额征税科目",
            layer="L2",
            severity="MEDIUM",
            status="review_required",
            account_name=diff_lines[0].account_name if diff_lines else None,
            evidence=[
                f"识别到差额征税相关业务线索（{', '.join(sorted(set(line.summary[:20] for line in diff_lines[:3])))}）。",
                "经纪代理、旅游服务、劳务派遣等业务适用差额征税，应通过「应交税费—应交增值税（销项税额抵减）」科目核算可扣除部分。",
            ],
            calculation="差额征税业务关键词命中；全量凭证中「销项税额抵减」/「差额征税」科目未命中。",
            recommendation="确认是否适用差额征税政策（财税〔2016〕36号附件2）。如适用，应在「应交税费—应交增值税（销项税额抵减）」科目中核算差额扣除金额。",
            requires_human_review=True,
            source_refs=source_refs(diff_lines[:5]),
        )
    )
    return findings


def check_general_vat_period_end_carry(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-G-010：一般纳税人期末增值税结转检查。

    月末存在应交增值税活动时，应有「转出未交增值税」或「转出多交增值税」结转分录。
    方向天然确定（结转分录方向固定）。
    """
    if taxpayer_type != "general_vat":
        return []

    vat_lines = [
        line for line in lines
        if contains_any(line.account_name, VAT_ACCOUNT_KEYWORDS)
        and (line.debit_amount > 0 or line.credit_amount > 0)
    ]
    if not vat_lines:
        return []

    latest = _latest_voucher_date(lines)
    if latest is None:
        return []

    # 非月末最后一天不检查
    if latest.day != calendar.monthrange(latest.year, latest.month)[1]:
        return []

    # 检查是否存在转出未交/转出多交结转
    carry_keywords = ("转出未交增值税", "转出多交增值税", "未交增值税")
    has_carry = any(
        contains_any(line.account_name, carry_keywords)
        for line in lines
    )
    if has_carry:
        return []

    findings: list[Finding] = []
    findings.append(
        Finding(
            finding_id="F-L2-TAX-G-010-001",
            rule_id="L2-TAX-G-010",
            rule_name="一般纳税人期末增值税结转",
            title="月末存在应交增值税活动但未识别到转出未交/多交增值税结转分录",
            layer="L2",
            severity="LOW",
            status="review_required",
            voucher_date=latest.isoformat(),
            evidence=[
                f"检查期间最晚凭证日期为月末 {latest.isoformat()}。",
                f"存在应交增值税相关科目发生额（共 {len(vat_lines)} 行）。",
                "未识别到「转出未交增值税」或「转出多交增值税」科目。",
                "一般纳税人月末通常应将「应交税费—应交增值税」余额转入「应交税费—未交增值税」。",
            ],
            calculation="最晚凭证日为自然月末；应交增值税活动 > 0；期末结转科目未命中。",
            recommendation="检查月末税费结转凭证是否已纳入导出范围。若凭证导出未覆盖月末处理日期，应补充后重跑。",
            requires_human_review=True,
            source_refs=source_refs(vat_lines[:10]),
        )
    )
    return findings


# ============================================================
# 新税务规则：小规模纳税人（S-007）
# ============================================================

def check_small_scale_proxy_invoice(lines: list[VoucherLine], taxpayer_type: str) -> list[Finding]:
    """L2-TAX-S-007：小规模纳税人代开发票识别。

    摘要含"代开"时，应有应交税费—应交增值税借方（预缴税金）。
    方向锁：排除"代开运费""代收代付"等非我方业务场景。
    """
    if taxpayer_type != "small_scale_vat":
        return []

    findings: list[Finding] = []
    for index, (voucher_no, voucher_lines) in enumerate(group_by_voucher(lines).items(), start=1):
        text = join_text(voucher_lines)

        if "代开" not in text:
            continue

        # 方向锁：排除代收代付/帮别人代开
        if contains_any(text, ("代开运费", "代收代付", "代垫", "代开材料", "代购", "代付运费")):
            continue

        # 检查是否已有应交增值税借方（预缴税金）
        has_vat_debit = any(
            line.debit_amount > 0 and contains_any(line.account_name, SMALL_SCALE_VAT_ACCOUNT_KEYWORDS)
            for line in voucher_lines
        )
        if has_vat_debit:
            continue

        first_line = voucher_lines[0]
        findings.append(
            Finding(
                finding_id=f"F-L2-TAX-S-007-{index:03d}",
                rule_id="L2-TAX-S-007",
                rule_name="小规模代开发票识别",
                title="代开发票业务未识别到应交增值税借方（预缴税金）",
                layer="L2",
                severity="LOW",
                status="review_required",
                voucher_no=voucher_no,
                voucher_date=first_line.voucher_date,
                account_name=first_line.account_name,
                evidence=[
                    f"凭证 {voucher_no} 摘要命中「代开」关键词，"
                    f"但未识别到应交税费—应交增值税借方（预缴税金）。",
                ],
                calculation="代开关键词命中；方向锁通过（非代收代付）；应交增值税借方未命中。",
                recommendation="小规模纳税人申请税务机关代开发票时，通常需先预缴增值税。确认该代开业务是否已预缴税款并入账。",
                requires_human_review=True,
                source_refs=source_refs(voucher_lines[:5]),
            )
        )
    return findings
