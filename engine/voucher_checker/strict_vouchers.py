"""行业刚性凭证检查

按行业判断高频/必备凭证是否出现。
注意：这是"必备凭证清单"检查，与 L2 行业规则不重复。
"""

from __future__ import annotations

from typing import Any

from .config import get_combination, load_strict_vouchers
from .importer import VoucherLine
from .models import Finding
from .utils import build_finding, contains_any, source_refs


def check_strict_vouchers(
    lines: list[VoucherLine],
    industry: str,
    taxpayer_type: str,
) -> list[Finding]:
    """检查行业刚性凭证清单

    逻辑：
    1. 加载 strict_vouchers.yaml
    2. 根据 industry 选择该行业适用的凭证清单
    3. 检查每条凭证是否在本期出现
    4. 不出现且无豁免 = 触发 finding
    """
    findings: list[Finding] = []
    if not lines:
        return findings

    all_vouchers = load_strict_vouchers()

    # 通用 + 行业专属
    industry_key = industry_to_yaml_key(industry)
    applicable_vouchers = list(all_vouchers.get("common", []))
    if industry_key and industry_key in all_vouchers:
        applicable_vouchers.extend(all_vouchers[industry_key])

    if not applicable_vouchers:
        return findings

    for index, voucher in enumerate(applicable_vouchers, start=1):
        identifiers = voucher.get("identifiers", {})
        account_keywords = identifiers.get("account_keywords", [])
        summary_keywords = identifiers.get("summary_keywords", [])

        if not account_keywords and not summary_keywords:
            continue

        # 检查是否在本期出现
        hit = any_voucher_line_matches(lines, account_keywords, summary_keywords)
        if hit:
            continue

        # 触发 finding
        findings.append(
            build_finding(
                finding_id=f"F-SV-{voucher['id']}-001",
                rule_id=f"SV-{voucher['id']}",
                rule_name=f"刚性凭证缺失：{voucher['name']}",
                title=f"未识别到{voucher['name']}凭证",
                layer="L2",
                severity=voucher.get("severity", "MEDIUM"),
                account_name=industry,
                evidence=[
                    f"识别关键词：科目={account_keywords}，摘要={summary_keywords}",
                    f"触发条件：{' / '.join(voucher.get('triggers', []))}",
                ],
                calculation="凭证文件中未找到匹配该刚性凭证的科目或摘要。",
                recommendation=f"复核本期是否应做：{voucher['name']}。如不适用，参考例外条件：{' / '.join(voucher.get('exemptions', []))}",
                requires_human_review=True,
                source_refs_list=[],
            )
        )

    return findings


def industry_to_yaml_key(industry: str) -> str | None:
    mapping = {
        "manufacturing": "manufacturing",
        "retail": "retail",
        "service": "service",
        "construction": "construction",
        "technology": "technology",
    }
    return mapping.get(industry)


def any_voucher_line_matches(
    lines: list[VoucherLine],
    account_keywords: list[str],
    summary_keywords: list[str],
) -> bool:
    """判断凭证中是否至少有一行匹配"""
    for line in lines:
        if account_keywords and contains_any(line.account_name, account_keywords):
            return True
        if summary_keywords and contains_any(line.summary, summary_keywords):
            return True
    return False
