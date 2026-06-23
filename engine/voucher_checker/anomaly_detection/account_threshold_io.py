"""科目阈值矩阵 — Excel 模板导入导出

支持用户按客户导出/导入科目级阈值覆盖。
导出模板预填行业默认值，用户只需修改需覆盖的单元格。
导入时自动校验，仅保存与行业默认有差异的覆盖项。
"""

from __future__ import annotations

import json
from copy import deepcopy
from functools import lru_cache
from pathlib import Path
from typing import Any

import openpyxl
import yaml
from openpyxl.styles import Alignment, Font, PatternFill, Border, Side, numbers
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet


_CONFIG_DIR = Path(__file__).parent.parent / "config" / "anomaly_detection"

# ── Excel 模板列定义 ──
_COLUMNS: list[dict[str, Any]] = [
    {"key": "code", "label": "科目编码", "width": 10, "editable": False},
    {"key": "name", "label": "科目名称", "width": 18, "editable": False},
    {"key": "category", "label": "类别", "width": 10, "editable": False},
    {"key": "volatility", "label": "波动性", "width": 10, "editable": False},
    {"key": "seasonality", "label": "季节性", "width": 10, "editable": False},
    {"key": "huanbi_threshold", "label": "环比阈值%", "width": 12, "editable": True},
    {"key": "tongbi_threshold", "label": "同比阈值%", "width": 12, "editable": True},
    {"key": "absolute_threshold", "label": "绝对额阈值(元)", "width": 16, "editable": True},
    {"key": "z_warning", "label": "z_提示线", "width": 10, "editable": True},
    {"key": "z_alert", "label": "z_预警线", "width": 10, "editable": True},
    {"key": "z_critical", "label": "z_告警线", "width": 10, "editable": True},
]

# 可编辑的数值列 key 集合
_EDITABLE_KEYS = {c["key"] for c in _COLUMNS if c["editable"]}

# 分类字段 key（不可编辑）
_CLASSIFICATION_KEYS = {c["key"] for c in _COLUMNS if not c["editable"]}

# 类别中文映射
_CATEGORY_LABELS: dict[str, str] = {
    "asset": "资产",
    "liability": "负债",
    "equity": "权益",
    "revenue": "收入",
    "cost": "成本",
    "expense": "费用",
    "other": "其他",
}

# 波动性中文映射
_VOLATILITY_LABELS: dict[str, str] = {
    "stable": "稳定型",
    "medium": "一般波动型",
    "high": "高波动型",
    "skip": "跳过",
}

# 季节性中文映射
_SEASONALITY_LABELS: dict[str, str] = {
    "none": "无季节",
    "weak": "弱季节",
    "strong": "强季节",
}

# 样式常量
_HEADER_FILL = PatternFill("solid", fgColor="2F5496")
_HEADER_FONT = Font(name="微软雅黑", size=10, bold=True, color="FFFFFF")
_READONLY_FILL = PatternFill("solid", fgColor="D9E2F3")
_EDITABLE_FILL = PatternFill("solid", fgColor="FFFFFF")
_DATA_FONT = Font(name="微软雅黑", size=10)
_HEADER_ALIGNMENT = Alignment(horizontal="center", vertical="center", wrap_text=True)
_THIN_BORDER = Border(
    left=Side(style="thin", color="B4C6E7"),
    right=Side(style="thin", color="B4C6E7"),
    top=Side(style="thin", color="B4C6E7"),
    bottom=Side(style="thin", color="B4C6E7"),
)

# 校验规则
_VALID_VOLATILITY = {"stable", "medium", "high", "skip"}
_VALID_SEASONALITY = {"none", "weak", "strong"}


def _load_raw_thresholds() -> dict[str, Any]:
    """加载原始 account_thresholds.yaml"""
    path = _CONFIG_DIR / "account_thresholds.yaml"
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


@lru_cache(maxsize=1)
def _load_industry_overrides_raw() -> dict[str, Any]:
    """加载原始 industry_overrides.yaml"""
    path = _CONFIG_DIR / "industry_overrides.yaml"
    if not path.exists():
        return {}
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f) or {}


