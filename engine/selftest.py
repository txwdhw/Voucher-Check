from __future__ import annotations

import tempfile
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import pandas as pd

from server import handle_request
from voucher_checker.json_utils import safe_dumps, to_jsonable
from voucher_checker.rules_l1 import debit_credit_difference, is_unbalanced


def assert_true(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    ping = handle_request({"jsonrpc": "2.0", "id": "1", "method": "engine.ping"})
    assert_true(ping is not None, "ping response is missing")
    assert_true(ping["result"]["pong"] is True, "ping did not return pong")

    assert_true(debit_credit_difference(100.006, 80.0) == 20.01, "cent rounding failed")
    assert_true(is_unbalanced(100.02, 100.0), "unbalanced voucher was not detected")
    assert_true(not is_unbalanced(100.004, 100.0), "tolerance check failed")

    with tempfile.TemporaryDirectory() as temp_dir:
        voucher_path = Path(temp_dir) / "voucher.xlsx"
        balance_path = Path(temp_dir) / "balance.xlsx"
        pd.DataFrame(
            [
                {
                    "凭证号": "记-001",
                    "日期": "2026-06-01",
                    "摘要": "收到销售款",
                    "科目名称": "银行存款",
                    "借方金额": 1000,
                    "贷方金额": 0,
                },
                {
                    "凭证号": "记-001",
                    "日期": "2026-06-01",
                    "摘要": "确认收入",
                    "科目名称": "主营业务收入",
                    "借方金额": 0,
                    "贷方金额": 900,
                },
                {
                    "凭证号": "记-002",
                    "日期": "2026-06-02",
                    "摘要": "",
                    "科目名称": "管理费用",
                    "借方金额": 100,
                    "贷方金额": 0,
                },
                {
                    "凭证号": "记-002",
                    "日期": "2026-06-02",
                    "摘要": "",
                    "科目名称": "银行存款",
                    "借方金额": 0,
                    "贷方金额": 100,
                },
            ]
        ).to_excel(voucher_path, index=False)
        pd.DataFrame(
            [
                ["科目余额表（本币金额式）", None, None, None, None, None, None, None, None],
                [None, None, None, None, None, "期间：2026年01月-2026年01月", None, None, None],
                ["核算单位：测试公司", None, None, None, None, None, None, None, "单位：元"],
                ["科目编码", "科目名称", "存货规格型号", "期初余额", None, "本期发生额", None, "期末余额", None],
                [None, None, None, "借方", "贷方", "借方", "贷方", "借方", "贷方"],
                ["1002", "银行存款", None, 1000, None, 1000, 100, 1900, None],
            ]
        ).to_excel(balance_path, index=False, header=False)

        report_response = handle_request(
            {
                "jsonrpc": "2.0",
                "id": "2",
                "method": "voucher.check",
                "params": {
                    "taskId": "selftest",
                    "industry": "manufacturing",
                    "files": [
                        {
                            "path": str(voucher_path),
                            "name": "voucher.xlsx",
                            "size": voucher_path.stat().st_size,
                            "extension": ".xlsx",
                            "type": "voucher",
                        },
                        {
                            "path": str(balance_path),
                            "name": "balance.xlsx",
                            "size": balance_path.stat().st_size,
                            "extension": ".xlsx",
                            "type": "balance",
                        }
                    ],
                    "options": {"layers": ["L1"], "enableLlmSummary": False},
                },
            }
        )
        assert_true(report_response is not None, "report response is missing")
        report = report_response["result"]
        rule_ids = {finding["rule_id"] for finding in report["findings"]}
        assert_true("L1-003" in rule_ids, "unbalanced finding missing")
        assert_true("L1-005" in rule_ids, "summary finding missing")
        assert_true("L2-004" in rule_ids, "manufacturing cost chain finding missing")
        assert_true(report["issues_by_severity"]["HIGH"] >= 1, "high severity finding missing")
        assert_true(report["issues_by_severity"]["MEDIUM"] >= 2, "medium severity findings missing")

    # ===== 跨平台兼容项自检 =====
    # 1. 路径处理：Windows 风格路径应当能被 Path 正确处理
    mixed_path_str = "C:/Users/张三/凭证/2026-01.xlsx".replace("/", "\\")
    p = Path(mixed_path_str)
    assert_true(p.name == "2026-01.xlsx", f"Windows 路径解析失败：{p}")

    # 2. JSON 序列化：datetime / date / Decimal / Path / set 都应当可序列化
    sample = {
        "now": datetime(2026, 6, 15, 10, 30, 0),
        "today": date(2026, 6, 15),
        "amount": Decimal("123.45"),
        "path": Path("D:/data/voucher.xlsx"),
        "tags": {"urgent", "tax"},
        "ratio": float("nan"),
        "inf": float("inf"),
    }
    encoded = safe_dumps(sample)
    assert_true("2026-06-15" in encoded, f"日期未序列化为 ISO：{encoded}")
    assert_true("123.45" in encoded, f"Decimal 序列化失败：{encoded}")
    # Windows 上 Path 会被规范化为反斜杠，macOS/Linux 保持正斜杠；
    # json.dumps 会对反斜杠做转义，故统一只看 data/voucher 是否出现
    assert_true("voucher.xlsx" in encoded, f"Path 序列化失败：{encoded}")
    assert_true("\"nan\":null" in encoded or "null" in encoded, f"NaN 应当被转为 null：{encoded}")

    # to_jsonable 对 NaN/Infinity 的处理
    jsonable = to_jsonable(float("nan"))
    assert_true(jsonable is None, "NaN to_jsonable 应返回 None")
    jsonable = to_jsonable(float("inf"))
    assert_true(jsonable is None, "Infinity to_jsonable 应返回 None")
    jsonable = to_jsonable({"a": Decimal("1.5")})
    assert_true(jsonable == {"a": 1.5}, "Decimal 应当被转 float")

    # 3. CSV 编码回退链：写入 GBK 编码的 CSV，应当被正确读出
    with tempfile.TemporaryDirectory() as temp_dir:
        csv_gbk = Path(temp_dir) / "中文凭证.csv"
        csv_gbk.write_bytes("凭证号,摘要,金额\n记-001,测试,100.00\n".encode("gbk"))
        from voucher_checker.importer import read_table
        df = read_table(csv_gbk)
        assert_true(len(df) == 1, f"GBK CSV 应读出 1 行，实测 {len(df)}")
        assert_true("记-001" in str(df.iloc[0, 0]), f"GBK 解码失败：{df.iloc[0, 0]}")
        assert_true("测试" in str(df.iloc[0, 1]), f"GBK 中文摘要解码失败：{df.iloc[0, 1]}")

        # 同时验证 utf-8-sig（BOM）的 CSV
        csv_utf8 = Path(temp_dir) / "u.csv"
        csv_utf8.write_bytes("\ufeff凭证号,摘要\n记-002,BOM测试\n".encode("utf-8"))
        df2 = read_table(csv_utf8)
        assert_true(len(df2) == 1, f"UTF-8 BOM CSV 读出行数错误：{len(df2)}")

    print("engine selftest passed")


if __name__ == "__main__":
    main()
