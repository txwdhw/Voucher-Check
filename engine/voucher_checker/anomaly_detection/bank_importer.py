"""银行流水导入器

遵循 importer.py 的 VoucherLine/BalanceAccount 模式：
- 字段别名映射（BANK_FIELD_ALIASES）
- 必填字段校验
- Excel/CSV 读取 + 编码回退
- 与凭证/余额表统一的前端字段映射流程
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .models import BankStatementLine, BankStatementImportResult


# 银行流水字段别名（与 importer.py 的 FIELD_ALIASES 同模式）
BANK_FIELD_ALIASES: dict[str, list[str]] = {
    "bank_account_no": [
        "银行账号", "账号", "账户号码", "account_no", "account number",
        "银行卡号", "银行帐号",
    ],
    "bank_name": [
        "开户行", "银行名称", "开户行名称", "开户银行", "bank_name",
        "银行", "所属银行",
    ],
    "transaction_date": [
        "交易日期", "日期", "记账日期", "date", "transaction_date",
        "交易时间", "发生日期", "入账日期",
    ],
    "direction": [
        "借贷方向", "方向", "类型", "收付", "direction", "type",
        "借贷", "收支方向", "交易类型", "借方/贷方",
    ],
    "amount": [
        "交易金额", "金额", "发生额", "amount", "transaction_amount",
        "收入金额", "支出金额", "交易额",
    ],
    "balance": [
        "余额", "账户余额", "balance", "当前余额", "本次余额",
        "账面余额",
    ],
    "counterparty": [
        "对方户名", "对方名称", "交易对手", "counterparty",
        "对方单位", "收款人", "付款人", "对方", "交易对方",
    ],
    "counterparty_account": [
        "对方账号", "对方账户", "counterparty_account",
        "对方帐号", "对方银行账号",
    ],
    "summary": [
        "摘要", "用途", "备注", "summary", "remark",
        "交易摘要", "附言", "交易用途", "备注说明",
    ],
    "voucher_no": [
        "凭证号", "凭证编号", "voucher_no", "传票号",
        "记账凭证号",
    ],
}

REQUIRED_BANK_FIELDS = ["bank_account_no", "transaction_date", "amount", "balance"]


def import_bank_statement_file(file_path: str) -> BankStatementImportResult:
    """导入银行流水 Excel/CSV 文件，含字段映射。

    复用 importer.py 的 read_table() → map_columns() 模式。
    """
    from ..importer import read_table, map_columns, clean_text, clean_date, clean_amount

    path = Path(file_path)
    if not path.exists():
        return BankStatementImportResult(
            import_errors=[{"message": f"文件不存在：{file_path}"}],
        )

    # 1. 读取表格
    try:
        frame = read_table(file_path)
    except Exception as e:
        return BankStatementImportResult(
            import_errors=[{"message": f"文件读取失败：{str(e)}"}],
        )

    if frame.empty:
        return BankStatementImportResult(
            import_errors=[{"message": "文件为空或无有效数据行。"}],
        )

    # 2. 字段映射
    mapped = map_columns(frame.columns.tolist(), BANK_FIELD_ALIASES)
    if not mapped:
        return BankStatementImportResult(
            import_errors=[{"message": "无法识别任何列名，请检查字段映射。"}],
            mapped_columns=mapped,
        )

    frame = frame.rename(columns=mapped)

    # 3. 必填字段校验
    missing = [f for f in REQUIRED_BANK_FIELDS if f not in frame.columns]
    if missing:
        return BankStatementImportResult(
            import_errors=[{
                "message": f"缺少必填字段：{', '.join(missing)}。请进行字段映射。",
                "missing_fields": missing,
            }],
            mapped_columns=mapped,
        )

    # 4. 逐行解析
    statements: list[BankStatementLine] = []
    import_errors: list[dict[str, Any]] = []

    for idx, row in frame.iterrows():
        row_no = int(idx) + 2 if isinstance(idx, (int, float)) else 0
        row_errors: list[str] = []

        bank_account_no = clean_text(str(row.get("bank_account_no", "")))
        bank_name = clean_text(str(row.get("bank_name", "")))
        transaction_date = clean_date(str(row.get("transaction_date", "")))
        direction_raw = clean_text(str(row.get("direction", "")))
        amount = clean_amount(row.get("amount"))
        balance = clean_amount(row.get("balance", 0))
        counterparty = clean_text(str(row.get("counterparty", "")))
        counterparty_account = clean_text(str(row.get("counterparty_account", "")))
        summary = clean_text(str(row.get("summary", "")))
        voucher_no = clean_text(str(row.get("voucher_no", "")))

        # 方向标准化
        direction = _normalize_direction(direction_raw)

        # 金额校验
        if amount is None or amount == 0:
            row_errors.append("金额为空或为零")

        if not transaction_date:
            row_errors.append("日期无法解析")

        if row_errors:
            import_errors.append({
                "row": row_no,
                "message": "; ".join(row_errors),
            })
            continue

        statements.append(
            BankStatementLine(
                row_no=row_no,
                bank_account_no=bank_account_no,
                bank_name=bank_name,
                transaction_date=transaction_date,
                direction=direction,
                amount=amount or 0,
                balance=balance,
                counterparty=counterparty,
                counterparty_account=counterparty_account,
                summary=summary,
                voucher_no=voucher_no,
                source_file=str(path.name),
            )
        )

    return BankStatementImportResult(
        statements=statements,
        import_errors=import_errors,
        mapped_columns=mapped,
        source_files=[str(path.name)],
    )


def build_bank_field_mapping_result(columns: list[Any]) -> dict[str, Any]:
    """构建前端字段映射预览数据（与 importer.build_field_mapping_result 同模式）"""
    from ..importer import map_columns, normalize_header

    normalized_columns = [normalize_header(str(c)) for c in columns]
    recognized = []
    for col, norm in zip(columns, normalized_columns):
        for field, aliases in BANK_FIELD_ALIASES.items():
            if norm in [normalize_header(a) for a in aliases]:
                recognized.append({"column": str(col), "field": field})
                break

    mapped = {}
    for item in recognized:
        mapped[item["field"]] = item["column"]

    available = list(BANK_FIELD_ALIASES.keys())
    unmapped = [f for f in available if f not in mapped]
    missing_required = [f for f in REQUIRED_BANK_FIELDS if f not in mapped]

    return {
        "recognized": recognized,
        "mapped": mapped,
        "unmapped": unmapped,
        "missing_required": missing_required,
        "available_fields": available,
    }


def _normalize_direction(value: str) -> str:
    """标准化借贷方向"""
    if not value:
        return ""
    v = value.strip()
    if v in ("借", "借方", "debit", "收入", "进账", "存入", "转入"):
        return "借方"
    if v in ("贷", "贷方", "credit", "支出", "出账", "取出", "转出"):
        return "贷方"
    return v
