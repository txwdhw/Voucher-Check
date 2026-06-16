"""AI 解释层（模板化）

重要：不允许 LLM 自由发挥。
每条 finding 的解释都基于：
1. 预设的解释模板
2. 挂接 finding 的 evidence / calculation / recommendation
3. 不新增任何 finding、不修改任何结论
"""

from __future__ import annotations

from typing import Any

from .models import Finding


# 解释模板库 - 按 rule_id 索引
EXPLANATION_TEMPLATES: dict[str, dict[str, str]] = {
    "L1-001": {
        "headline": "凭证号存在跳号，可能影响凭证连续性",
        "explanation": "凭证号应按顺序连续编号。发现 {current_no} 与前一张 {previous_no} 之间跳过 {gap} 个编号。"
                       "这可能由作废凭证未导出、凭证录入异常或导出范围不完整导致。",
        "suggestion": "建议复核凭证导出范围，确认中间凭证号是否作废、删除或未导出。",
        "evidence_prefix": "依据证据：",
    },
    "L1-003": {
        "headline": "凭证借贷不平衡，存在数据录入问题",
        "explanation": "该凭证借方合计 {debit}，贷方合计 {credit}，差额 {diff} 超过 0.01 元的容差。"
                       "借贷不平衡意味着账务处理可能存在错误。",
        "suggestion": "建议复核该凭证是否漏录分录、方向录反或金额录错。",
        "evidence_prefix": "依据证据：",
    },
    "L1-005": {
        "headline": "凭证摘要为空比例偏高，可追溯性不足",
        "explanation": "本期共 {total} 行分录，其中 {blank} 行摘要为空（占比 {ratio}）。"
                       "空摘要会降低凭证可追溯性，影响审计与税务检查时的解释能力。",
        "suggestion": "建议补充摘要内容，说明业务背景；若模板无摘要列，请补充字段映射。",
        "evidence_prefix": "依据证据：",
    },
    "L2-TAX-G-001": {
        "headline": "一般纳税人确认收入时未在同张凭证识别到增值税销项",
        "explanation": "贷方有 {amount} 元的收入分录，但同张凭证未识别到应交税费、销项税额或简易计税相关科目。"
                       "基于凭证数据层面，未发现销项税计提。",
        "suggestion": "实际是否合规需结合发票、合同和纳税申报口径复核。"
                       "若属于免税、不征税、零税率、出口或简易计税业务，应在摘要或辅助资料中补充依据；"
                       "若为正常应税销售，需确认是否漏记销项税额。",
        "evidence_prefix": "基于凭证数据的发现：",
    },
    "L2-TAX-S-001": {
        "headline": "小规模纳税人使用了进项税明细科目",
        "explanation": "小规模纳税人进项税不能抵扣，不应使用 '应交税费—应交增值税—进项税额' 等三级明细。"
                       "本期发现 {count} 行此类科目，示例行号：{rows}。",
        "suggestion": "复核客户纳税人资格和科目设置。如期间已转为一般纳税人，应调整客户基础信息或拆分检查期间。",
        "evidence_prefix": "基于凭证数据的发现：",
    },
    "L3-001": {
        "headline": "余额表发生额未在凭证中找到对应分录",
        "explanation": "科目 {account} 在余额表中本期发生额为 {amount}，但凭证分录中没有匹配记录。"
                       "可能原因：凭证导出范围不完整、科目编码不一致、或余额表与凭证口径差异。",
        "suggestion": "建议先确认凭证导出范围是否完整。如已完整导出，需要复核科目编码映射。",
        "evidence_prefix": "基于凭证与余额表对照：",
    },
}


# 兜底模板
DEFAULT_TEMPLATE: dict[str, str] = {
    "headline": "{rule_name}触发风险提示",
    "explanation": "本期数据中识别到 {rule_name} 相关问题。{rule_description}",
    "suggestion": "建议复核相关凭证，参考证据与计算依据。",
    "evidence_prefix": "依据证据：",
}


def explain_finding(
    finding: Finding,
    context: dict[str, Any] | None = None,
) -> dict[str, str]:
    """为 finding 生成模板化解释

    Returns:
        {
            "headline": str,
            "explanation": str,
            "suggestion": str,
            "evidence_prefix": str,
            "ai_generated": False,  # 永远 False（不允许 LLM 生成）
        }
    """
    context = context or {}
    template = EXPLANATION_TEMPLATES.get(finding.rule_id, DEFAULT_TEMPLATE)

    # 构造格式化变量
    variables = {
        "rule_name": finding.rule_name,
        "rule_description": _infer_rule_description(finding),
        "current_no": "",
        "previous_no": "",
        "gap": "",
        "debit": "",
        "credit": "",
        "diff": "",
        "total": "",
        "blank": "",
        "ratio": "",
        "amount": str(finding.amount) if finding.amount is not None else "",
        "count": "",
        "rows": "",
        "account": finding.account_name or "",
    }
    variables.update(context)

    # 安全格式化（即使缺变量也不报错）
    def safe_format(text: str) -> str:
        try:
            return text.format(**variables)
        except KeyError:
            return text

    return {
        "headline": safe_format(template["headline"]),
        "explanation": safe_format(template["explanation"]),
        "suggestion": safe_format(template["suggestion"]),
        "evidence_prefix": template["evidence_prefix"],
        "ai_generated": False,
    }


def explain_report(
    findings: list[Finding],
    top_n: int = 5,
) -> dict[str, Any]:
    """为整份报告生成 AI 摘要

    重要：不允许 LLM 自由发挥，只重组 finding 模板。
    """
    # 按严重等级 + 金额排序
    severity_order = {"HIGH": 0, "MEDIUM": 1, "LOW": 2, "INFO": 3}
    sorted_findings = sorted(
        findings,
        key=lambda f: (
            severity_order.get(f.severity, 9),
            -(f.amount or 0),
        ),
    )

    top_findings = sorted_findings[:top_n]

    risk_summary = {
        "HIGH": sum(1 for f in findings if f.severity == "HIGH"),
        "MEDIUM": sum(1 for f in findings if f.severity == "MEDIUM"),
        "LOW": sum(1 for f in findings if f.severity == "LOW"),
        "INFO": sum(1 for f in findings if f.severity == "INFO"),
    }

    explanations = [explain_finding(f) for f in top_findings]

    return {
        "ai_generated": False,
        "disclaimer": "本摘要由规则引擎基于预设模板生成，不涉及 AI 自由创作。",
        "risk_summary": risk_summary,
        "top_findings_explanations": explanations,
        "conclusion": _conclude(risk_summary, len(findings)),
    }


def _infer_rule_description(finding: Finding) -> str:
    """推断规则描述（兜底）"""
    if finding.calculation:
        return finding.calculation
    return finding.recommendation or ""


def _conclude(risk_summary: dict[str, int], total: int) -> str:
    """根据风险分布给出结论"""
    if total == 0:
        return "本期凭证数据在当前规则范围内未发现异常。"
    high = risk_summary.get("HIGH", 0)
    medium = risk_summary.get("MEDIUM", 0)
    if high > 0:
        return f"本期发现 {high} 个高风险问题，建议 24 小时内复核。"
    if medium > 0:
        return f"本期发现 {medium} 个中风险问题，建议月度复核会议讨论。"
    return f"本期未发现高风险问题，{total} 个低风险提示可酌情处理。"
