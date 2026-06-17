from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pandas as pd


@dataclass
class VoucherLine:
    row_no: int
    voucher_no: str
    voucher_date: str
    summary: str
    account_code: str
    account_name: str
    debit_amount: float
    credit_amount: float
    auxiliary: str
    preparer: str
    source_file: str = ""


@dataclass
class ImportResult:
    lines: list[VoucherLine]
    import_errors: list[dict[str, Any]]
    mapped_columns: dict[str, str]
    source_files: list[str] = field(default_factory=list)


@dataclass
class BalanceAccount:
    row_no: int
    account_code: str
    account_name: str
    opening_debit: float
    opening_credit: float
    period_debit: float
    period_credit: float
    ending_debit: float
    ending_credit: float


@dataclass
class BalanceImportResult:
    accounts: list[BalanceAccount]
    import_errors: list[dict[str, Any]]


FIELD_ALIASES: dict[str, list[str]] = {
    "voucher_no": ["凭证号", "凭证编号", "记账凭证号", "凭证字号", "voucher_no", "voucher number"],
    "voucher_date": ["日期", "凭证日期", "记账日期", "业务日期", "date", "voucher_date"],
    "summary": ["摘要", "分录摘要", "说明", "summary", "description"],
    "account_code": ["科目编码", "会计科目编码", "科目代码", "account_code"],
    "account_name": ["科目名称", "会计科目", "科目", "account_name", "account"],
    "debit_amount": ["借方金额", "借方", "借方发生额", "debit", "debit_amount"],
    "credit_amount": ["贷方金额", "贷方", "贷方发生额", "credit", "credit_amount"],
    "auxiliary": ["辅助核算", "客户", "供应商", "部门", "auxiliary"],
    "preparer": ["制单人", "录入人", "preparer"],
}

# 标准字段的中文标签，供前端展示
FIELD_LABELS: dict[str, str] = {
    "voucher_no": "凭证号",
    "voucher_date": "凭证日期",
    "summary": "摘要",
    "account_code": "科目编码",
    "account_name": "科目名称",
    "debit_amount": "借方金额",
    "credit_amount": "贷方金额",
    "auxiliary": "辅助核算",
    "preparer": "制单人",
}

REQUIRED_FIELDS = ["voucher_no", "voucher_date", "account_name", "debit_amount", "credit_amount"]


def import_voucher_file(file_path: str) -> ImportResult:
    path = Path(file_path)
    if not path.exists():
        return ImportResult(
            lines=[],
            import_errors=[{"message": f"文件不存在：{file_path}"}],
            mapped_columns={},
            source_files=[str(path)],
        )

    frame = read_table(path)
    frame = frame.dropna(how="all")
    mapped_columns = map_columns(list(frame.columns))

    missing = [field for field in REQUIRED_FIELDS if field not in mapped_columns]
    if missing:
        return ImportResult(
            lines=[],
            import_errors=[
                {
                    "field": field,
                    "message": f"缺少必填字段：{field}。请检查 Excel 表头或使用标准模板。",
                }
                for field in missing
            ],
            mapped_columns=mapped_columns,
            source_files=[str(path)],
        )

    lines: list[VoucherLine] = []
    import_errors: list[dict[str, Any]] = []

    for index, row in frame.iterrows():
        row_no = int(index) + 2
        try:
            voucher_no = clean_text(row[mapped_columns["voucher_no"]])
            voucher_date = clean_date(row[mapped_columns["voucher_date"]])
            account_name = clean_text(row[mapped_columns["account_name"]])
            debit_amount = clean_amount(row[mapped_columns["debit_amount"]])
            credit_amount = clean_amount(row[mapped_columns["credit_amount"]])

            if not voucher_no:
                raise ValueError("凭证号为空")
            if not voucher_date:
                raise ValueError("凭证日期为空或无法解析")
            if not account_name:
                raise ValueError("科目名称为空")

            lines.append(
                VoucherLine(
                    row_no=row_no,
                    voucher_no=voucher_no,
                    voucher_date=voucher_date,
                    summary=clean_text(row[mapped_columns["summary"]])
                    if "summary" in mapped_columns
                    else "",
                    account_code=clean_text(row[mapped_columns["account_code"]])
                    if "account_code" in mapped_columns
                    else "",
                    account_name=account_name,
                    debit_amount=debit_amount,
                    credit_amount=credit_amount,
                    auxiliary=clean_text(row[mapped_columns["auxiliary"]])
                    if "auxiliary" in mapped_columns
                    else "",
                    preparer=clean_text(row[mapped_columns["preparer"]])
                    if "preparer" in mapped_columns
                    else "",
                    source_file=str(path),
                )
            )
        except Exception as exc:  # noqa: BLE001 - imported rows should report and continue
            import_errors.append({"row": row_no, "message": str(exc)})

    return ImportResult(
        lines=lines,
        import_errors=import_errors,
        mapped_columns=mapped_columns,
        source_files=[str(path)],
    )


