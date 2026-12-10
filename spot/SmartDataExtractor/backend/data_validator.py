"""Strict schema and conflict validator matching Spot Classroom rules."""

from __future__ import annotations

import re
from typing import Any

ROLL_RE = re.compile(r"^[A-Z0-9][A-Z0-9\-\/]{0,18}[A-Z0-9]$")
EMAIL_RE = re.compile(r"^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$")
USER_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$")
ROOM_RE = re.compile(r"^[A-Z0-9]{3,6}$")
SYMBOL_OR_DIGIT_RE = re.compile(r"[0-9!@#$%^&*()_+\-=\[\]{};':\"\\|,.<>/?`~]")


def is_valid_username(username: str) -> bool:
    if not username or len(username) < 3 or len(username) > 64 or " " in username:
        return False
    if "@" in username:
        return bool(EMAIL_RE.fullmatch(username))
    return bool(USER_RE.fullmatch(username))


def validate_password_value(password: str, required: bool = True) -> str | None:
    if not password:
        return "Password is required (8+ chars, letter + number/symbol)." if required else None
    if len(password) > 128:
        return "Password must be 128 characters or fewer."
    if len(password.strip()) < 8:
        return "Password must be at least 8 non-blank characters."
    if not re.search(r"[a-zA-Z]", password) or not SYMBOL_OR_DIGIT_RE.search(password):
        return "Password must include at least one letter and one number or symbol."
    return None


def validate_records(
    cleaned_records: list[dict[str, Any]],
    existing_rolls: set[str] | None = None,
    existing_usernames: set[str] | None = None,
    require_password: bool = True,
) -> dict[str, Any]:
    """Validate cleaned records and separate valid students/faculties from errors."""
    known_rolls = {r.upper() for r in (existing_rolls or set())}
    known_users = {u.lower() for u in (existing_usernames or set())}
    batch_rolls: set[str] = set()
    batch_users: set[str] = set()

    valid_students: list[dict[str, Any]] = []
    valid_faculties: list[dict[str, Any]] = []
    invalid_records: list[dict[str, Any]] = []

    for rec in cleaned_records:
        entity = str(rec.get("entity_type") or "student").lower()
        name = str(rec.get("name") or "").strip()
        username = str(rec.get("username") or "").strip().lower()
        password = str(rec.get("password") or "")
        roll_no = str(rec.get("roll_no") or "").strip().upper()
        department = str(rec.get("department") or "").strip()
        year = str(rec.get("year") or "").strip()[:30]
        semester = str(rec.get("semester") or "").strip()[:20]
        section = str(rec.get("section") or "").strip()
        room_code = str(rec.get("room_code") or "").strip().upper()

        errors: list[str] = []
        if semester and semester not in ("Semester 1", "Semester 2"):
            errors.append("Semester must be 1 or 2 (e.g. Semester 1 or Semester 2).")
        if len(name) < 2 or len(name) > 60:
            errors.append("Name must be 2–60 characters.")
        if not is_valid_username(username):
            errors.append("Invalid username/email (3–64 chars, no spaces).")
        elif username in known_users:
            errors.append(f"Username '{username}' already exists in database.")
        elif username in batch_users:
            errors.append(f"Duplicate username '{username}' in batch.")

        pw_err = validate_password_value(password, required=require_password)
        if pw_err:
            errors.append(pw_err)

        if entity == "student":
            if not ROLL_RE.fullmatch(roll_no):
                errors.append("Roll No must be 2–20 alphanumeric chars (e.g. 23CSD041).")
            elif roll_no in known_rolls:
                errors.append(f"Roll No '{roll_no}' already exists in database.")
            elif roll_no in batch_rolls:
                errors.append(f"Duplicate Roll No '{roll_no}' in batch.")
            if room_code and not ROOM_RE.fullmatch(room_code):
                errors.append("Room Code must be 3–6 alphanumeric characters.")
        elif entity != "faculty":
            errors.append(f"Unsupported entity_type '{entity}'.")

        normalized = {
            "row_index": rec.get("row_index"),
            "entity_type": entity,
            "roll_no": roll_no if entity == "student" else "",
            "name": name,
            "username": username,
            "password": password,
            "department": department or ("General" if entity == "faculty" else ""),
            "year": year,
            "semester": semester,
            "section": section if entity == "student" else "",
            "room_code": room_code if entity == "student" else "",
            "cleaning_notes": rec.get("cleaning_notes", []),
        }

        if errors:
            invalid_records.append({**normalized, "errors": errors})
            continue

        batch_users.add(username)
        if entity == "student":
            batch_rolls.add(roll_no)
            valid_students.append(normalized)
        else:
            valid_faculties.append(normalized)

    return {
        "valid_students": valid_students,
        "valid_faculties": valid_faculties,
        "invalid_records": invalid_records,
        "summary": {
            "total_checked": len(cleaned_records),
            "valid_students_count": len(valid_students),
            "valid_faculties_count": len(valid_faculties),
            "invalid_count": len(invalid_records),
        },
    }
