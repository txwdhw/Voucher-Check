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
    # 提取去年同期数据（>=12 期历史时可用）
    yoy_history = _resolve_yoy_history(history_periods)

    # 2. Layer 3: 硬约束规则（始终运行）
    try:
        from .layer3_hard_rules import run_hard_rules
        findings.extend(
            run_hard_rules(lines, balance_accounts, bank_statements, config, cap, industry)
        )
    except ImportError:
        pass

    # 3. Layer 1 + Layer 1: 固定百分比阈值（始终运行，如果有余额表）
    if balance_accounts:
        try:
            from .layer1_fixed_thresholds import check_fixed_thresholds
            findings.extend(
                check_fixed_thresholds(lines, balance_accounts, effective_history, config, cap, industry, yoy_history_lines=yoy_history)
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

    # 4b. 联动模型综合评分（依赖联动模型结果）
    if cap.can_run_linkage:
        try:
            from .linkage import run_linkage_models
            from .composite_scorer import compute_composite_score
            linkage_config = _load_linkage_config()
            current_agg = _build_account_agg(lines, balance_accounts)
            prev_agg = _build_account_agg(effective_history or [], None)
            all_results: list[Any] = []
            # 只计算一次所有联动模型用于评分
            for model_id in ["K1", "K2", "K3", "K4", "K5", "K6"]:
                models_cfg = linkage_config.get("models", {})
                if models_cfg.get(model_id, {}).get("enabled", True):
                    func_name = f"compute_{model_id.lower()}"
                    try:
                        from . import linkage as lk
                        func = getattr(lk, func_name, None)
                        if func:
                            if model_id == "K5":
                                extra = {"taxpayer_type": taxpayer_type, "industry": industry}
                                res = func(lines, current_agg, models_cfg[model_id], **extra)
                            else:
                                res = func(current_agg, prev_agg, models_cfg[model_id])
                            all_results.extend(res)
                    except Exception:
                        pass
            _, _, score_finding = compute_composite_score(all_results, cap)
            if score_finding:
                findings.append(score_finding)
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


def _build_account_agg(
    lines: list[VoucherLine],
    balance_accounts: list[Any] | None,
) -> dict[str, float]:
    """构建科目净额聚合"""
    agg: dict[str, float] = {}
    if balance_accounts:
        for acc in balance_accounts:
            name = acc.account_name.strip() if getattr(acc, 'account_name', '') else ""
            if name:
                agg[name] = abs(getattr(acc, 'period_debit', 0) - getattr(acc, 'period_credit', 0))
    else:
        for line in lines:
            name = line.account_name.strip() if hasattr(line, 'account_name') else ""
            if name:
                net = abs(line.debit_amount - line.credit_amount)
                agg[name] = agg.get(name, 0) + net
    return agg


def _load_linkage_config() -> dict[str, Any]:
    from functools import lru_cache
    import yaml
    from pathlib import Path

    @lru_cache(maxsize=1)
    def _load():
        config_path = Path(__file__).parent.parent / "config" / "anomaly_detection" / "linkage_models.yaml"
        with open(config_path, "r", encoding="utf-8") as f:
            return yaml.safe_load(f) or {}
    return _load()


def _resolve_history(
    history_lines: list[VoucherLine] | None,
    history_periods: list[list[VoucherLine]] | None,
) -> list[VoucherLine] | None:
    """将多期历史降级为单期（取最近一期），兼容旧接口"""
    if history_periods and history_periods[0]:
        return history_periods[0]
    return history_lines


def _resolve_yoy_history(
    history_periods: list[list[VoucherLine]] | None,
) -> list[VoucherLine] | None:
    """从多期历史中提取去年同期（第 12 期前）数据用于同比检测"""
    if history_periods and len(history_periods) >= 12 and history_periods[11]:
        return history_periods[11]
    return None
