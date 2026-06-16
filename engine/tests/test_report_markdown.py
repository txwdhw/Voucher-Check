from voucher_checker.report import generate_markdown_report


def test_generate_markdown_report_renders_summary_and_findings() -> None:
    report = {
        "report_id": "R20260615120000",
        "created_at": "2026-06-15T12:00:00+00:00",
        "industry": "manufacturing",
        "taxpayer_type": "small_scale_vat",
        "accounting_standard": "small_business_standard",
        "score": 83,
        "issues_by_severity": {"HIGH": 1, "MEDIUM": 1, "LOW": 0, "INFO": 0},
        "input_files": [{"name": "voucher.xlsx", "path": "D:/data/voucher.xlsx", "type": "voucher"}],
        "import_errors": [],
        "findings": [
            {
                "finding_id": "F-L1-003-001",
                "rule_id": "L1-003",
                "rule_name": "借贷平衡检查",
                "layer": "L1",
                "title": "单张凭证借贷不平",
                "severity": "HIGH",
                "status": "open",
                "voucher_no": "记-001",
                "voucher_date": "2026-06-01",
                "account_name": "银行存款",
                "amount": 100.0,
                "evidence": ["凭证 记-001 借方合计 100.00，贷方合计 0.00。"],
                "calculation": "100.00 - 0.00 = 100.00。",
                "recommendation": "复核该凭证是否漏录分录。",
                "requires_human_review": True,
                "source_refs": [
                    {
                        "source_file": "D:/data/voucher.xlsx",
                        "row_no": 2,
                        "voucher_no": "记-001",
                        "account_name": "银行存款",
                    }
                ],
            }
        ],
    }

    markdown = generate_markdown_report(report)

    assert "# 凭证检查报告" in markdown
    assert "完整性评分：83/100" in markdown
    assert "纳税人类型：小规模纳税人" in markdown
    assert "会计准则/制度：小企业会计准则" in markdown
    assert "| 1 | L1 | HIGH | L1-003 | 单张凭证借贷不平 | 记-001 |" in markdown
    assert "文件 `D:/data/voucher.xlsx`，第 2 行，凭证 记-001，科目 银行存款" in markdown
    assert "复核该凭证是否漏录分录。" in markdown


def test_generate_markdown_report_handles_clean_report() -> None:
    markdown = generate_markdown_report(
        {
            "report_id": "R1",
            "created_at": "2026-06-15T12:00:00+00:00",
            "industry": "service",
            "score": 100,
            "issues_by_severity": {"HIGH": 0, "MEDIUM": 0, "LOW": 0, "INFO": 0},
            "input_files": [],
            "import_errors": [],
            "findings": [],
        }
    )

    assert "当前规则范围内未发现异常" in markdown
    assert "可结合业务背景继续执行 L2/L3 复核" in markdown
