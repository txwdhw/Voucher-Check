"""测试科目分类查询"""

from engine.voucher_checker.anomaly_detection.account_classification import (
    find_account_profile,
    get_account_profile,
    get_all_profiles,
    get_linkage_accounts,
)
from engine.voucher_checker.anomaly_detection.models import AccountProfile


class TestAccountClassification:
    """科目分类查询测试"""

    def test_exact_match(self):
        """精确匹配"""
        p = find_account_profile("库存现金")
        assert isinstance(p, AccountProfile)
        assert p.code == "1001"
        assert p.volatility == "stable"
        assert p.category == "asset"
        assert p.huanbi_threshold == 15

    def test_alias_fuzzy_match(self):
        """别名模糊匹配"""
        p = find_account_profile("应收账款-客户A有限公司")
        assert p.name == "应收账款"
        assert p.linkage == ["K1"]

    def test_contains_match(self):
        """包含匹配"""
        p = find_account_profile("应交税费—应交增值税")
        assert "应交税费" in p.name
        assert p.category == "liability"

    def test_default_fallback(self):
        """未匹配科目返回默认值"""
        p = find_account_profile("完全不存在的神奇科目名")
        assert isinstance(p, AccountProfile)
        assert p.volatility == "medium"
        assert p.huanbi_threshold == 25  # 默认值

    def test_all_profiles_loaded(self):
        """全部档案已加载"""
        profiles = get_all_profiles()
        assert len(profiles) >= 70  # 至少 70 个科目

    def test_linkage_accounts(self):
        """联动模型科目查询"""
        num, denom = get_linkage_accounts("K1")
        assert "应收账款" in num
        assert "主营业务收入" in denom

    def test_category_filter(self):
        """按大类筛选"""
        from engine.voucher_checker.anomaly_detection.account_classification import get_accounts_by_category
        assets = get_accounts_by_category("asset")
        assert len(assets) > 10
        for a in assets:
            assert a.category == "asset"

    def test_rules_association(self):
        """规则关联"""
        p = find_account_profile("银行存款")
        assert "R002" in p.rules
        assert "R009" in p.rules

    def test_linkage_association(self):
        """联动模型关联"""
        p = find_account_profile("主营业务收入")
        assert "K1" in p.linkage
        assert "K5" in p.linkage
