from server import handle_request


SAMPLE_FILES = [
    {
        "path": "sample/real/2026-01/测试-凭证-1月.xls",
        "name": "测试-凭证-1月.xls",
        "size": 0,
        "extension": ".xls",
        "type": "voucher",
    },
    {
        "path": "sample/real/2026-01/测试-余额表-1月.xls",
        "name": "测试-余额表-1月.xls",
        "size": 0,
        "extension": ".xls",
        "type": "balance",
    },
]


def test_ping() -> None:
    response = handle_request({"jsonrpc": "2.0", "id": "1", "method": "engine.ping"})

    assert response is not None
    assert response["result"]["pong"] is True


def test_engine_health() -> None:
    response = handle_request({"jsonrpc": "2.0", "id": "1", "method": "engine.health"})
    assert response is not None
    result = response["result"]
    assert result["engine_version"] == "3.0-mvp"
    assert isinstance(result["rule_count"], int)
    assert result["rule_count"] > 0
    assert result["rule_version"]


def test_import_preview() -> None:
    response = handle_request({
        "jsonrpc": "2.0",
        "id": "preview",
        "method": "voucher.import.preview",
        "params": {"files": SAMPLE_FILES[:1]},
    })
    assert response is not None
    result = response["result"]
    assert result["ok"] is True
    assert result["voucher_line_count"] > 0
    assert result["balance_account_count"] == 0
    assert "voucher_no" in result["mapped_columns"]
    assert result["warnings"]


def test_combined_check_returns_frontend_report_shape() -> None:
    response = handle_request({
        "jsonrpc": "2.0",
        "id": "combined",
        "method": "voucher.check.combined",
        "params": {
            "taskId": "combined-test",
            "files": SAMPLE_FILES,
            "industry": "retail",
            "taxpayerType": "small_scale_vat",
            "accountingStandard": "small_business_standard",
            "options": {"layers": ["L1", "L2"], "enableLlmSummary": False},
        },
    })
    assert response is not None
    result = response["result"]
    assert isinstance(result["score"], int)
    assert set(result["issues_by_severity"]) == {"HIGH", "MEDIUM", "LOW", "INFO"}
    assert isinstance(result["findings"], list)
    assert isinstance(result["import_errors"], list)
    assert result["metadata"]["v3"] is True
    # markdown_report 不随 voucher.check.combined 返回，前端通过 voucher.report.markdown 单独获取


def test_rule_list_and_reload() -> None:
    response = handle_request({"jsonrpc": "2.0", "id": "1", "method": "rule.list"})
    assert response is not None
    result = response["result"]
    assert "rules" in result
    assert "version" in result
    assert isinstance(result["rules"], list)
    assert len(result["rules"]) > 0

    reload_resp = handle_request({
        "jsonrpc": "2.0",
        "id": "2",
        "method": "rule.reload",
        "params": {"operator": "tester", "reason": "unit test"},
    })
    assert reload_resp is not None
    assert "version" in reload_resp["result"]


def test_exemption_add_list_revoke() -> None:
    add_resp = handle_request({
        "jsonrpc": "2.0",
        "id": "1",
        "method": "exemption.add",
        "params": {
            "ruleId": "L1-001",
            "level": "rule",
            "reason": "单元测试创建的豁免",
            "operator": "tester",
            "status": "trial",
            "scope": {"industry": "manufacturing"},
        },
    })
    assert add_resp is not None
    ex_id = add_resp["result"]["id"]
    assert ex_id > 0

    list_resp = handle_request({"jsonrpc": "2.0", "id": "2", "method": "exemption.list", "params": {}})
    assert list_resp is not None
    assert any(r["id"] == ex_id for r in list_resp["result"]["records"])

    revoke_resp = handle_request({
        "jsonrpc": "2.0",
        "id": "3",
        "method": "exemption.revoke",
        "params": {"id": ex_id},
    })
    assert revoke_resp is not None
    assert revoke_resp["result"]["revoked"] is True
