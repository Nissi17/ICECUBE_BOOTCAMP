"""Image & PDF OCR/Vision extraction for SmartDataExtractor."""

from __future__ import annotations

import base64
import json
import mimetypes
import os
import re
import shutil
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from typing import Any

try:
    from PIL import Image, ImageEnhance, ImageOps  # type: ignore
except ImportError:
    Image = None  # type: ignore
    ImageEnhance = None  # type: ignore
    ImageOps = None  # type: ignore

try:
    import pytesseract  # type: ignore
except ImportError:
    pytesseract = None


DEFAULT_GEMINI_MODELS = (
    "gemini-3.1-flash-lite-preview",
    "gemini-2.5-flash",
    "gemini-2.0-flash",
)


def _get_env_value(name: str, default: str = "") -> str:
    val = (os.environ.get(name) or "").strip().strip("\"'")
    if val:
        return val
    for env_candidate in (
        Path(__file__).resolve().parent.parent / ".env",
        Path(__file__).resolve().parent.parent.parent / ".env",
    ):
        if env_candidate.exists():
            for line in env_candidate.read_text(encoding="utf-8", errors="ignore").splitlines():
                stripped = line.strip()
                if stripped.startswith(f"{name}="):
                    candidate = stripped.split("=", 1)[1].strip().strip("\"'")
                    if candidate:
                        return candidate
    return default


def _get_gemini_key() -> str | None:
    key = _get_env_value("GEMINI_API_KEY")
    if key and not key.startswith("your-"):
        return key
    return None


def _get_gemini_model_candidates() -> list[str]:
    configured = _get_env_value("GEMINI_MODEL", "gemini-3.1-flash-lite")
    ordered: list[str] = []
    if configured:
        ordered.append(configured)
        if configured == "gemini-3.1-flash-lite":
            ordered.append("gemini-3.1-flash-lite-preview")
    for fallback in DEFAULT_GEMINI_MODELS:
        if fallback not in ordered:
            ordered.append(fallback)
    return ordered


def call_gemini_json(parts: list[dict[str, Any]], timeout_sec: int = 35) -> tuple[Any, str | None]:
    """Call Gemini REST generateContent with model fallback using only Python stdlib."""
    api_key = _get_gemini_key()
    if not api_key:
        return None, "GEMINI_API_KEY is not configured"

    payload_dict = {
        "contents": [{"parts": parts}],
        "generationConfig": {"responseMimeType": "application/json"},
    }
    payload_bytes = json.dumps(payload_dict).encode("utf-8")
    last_error = "Gemini request failed"

    for model_name in _get_gemini_model_candidates():
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
        req = urllib.request.Request(
            url,
            data=payload_bytes,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
                resp_data = json.loads(resp.read().decode("utf-8", errors="ignore"))
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="ignore")
                err_json = json.loads(err_body)
                last_error = f"{model_name} HTTP {exc.code}: {err_json.get('error', {}).get('message', err_body[:160])}"
            except Exception:
                last_error = f"{model_name} HTTP {exc.code}"
            continue
        except Exception as exc:
            last_error = f"{model_name} request error: {exc}"
            continue

        candidates = resp_data.get("candidates") or []
        text_chunks: list[str] = []
        if candidates:
            content_parts = (candidates[0].get("content") or {}).get("parts") or []
            for p in content_parts:
                if isinstance(p, dict) and p.get("text"):
                    text_chunks.append(str(p["text"]))
        raw = "\n".join(text_chunks).strip()
        raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.I | re.S).strip()
        if not raw:
            last_error = f"{model_name} returned empty response"
            continue
        try:
            return json.loads(raw), None
        except Exception as exc:
            last_error = f"{model_name} returned invalid JSON ({exc})"

    return None, last_error


def _preprocess_image_bytes(image_path: Path) -> tuple[bytes, str]:
    if Image is None:
        guessed_mime, _ = mimetypes.guess_type(image_path.name)
        mime = guessed_mime if (guessed_mime and guessed_mime.startswith("image/")) else "image/png"
        return image_path.read_bytes(), mime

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