def import_balance_file(file_path: str) -> BalanceImportResult:
    path = Path(file_path)
    if not path.exists():
        return BalanceImportResult(
            accounts=[],
            import_errors=[{"message": f"文件不存在：{file_path}"}],
        )

    raw = _read_excel_with_engine_fallback(path)
    header_index = find_balance_header_row(raw)
    if header_index is None:
        return BalanceImportResult(
            accounts=[],
            import_errors=[{"message": "余额表未找到包含“科目编码/科目名称”的表头行。"}],
        )

    column_map = build_balance_column_map(raw, header_index)
    required = ["account_code", "account_name"]
    missing = [field for field in required if field not in column_map]
    if missing:
        return BalanceImportResult(
            accounts=[],
            import_errors=[{"field": field, "message": f"余额表缺少必填字段：{field}。"} for field in missing],
        )

    accounts: list[BalanceAccount] = []
    import_errors: list[dict[str, Any]] = []
    data = raw.iloc[header_index + 2 :].reset_index(drop=True)

    for index, row in data.iterrows():
        row_no = header_index + index + 3
        account_code = clean_text(row.iloc[column_map["account_code"]])
        account_name = clean_text(row.iloc[column_map["account_name"]])
        if not account_code and not account_name:
            continue
        if should_skip_balance_row(account_code, account_name):
            continue

        try:
            accounts.append(
                BalanceAccount(
                    row_no=row_no,
                    account_code=account_code,
                    account_name=account_name,
                    opening_debit=amount_at(row, column_map, "opening_debit"),
                    opening_credit=amount_at(row, column_map, "opening_credit"),
                    period_debit=amount_at(row, column_map, "period_debit"),
                    period_credit=amount_at(row, column_map, "period_credit"),
                    ending_debit=amount_at(row, column_map, "ending_debit"),
                    ending_credit=amount_at(row, column_map, "ending_credit"),
                )
            )
        except Exception as exc:  # noqa: BLE001
            import_errors.append({"row": row_no, "message": str(exc)})

    return BalanceImportResult(accounts=accounts, import_errors=import_errors)


def read_table(path: Path) -> pd.DataFrame:
    """读取表格文件，强制 UTF-8 编码与现代 Excel 引擎，避免跨平台编码乱码。

    - .xlsx / .xlsm：使用 openpyxl（已锁定版本 >= 3.1.0）
    - .xls：依赖可选的 xlrd 1.2.0 旧版；未安装时给出明确报错
    - .csv：按 utf-8-sig → gbk → gb18030 顺序尝试
    """
    suffix = path.suffix.lower()
    if suffix in {".xlsx", ".xlsm"}:
        return pd.read_excel(path, engine="openpyxl")
    if suffix == ".xls":
        try:
            import xlrd  # type: ignore[import-not-found]
        except ImportError as exc:
            raise ValueError(
                "读取 .xls 文件需要 xlrd==1.2.0，请在 requirements.txt 锁定版本；"
                "推荐先用 Excel/WPS 把 .xls 转成 .xlsx 再上传。"
            ) from exc
        return pd.read_excel(path, engine="xlrd")
    if suffix == ".csv":
        return _read_csv_with_encoding_fallback(path)
    raise ValueError(f"不支持的文件类型：{suffix}")


# 常见中文财务软件导出编码：GBK / GB18030 覆盖了 GBK
_CSV_ENCODING_FALLBACKS = ("utf-8-sig", "utf-8", "gb18030", "gbk")


def _read_csv_with_encoding_fallback(path: Path) -> pd.DataFrame:
    """按编码回退链尝试读取 CSV，避免 Windows GBK 导出乱码。"""
    last_error: Exception | None = None
    for encoding in _CSV_ENCODING_FALLBACKS:
        try:
            return pd.read_csv(path, encoding=encoding)
        except (UnicodeDecodeError, UnicodeError) as exc:
            last_error = exc
    raise ValueError(
        f"无法识别 CSV 编码（已尝试 {'/'.join(_CSV_ENCODING_FALLBACKS)}）：{path}"
    ) from last_error


def _read_excel_with_engine_fallback(path: Path) -> pd.DataFrame:
    """按文件后缀选择 Excel 引擎，与 read_table() 保持一致。

    - .xlsx / .xlsm → openpyxl
    - .xls → xlrd
    - 其他后缀尝试 openpyxl（让 pandas 报明确的错误）
    """
    suffix = path.suffix.lower()
    if suffix in {".xlsx", ".xlsm"}:
        return pd.read_excel(path, header=None, engine="openpyxl")
    if suffix == ".xls":
        return pd.read_excel(path, header=None, engine="xlrd")
    # 兜底：尝试 openpyxl，失败则给出明确报错
    try:
        return pd.read_excel(path, header=None, engine="openpyxl")
    except Exception:
        raise ValueError(f"不支持的文件类型：{suffix}，请使用 .xlsx / .xlsm / .xls 格式。") from None