def _get_industry_defaults(industry: str) -> dict[str, dict[str, Any]]:
    """获取指定行业的完整合并后默认阈值（account_thresholds + industry_overrides）。

    Returns:
        dict[科目名称, 阈值字典] — 每个科目的完整 layer1 + layer2 配置
    """
    raw = _load_raw_thresholds()
    accounts = raw.get("accounts", {})
    defaults = raw.get("defaults", {})

    # 加载行业覆盖
    overrides_raw = _load_industry_overrides_raw()
    industry_config = overrides_raw.get(industry, {})
    account_overrides = industry_config.get("account_overrides", {})

    result: dict[str, dict[str, Any]] = {}
    for account_code, entry in accounts.items():
        if not isinstance(entry, dict):
            continue
        name = entry.get("name", "")
        if not name:
            continue

        # 构建基础配置
        base_layer1 = dict(entry.get("layer1", {}))
        base_layer2 = dict(entry.get("layer2", {}))

        # 合并行业覆盖
        override = account_overrides.get(name, {})
        if override:
            if "layer1" in override:
                base_layer1.update(override["layer1"])
            if "layer2" in override:
                base_layer2.update(override["layer2"])

        result[name] = {
            "code": account_code,
            "name": name,
            "category": entry.get("category", "other"),
            "volatility": entry.get("volatility", "medium"),
            "seasonality": entry.get("seasonality", "none"),
            "huanbi_threshold": base_layer1.get("huanbi_threshold"),
            "tongbi_threshold": base_layer1.get("tongbi_threshold"),
            "absolute_threshold": base_layer1.get("absolute_threshold"),
            "z_warning": base_layer2.get("z_warning", 1.5),
            "z_alert": base_layer2.get("z_alert", 2.0),
            "z_critical": base_layer2.get("z_critical", 2.5),
        }

    return result


def export_account_threshold_template(industry: str, output_path: str) -> str:
    """生成 Excel 阈值模板。

    Args:
        industry: 行业（用于预填差异化默认值）
        output_path: 输出 Excel 文件路径

    Returns:
        输出文件路径
    """
    accounts = _get_industry_defaults(industry)
    wb = openpyxl.Workbook()
    ws: Worksheet = wb.active
    ws.title = "科目阈值覆盖"

    # ── Sheet 1: 阈值模板 ──
    _write_template_sheet(ws, accounts, industry)

    # ── Sheet 2: 填写说明 ──
    ws2: Worksheet = wb.create_sheet("填写说明")
    _write_instruction_sheet(ws2)

    wb.save(output_path)
    return output_path


def _write_template_sheet(ws: Worksheet, accounts: dict[str, dict[str, Any]], industry: str) -> None:
    """写入模板数据表"""
    # 表头
    for col_idx, col_def in enumerate(_COLUMNS):
        cell = ws.cell(row=1, column=col_idx + 1, value=col_def["label"])
        cell.fill = _HEADER_FILL
        cell.font = _HEADER_FONT
        cell.alignment = _HEADER_ALIGNMENT
        cell.border = _THIN_BORDER

    ws.row_dimensions[1].height = 28

    # 数据行 — 按科目编码排序
    sorted_accounts = sorted(accounts.values(), key=lambda a: a["code"])
    for row_idx, account in enumerate(sorted_accounts):
        data_row = row_idx + 2
        for col_idx, col_def in enumerate(_COLUMNS):
            key = col_def["key"]
            raw_value = account.get(key, "")

            # 格式化显示值
            display_value = _format_cell_value(key, raw_value)
            cell = ws.cell(row=data_row, column=col_idx + 1, value=display_value)
            cell.font = _DATA_FONT
            cell.border = _THIN_BORDER
            cell.alignment = Alignment(horizontal="center" if key != "name" else "left", vertical="center")

            if col_def["editable"]:
                cell.fill = _EDITABLE_FILL
                # 数值列保护：留空或输入数值
            else:
                cell.fill = _READONLY_FILL

        # 行高
        ws.row_dimensions[data_row].height = 22

    # 列宽
    for col_idx, col_def in enumerate(_COLUMNS):
        ws.column_dimensions[get_column_letter(col_idx + 1)].width = col_def["width"]

    # 冻结首行
    ws.freeze_panes = "A2"

    # 添加工作表保护说明（不在 Excel 中强制保护，避免影响编辑）
    info_row = len(sorted_accounts) + 3
    ws.cell(row=info_row, column=1, value="说明：").font = Font(name="微软雅黑", size=10, bold=True)
    ws.cell(
        row=info_row + 1, column=1,
        value="• 灰色列（科目编码/名称/类别/波动性/季节性）为只读，修改无效"
    ).font = _DATA_FONT
    ws.cell(
        row=info_row + 2, column=1,
        value="• 白色列为可覆盖阈值，留空 = 使用行业默认值"
    ).font = _DATA_FONT
    ws.cell(
        row=info_row + 3, column=1,
        value=f"• 当前行业：{industry}，阈值已预填行业差异化默认值"
    ).font = _DATA_FONT
    ws.cell(
        row=info_row + 4, column=1,
        value="• z值不建议修改（修改会破坏统计意义的μ±zσ动态区间）"
    ).font = Font(name="微软雅黑", size=10, italic=True)


