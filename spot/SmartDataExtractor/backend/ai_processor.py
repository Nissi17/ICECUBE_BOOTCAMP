"""AI and heuristic schema mapping & unstructured-text extractor."""

from __future__ import annotations

import json
import os
import re
from typing import Any

from image_extractor import _get_gemini_key

HEADER_SYNONYMS: dict[str, tuple[str, ...]] = {
    "entity_type": ("entity_type", "type", "role", "category", "account_type", "record_type"),
    "roll_no": (
        "roll_no", "rollno", "roll", "roll number", "roll_number", "reg_no", "regno",
        "registration_no", "usn", "student_id", "id_no", "enrollment", "htno"
    ),
    "name": (
        "name", "full_name", "fullname", "student_name", "faculty_name",
        "student name", "faculty name", "teacher_name", "member_name"
    ),
    "username": (
        "username", "user_name", "user", "email", "email_id", "mail",
        "college_email", "login", "login_id", "user_id"
    ),
    "password": ("password", "pass", "pwd", "passcode", "initial_password", "temp_password"),
    "department": ("department", "dept", "department_name", "branch", "stream", "school"),
    "year": ("year", "academic_year", "study_year", "yr", "class_year", "batch_year", "std_year"),
    "semester": ("semester", "sem", "study_semester", "academic_semester", "sem_no", "semester_no", "term"),
    "section": ("section", "sec", "class_section", "division", "batch", "group"),
    "room_code": ("room_code", "room", "classroom", "class_code", "session_code"),
    "designation": ("designation", "title", "position"),
}


def _canonicalize_header(col: str) -> str:
    norm = re.sub(r"[^a-z0-9]+", "_", str(col or "").strip().lower()).strip("_")
    space_norm = norm.replace("_", " ")
    for canonical, aliases in HEADER_SYNONYMS.items():
        if norm in aliases or space_norm in aliases:
            return canonical
    return norm


def _infer_record_type(rec: dict[str, Any], target_type: str) -> str:
    if target_type in ("student", "faculty"):
        return target_type
    explicit = str(rec.get("entity_type") or "").strip().lower()
    if explicit in ("student", "students"):
        return "student"
    if explicit in ("faculty", "faculties", "teacher", "professor", "staff"):
        return "faculty"
    if str(rec.get("roll_no") or "").strip() or str(rec.get("section") or "").strip():
        return "student"
    name = str(rec.get("name") or "").strip().lower()
    desig = str(rec.get("designation") or "").strip().lower()
    if desig or name.startswith(("dr.", "dr ", "prof.", "prof ")):
        return "faculty"
    return "student"


def map_tabular_records(raw_records: list[dict[str, Any]], target_type: str = "auto") -> list[dict[str, Any]]:
    """Map heterogeneous dictionary keys into canonical SmartDataExtractor records."""
    mapped: list[dict[str, Any]] = []
    for raw in raw_records:
        canonical: dict[str, Any] = {}
        for k, v in raw.items():
            if str(k).startswith("_"):
                continue
            canon_key = _canonicalize_header(str(k))
            val = "" if v is None else str(v).strip()
            if canon_key in canonical and canonical[canon_key]:
                continue
            canonical[canon_key] = val

        # Ensure standard fields exist
        record = {
            "entity_type": _infer_record_type(canonical, target_type),
            "roll_no": canonical.get("roll_no", ""),
            "name": canonical.get("name", ""),
            "username": canonical.get("username", ""),
            "password": canonical.get("password", ""),
            "department": canonical.get("department", ""),
            "year": canonical.get("year", ""),
            "semester": canonical.get("semester", ""),
            "section": canonical.get("section", ""),
            "room_code": canonical.get("room_code", ""),
            "designation": canonical.get("designation", ""),
        }
        # Skip completely empty rows
        if any(record[k] for k in ("roll_no", "name", "username")):
            mapped.append(record)
    return mapped


def _gemini_extract_from_text(raw_text: str, target_type: str = "auto") -> list[dict[str, Any]] | None:
    api_key = _get_gemini_key()
    if not api_key or not raw_text.strip():
        return None
    try:
        from google import genai  # type: ignore

        client = genai.Client(api_key=api_key)
        prompt = (
            "Convert this unstructured or semi-structured college roster text into clean JSON records.\n"
            f"Target hint: {target_type}.\n"
            "Return ONLY a JSON array of objects with keys:\n"
            'entity_type ("student"|"faculty"), roll_no, name, username, password, department, year, semester, section, room_code, designation.\n'
            "Use empty string \"\" for missing values. Preserve all people found.\n\n"
            f"TEXT:\n{raw_text[:12000]}"
        )
        res = client.models.generate_content(
            model=os.environ.get("GEMINI_MODEL", "gemini-2.5-flash"),
            contents=prompt,
        )
        body = (res.text or "").strip()
        body = re.sub(r"^```(?:json)?\s*|\s*```$", "", body, flags=re.I | re.S).strip()
        parsed = json.loads(body)
        if isinstance(parsed, list):
            return [r for r in parsed if isinstance(r, dict)]
    except Exception:
        return None
    return None


