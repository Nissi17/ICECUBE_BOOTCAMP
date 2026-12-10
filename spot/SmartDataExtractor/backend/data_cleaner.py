"""Data normalization, noise stripping, credential auto-fill, and deduplication."""

from __future__ import annotations

import re
import secrets
import unicodedata
from typing import Any

PLACEHOLDER_VALUES = {"n/a", "na", "null", "none", "nil", "undefined", "-", "--", "---"}


def _clean_text(value: Any) -> str:
    if value is None:
        return ""
    text = unicodedata.normalize("NFKC", str(value))
    text = re.sub(r"[\u200b-\u200d\ufeff\r\n\t]+", " ", text)
    text = re.sub(r"\s{2,}", " ", text).strip()
    if text.lower() in PLACEHOLDER_VALUES:
        return ""
    return text


def _clean_name(value: str) -> str:
    text = _clean_text(value).strip(",;.")
    if not text:
        return ""
    words = []
    for part in text.split(" "):
        low = part.lower()
        if low in ("dr", "dr."):
            words.append("Dr.")
        elif low in ("prof", "prof."):
            words.append("Prof.")
        elif low in ("mr", "mr."):
            words.append("Mr.")
        elif low in ("ms", "ms.", "mrs", "mrs."):
            words.append(part.capitalize().rstrip(".") + ".")
        elif part.isupper() and len(part) <= 4:
            words.append(part)
        else:
            words.append(part[:1].upper() + part[1:].lower() if part.isupper() or part.islower() else part)
    return " ".join(words)[:60]


def _clean_roll_no(value: str) -> str:
    text = _clean_text(value).upper()
    text = re.sub(r"\s+", "", text)
    text = re.sub(r"[^A-Z0-9\-\/]", "", text)
    return text[:20]


def _clean_username(value: str) -> str:
    text = _clean_text(value).strip("<>\"'(),;")
    text = re.sub(r"\s+", "", text).lower()
    return text[:64]


def _clean_department(value: str, fallback: str = "") -> str:
    text = _clean_text(value) or fallback
    if not text:
        return ""
    if len(text) <= 6 and text.isalpha():
        return text.upper()
    return _clean_name(text)[:50]


def _clean_year(value: str, fallback: str = "") -> str:
    text = _clean_text(value) or _clean_text(fallback)
    if not text:
        return ""
    compact = re.sub(r"\b(?:year|yr)\b", "", text.lower()).strip()
    compact = re.sub(r"\s+", " ", compact)
    year_map = {
        "1": "1st Year",
        "1st": "1st Year",
        "i": "1st Year",
        "first": "1st Year",
        "2": "2nd Year",
        "2nd": "2nd Year",
        "ii": "2nd Year",
        "second": "2nd Year",
        "3": "3rd Year",
        "3rd": "3rd Year",
        "iii": "3rd Year",
        "third": "3rd Year",
        "4": "4th Year",
        "4th": "4th Year",
        "iv": "4th Year",
        "fourth": "4th Year",
    }
    if compact in year_map:
        return year_map[compact]
    return " ".join(w[:1].upper() + w[1:] if len(w) > 1 else w.upper() for w in text.split())[:30]


def _clean_semester(value: str, fallback: str = "") -> str:
    text = _clean_text(value) or _clean_text(fallback)
    if not text:
        return ""
    compact = re.sub(r"\b(?:semester|sem)\b", "", text.lower()).strip()
    compact = re.sub(r"\s+", " ", compact)
    sem_map = {
        "1": "Semester 1",
        "1st": "Semester 1",
        "i": "Semester 1",
        "first": "Semester 1",
        "s1": "Semester 1",
        "2": "Semester 2",
        "2nd": "Semester 2",
        "ii": "Semester 2",
        "second": "Semester 2",
        "s2": "Semester 2",
    }
    return sem_map.get(compact, text[:20])


def _clean_section(value: str) -> str:
    text = _clean_text(value)
    if not text:
        return ""
    if len(text) == 1 and text.isalpha():
        return text.upper()
    return " ".join(w[:1].upper() + w[1:] if len(w) > 1 else w.upper() for w in text.split())[:40]


def _clean_room_code(value: str) -> str:
    text = _clean_text(value).upper()
    return re.sub(r"[^A-Z0-9]", "", text)[:6]


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", ".", text.lower()).strip(".")