def _write_instruction_sheet(ws: Worksheet) -> None:
    """写入填写说明"""
    ws.column_dimensions["A"].width = 80
    instructions = [
        ("科目阈值覆盖模板 — 填写说明", True),
        ("", False),
        ("一、用途", True),
        ("本模板用于按客户自定义科目级异常检测阈值。填写后导入系统，客户检查时将使用自定义阈值取代行业默认值。", False),
        ("", False),
        ("二、填写规则", True),
        ("1. 只需修改需要覆盖的单元格，留空的单元格将自动使用行业默认值", False),
        ("2. 灰色列为识别信息（科目编码/名称/类别等），不可修改；如需调整分类请修改引擎 YAML 配置", False),
        ("3. 环比阈值：本月 vs 上月变动百分比上限，如 15 表示变动超过 ±15% 触发告警", False),
        ("4. 同比阈值：本月 vs 去年同月变动百分比上限，如 20 表示变动超过 ±20% 触发告警", False),
        ("5. 绝对额阈值：单月发生额超过此金额（元）触发辅助告警，如银行存款默认 500000（50万）", False),
        ("6. z值（提示线/预警线/告警线）：标准差的倍数，不建议客户级修改——修改会破坏统计意义", False),
        ("", False),
        ("三、阈值生效优先级（从高到低）", True),
        ("1. 客户覆盖（本模板导入的值）—— 最高优先级", False),
        ("2. 行业差异化默认值（industry_overrides.yaml）", False),
        ("3. 全局默认值（account_thresholds.yaml）", False),
        ("", False),
        ("四、典型场景", True),
        ("• 大客户：银行存款绝对额阈值从 50万 → 200万（大客户单月流水大）", False),
        ("• 小客户：银行存款绝对额阈值从 50万 → 5万（小客户流水小，50万阈值永远不触发）", False),
        ("• 季节性客户：环比阈值放宽，如零售业应收账款从 20% → 35%", False),
        ("• 初创企业：所有百分比阈值放宽（基数小，正常波动也可能 >100%）", False),
        ("", False),
        ("五、导入注意事项", True),
        ("• 导入时仅保存与行业默认值有差异的覆盖项，无差异的行自动忽略", False),
        ("• 覆盖文件保存在客户工作目录下（account_threshold_overrides.json），可手动编辑或团队共享", False),
        ("• 如需恢复默认，删除该文件或清空对应单元格后重新导入即可", False),
    ]
    for row_idx, (text, bold) in enumerate(instructions):
        cell = ws.cell(row=row_idx + 1, column=1, value=text)
        cell.font = Font(name="微软雅黑", size=11, bold=bold)


def _format_cell_value(key: str, value: Any) -> Any:
    """格式化单元格显示值"""
    if value is None:
        return ""  # 空值留空
    if key == "category":
        return _CATEGORY_LABELS.get(value, value)
    if key == "volatility":
        return _VOLATILITY_LABELS.get(value, value)
    if key == "seasonality":
        return _SEASONALITY_LABELS.get(value, value)
    return value


def _parse_cell_value(key: str, value: Any) -> Any:
    """解析单元格值（反向格式化）"""
    if value is None or value == "":
        return None
    if key == "category":
        # 反向映射中文→英文
        reverse = {v: k for k, v in _CATEGORY_LABELS.items()}
        return reverse.get(str(value), str(value))
    if key == "volatility":
        reverse = {v: k for k, v in _VOLATILITY_LABELS.items()}
        return reverse.get(str(value), str(value))
    if key == "seasonality":
        reverse = {v: k for k, v in _SEASONALITY_LABELS.items()}
        return reverse.get(str(value), str(value))
    # 数值列
    if key in _EDITABLE_KEYS:
        try:
            return float(value)
        except (ValueError, TypeError):
            return None
    return value


