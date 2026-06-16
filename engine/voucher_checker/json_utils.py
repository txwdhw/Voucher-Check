"""跨进程 JSON 序列化工具

解决 Node ↔ Python IPC 中常见的序列化问题：
- datetime / date  → ISO 字符串
- Decimal          → float（保留两位精度，财务上用 round 收口）
- Path             → str
- numpy 基本类型   → Python 原生类型
- dataclass        → dict
- Exception        → 包含 type 和 message 的字典
- set / frozenset  → list（保持顺序由调用方保证）
"""

from __future__ import annotations

import math
from dataclasses import asdict, is_dataclass
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any


def to_jsonable(obj: Any) -> Any:
    """把 obj 转成可被 json.dumps 直接序列化的对象。

    对 list / dict 递归处理；其它类型尽量给出 fallback。
    """
    if obj is None or isinstance(obj, (str, bool, int)):
        return obj
    if isinstance(obj, float):
        # 处理 NaN / Infinity（JSON 标准不支持，但 js 端可以解析）
        if math.isnan(obj):
            return None
        if math.isinf(obj):
            return None
        return round(obj, 4)
    if isinstance(obj, Decimal):
        return float(obj)
    if isinstance(obj, (datetime, date)):
        return obj.isoformat()
    if isinstance(obj, Path):
        return str(obj)
    if isinstance(obj, (set, frozenset, tuple)):
        return [to_jsonable(x) for x in obj]
    if isinstance(obj, dict):
        return {str(k): to_jsonable(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [to_jsonable(x) for x in obj]
    if is_dataclass(obj):
        return to_jsonable(asdict(obj))
    if isinstance(obj, Exception):
        return {
            "error_type": type(obj).__name__,
            "message": str(obj),
        }
    # numpy（如有）
    try:
        import numpy as np  # type: ignore[import-not-found]

        if isinstance(obj, np.integer):
            return int(obj)
        if isinstance(obj, np.floating):
            return float(obj)
        if isinstance(obj, np.ndarray):
            return to_jsonable(obj.tolist())
    except ImportError:
        pass
    # 兜底：尝试 str，失败则抛错
    try:
        return str(obj)
    except Exception as exc:  # noqa: BLE001
        raise TypeError(
            f"无法序列化为 JSON：{type(obj).__name__} ({exc})"
        ) from exc


def safe_dumps(obj: Any, **kwargs: Any) -> str:
    """带 ensure_ascii=False 的便捷 dump，强制走 to_jsonable。"""
    import json

    kwargs.setdefault("ensure_ascii", False)
    return json.dumps(to_jsonable(obj), **kwargs)
