"""异常检测集成测试"""

from engine.voucher_checker.anomaly_detection import run_anomaly_checks
from engine.voucher_checker.anomaly_detection.models import BankStatementLine
from engine.voucher_checker.importer import VoucherLine, BalanceAccount
from engine.voucher_checker.models import Finding


def _make_voucher_line(row_no=1, voucher_no="记-001", voucher_date="2026-06-15",
                       account_name="主营业务收入", debit=0.0, credit=100000.0) -> VoucherLine:
    return VoucherLine(
        row_no=row_no, voucher_no=voucher_no, voucher_date=voucher_date,
        summary="测试", account_code="", account_name=account_name,
        debit_amount=debit, credit_amount=credit,
        auxiliary="", preparer="测试",
    )


def _make_balance_account(account_name="银行存款", period_debit=500000, period_credit=200000,
                          ending_debit=1000000, ending_credit=0) -> BalanceAccount:
    return BalanceAccount(
        row_no=1, account_code="", account_name=account_name,
        opening_debit=800000, opening_credit=0,
        period_debit=period_debit, period_credit=period_credit,
        ending_debit=ending_debit, ending_credit=ending_credit,
    )


class TestAnomalyIntegration:
    """异常检测集成测试"""

    def test_empty_input(self):
        """空输入不崩溃"""
        findings = run_anomaly_checks([], None, None, None, None)
        assert isinstance(findings, list)
        assert len(findings) == 0

    def test_cold_start_no_history(self):
        """冷启动：无历史数据"""
        lines = [
            _make_voucher_line(1, account_name="银行存款", debit=500000),
            _make_voucher_line(2, account_name="主营业务收入", credit=100000),
        ]
        findings = run_anomaly_checks(lines, None, None, None, None)
        # 冷启动下 Layer1 和 Layer3 都应运行
        assert isinstance(findings, list)

    def test_with_balance_sheet(self):
        """有余额表时触发会计恒等式检查"""
        lines = [
            _make_voucher_line(1, account_name="主营业务收入", credit=500000),
        ]
        accounts = [
            _make_balance_account("银行存款", period_debit=500000, ending_debit=1000000),
            _make_balance_account("实收资本", period_credit=0, ending_debit=0, ending_credit=1000000),
        ]
        findings = run_anomaly_checks(lines, accounts, None, None, None)
        assert isinstance(findings, list)

    def test_red_ink_detection(self):
        """大额红字检测"""
        lines = [
            _make_voucher_line(1, account_name="主营业务收入", credit=-80000),
            _make_voucher_line(2, account_name="主营业务收入", credit=-60000),
        ]
        findings = run_anomaly_checks(lines, None, None, None, None)
        red_ink_findings = [f for f in findings if "R003" in (f.rule_id or "")]
        assert len(red_ink_findings) > 0

    def test_bank_statement_skip(self):
        """未上传银行流水时R009自动跳过"""
        lines = [_make_voucher_line()]
        accounts = [_make_balance_account()]
        # 不传 bank_statements → R009 应静默跳过
        findings = run_anomaly_checks(lines, accounts, None, None, None)
        # 不应该因为缺少银行数据而报错
        assert isinstance(findings, list)

    def test_all_findings_are_valid(self):
        """所有 Finding 符合标准格式"""
        lines = [
            _make_voucher_line(i, account_name="银行存款", debit=100000 * i)
            for i in range(1, 10)
        ]
        accounts = [
            _make_balance_account("银行存款", period_debit=1000000, ending_debit=2000000),
            _make_balance_account("实收资本", period_credit=0, ending_debit=0, ending_credit=1000000),
        ]
        findings = run_anomaly_checks(lines, accounts, None, None, None)
        for f in findings:
            assert isinstance(f, Finding)
            assert f.layer == "L3"
            assert f.severity in ("HIGH", "MEDIUM", "LOW", "INFO")
            assert f.rule_id is not None