def _heuristic_extract_from_text(raw_text: str, target_type: str = "auto") -> list[dict[str, Any]]:
    """Deterministic fallback parser for key-value blocks, separated lines, and email-anchored rows."""
    text = raw_text.strip()
    if not text:
        return []

    records: list[dict[str, Any]] = []

    # Case 1: Key-value block style separated by blank lines
    blocks = [b.strip() for b in re.split(r"\n\s*\n+", text) if b.strip()]
    kv_pattern = re.compile(r"^\s*([A-Za-z][A-Za-z0-9 _/\-]{1,30})\s*[:=]\s*(.+?)\s*$")
    kv_hits = sum(1 for ln in text.splitlines() if kv_pattern.match(ln))
    if kv_hits >= 2:
        # Either multi-block or single block restarting on Name/Roll No
        current: dict[str, Any] = {}
        for block in (blocks if len(blocks) > 1 else [text]):
            for line in block.splitlines():
                m = kv_pattern.match(line)
                if not m:
                    continue
                key = _canonicalize_header(m.group(1))
                val = m.group(2).strip()
                if key in ("name", "roll_no") and key in current and current.get("name"):
                    records.append(current)
                    current = {}
                current[key] = val
            if current:
                records.append(current)
                current = {}
        if records:
            return map_tabular_records(records, target_type)

    # Case 2: Line-by-line structured/unstructured parsing
    email_re = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
    roll_re = re.compile(r"\b\d{2}[A-Za-z]{2,5}\d{2,4}\b|\b\d{4,10}\b")

    for line in text.splitlines():
        clean_ln = re.sub(r"^\s*(?:[-*•]+|\d+[.)]\s+)\s*", "", line).strip()
        if not clean_ln:
            continue

        parts = [p.strip() for p in re.split(r"\s*(?:\||;|,(?!\s*$)|\t|\s+-\s+)\s*", clean_ln) if p.strip()]
        if len(parts) >= 2:
            email_idx = next((i for i, p in enumerate(parts) if email_re.search(p)), None)
            roll_idx = next((i for i, p in enumerate(parts) if roll_re.fullmatch(p.replace(" ", ""))), None)
            rec: dict[str, Any] = {}
            if roll_idx is not None:
                rec["roll_no"] = parts[roll_idx]
            if email_idx is not None:
                rec["username"] = email_re.search(parts[email_idx]).group(0)
            remaining = [p for i, p in enumerate(parts) if i not in (roll_idx, email_idx)]
            if remaining:
                rec["name"] = remaining[0]
            if len(remaining) >= 2:
                rec["department"] = remaining[1]
            if len(remaining) >= 3:
                rec["section"] = remaining[2]
            if len(remaining) >= 4:
                rec["password"] = remaining[3]
            records.append(rec)
            continue

        # Fallback: single line containing an email + surrounding name/roll
        em = email_re.search(clean_ln)
        if em:
            username = em.group(0)
            rest = (clean_ln[:em.start()] + " " + clean_ln[em.end():]).strip(" -,:;()<>")
            rm = roll_re.search(rest)
            roll_no = rm.group(0) if rm else ""
            if rm:
                rest = (rest[:rm.start()] + " " + rest[rm.end():]).strip(" -,:;")
            records.append({"roll_no": roll_no, "name": rest or username.split("@")[0], "username": username})

    return map_tabular_records(records, target_type)


def process_extracted_content(
    tabular_records: list[dict[str, Any]],
    raw_text: str,
    target_type: str = "auto",
    use_ai: bool = True,
) -> dict[str, Any]:
    """Convert raw tabular rows or unstructured text into canonical records."""
    method = "tabular_header_mapping"
    if tabular_records:
        mapped = map_tabular_records(tabular_records, target_type)
        if mapped:
            return {"records": mapped, "method": method}

    if raw_text.strip():
        if use_ai:
            ai_rows = _gemini_extract_from_text(raw_text, target_type)
            if ai_rows:
                mapped = map_tabular_records(ai_rows, target_type)
                if mapped:
                    return {"records": mapped, "method": "gemini_ai_structuring"}

        mapped = _heuristic_extract_from_text(raw_text, target_type)
        return {"records": mapped, "method": "heuristic_text_parser"}

    return {"records": [], "method": "none"}
