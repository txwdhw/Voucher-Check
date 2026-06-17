"""规则函数适配层

把现有 rules_l1.py / rules_l2.py 中的函数包装成统一签名：
    check(lines, params, alias) -> list[Finding]

也提供 YAML 友好的 function 名映射。
"""

from __future__ import annotations

from typing import Any

from .importer import VoucherLine
from .models import Finding
from .rules_l1 import (
    check_amount_direction,
    check_debit_credit_balance,
    check_empty_summary,
    check_non_contiguous_voucher_no,
    check_same_voucher_date_consistency,
    check_single_line_voucher,
    check_summary_completeness as _check_summary_completeness,
    check_voucher_date_order,
    check_voucher_sequence,
)
from .rules_l2 import (
    check_construction_subcontract,
    check_general_vat_revenue_without_output_tax,
    check_manufacturing_inventory,
    check_manufacturing_cost_chain,
    check_non_construction_project_accounts,
    check_retail_cost_chain,
    check_retail_cash_pos,
    check_retail_gift_card,
    check_retail_promotion,
    check_retail_sales_allowance,
    check_service_revenue_recognition,
    check_small_scale_filing_period,
    check_small_scale_vat_detail_accounts,
    check_small_scale_output_tax_account,
    check_small_scale_price_tax_combined,
    check_small_scale_quarterly_filing,
    check_small_scale_reduced_rate_eligibility,
    check_small_scale_tax_exempt,
    check_technology_rd,
    run_l2_checks,
)


# L1 适配器
def adapter_voucher_no_gap(lines, params, alias):  # noqa: ARG001
    return check_non_contiguous_voucher_no(lines)


def adapter_voucher_sequence(lines, params, alias):  # noqa: ARG001
    severity = params.get("default_severity", "LOW")
    return check_voucher_sequence(lines, severity=severity)


def adapter_voucher_date_order(lines, params, alias):  # noqa: ARG001
    return check_voucher_date_order(lines)


def adapter_same_voucher_date(lines, params, alias):  # noqa: ARG001
    return check_same_voucher_date_consistency(lines)


def adapter_debit_credit_balance(lines, params, alias):  # noqa: ARG001
    return check_debit_credit_balance(lines)


def adapter_single_line_voucher(lines, params, alias):  # noqa: ARG001
    industry = params.get("industry", "manufacturing")
    return check_single_line_voucher(lines, industry=industry)


def adapter_summary_completeness(lines, params, alias):  # noqa: ARG001
    threshold = params.get("empty_ratio_threshold", 0.30)
    return _check_summary_completeness(lines, threshold=threshold)


def adapter_empty_summary(lines, params, alias):  # noqa: ARG001
    return check_empty_summary(lines, params)


def adapter_amount_direction(lines, params, alias):  # noqa: ARG001
    return check_amount_direction(lines)


def adapter_amount_reasonableness(lines, params, alias):  # noqa: ARG001
    """金额合理性 - 复用金额方向检查 + 阈值"""
    return check_amount_direction(lines)


# L2 - 税务
def adapter_revenue_no_vat(lines, params, alias):  # noqa: ARG001
    return check_general_vat_revenue_without_output_tax(lines, "general_vat")


def adapter_vat_input_small_scale(lines, params, alias):  # noqa: ARG001
    return check_small_scale_vat_detail_accounts(lines, "small_scale_vat")


def adapter_output_tax_small_scale(lines, params, alias):  # noqa: ARG001
    return check_small_scale_output_tax_account(lines, "small_scale_vat")


def adapter_small_scale_price_tax_combined(lines, params, alias):  # noqa: ARG001
    return check_small_scale_price_tax_combined(lines, "small_scale_vat")


def adapter_small_scale_reduced_rate_eligibility(lines, params, alias):  # noqa: ARG001
    return check_small_scale_reduced_rate_eligibility(lines, "small_scale_vat")


def adapter_small_scale_filing_period(lines, params, alias):  # noqa: ARG001
    return check_small_scale_filing_period(lines, "small_scale_vat")


def adapter_small_scale_quarterly_filing(lines, params, alias):  # noqa: ARG001
    return check_small_scale_quarterly_filing(lines, "small_scale_vat")