def find_balance_header_row(frame: pd.DataFrame) -> int | None:
    for index, row in frame.iterrows():
        values = {clean_text(value) for value in row.tolist()}
        if "科目编码" in values and "科目名称" in values:
            return int(index)
    return None


def build_balance_column_map(frame: pd.DataFrame, header_index: int) -> dict[str, int]:
    header = [clean_text(value) for value in frame.iloc[header_index].tolist()]
    subheader = [clean_text(value) for value in frame.iloc[header_index + 1].tolist()]
    column_map: dict[str, int] = {}
    current_group = ""

    for column_index, header_value in enumerate(header):
        if header_value:
            current_group = header_value

        if header_value == "科目编码":
            column_map["account_code"] = column_index
            continue
        if header_value == "科目名称":
            column_map["account_name"] = column_index
            continue

        direction = subheader[column_index] if column_index < len(subheader) else ""
        if current_group == "期初余额" and direction == "借方":
            column_map["opening_debit"] = column_index
        elif current_group == "期初余额" and direction == "贷方":
            column_map["opening_credit"] = column_index
        elif current_group == "本期发生额" and direction == "借方":
            column_map["period_debit"] = column_index
        elif current_group == "本期发生额" and direction == "贷方":
            column_map["period_credit"] = column_index
        elif current_group == "期末余额" and direction == "借方":
            column_map["ending_debit"] = column_index
        elif current_group == "期末余额" and direction == "贷方":
            column_map["ending_credit"] = column_index

    return column_map


def amount_at(row: pd.Series, column_map: dict[str, int], field: str) -> float:
    column_index = column_map.get(field)
    if column_index is None:
        return 0.0
    return clean_amount(row.iloc[column_index])


def should_skip_balance_row(account_code: str, account_name: str) -> bool:
    if account_name in {"合计", "总计", "小计"}:
        return True
    if account_code.startswith("[") and account_code.endswith("]"):
        return True
    if account_name.startswith("["):
        return True
    return False


def build_field_mapping_result(columns: list[Any]) -> dict[str, Any]:
    """构建前端字段映射界面所需的完整信息。

    返回：
        recognized_columns: Excel 中识别到的所有列名
        mapped_columns: 标准字段 → 实际列名的映射
        unmapped_columns: 未匹配到任何标准字段的 Excel 列名
        missing_required: 缺失的必填标准字段
        available_standard_fields: 所有标准字段及其别名（供下拉选择）
    """
    recognized = [str(col) for col in columns]
    mapped = map_columns(columns)

    # 已匹配的列值集合
    matched_values = set(mapped.values())
    unmapped = [col for col in recognized if col not in matched_values]

    missing_required = [field for field in REQUIRED_FIELDS if field not in mapped]

    available = {}
    for field, aliases in FIELD_ALIASES.items():
        available[field] = {
            "label": FIELD_LABELS.get(field, field),
            "aliases": aliases,
            "required": field in REQUIRED_FIELDS,
            "matched": field in mapped,
            "matched_column": mapped.get(field),
        }

    return {
        "recognized_columns": recognized,
        "mapped_columns": {k: v for k, v in mapped.items()},
        "unmapped_columns": unmapped,
        "missing_required": missing_required,
        "available_standard_fields": available,
    }


def map_columns(columns: list[Any]) -> dict[str, str]:
    normalized_to_original = {normalize_header(column): str(column) for column in columns}
    mapped: dict[str, str] = {}

    for field, aliases in FIELD_ALIASES.items():
        for alias in aliases:
            normalized_alias = normalize_header(alias)
            if normalized_alias in normalized_to_original:
                mapped[field] = normalized_to_original[normalized_alias]
                break

    return mapped


def normalize_header(value: Any) -> str:
    return str(value).strip().lower().replace(" ", "").replace("_", "")


def clean_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and math.isnan(value):
        return ""
    return str(value).strip()


def clean_date(value: Any) -> str:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return ""
    parsed = pd.to_datetime(value, errors="coerce")
    if pd.isna(parsed):
        return ""
    return parsed.strftime("%Y-%m-%d")


def clean_amount(value: Any) -> float:
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return 0.0
    if isinstance(value, str):
        value = value.replace(",", "").replace("￥", "").replace("¥", "").strip()
        if not value:
            return 0.0
    return round(float(value), 2)