def _resolve_tesseract_cmd() -> str | None:
    found = shutil.which("tesseract")
    if found:
        return found
    for candidate in (
        Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe"),
        Path(r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe"),
        Path.home() / "AppData" / "Local" / "Programs" / "Tesseract-OCR" / "tesseract.exe",
    ):
        if candidate.exists():
            return str(candidate)
    return None


def _extract_with_gemini_vision(file_bytes: bytes, mime_type: str, target_type: str = "auto") -> tuple[dict[str, Any] | None, str | None]:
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
    b64_data = base64.b64encode(file_bytes).decode("ascii")
    parsed, err = call_gemini_json(
        [
            {"inlineData": {"mimeType": mime_type, "data": b64_data}},
            {"text": prompt},
        ]
    )
    if isinstance(parsed, dict):
        return parsed, None
    return None, err or "Gemini Vision returned unexpected format"


def extract_image_or_pdf(file_path: str | Path, target_type: str = "auto", use_ai: bool = True) -> dict[str, Any]:
    """Extract structured records and OCR text from images or PDF files."""
    path = Path(file_path)
    ext = path.suffix.lower()
    warnings: list[str] = []

    if ext == ".pdf":
        raw_bytes = path.read_bytes()
        if use_ai:
            ai_result, ai_err = _extract_with_gemini_vision(raw_bytes, "application/pdf", target_type)
            if ai_result and isinstance(ai_result.get("records"), list):
                return {
                    "format": "pdf_ai_vision",
                    "records": ai_result["records"],
                    "raw_text": ai_result.get("raw_text", ""),
                    "detected_type": ai_result.get("detected_type", target_type),
                    "warnings": warnings,
                }
            if ai_err:
                warnings.append(f"AI PDF Vision unavailable ({ai_err}).")
        extracted_text = _extract_pdf_text_streams(path)
        if not extracted_text:
            warnings.append("PDF had no directly readable text streams; set GEMINI_API_KEY for scanned PDFs.")
        return {"format": "pdf_text", "records": [], "raw_text": extracted_text, "warnings": warnings}

    # Image formats (.png, .jpg, .jpeg, .webp, .bmp, .tiff)
    try:
        img_bytes, mime = _preprocess_image_bytes(path)
    except Exception as exc:
        return {"format": "image", "records": [], "raw_text": "", "warnings": [f"Could not open image: {exc}"]}

    ai_err: str | None = None
    if use_ai:
        ai_result, ai_err = _extract_with_gemini_vision(img_bytes, mime, target_type)
        if ai_result and isinstance(ai_result.get("records"), list):
            return {
                "format": "image_ai_vision",
                "records": ai_result["records"],
                "raw_text": ai_result.get("raw_text", ""),
                "detected_type": ai_result.get("detected_type", target_type),
                "warnings": warnings,
            }
        if ai_err:
            warnings.append(f"Gemini Vision could not extract image ({ai_err}).")

    if pytesseract is not None and Image is not None:
        tesseract_cmd = _resolve_tesseract_cmd()
        if tesseract_cmd:
            pytesseract.pytesseract.tesseract_cmd = tesseract_cmd
        try:
            with Image.open(path) as img:
                ocr_text = pytesseract.image_to_string(ImageOps.exif_transpose(img))
            if ocr_text.strip():
                return {"format": "image_tesseract", "records": [], "raw_text": ocr_text, "warnings": warnings}
        except Exception as exc:
            if not ai_err:
                warnings.append(f"Tesseract OCR unavailable ({exc}). Configure GEMINI_API_KEY for cloud AI Vision.")
    elif not ai_err:
        warnings.append("Image extraction requires GEMINI_API_KEY in environment/.env or local Tesseract OCR.")

    return {"format": "image", "records": [], "raw_text": "", "warnings": warnings}