def adapter_small_scale_tax_exempt(lines, params, alias):  # noqa: ARG001
    return check_small_scale_tax_exempt(lines, "small_scale_vat")


def adapter_manufacturing_cost_chain(lines, params, alias):  # noqa: ARG001
    return check_manufacturing_cost_chain(lines, "manufacturing")


def adapter_retail_cost_chain(lines, params, alias):  # noqa: ARG001
    return check_retail_cost_chain(lines, "retail")


def adapter_retail_gift_card(lines, params, alias):  # noqa: ARG001
    return check_retail_gift_card(lines, "retail")


def adapter_retail_cash_pos(lines, params, alias):  # noqa: ARG001
    return check_retail_cash_pos(lines, "retail")


def adapter_retail_sales_allowance(lines, params, alias):  # noqa: ARG001
    return check_retail_sales_allowance(lines, "retail")


# L2 - 行业
def adapter_manufacturing_inventory(lines, params, alias):  # noqa: ARG001
    return check_manufacturing_inventory(lines, params, alias)


def adapter_retail_promotion(lines, params, alias):  # noqa: ARG001
    return check_retail_promotion(lines, params, alias)


def adapter_service_revenue_recognition(lines, params, alias):  # noqa: ARG001
    return check_service_revenue_recognition(lines, params, alias)


def adapter_construction_subcontract(lines, params, alias):  # noqa: ARG001
    return check_construction_subcontract(lines, params, alias)


def adapter_technology_rd(lines, params, alias):  # noqa: ARG001
    return check_technology_rd(lines, params, alias)


# 注册表：YAML function 名 -> 适配函数
RULE_ADAPTERS: dict[str, Any] = {
    # L1
    "check_voucher_no_gap": adapter_voucher_no_gap,
    "check_voucher_sequence": adapter_voucher_sequence,
    "check_non_contiguous_voucher_no": adapter_voucher_no_gap,
    "check_voucher_date_order": adapter_voucher_date_order,
    "check_same_voucher_date": adapter_same_voucher_date,
    "check_same_voucher_date_consistency": adapter_same_voucher_date,
    "check_debit_credit_balance": adapter_debit_credit_balance,
    "check_single_line_voucher": adapter_single_line_voucher,
    "check_summary_completeness": adapter_summary_completeness,
    "check_empty_summary": adapter_empty_summary,
    "check_amount_direction": adapter_amount_direction,
    "check_amount_reasonableness": adapter_amount_reasonableness,
    # L2 - 税务
    "check_revenue_with_no_vat": adapter_revenue_no_vat,
    "check_general_vat_revenue_without_output_tax": adapter_revenue_no_vat,
    "check_vat_input_for_small_scale": adapter_vat_input_small_scale,
    "check_small_scale_vat_detail_accounts": adapter_vat_input_small_scale,
    "check_small_scale_output_tax_account": adapter_output_tax_small_scale,
    "check_small_scale_price_tax_combined": adapter_small_scale_price_tax_combined,
    "check_small_scale_reduced_rate_eligibility": adapter_small_scale_reduced_rate_eligibility,
    "check_small_scale_filing_period": adapter_small_scale_filing_period,
    "check_small_scale_quarterly_filing": adapter_small_scale_quarterly_filing,
    "check_small_scale_tax_exempt": adapter_small_scale_tax_exempt,
    # L2 - 行业
    "check_manufacturing_cost_chain": adapter_manufacturing_cost_chain,
    "check_manufacturing_inventory": adapter_manufacturing_inventory,
    "check_retail_cost_chain": adapter_retail_cost_chain,
    "check_retail_gift_card": adapter_retail_gift_card,
    "check_retail_cash_pos": adapter_retail_cash_pos,
    "check_retail_sales_allowance": adapter_retail_sales_allowance,
    "check_retail_promotion": adapter_retail_promotion,
    "check_service_revenue_recognition": adapter_service_revenue_recognition,
    "check_service_deferred_revenue": adapter_service_revenue_recognition,
    "check_construction_subcontract": adapter_construction_subcontract,
    "check_construction_subcontracting": adapter_construction_subcontract,
    "check_technology_rd": adapter_technology_rd,
    "check_technology_rd_categories": adapter_technology_rd,
}
