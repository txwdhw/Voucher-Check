"""测试冷启动评估"""

from engine.voucher_checker.anomaly_detection.cold_start import assess_capability, cold_start_note
from engine.voucher_checker.anomaly_detection.models import AnomalyCapability


class TestColdStart:
    """冷启动评估测试"""

    def test_zero_history(self):
        """0个月历史"""
        cap = assess_capability(None, None)
        assert cap.history_months == 0
        assert cap.can_run_layer1_fixed is True
        assert cap.can_run_layer2_statistical is False
        assert cap.can_run_layer3_hard_rules is True
        assert cap.can_run_linkage is False
        assert cap.can_run_seasonal_correction is False

    def test_three_months(self):
        """3个月历史"""
        history = [["period1"], ["period2"], ["period3"]]
        cap = assess_capability(history, None)
        assert cap.history_months == 3
        assert cap.can_run_linkage is True
        assert cap.can_run_layer2_statistical is False

    def test_six_months(self):
        """6个月历史"""
        history = [["p1"], ["p2"], ["p3"], ["p4"], ["p5"], ["p6"]]
        cap = assess_capability(history, None)
        assert cap.history_months == 6
        assert cap.can_run_layer2_statistical is True
        assert cap.can_run_seasonal_correction is False

    def test_twelve_months(self):
        """12个月历史"""
        history = [["p" + str(i)] for i in range(12)]
        cap = assess_capability(history, None)
        assert cap.history_months == 12
        assert cap.can_run_layer2_full is True
        assert cap.can_run_seasonal_correction is True

    def test_eighteen_months(self):
        """18个月历史"""
        history = [["p" + str(i)] for i in range(18)]
        cap = assess_capability(history, None)
        assert cap.history_months == 18
        assert cap.can_run_trend_correction is True

    def test_cold_start_note(self):
        """冷启动说明文本"""
        cap = assess_capability(None, None)
        note = cold_start_note(cap)
        assert "冷启动" in note
        assert "0" in note or "未检测到" in note

    def test_full_mode_note(self):
        """全量模式说明文本"""
        history = [["p" + str(i)] for i in range(12)]
        cap = assess_capability(history, None)
        note = cold_start_note(cap)
        assert "全量" in note
