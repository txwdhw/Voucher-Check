from __future__ import annotations

import hashlib
import json
import os
import tempfile
from dataclasses import dataclass
from collections.abc import Mapping
from pathlib import Path
from typing import Any


SUPPORTED_IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff", ".webp"}
SUPPORTED_DOCUMENT_EXTENSIONS = {".pdf", *SUPPORTED_IMAGE_EXTENSIONS}

os.environ.setdefault("PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT", "0")


@dataclass(frozen=True)
class OcrOptions:
    mode: str = "auto"
    dpi: int = 220
    max_pages: int | None = None
    min_text_chars_per_page: int = 40
    language: str = "ch"
    use_cache: bool = True


def extract_document_text(
    file_path: str,
    cache_dir: str | None = None,
    options: dict[str, Any] | None = None,
) -> dict[str, Any]:
    path = Path(file_path)
    if not path.exists():
        raise FileNotFoundError(f"文件不存在：{file_path}")

    opts = _parse_options(options)
    if path.suffix.lower() not in SUPPORTED_DOCUMENT_EXTENSIONS:
        return {
            "ok": False,
            "text": "",
            "source": "unsupported",
            "warnings": [f"不支持 OCR 的文件类型：{path.suffix}"],
            "pages": [],
        }

    cache_path = _cache_path(path, cache_dir, opts)
    if opts.use_cache and cache_path.exists():
        try:
            return json.loads(cache_path.read_text("utf-8"))
        except Exception:
            pass

    if path.suffix.lower() == ".pdf":
        result = _extract_pdf(path, opts)
    else:
        result = _extract_image(path, opts)

    if opts.use_cache:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), "utf-8")
    return result


def _extract_pdf(path: Path, opts: OcrOptions) -> dict[str, Any]:
    fitz = _import_pymupdf()
    document = fitz.open(str(path))
    page_count = len(document)
    selected_pages = _page_range(page_count, opts.max_pages)

    text_pages: list[dict[str, Any]] = []
    text_parts: list[str] = []
    for page_index in selected_pages:
        page = document.load_page(page_index)
        text = (page.get_text("text") or "").strip()
        text_pages.append(
            {
                "page": page_index + 1,
                "source": "text-layer",
                "text": text,
                "char_count": len(text),
                "confidence": None,
            }
        )
        if text:
            text_parts.append(f"[PDF 文本层: {path.name} 第 {page_index + 1} 页]\n{text}")

    avg_text_chars = sum(page["char_count"] for page in text_pages) / max(len(text_pages), 1)
    should_ocr = opts.mode == "ocr" or (
        opts.mode == "auto" and avg_text_chars < opts.min_text_chars_per_page
    )

    if not should_ocr:
        text = "\n\n".join(text_parts)
        return {
            "ok": True,
            "text": text,
            "source": "pdf-text-layer",
            "warnings": [],
            "pages": text_pages,
            "page_count": page_count,
            "processed_pages": len(selected_pages),
        }

    ocr = _get_paddle_ocr(opts.language)
    ocr_pages: list[dict[str, Any]] = []
    ocr_parts: list[str] = []
    with tempfile.TemporaryDirectory(prefix="voucher-ocr-") as tmp_dir:
        for page_index in selected_pages:
            page = document.load_page(page_index)
            pix = page.get_pixmap(matrix=fitz.Matrix(opts.dpi / 72, opts.dpi / 72), alpha=False)
            image_path = Path(tmp_dir) / f"page-{page_index + 1}.png"
            pix.save(str(image_path))
            page_result = _run_ocr_image(ocr, image_path)
            page_text = page_result["text"].strip()
            page_info = {
                "page": page_index + 1,
                "source": "paddleocr",
                "text": page_text,
                "char_count": len(page_text),
                "confidence": page_result["confidence"],
                "lines": page_result["lines"],
            }
            ocr_pages.append(page_info)
            if page_text:
                ocr_parts.append(f"[PDF OCR: {path.name} 第 {page_index + 1} 页]\n{page_text}")

    warnings = []
    if opts.max_pages and page_count > opts.max_pages:
        warnings.append(f"PDF 共 {page_count} 页，本次按配置只 OCR 前 {opts.max_pages} 页。")

    return {
        "ok": True,
        "text": "\n\n".join(ocr_parts),
        "source": "pdf-ocr",
        "warnings": warnings,
        "pages": ocr_pages,
        "page_count": page_count,
        "processed_pages": len(selected_pages),
        "text_layer_char_count": sum(page["char_count"] for page in text_pages),
    }


def _extract_image(path: Path, opts: OcrOptions) -> dict[str, Any]:
    ocr = _get_paddle_ocr(opts.language)
    image_result = _run_ocr_image(ocr, path)
    text = image_result["text"].strip()
    return {
        "ok": True,
        "text": f"[图片 OCR: {path.name}]\n{text}" if text else "",
        "source": "image-ocr",
        "warnings": [],
        "pages": [
            {
                "page": 1,
                "source": "paddleocr",
                "text": text,
                "char_count": len(text),
                "confidence": image_result["confidence"],
                "lines": image_result["lines"],
            }
        ],
        "page_count": 1,
        "processed_pages": 1,
    }


