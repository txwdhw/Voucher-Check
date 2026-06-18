"""实账测试 —— 用 sample 数据跑完整检查链路，输出可读报告。

用法：python tests/test_real_data.py
"""

import json
import sys
from pathlib import Path

# 确保可以 import voucher_checker
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from voucher_checker.checker import run_combined_checks
from voucher_checker.importer import import_voucher_file, import_balance_file


def find_sample_files() -> list[dict]:
    """扫描 sample 目录，找到所有可用的凭证/余额表配对"""
    engine_dir = Path(__file__).resolve().parent.parent
    sample_dir = engine_dir.parent / "sample" / "real"
    if not sample_dir.exists():
        # 回退到 engine/sample
        sample_dir = engine_dir / "sample" / "real"

    if not sample_dir.exists():
        print(f"未找到 sample 目录：{sample_dir}")
        return []

    pairs = []
    for month_dir in sorted(sample_dir.iterdir()):
        if not month_dir.is_dir():
            continue
        voucher_files = list(month_dir.glob("*凭证*")) + list(month_dir.glob("*voucher*"))
        balance_files = list(month_dir.glob("*余额*")) + list(month_dir.glob("*balance*"))

        if voucher_files:
            pair = {
                "period": month_dir.name,
                "voucher": str(voucher_files[0]),
                "balance": str(balance_files[0]) if balance_files else None,
            }
            pairs.append(pair)
    return pairs


def run_test(industry: str, taxpayer_type: str, voucher_path: str, balance_path: str | None):
    """对一组参数执行完整检查"""
    print(f"\n{'='*60}")
    print(f"  行业={industry}  纳税人={taxpayer_type}")
    print(f"  凭证={Path(voucher_path).name}")
    if balance_path:
        print(f"  余额={Path(balance_path).name}")
    print(f"{'='*60}")

    try:
        voucher_result = import_voucher_file(voucher_path)
        print(f"  凭证行数: {len(voucher_result.lines)}")
        if voucher_result.import_errors:
            for e in voucher_result.import_errors[:3]:
                print(f"  ⚠ 导入错误: {e.get('message', '')}")

        if not voucher_result.lines:
            print("  ❌ 没有可检查的凭证行，跳过")
            return None

        balance_accounts = None
        if balance_path:
            try:
                balance_result = import_balance_file(balance_path)
                balance_accounts = balance_result.accounts
                print(f"  余额科目数: {len(balance_accounts)}")
                if balance_result.import_errors:
                    for e in balance_result.import_errors[:3]:
                        print(f"  ⚠ 余额表错误: {e.get('message', '')}")
            except Exception as exc:
                print(f"  ⚠ 余额表读取失败: {exc}")

        result = run_combined_checks(
            lines=voucher_result.lines,
            industry=industry,
            taxpayer_type=taxpayer_type,
            accounting_standard="enterprise_standard",
            entity_type="corporate",
            balance_accounts=balance_accounts,
            enabled_layers=["L1", "L2", "L3"],
        )

        report = result.report.to_dict()
        score = report.get("score", {})
        findings = report.get("findings", [])
        score_total = score.get("total", 0) if isinstance(score, dict) else score

        by_severity = {"HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0}
        by_layer = {"L1": 0, "L2": 0, "L3": 0}
        for f in findings:
            sev = f.get("severity", "INFO")
            if sev in by_severity:
                by_severity[sev] += 1
            layer = f.get("layer", "L1")
            if layer in by_layer:
                by_layer[layer] += 1

        print(f"  评分: {score_total}/100")
        print(f"  发现问题: {len(findings)} 条 ({', '.join(f'{k}={v}' for k, v in by_severity.items() if v)})")
        print(f"  按层级: {', '.join(f'{k}={v}' for k, v in by_layer.items() if v)}")
        print(f"  规则覆盖: {len(result.enabled_rule_ids)} 条启用")

        return {
            "industry": industry,
            "taxpayer_type": taxpayer_type,
            "score": score_total,
            "findings_count": len(findings),
            "by_severity": by_severity,
            "by_layer": by_layer,
            "enabled_rules": len(result.enabled_rule_ids),
        }
    except Exception as exc:
        print(f"  ❌ 检查失败: {exc}")
        import traceback
        traceback.print_exc()
        return None


def main():
    print("=" * 60)
    print("  凭证检查引擎 · 实账测试")
    print("=" * 60)

    pairs = find_sample_files()
    if not pairs:
        print("\n未找到 sample 数据文件。请确保 sample/real/ 目录下有凭证 Excel 文件。")
        print("当前工作目录:", Path.cwd())
        return

    print(f"\n找到 {len(pairs)} 组测试数据\n")

    test_configs = [
        ("manufacturing", "general_vat"),
        ("service", "small_scale_vat"),
    ]

    results = []
    for pair in pairs:
        for industry, taxpayer_type in test_configs:
            r = run_test(
                industry=industry,
                taxpayer_type=taxpayer_type,
                voucher_path=pair["voucher"],
                balance_path=pair["balance"],
            )
            if r:
                r["period"] = pair["period"]
                results.append(r)

    # 汇总
    print(f"\n{'='*60}")
    print("  测试汇总")
    print(f"{'='*60}")
    print(f"  总测试数: {len(results)}")
    if results:
        avg_score = sum(r["score"] for r in results) / len(results)
        total_findings = sum(r["findings_count"] for r in results)
        print(f"  平均评分: {avg_score:.1f}/100")
        print(f"  总发现问题: {total_findings} 条")
        print(f"  结果:")
        for r in results:
            print(f"    [{r['period']}] {r['industry']}/{r['taxpayer_type']}: {r['score']}分, {r['findings_count']}条")


if __name__ == "__main__":
    main()
