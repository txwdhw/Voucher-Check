"""完备性评分

基于多个维度评估一次凭证检查的完备性：
1. 导入完备性（必填字段完整性、日期可解析、金额可解析）
2. 规则覆盖度（启用规则数 vs 总规则数）
3. 历史数据完备性（有/无历史数据）
4. 风险分布（高风险问题的占比）
"""

from __future__ import annotations

from dataclasses import dataclass

from .importer import ImportResult
from .models import Finding


@dataclass
class ScoreBreakdown:
    total: int
    import_completeness: int
    rule_coverage: int
    history_completeness: int
    risk_penalty: int

    def to_dict(self) -> dict:
        return {
            "total": self.total,
            "import_completeness": self.import_completeness,
            "rule_coverage": self.rule_coverage,
            "history_completeness": self.history_completeness,
            "risk_penalty": self.risk_penalty,
        }


def compute_score(
    import_result: ImportResult,
    findings: list[Finding],
    enabled_rule_count: int,
    total_rule_count: int,
    has_history: bool = False,
) -> ScoreBreakdown:
    """计算完备性评分（0-100）"""

    # 1. 导入完备性（最高 30 分）
    import_score = _import_completeness_score(import_result)

    # 2. 规则覆盖度（最高 20 分）
    coverage_score = _rule_coverage_score(enabled_rule_count, total_rule_count)

    # 3. 历史数据完备性（最高 20 分）
    history_score = _history_completeness_score(has_history, findings)

    # 4. 风险惩罚（最高 -30 分）
    risk_penalty = _risk_penalty(findings)

    total = max(0, min(100, import_score + coverage_score + history_score - risk_penalty))

    return ScoreBreakdown(
        total=total,
        import_completeness=import_score,
        rule_coverage=coverage_score,
        history_completeness=history_score,
        risk_penalty=risk_penalty,
    )


def _import_completeness_score(import_result: ImportResult) -> int:
    """导入完备性评分"""
    if import_result.import_errors:
        # 有导入错误，扣分
        error_count = len(import_result.import_errors)
        return max(0, 30 - error_count * 2)
    if not import_result.lines:
        return 0
    # 满分 30
    return 30


def _rule_coverage_score(enabled: int, total: int) -> int:
    """规则覆盖度评分"""
    if total == 0:
        return 0
    ratio = enabled / total
    return int(ratio * 30)


def _history_completeness_score(has_history: bool, findings: list[Finding]) -> int:
    """历史数据完备性"""
    if has_history:
        return 20
    # 无历史时看是否有 L3 finding
    has_l3 = any(f.layer == "L3" for f in findings)
    if has_l3:
        return 15
    return 10  # 无历史但有规则底分


def _risk_penalty(findings: list[Finding]) -> int:
    """风险惩罚"""
    high = sum(1 for f in findings if f.severity == "HIGH")
    medium = sum(1 for f in findings if f.severity == "MEDIUM")
    low = sum(1 for f in findings if f.severity == "LOW")
    penalty = high * 8 + medium * 3 + low * 1
    return min(30, penalty)
