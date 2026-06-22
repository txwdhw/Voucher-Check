"""异常检测模块数据模型"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class AnomalyCapability:
    """冷启动评估：当前历史数据能支撑哪些检测能力"""

    history_months: int
    can_run_layer1_fixed: bool = True
    can_run_layer2_statistical: bool = False
    can_run_layer2_full: bool = False
    can_run_layer3_hard_rules: bool = True
    can_run_linkage: bool = False
    can_run_seasonal_correction: bool = False
    can_run_trend_correction: bool = False


@dataclass
class BankStatementLine:
    """银行流水单行"""

    row_no: int
    bank_account_no: str = ""
    bank_name: str = ""
    transaction_date: str = ""
    direction: str = ""  # 借方/贷方
    amount: float = 0.0
    balance: float = 0.0
    counterparty: str = ""
    counterparty_account: str = ""
    summary: str = ""
    voucher_no: str = ""
    source_file: str = ""


@dataclass
class BankStatementImportResult:
    """银行流水导入结果"""

    statements: list[BankStatementLine] = field(default_factory=list)
    import_errors: list[dict[str, Any]] = field(default_factory=list)
    mapped_columns: dict[str, str] = field(default_factory=dict)
    source_files: list[str] = field(default_factory=list)


@dataclass
class AccountProfile:
    """科目异常检测档案（从 YAML 加载）"""

    code: str
    name: str
    aliases: list[str] = field(default_factory=list)
    category: str = ""  # asset/liability/equity/revenue/cost/expense/other
    volatility: str = "medium"  # stable/medium/high/skip
    seasonality: str = "none"  # none/weak/strong
    correlation_strength: str = "medium"  # strong/medium/weak
    layer1: dict[str, Any] = field(default_factory=dict)
    layer2: dict[str, Any] = field(default_factory=dict)
    rules: list[str] = field(default_factory=list)
    linkage: list[str] = field(default_factory=list)

    @property
    def huanbi_threshold(self) -> float | None:
        return self.layer1.get("huanbi_threshold")

    @property
    def tongbi_threshold(self) -> float | None:
        return self.layer1.get("tongbi_threshold")

    @property
    def absolute_threshold(self) -> float | None:
        return self.layer1.get("absolute_threshold")

    @property
    def z_warning(self) -> float:
        return self.layer2.get("z_warning", 1.5)

    @property
    def z_alert(self) -> float:
        return self.layer2.get("z_alert", 2.0)

    @property
    def z_critical(self) -> float:
        return self.layer2.get("z_critical", 2.5)


@dataclass
class LinkageResult:
    """单条联动模型计算结果"""

    model_id: str  # K1-K6
    model_name: str
    k_value: float
    normal_range: tuple[float, float]
    deviation: float  # 偏离度 = |K - midpoint| / half_range
    is_anomalous: bool
    direction: str  # "above" | "below" | "normal"
    numerator_value: float
    denominator_value: float
    evidence: list[str] = field(default_factory=list)


@dataclass
class PeriodAggregate:
    """单期科目聚合数据"""

    period_label: str
    accounts: dict[str, float] = field(default_factory=dict)  # account_name -> net_amount