def _run_ocr_image(ocr: Any, image_path: Path) -> dict[str, Any]:
    raw = None
    if hasattr(ocr, "ocr"):
        try:
            raw = ocr.ocr(str(image_path), cls=True)
        except TypeError:
            raw = ocr.ocr(str(image_path))
    elif hasattr(ocr, "predict"):
        raw = ocr.predict(str(image_path))
    else:
        raise RuntimeError("PaddleOCR 实例缺少 ocr/predict 方法。")

    lines = _normalize_ocr_lines(raw)
    text = "\n".join(line["text"] for line in lines if line["text"])
    confidences = [line["confidence"] for line in lines if isinstance(line["confidence"], (int, float))]
    confidence = round(sum(confidences) / len(confidences), 4) if confidences else None
    return {"text": text, "confidence": confidence, "lines": lines}


def _normalize_ocr_lines(raw: Any) -> list[dict[str, Any]]:
    lines: list[dict[str, Any]] = []

    def add(text: Any, confidence: Any = None, bbox: Any = None) -> None:
        value = str(text or "").strip()
        if not value:
            return
        conf = float(confidence) if isinstance(confidence, (int, float)) else None
        lines.append({"text": value, "confidence": conf, "bbox": bbox})

    # PaddleOCR 2.x: [[ [bbox, (text, conf)], ... ]]
    if isinstance(raw, list):
        candidates = raw
        if len(raw) == 1 and isinstance(raw[0], list):
            candidates = raw[0]
        for item in candidates:
            if isinstance(item, (list, tuple)) and len(item) >= 2:
                bbox = item[0]
                text_conf = item[1]
                if isinstance(text_conf, (list, tuple)) and len(text_conf) >= 2:
                    add(text_conf[0], text_conf[1], bbox)
                elif isinstance(text_conf, str):
                    add(text_conf, None, bbox)
            elif _is_mapping_like(item):
                add(
                    item.get("rec_text") or item.get("text"),
                    item.get("rec_score") or item.get("confidence") or item.get("score"),
                    item.get("dt_polys") or item.get("bbox"),
                )

    # PaddleOCR 3.x may return result objects / dicts with json-like fields.
    if not lines and isinstance(raw, list):
        for result in raw:
            if not _is_mapping_like(result) and hasattr(result, "json"):
                try:
                    result = result.json() if callable(result.json) else result.json
                except Exception:
                    pass
            if _is_mapping_like(result):
                texts = result.get("rec_texts") or result.get("texts") or []
                scores = result.get("rec_scores") or result.get("scores") or []
                boxes = result.get("dt_polys") or result.get("boxes") or []
                for index, text in enumerate(texts):
                    add(
                        text,
                        scores[index] if index < len(scores) else None,
                        boxes[index] if index < len(boxes) else None,
                    )

    return lines


def _is_mapping_like(value: Any) -> bool:
    return isinstance(value, Mapping) or (hasattr(value, "get") and hasattr(value, "keys"))


def _get_paddle_ocr(language: str) -> Any:
    try:
        from paddleocr import PaddleOCR  # type: ignore
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(
            "PaddleOCR 未安装或不可用。请使用 Python 3.10-3.12 安装 OCR 依赖："
            "python -m pip install -r requirements.txt -r requirements-ocr.txt"
        ) from exc

    kwargs = [
        {"lang": language, "use_angle_cls": True, "show_log": False},
        {"lang": language, "use_textline_orientation": True},
        {"lang": language},
        {},
    ]
    last_error: Exception | None = None
    for item in kwargs:
        try:
            return PaddleOCR(**item)
        except Exception as exc:  # noqa: BLE001
            last_error = exc
    raise RuntimeError(f"PaddleOCR 初始化失败：{last_error}")


def _import_pymupdf() -> Any:
    try:
        import fitz  # type: ignore
        return fitz
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(
            "PyMuPDF 未安装，无法渲染 PDF 扫描页。请安装：python -m pip install PyMuPDF"
        ) from exc


def _parse_options(options: dict[str, Any] | None) -> OcrOptions:
    data = options or {}
    max_pages = data.get("maxPages")
    return OcrOptions(
        mode=str(data.get("mode") or "auto"),
        dpi=int(data.get("dpi") or 220),
        max_pages=int(max_pages) if max_pages else None,
        min_text_chars_per_page=int(data.get("minTextCharsPerPage") or 40),
        language=str(data.get("language") or "ch"),
        use_cache=bool(data.get("useCache", True)),
    )


def _page_range(page_count: int, max_pages: int | None) -> range:
    count = min(page_count, max_pages) if max_pages else page_count
    return range(max(count, 0))


def _cache_path(path: Path, cache_dir: str | None, opts: OcrOptions) -> Path:
    stat = path.stat()
    payload = {
        "path": str(path.resolve()),
        "mtime": stat.st_mtime_ns,
        "size": stat.st_size,
        "options": opts.__dict__,
    }
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()
    base = Path(cache_dir) if cache_dir else Path(tempfile.gettempdir()) / "voucher-ai-ocr-cache"
    return base / f"{digest}.json"