def import_account_threshold_overrides(
    file_path: str,
    industry: str,
    output_path: str,
) -> dict[str, Any]:
    """导入填好的 Excel 阈值覆盖表。

    Args:
        file_path: 用户填好的 Excel 路径
        industry: 所属行业（用于对比默认值、仅保留差异）
        output_path: 覆盖 JSON 输出路径

    Returns:
        {"ok": True, "count": N, "overrides": {...同格式覆盖字典...}, "errors": [...], "path": "..."}
    """
    errors: list[str] = []
    warnings: list[str] = []

    # 1. 读取 Excel
    try:
        wb = openpyxl.load_workbook(file_path, data_only=True)
    except Exception as exc:
        return {"ok": False, "count": 0, "overrides": {}, "errors": [f"无法读取 Excel 文件：{exc}"], "path": output_path}

    sheet_names = wb.sheetnames
    if "科目阈值覆盖" not in sheet_names:
        # 尝试第一个 sheet
        ws = wb[sheet_names[0]]
    else:
        ws = wb["科目阈值覆盖"]

    # 2. 解析表头
    header_row = 1
    headers: list[str] = []
    for col in range(1, len(_COLUMNS) + 1):
        headers.append(str(ws.cell(row=header_row, column=col).value or ""))

    # 校验表头
    expected_headers = [c["label"] for c in _COLUMNS]
    for i, (h, e) in enumerate(zip(headers, expected_headers)):
        if h != e:
            errors.append(f"列 {i + 1} 表头不匹配：期望「{e}」，实际「{h}」")
    if errors:
        return {"ok": False, "count": 0, "overrides": {}, "errors": errors, "path": output_path}

    # 3. 解析数据行
    industry_defaults = _get_industry_defaults(industry)
    raw_rows: list[dict[str, Any]] = []
    parsed_overrides: dict[str, dict[str, Any]] = {}

    for row in range(2, ws.max_row + 1):
        # 跳过空行和说明行
        first_cell = ws.cell(row=row, column=1).value
        if first_cell is None or str(first_cell).strip().startswith("说明") or str(first_cell).strip().startswith("•"):
            continue

        row_data: dict[str, Any] = {}
        for col_idx, col_def in enumerate(_COLUMNS):
            key = col_def["key"]
            raw_value = ws.cell(row=row, column=col_idx + 1).value
            row_data[key] = _parse_cell_value(key, raw_value)

        raw_rows.append(row_data)

        # 拿到科目名称
        account_name = str(row_data.get("name", "")).strip()
        if not account_name:
            continue

        # 查找行业默认值
        default = industry_defaults.get(account_name)
        if not default:
            warnings.append(f"科目「{account_name}」不在当前行业({industry})默认值中，跳过")
            continue

        # 只提取与行业默认值有差异的字段
        overrides_for_account: dict[str, Any] = {}
        for key in _EDITABLE_KEYS:
            user_val = row_data.get(key)
            default_val = default.get(key)

            # 两者都为 None/空 → 无差异
            if (user_val is None or user_val == "") and (default_val is None or default_val == ""):
                continue
            # 用户值为空，默认值有值 → 用户选择使用默认（不覆盖）
            if (user_val is None or user_val == "") and default_val is not None:
                continue
            # 值相同 → 无差异
            if user_val == default_val:
                continue

            # 有差异，记录
            overrides_for_account[key] = user_val

        if overrides_for_account:
            parsed_overrides[account_name] = overrides_for_account

    # 4. 输出
    output_data: dict[str, Any] = {
        "industry": industry,
        "imported_at": None,  # 由调用方填充
        "account_count": len(parsed_overrides),
        "overrides": parsed_overrides,
    }

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(output_data, f, ensure_ascii=False, indent=2)

    return {
        "ok": True,
        "count": len(parsed_overrides),
        "overrides": parsed_overrides,
        "warnings": warnings,
        "errors": [],
        "path": output_path,
    }


def load_client_overrides(json_path: str) -> dict[str, dict[str, Any]]:
    """加载客户阈值覆盖文件。

    Returns:
        dict[科目名称, 覆盖阈值字典]，文件不存在返回空字典
    """
    path = Path(json_path)
    if not path.exists():
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data.get("overrides", {})
    except Exception:
        return {}