def _default_password(_seed: str = "") -> str:
    """Generate a cryptographically random 12-character initial password."""
    uppers = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    lowers = "abcdefghijkmnopqrstuvwxyz"
    digits = "23456789"
    symbols = "@#$%&*!"
    alphabet = uppers + lowers + digits + symbols
    chars = [
        secrets.choice(uppers),
        secrets.choice(lowers),
        secrets.choice(digits),
        secrets.choice(symbols),
        *[secrets.choice(alphabet) for _ in range(8)],
    ]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def clean_records(
    raw_records: list[dict[str, Any]],
    auto_fill_credentials: bool = True,
    default_department: str = "",
    default_year: str = "",
    default_semester: str = "",
) -> dict[str, Any]:
    """Clean mapped records, deduplicate conflicts, and produce an audit report."""
    cleaned: list[dict[str, Any]] = []
    seen_student_rolls: set[str] = set()
    seen_usernames: set[str] = set()
    duplicates_removed: list[dict[str, Any]] = []
    fields_normalized = 0
    generated_credentials = 0

    for idx, raw in enumerate(raw_records, start=1):
        entity_type = _clean_text(raw.get("entity_type") or "student").lower()
        if entity_type not in ("student", "faculty"):
            entity_type = "student"

        orig_roll = str(raw.get("roll_no") or "")
        orig_name = str(raw.get("name") or "")
        orig_user = str(raw.get("username") or "")
        orig_dept = str(raw.get("department") or "")
        orig_year = str(raw.get("year") or "")
        orig_sem = str(raw.get("semester") or "")
        orig_sec = str(raw.get("section") or "")
        orig_room = str(raw.get("room_code") or "")

        roll_no = _clean_roll_no(orig_roll) if entity_type == "student" else ""
        name = _clean_name(orig_name)
        username = _clean_username(orig_user)
        password = str(raw.get("password") or "").strip()
        if password.lower() in PLACEHOLDER_VALUES:
            password = ""
        department = _clean_department(orig_dept, fallback=default_department or ("General" if entity_type == "faculty" else ""))
        year = _clean_year(orig_year, fallback=default_year)
        semester = _clean_semester(orig_sem, fallback=default_semester)
        section = _clean_section(orig_sec) if entity_type == "student" else ""
        room_code = _clean_room_code(orig_room) if entity_type == "student" else ""

        if (
            roll_no != orig_roll.strip()
            or name != orig_name.strip()
            or username != orig_user.strip()
            or department != orig_dept.strip()
            or year != orig_year.strip()
            or semester != orig_sem.strip()
            or section != orig_sec.strip()
            or room_code != orig_room.strip()
        ):
            fields_normalized += 1

        notes: list[str] = []
        if auto_fill_credentials:
            if not username:
                if entity_type == "student" and roll_no:
                    username = f"{roll_no.lower()}@college.edu"
                    notes.append("username_auto_generated")
                    generated_credentials += 1
                elif name:
                    slug = _slug(name) or f"{entity_type}{idx}"
                    username = f"{slug}@college.edu"
                    notes.append("username_auto_generated")
                    generated_credentials += 1
            if not password:
                seed = roll_no or (username.split("@")[0] if username else name) or str(idx)
                password = _default_password(seed)
                notes.append("initial_password_generated")
                generated_credentials += 1

        # Deduplicate intra-batch
        dup_reason = ""
        if entity_type == "student" and roll_no and roll_no in seen_student_rolls:
            dup_reason = f"Duplicate roll_no {roll_no}"
        elif username and username in seen_usernames:
            dup_reason = f"Duplicate username {username}"

        if dup_reason:
            duplicates_removed.append({"row": idx, "reason": dup_reason, "name": name, "roll_no": roll_no, "username": username})
            continue

        if entity_type == "student" and roll_no:
            seen_student_rolls.add(roll_no)
        if username:
            seen_usernames.add(username)

        cleaned.append({
            "row_index": idx,
            "entity_type": entity_type,
            "roll_no": roll_no,
            "name": name,
            "username": username,
            "password": password,
            "department": department,
            "year": year,
            "semester": semester,
            "section": section,
            "room_code": room_code,
            "cleaning_notes": notes,
        })

    return {
        "records": cleaned,
        "report": {
            "total_raw": len(raw_records),
            "total_cleaned": len(cleaned),
            "fields_normalized": fields_normalized,
            "generated_credentials": generated_credentials,
            "duplicates_removed_count": len(duplicates_removed),
            "duplicates_removed": duplicates_removed,
        },
    }
