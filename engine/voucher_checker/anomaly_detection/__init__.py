"""科目月度变动异常检测系统

三层阈值体系 + 联动模型：
- Layer 1: 固定百分比阈值（环比/同比/绝对额）
- Layer 2: 统计自适应阈值（μ±zσ + 季节修正）
- Layer 3: 业务规则硬约束（R001-R012）
- Linkage: 联动模型（K1-K6）
"""

from __future__ import annotations

from typing import Any

from ..importer import VoucherLine, BalanceAccount
from ..models import Finding
from .models import BankStatementLine, AnomalyCapability
from .cold_start import assess_capability, cold_start_note


def run_anomaly_checks(
    lines: list[VoucherLine],
    balance_accounts: list[BalanceAccount] | None = None,
    history_lines: list[VoucherLine] | None = None,
    history_periods: list[list[VoucherLine]] | None = None,
    bank_statements: list[BankStatementLine] | None = None,
    industry: str = "manufacturing",
    taxpayer_type: str = "general_vat",
    anomaly_config: dict[str, Any] | None = None,
) -> list[Finding]:
    """运行全部异常检测。

    Args:
        lines: 本期凭证行
        balance_accounts: 本期科目余额表
        history_lines: 上期凭证行（兼容旧接口）
        history_periods: 多期历史凭证行（每期一个list）
        bank_statements: 银行对账单
        industry: 行业
        taxpayer_type: 纳税人类型
        anomaly_config: 规则配置字典

    Returns:
        list[Finding] 标准化问题清单
    """
    findings: list[Finding] = []

    # 1. 冷启动评估
    cap = assess_capability(history_periods, history_lines)
    config = anomaly_config or {}

    # 构建统一的历史输入
    effective_history = _resolve_history(history_lines, history_periods)

    # 2. Layer 3: 硬约束规则（始终运行）
    try:
        from .layer3_hard_rules import run_hard_rules
        findings.extend(
            run_hard_rules(lines, balance_accounts, bank_statements, config, cap)
        )
    except ImportError:
        pass

    # 3. Layer 1 + Layer 1: 固定百分比阈值（始终运行，如果有余额表）
    if balance_accounts:
        try:
            from .layer1_fixed_thresholds import check_fixed_thresholds
            findings.extend(
                check_fixed_thresholds(lines, balance_accounts, effective_history, config, cap, industry)
            )
        except ImportError:
            pass

    # 4. 联动模型（需要 ≥3 个月历史）
    if cap.can_run_linkage:
        try:
            from .linkage import run_linkage_models
            findings.extend(
                run_linkage_models(
                    lines, balance_accounts, effective_history, config, cap, industry, taxpayer_type
                )
            )
        except ImportError:
            pass

    # 5. Layer 2: 统计自适应阈值（需要 ≥6 个月历史）
    if cap.can_run_layer2_statistical and history_periods:
        try:
            from .layer2_statistical import check_statistical_thresholds
            findings.extend(
                check_statistical_thresholds(lines, balance_accounts, history_periods, config, cap, industry)
            )
        except ImportError:
            pass

    # 6. 附上冷启动说明
    note = cold_start_note(cap)
    for f in findings:
        if not f.evidence:
            f.evidence = []
        # 只有第一条 finding 附带全量说明，避免重复
        if findings and f is findings[0]:
            f.evidence.insert(0, note)

    return findings


def _resolve_history(
    history_lines: list[VoucherLine] | None,
    history_periods: list[list[VoucherLine]] | None,
) -> list[VoucherLine] | None:
    """将多期历史降级为单期（取最近一期），兼容旧接口"""
    if history_periods and history_periods[0]:
        return history_periods[0]
    return history_lines
