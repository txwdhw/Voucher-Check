"""Tests for RuleRegistry: hot-reload, update, audit log.

These tests use the public functions load_l1_rules etc. with a temporary YAML
file. They exercise the registry with a fresh sqlite change log.
"""
import pytest

from voucher_checker import rule_registry as rr
from voucher_checker import config


@pytest.fixture
def isolated_registry(monkeypatch, tmp_path):
    """在临时目录中放一份最小 l1_rules.yaml，让 registry 读这份（覆盖默认路径）。"""
    import yaml as _yaml
    fake_yaml = tmp_path / "l1_rules.yaml"
    fake_yaml.write_text(SAMPLE_L1, encoding="utf-8")
    parsed = _yaml.safe_load(SAMPLE_L1)

    def _fake_load():
        return parsed

    monkeypatch.setattr("voucher_checker.rule_registry.load_l1_rules", _fake_load)
    # 屏蔽 clear_cache 的 cache_clear 副作用
    monkeypatch.setattr("voucher_checker.rule_registry.clear_cache", lambda: None)
    yield config


def _patch_l1_yaml(monkeypatch, tmp_path, content: str):
    """将 l1_rules 的来源切到临时文件。"""
    fake_yaml = tmp_path / "l1_rules.yaml"
    fake_yaml.write_text(content, encoding="utf-8")
    monkeypatch.setattr(config, "load_l1_rules", lambda: config.load_yaml(fake_yaml))
    return fake_yaml


SAMPLE_L1 = """
rules:
  L1-REG-001:
    name: 测试规则
    layer: L1
    enabled: true
    default_severity: HIGH
    function: check_test
    params: {}
  L1-REG-002:
    name: 测试规则 2
    layer: L1
    enabled: true
    default_severity: LOW
    function: check_test
    params:
      threshold: 0.5
"""


def test_registry_reload_lists_rules(isolated_registry, tmp_path, monkeypatch):
    reg = rr.RuleRegistry(change_log_db=":memory:")
    rules = reg.list()
    ids = {r.rule_id for r in rules}
    assert "L1-REG-001" in ids
    assert "L1-REG-002" in ids


def test_rule_registry_marks_adapter_implementation() -> None:
    reg = rr.RuleRegistry(change_log_db=":memory:")
    by_id = {rule["rule_id"]: rule for rule in reg.reload()["rules"]}
    assert by_id["L1-001"]["implemented"] is True
    assert by_id["L1-001R"]["implemented"] is True
    assert by_id["L1-002D"]["implemented"] is True
    assert by_id["L2-TAX-G-001"]["implemented"] is True
    assert by_id["L3-001"]["implemented"] is True


def test_registry_update_severity_and_status(isolated_registry, monkeypatch):
    reg = rr.RuleRegistry(change_log_db=":memory:")
    updated = reg.update(
        "L1-REG-001",
        operator="tester",
        reason="单位验证",
        severity="LOW",
        status="trial",
        threshold=None,
    )
    assert updated.current_severity == "LOW"
    assert updated.status == "trial"
    log = reg.get_change_log(limit=20)
    types = {(e["rule_id"], e["change_type"]) for e in log}
    assert ("L1-REG-001", "severity") in types
    assert ("L1-REG-001", "status") in types


def test_registry_threshold_update(isolated_registry, monkeypatch):
    reg = rr.RuleRegistry(change_log_db=":memory:")
    updated = reg.update(
        "L1-REG-002",
        operator="tester",
        reason="调阈值",
        threshold=0.85,
    )
    assert abs(updated.effective_threshold - 0.85) < 1e-9
    log = reg.get_change_log(limit=20)
    assert any(e["change_type"] == "threshold" and "0.85" in str(e["new_value"]) for e in log)


def test_registry_overrides_persist_after_restart(isolated_registry, tmp_path):
    db_path = tmp_path / "rules.sqlite"
    reg = rr.RuleRegistry(change_log_db=db_path)
    reg.update(
        "L1-REG-001",
        operator="tester",
        reason="持久化验证",
        severity="LOW",
        status="disabled",
        threshold=1.25,
    )

    restored = rr.RuleRegistry(change_log_db=db_path)
    meta = restored.get("L1-REG-001")
    assert meta is not None
    assert meta.current_severity == "LOW"
    assert meta.status == "disabled"
    assert meta.effective_threshold == 1.25
    assert meta.has_override is True


def test_registry_unknown_rule_raises(isolated_registry, monkeypatch):
    reg = rr.RuleRegistry(change_log_db=":memory:")
    with pytest.raises(KeyError):
        reg.update("L1-DOES-NOT-EXIST", operator="x", reason="y")


def test_default_registry_singleton_idempotent():
    a = rr.get_default_registry()
    b = rr.get_default_registry()
    assert a is b
