"""CLI bridge invoked by Spot server.js to run SmartDataExtractor extraction & cleaning."""

from __future__ import annotations

import json
import secrets
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from ai_processor import process_extracted_content  # noqa: E402
from csv_extractor import extract_csv_file  # noqa: E402
from data_cleaner import clean_records  # noqa: E402
from data_validator import validate_records  # noqa: E402
from excel_extractor import extract_excel_file  # noqa: E402
from image_extractor import extract_image_or_pdf  # noqa: E402
from main import (  # noqa: E402
    SUPPORTED_CSV_EXTS,
    SUPPORTED_EXCEL_EXTS,
    SUPPORTED_IMAGE_PDF_EXTS,
    UPLOADS_DIR,
    ensure_dirs,
    write_outputs,
)


def main() -> int:
    ensure_dirs()
    payload = json.loads(sys.stdin.read() or "{}")

    file_path_str = str(payload.get("filePath") or "").strip()
    raw_text_input = str(payload.get("rawText") or "").strip()
    target_type = str(payload.get("targetType") or "auto").strip().lower()
    if target_type not in ("auto", "student", "faculty"):
        target_type = "auto"
    auto_fill = bool(payload.get("autoFillCredentials", True))
    use_ai = bool(payload.get("useAi", True))
    default_department = str(payload.get("defaultDepartment") or "").strip()
    default_year = str(payload.get("defaultYear") or "").strip()
    default_semester = str(payload.get("defaultSemester") or "").strip()
    existing_rolls = {str(r).upper() for r in (payload.get("existingRolls") or [])}
    existing_users = {str(u).lower() for u in (payload.get("existingUsernames") or [])}

    job_id = secrets.token_hex(6)
    filename = str(payload.get("fileName") or "pasted_text.txt")

    temp_txt: Path | None = None
    try:
        if file_path_str:
            path = Path(file_path_str)
            ext = path.suffix.lower()
            if ext in SUPPORTED_CSV_EXTS:
                extracted = extract_csv_file(path)
            elif ext in SUPPORTED_EXCEL_EXTS:
                extracted = extract_excel_file(path)
            elif ext in SUPPORTED_IMAGE_PDF_EXTS:
                extracted = extract_image_or_pdf(path, target_type=target_type, use_ai=use_ai)
            else:
                print(json.dumps({"ok": False, "error": f"Unsupported file format '{ext}'."}))
                return 1
        elif raw_text_input:
            temp_txt = UPLOADS_DIR / f"{job_id}_pasted.txt"
            temp_txt.write_text(raw_text_input, encoding="utf-8")
            extracted = extract_csv_file(temp_txt)
        else:
            print(json.dumps({"ok": False, "error": "Provide a file or raw text to extract."}))
            return 1
    finally:
        if temp_txt and temp_txt.exists():
            try:
                temp_txt.unlink()
            except OSError:
                pass

    effective_target = extracted.get("detected_type") or target_type
    if effective_target not in ("auto", "student", "faculty"):
        effective_target = target_type

    processed = process_extracted_content(
        tabular_records=extracted.get("records", []),
        raw_text=extracted.get("raw_text", ""),
        target_type=effective_target,
        use_ai=use_ai,
    )
    cleaned = clean_records(
        processed["records"],
        auto_fill_credentials=auto_fill,
        default_department=default_department,
        default_year=default_year,
        default_semester=default_semester,
    )
    validated = validate_records(
        cleaned["records"],
        existing_rolls=existing_rolls,
        existing_usernames=existing_users,
        require_password=True,
    )
    json_file, csv_file = write_outputs(
        job_id,
        validated["valid_students"],
        validated["valid_faculties"],
        validated["invalid_records"],
    )

    print(
        json.dumps(
            {
                "ok": True,
                "job_id": job_id,
                "filename": filename,
                "file_format": extracted.get("format", "unknown"),
                "extraction_method": processed.get("method", "unknown"),
                "warnings": extracted.get("warnings", []),
                "cleaning_report": cleaned["report"],
                "validation": validated,
                "output_files": {"json": json_file, "csv": csv_file},
            }
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
