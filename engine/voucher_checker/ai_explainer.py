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
    # === L1 补充 ===
    "L1-002": {
        "headline": "凭证日期顺序异常",
        "explanation": "后续凭证日期早于前一张凭证日期，可能是跨期补录、凭证日期录入错误或导出排序问题。",
        "suggestion": "核对凭证实际日期与系统日期是否一致，确认是否存在跨期补录或日期录入错误。",
        "evidence_prefix": "依据证据：",
    },
    "L1-002D": {
        "headline": "同一凭证号存在多个日期",
        "explanation": "同一凭证号下的分录行日期不一致，可能是将不同凭证合并到同一凭证号，或日期录入不一致。",
        "suggestion": "检查该凭证号是否实际为多张凭证，如确认无误可忽略。",
        "evidence_prefix": "依据证据：",
    },
    "L1-004": {
        "headline": "单行分录凭证",
        "explanation": "该凭证仅有一行分录，正常凭证应至少包含借方和贷方两行。可能是导出不完整或确实为单边入账。",
        "suggestion": "确认该凭证是否缺少对端分录。如为单边入账（如结转凭证），可忽略。",
        "evidence_prefix": "依据证据：",
    },
    "L1-006": {
        "headline": "分录金额方向异常",
        "explanation": "该分录借方和贷方同时有金额或同时为零，不符合借贷记账规则。可能是数据录入错误。",
        "suggestion": "检查该分录的金额方向，确认是借方还是贷方，修正录入错误。",
        "evidence_prefix": "依据证据：",
    },
    # === 制造业 ===
    "L2-IND-MFG-001": {
        "headline": "制造业成本结转不完整",
        "explanation": "本月有主营业务收入但没有对应的主营业务成本或生产成本贷方。制造业月末应将生产成本结转至库存商品，再将库存商品结转至主营业务成本。",
        "suggestion": "检查月末是否已完成成本结转：生产成本→库存商品→主营业务成本。特别注意是否存在未完工在产品的成本归集。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-IND-MFG-002": {
        "headline": "在产品/产成品变动异常",
        "explanation": "期末在产品或产成品余额与期初加本期生产相比偏差较大，可能成本归集或结转数据不完整。",
        "suggestion": "核对本期生产成本归集、完工入库和销售出库的全流程，确认数据连贯性。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-IND-MFG-003": {
        "headline": "制造费用归集要素不完整",
        "explanation": "制造费用借方应包含工资、折旧、水电费、物料消耗等要素，但本期识别到的要素较少。",
        "suggestion": "检查制造费用明细科目是否完整，特别是折旧计提和水电费分配是否遗漏。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-IND-MFG-004": {
        "headline": "委托加工业务缺少对应应付款项",
        "explanation": "凭证中存在委托加工物资相关科目，但未找到对应的应付账款或加工费科目。",
        "suggestion": "确认委托加工业务的加工费是否已正确计入对应科目，并检查是否与加工商有对账差异。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-IND-MFG-005": {
        "headline": "暂估入账未及时冲回",
        "explanation": "本月或之前存在暂估入账凭证，但未在当月或次月进行红字冲回。暂估未冲回会导致成本重复计入。",
        "suggestion": "确认该暂估业务是否已收到发票，如发票已到应立即冲回暂估并按实际发票入账。",
        "evidence_prefix": "基于凭证数据：",
    },
    # === 服务业 ===
    "L2-IND-SVC-001": {
        "headline": "服务业收入成本配比异常",
        "explanation": "主营业务收入与主营业务成本或劳务成本的配比关系不匹配。服务业通常人工成本占比较高，低成本率可能存在未结转劳务成本的情况。",
        "suggestion": "检查服务项目的人工成本、差旅费等直接成本是否已正确归集并结转为劳务成本。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-IND-SVC-002": {
        "headline": "服务业跨期收入确认需关注",
        "explanation": "凭证摘要中包含项目、服务期等关键词，但未找到预收账款或合同负债科目。可能存在一次性确认收入但服务尚未完成的情况。",
        "suggestion": "确认该服务合同是否跨期。如有预收款但服务未完成，应按履约进度分期确认收入，差额计入合同负债。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-IND-SVC-003": {
        "headline": "服务业工资占收入比例偏高",
        "explanation": "本期工资总额占主营业务收入比例超过80%，服务业为人力密集型行业但该比例过高可能表明收入完整性或工资费用合理性存在问题。",
        "suggestion": "核实收入是否完整入账，或工资中是否包含非本期的补发工资。如为保洁、安保等纯劳务行业可忽略。",
        "evidence_prefix": "基于凭证数据：",
    },
    # === 纳税实体类型 ===
    "L2-ENTITY-001": {
        "headline": "个体工商户/个人独资企业业主工资不得税前扣除",
        "explanation": "该实体缴纳个人所得税（经营所得），业主或投资人本人的工资薪金支出不得在计算应纳税所得额时扣除。",
        "suggestion": "业主/投资人工资应从税前费用中剔除，调增应纳税所得额。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-ENTITY-002": {
        "headline": "非法人企业不应计提企业所得税",
        "explanation": "个体工商户、个人独资企业和合伙企业不缴纳企业所得税，应缴纳个人所得税（经营所得）。",
        "suggestion": "删除企业所得税计提分录，改为按经营所得计算个人所得税。合伙企业适用'先分后税'原则。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-ENTITY-004": {
        "headline": "股东借款年末余额需关注",
        "explanation": "股东从公司借款在年度终了时尚未归还，根据财税[2003]158号文，未用于生产经营的股东借款视同分红，需代扣代缴20%个人所得税。",
        "suggestion": "在年末前督促股东归还借款，或准备借款用于生产经营的证明材料。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-ENTITY-005": {
        "headline": "合伙企业利润分配科目不规范",
        "explanation": "合伙企业应采用'合伙人往来'或'应付合伙人利润'科目核算利润分配，而非使用法人企业的'应付股利'等科目。",
        "suggestion": "将利润分配相关科目替换为合伙人资本或合伙人往来科目，并按合伙协议约定比例计算各合伙人应纳税所得额。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-ENTITY-007": {
        "headline": "小型微利企业年收入规模预检",
        "explanation": "当前收入规模较大，可能超过小型微利企业认定标准。小型微利企业需同时满足年应纳税所得额≤300万元、资产总额≤5000万元、从业人数≤300人三个条件。",
        "suggestion": "核实企业年度收入、资产和人数是否仍符合小型微利企业条件，如超标应及时调整所得税税率。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-ENTITY-008": {
        "headline": "小型微利企业所得税优惠税率未正确适用",
        "explanation": "小型微利企业适用优惠税率：≤100万部分实际税负5%，100-300万部分实际税负10%。当前计提的所得税费用对应税率偏高。",
        "suggestion": "按小型微利企业优惠税率重新计算并计提所得税费用。",
        "evidence_prefix": "基于凭证数据：",
    },
    "L2-ENTITY-009": {
        "headline": "高新技术企业应适用15%优惠税率",
        "explanation": "高新技术企业经认定后适用15%企业所得税优惠税率。当前计提的所得税费用税率偏离15%。",
        "suggestion": "确认是否已取得有效高新技术企业证书，按15%税率计提所得税费用。",
        "evidence_prefix": "基于凭证数据：",
    },
    # === L3 历史对比 ===
    "L3-002": {
        "headline": "科目历史连续性发生变化",
        "explanation": "与上期数据对比，该科目本期发生额有显著变化。新出现的科目需确认是否为新业务，金额大幅波动需确认原因。",
        "suggestion": "对比上期数据，确认变化原因。新科目需确认是否为新业务开展，大额波动需排除录入错误或核实业务合理性。",
        "evidence_prefix": "基于历史数据对比：",
    },
    "L3-003": {
        "headline": "科目金额发生突变",
        "explanation": "该科目本期金额较历史均值偏离较大，可能是季节性波动、一次性业务或录入错误。",
        "suggestion": "与客户沟通确认本期是否有特殊业务发生。如为正常季节性波动（如春节前后销售额变化），可记录原因后忽略。",
        "evidence_prefix": "基于历史数据对比：",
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