def export_balance_breakdown(balance_file_path: str, industry: str, output_path: str) -> str:
    """导出会计恒等式科目明细 Excel。

    读取科目余额表，按 account_thresholds.yaml 分类每个科目，
    展示期末借方/贷方余额、方向感知净值、对恒等式的贡献，
    并按类别汇总到资产=负债+权益校验行。

    Args:
        balance_file_path: 科目余额表文件路径 (.xlsx/.xls/.csv)
        industry: 行业（用于科目分类匹配）
        output_path: 输出 Excel 路径

    Returns:
        输出文件路径
    """
    from pathlib import Path

    # 动态导入以避免循环依赖
    from ..importer import import_balance_file

    import_result = import_balance_file(balance_file_path)
    accounts = import_result.accounts
    from .account_classification import find_account_profile

    # 分类汇总
    rows: list[dict[str, Any]] = []
    totals: dict[str, dict[str, float]] = {
        "asset": {"借方": 0.0, "贷方": 0.0, "净值": 0.0},
        "liability": {"借方": 0.0, "贷方": 0.0, "净值": 0.0},
        "equity": {"借方": 0.0, "贷方": 0.0, "净值": 0.0},
        "revenue": {"借方": 0.0, "贷方": 0.0, "净值": 0.0},
        "cost": {"借方": 0.0, "贷方": 0.0, "净值": 0.0},
        "expense": {"借方": 0.0, "贷方": 0.0, "净值": 0.0},
        "other": {"借方": 0.0, "贷方": 0.0, "净值": 0.0},
    }
    cat_labels = {
        "asset": "资产", "liability": "负债", "equity": "权益",
        "revenue": "收入(损益)", "cost": "成本(损益)", "expense": "费用(损益)", "other": "未分类",
    }

    for acc in accounts:
        name = acc.account_name.strip() if acc.account_name else ""
        profile = find_account_profile(name, industry)
        cat = profile.category if profile.category else "other"
        ending_debit = acc.ending_debit
        ending_credit = acc.ending_credit

        # 方向感知净值（与 check_accounting_equation 一致）
        if cat == "asset":
            net = ending_debit - ending_credit
        elif cat in ("liability", "equity"):
            net = ending_credit - ending_debit
        else:
            net = 0.0  # 损益类不计入

        rows.append({
            "code": acc.account_code,
            "name": name,
            "category": cat,
            "category_label": cat_labels.get(cat, cat),
            "ending_debit": ending_debit,
            "ending_credit": ending_credit,
            "net": net,
            "participates": cat in ("asset", "liability", "equity"),
        })
        totals[cat]["借方"] += ending_debit
        totals[cat]["贷方"] += ending_credit
        totals[cat]["净值"] += net

    # 写入 Excel
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill, Border, Side
    from openpyxl.utils import get_column_letter

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "恒等式明细"

    # 样式
    hdr_fill = PatternFill("solid", fgColor="2F5496")
    hdr_font = Font(name="微软雅黑", size=10, bold=True, color="FFFFFF")
    asset_fill = PatternFill("solid", fgColor="E2EFDA")
    liab_fill = PatternFill("solid", fgColor="FCE4D6")
    equity_fill = PatternFill("solid", fgColor="D6E4F0")
    skip_fill = PatternFill("solid", fgColor="F2F2F2")
    sum_fill = PatternFill("solid", fgColor="FFF2CC")
    eq_fill = PatternFill("solid", fgColor="C6EFCE")
    thin_border = Border(
        left=Side(style="thin"), right=Side(style="thin"),
        top=Side(style="thin"), bottom=Side(style="thin"),
    )
    cat_fills = {
        "asset": asset_fill, "liability": liab_fill, "equity": equity_fill,
        "revenue": skip_fill, "cost": skip_fill, "expense": skip_fill, "other": skip_fill,
    }

    # 表头
    headers = ["科目编码", "科目名称", "类别", "期末借方余额", "期末贷方余额", "净值(=参与恒等式的值)", "是否参与恒等式"]
    for c, h in enumerate(headers):
        cell = ws.cell(row=1, column=c + 1, value=h)
        cell.fill = hdr_fill
        cell.font = hdr_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = thin_border

    ws.row_dimensions[1].height = 30

    # 数据行，按类别排序
    cat_order = ["asset", "liability", "equity", "revenue", "cost", "expense", "other"]
    sorted_rows = sorted(rows, key=lambda r: (cat_order.index(r["category"]) if r["category"] in cat_order else 99, r["code"]))

    row_idx = 2
    prev_cat = None
    for r in sorted_rows:
        cat = r["category"]
        fill = cat_fills.get(cat, skip_fill)
        participates = "是" if r["participates"] else "否（损益类/未分类，不计入）"

        vals = [r["code"], r["name"], r["category_label"], r["ending_debit"], r["ending_credit"], r["net"], participates]
        for c, v in enumerate(vals):
            cell = ws.cell(row=row_idx, column=c + 1, value=v)
            cell.fill = fill
            cell.border = thin_border
            cell.font = Font(name="微软雅黑", size=10)
            if c >= 3:
                cell.alignment = Alignment(horizontal="right")
                cell.number_format = '#,##0.00'
        row_idx += 1
        prev_cat = cat

    # 空行
    row_idx += 1

    # 分类汇总
    ws.cell(row=row_idx, column=1, value="分类汇总").font = Font(name="微软雅黑", size=11, bold=True)
    row_idx += 1
    sum_headers = ["类别", "", "科目数", "期末借方合计", "期末贷方合计", "净值合计", "参与恒等式"]
    for c, h in enumerate(sum_headers):
        cell = ws.cell(row=row_idx, column=c + 1, value=h)
        cell.fill = sum_fill
        cell.font = Font(name="微软雅黑", size=10, bold=True)
        cell.border = thin_border
    row_idx += 1

    asset_net = liability_net = equity_net = 0.0
    for cat_key in cat_order:
        t = totals[cat_key]
        count = sum(1 for r in rows if r["category"] == cat_key)
        fill = cat_fills.get(cat_key, skip_fill)
        participates_label = "是" if cat_key in ("asset", "liability", "equity") else "否"

        vals = [cat_labels[cat_key], "", count, t["借方"], t["贷方"], t["净值"], participates_label]
        for c, v in enumerate(vals):
            cell = ws.cell(row=row_idx, column=c + 1, value=v)
            cell.fill = fill
            cell.font = Font(name="微软雅黑", size=10)
            cell.border = thin_border
            if c >= 3:
                cell.alignment = Alignment(horizontal="right")
                cell.number_format = '#,##0.00'
        row_idx += 1

        if cat_key == "asset":
            asset_net = t["净值"]
        elif cat_key == "liability":
            liability_net = t["净值"]
        elif cat_key == "equity":
            equity_net = t["净值"]

    # 恒等式校验行
    row_idx += 1
    ws.cell(row=row_idx, column=1, value="恒等式校验").font = Font(name="微软雅黑", size=11, bold=True)
    row_idx += 1

    # 资产 = 负债 + 权益
    diff = asset_net - (liability_net + equity_net)
    eq_headers = ["项目", "", "", "金额", "", "", "公式"]
    for c, h in enumerate(eq_headers):
        cell = ws.cell(row=row_idx, column=c + 1, value=h)
        cell.fill = eq_fill
        cell.font = Font(name="微软雅黑", size=10, bold=True)
        cell.border = thin_border
    row_idx += 1

    eq_rows = [
        ("资产总计", asset_net, "A = SUM(资产类净值)"),
        ("负债合计", liability_net, "L = SUM(负债类净值)"),
        ("所有者权益合计", equity_net, "E = SUM(权益类净值)"),
        ("负债+权益", liability_net + equity_net, "L + E"),
        ("差额", diff, "A - (L + E)"),
        ("是否平衡", "平衡 ✓" if abs(diff) < 0.01 else f"不平衡 ✗ (差额 {diff:,.2f})", ""),
    ]
    for label, amount, formula in eq_rows:
        for c, v in enumerate([label, "", "", amount, "", "", formula]):
            cell = ws.cell(row=row_idx, column=c + 1, value=v)
            cell.fill = eq_fill if "平衡" in str(v) else (PatternFill("solid", fgColor="FFC7CE") if "不平衡" in str(v) else eq_fill)
            cell.font = Font(name="微软雅黑", size=10, bold=("总计" in str(label) or "差额" in str(label) or "平衡" in str(label)))
            cell.border = thin_border
            if c == 3:
                cell.alignment = Alignment(horizontal="right")
                cell.number_format = '#,##0.00'
        row_idx += 1

    # 列宽
    widths = [12, 22, 14, 16, 16, 22, 28]
    for i, w in enumerate(widths):
        ws.column_dimensions[get_column_letter(i + 1)].width = w

    ws.freeze_panes = "A2"

    Path(output_path).parent.mkdir(parents=True, exist_ok=True)
    wb.save(output_path)
    return output_path
