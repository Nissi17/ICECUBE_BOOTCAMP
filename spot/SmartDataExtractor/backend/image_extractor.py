"""Image & PDF OCR/Vision extraction for SmartDataExtractor."""

from __future__ import annotations

import base64
import json
import os
import re
import zlib
from pathlib import Path
from typing import Any

from PIL import Image, ImageEnhance, ImageOps

try:
    import pytesseract  # type: ignore
except ImportError:
    pytesseract = None


def _get_gemini_key() -> str | None:
    key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    if key and not key.startswith("your-"):
        return key
    for env_candidate in (
        Path(__file__).resolve().parent.parent / ".env",
        Path(__file__).resolve().parent.parent.parent / ".env",
    ):
        if env_candidate.exists():
            for line in env_candidate.read_text(encoding="utf-8", errors="ignore").splitlines():
                stripped = line.strip()
                if stripped.startswith("GEMINI_API_KEY="):
                    val = stripped.split("=", 1)[1].strip().strip("\"'")
                    if val and not val.startswith("your-"):
                        return val
    return None


def _preprocess_image_bytes(image_path: Path) -> tuple[bytes, str]:
    with Image.open(image_path) as img:
        img = ImageOps.exif_transpose(img).convert("RGB")
        if max(img.size) < 1000:
            scale = 1200 / max(img.size)
            img = img.resize((int(img.width * scale), int(img.height * scale)), Image.Resampling.LANCZOS)
        img = ImageEnhance.Contrast(img).enhance(1.25)
        import io
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        return buf.getvalue(), "image/png"


def _extract_pdf_text_streams(pdf_path: Path) -> str:
    """Lightweight PDF text stream reader for uncompressed/FlateDecode PDFs without external deps."""
    raw = pdf_path.read_bytes()
    chunks: list[str] = []

    for m in re.finditer(rb"stream[\r\n]+(.*?)[\r\n]+endstream", raw, flags=re.S):
        stream_data = m.group(1)
        try:
            stream_data = zlib.decompress(stream_data)
        except Exception:
            pass
        for txt_m in re.finditer(rb"\(([^()]{2,200})\)\s*Tj", stream_data):
            decoded = txt_m.group(1).decode("latin-1", errors="ignore")
            chunks.append(decoded)

    if not chunks:
        decoded = raw.decode("latin-1", errors="ignore")
        visible = re.findall(r"[A-Za-z0-9@._\-+/,: ]{6,}", decoded)
        chunks = [v for v in visible if not v.startswith(("PDF-", "endobj", "stream", "xref", "Filter"))]

    return "\n".join(chunks).strip()


def _extract_with_gemini_vision(file_bytes: bytes, mime_type: str, target_type: str = "auto") -> dict[str, Any] | None:
    api_key = _get_gemini_key()
    if not api_key:
        return None
    try:
        from google import genai  # type: ignore
        from google.genai import types  # type: ignore

        client = genai.Client(api_key=api_key)
        prompt = (
            "You are an Intelligent Data Extraction System for a college classroom platform.\n"
            f"Target entity hint: {target_type}.\n"
            "Inspect the uploaded document/image carefully and extract all student or faculty rows into STRICT JSON:\n"
            "{\n"
            '  "detected_type": "student" | "faculty" | "mixed",\n'
            '  "raw_text": "plain transcription of visible rows",\n'
            '  "records": [\n'
            '    {"entity_type": "student" | "faculty", "roll_no": "", "name": "", "username": "", "password": "", "department": "", "year": "", "semester": "", "section": "", "room_code": ""}\n'
            "  ]\n"
            "}\n"
            "Rules:\n"
            "- Return ONLY valid JSON with no markdown fences.\n"
            "- Preserve every legible row; leave unknown fields as empty strings."
        )
        response = client.models.generate_content(
            model=os.environ.get("GEMINI_MODEL", "gemini-2.5-flash"),
            contents=[
                types.Part.from_bytes(data=file_bytes, mime_type=mime_type),
                prompt,
            ],
        )
        raw = (response.text or "").strip()
        raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.I | re.S).strip()
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        return None
    return None


def extract_image_or_pdf(file_path: str | Path, target_type: str = "auto", use_ai: bool = True) -> dict[str, Any]:
    """Extract structured records and OCR text from images or PDF files."""
    path = Path(file_path)
    ext = path.suffix.lower()
    warnings: list[str] = []

    if ext == ".pdf":
        raw_bytes = path.read_bytes()
        if use_ai:
            ai_result = _extract_with_gemini_vision(raw_bytes, "application/pdf", target_type)
            if ai_result and isinstance(ai_result.get("records"), list):
                return {
                    "format": "pdf_ai_vision",
                    "records": ai_result["records"],
                    "raw_text": ai_result.get("raw_text", ""),
                    "detected_type": ai_result.get("detected_type", target_type),
                    "warnings": warnings,
                }
        extracted_text = _extract_pdf_text_streams(path)
        if not extracted_text:
            warnings.append("PDF had no directly readable text streams; set GEMINI_API_KEY for scanned PDFs.")
        return {"format": "pdf_text", "records": [], "raw_text": extracted_text, "warnings": warnings}

    # Image formats (.png, .jpg, .jpeg, .webp, .bmp, .tiff)
    try:
        png_bytes, mime = _preprocess_image_bytes(path)
    except Exception as exc:
        return {"format": "image", "records": [], "raw_text": "", "warnings": [f"Could not open image: {exc}"]}

    if use_ai:
        ai_result = _extract_with_gemini_vision(png_bytes, mime, target_type)
        if ai_result and isinstance(ai_result.get("records"), list):
            return {
                "format": "image_ai_vision",
                "records": ai_result["records"],
                "raw_text": ai_result.get("raw_text", ""),
                "detected_type": ai_result.get("detected_type", target_type),
                "warnings": warnings,
            }

    if pytesseract is not None:
        try:
            with Image.open(path) as img:
                ocr_text = pytesseract.image_to_string(ImageOps.exif_transpose(img))
            if ocr_text.strip():
                return {"format": "image_tesseract", "records": [], "raw_text": ocr_text, "warnings": warnings}
        except Exception as exc:
            warnings.append(f"Tesseract OCR unavailable ({exc}).")
    else:
        warnings.append("Image OCR requires either GEMINI_API_KEY in .env or local Tesseract OCR.")

    return {"format": "image", "records": [], "raw_text": "", "warnings": warnings}
