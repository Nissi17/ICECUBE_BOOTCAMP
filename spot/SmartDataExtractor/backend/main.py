"""Main Flask API server and SQLite/Spot persistence for SmartDataExtractor."""

from __future__ import annotations

from contextlib import contextmanager
import csv
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory
from werkzeug.utils import secure_filename

BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
FRONTEND_DIR = ROOT_DIR / "frontend"
UPLOADS_DIR = ROOT_DIR / "uploads"
OUTPUTS_DIR = ROOT_DIR / "outputs"
DB_PATH = ROOT_DIR / "database.db"
SPOT_DB_PATH = ROOT_DIR.parent / "data" / "db.json"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

load_dotenv(ROOT_DIR / ".env")
load_dotenv(ROOT_DIR.parent / ".env")

from ai_processor import process_extracted_content  # noqa: E402
from csv_extractor import extract_csv_file  # noqa: E402
from data_cleaner import clean_records  # noqa: E402
from data_validator import validate_records  # noqa: E402
from excel_extractor import extract_excel_file  # noqa: E402
from image_extractor import _get_gemini_key, extract_image_or_pdf  # noqa: E402

SUPPORTED_CSV_EXTS = {".csv", ".tsv", ".json", ".txt"}
SUPPORTED_EXCEL_EXTS = {".xlsx", ".xlsm", ".xls"}
SUPPORTED_IMAGE_PDF_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tiff", ".pdf"}

app = Flask(__name__, static_folder=str(FRONTEND_DIR), static_url_path="")
app.config["MAX_CONTENT_LENGTH"] = 12 * 1024 * 1024  # 12 MB upload cap


@app.after_request
def _add_security_headers(resp):
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "no-referrer")
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


@app.errorhandler(413)
def _handle_too_large(_err):
    return jsonify({"error": "Uploaded file exceeds 12 MB limit."}), 413


@app.errorhandler(Exception)
def _handle_unhandled(_err):
    return jsonify({"error": "Internal extractor error."}), 500


def _extract_bearer_or_admin_token() -> str:
    hdr = (request.headers.get("X-Admin-Token") or "").strip()
    if hdr:
        return hdr
    auth = (request.headers.get("Authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    cookie_tok = (request.cookies.get("spot_admin_token") or "").strip()
    if cookie_tok:
        return cookie_tok
    return ""


def _is_valid_admin_token(token: str) -> bool:
    if not token:
        return False
    env_key = (os.environ.get("EXTRACTOR_ACCESS_KEY") or "").strip()
    if env_key and hmac.compare_digest(token, env_key):
        return True
    if not SPOT_DB_PATH.exists():
        return False
    try:
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        raw = json.loads(SPOT_DB_PATH.read_text(encoding="utf-8"))
        now_ms = int(time.time() * 1000)
        idle_ms = int(os.environ.get("SESSION_IDLE_MS") or (2 * 60 * 60 * 1000))
        for entry in raw.get("adminSessions") or []:
            if not isinstance(entry, list) or len(entry) != 2:
                continue
            k_hash, meta = entry
            if not isinstance(k_hash, str) or not isinstance(meta, dict):
                continue
            if hmac.compare_digest(k_hash, token_hash):
                exp = meta.get("expiresAt") or 0
                last_act = meta.get("lastActivityAt") or 0
                if exp > now_ms and (not last_act or (now_ms - last_act) <= idle_ms):
                    return True
    except Exception:
        return False
    return False


def _is_same_origin(origin_or_ref: str, host: str) -> bool:
    try:
        parsed = urlparse(origin_or_ref)
        return parsed.scheme in ("http", "https") and parsed.netloc.lower() == host.lower()
    except Exception:
        return False


def require_extractor_auth():
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        host = (request.host or "").strip()
        origin = request.headers.get("Origin")
        referer = request.headers.get("Referer")
        if origin is not None and not _is_same_origin(origin, host):
            return jsonify({"error": "Cross-origin state-changing request rejected."}), 403
        if origin is None and referer is not None and not _is_same_origin(referer, host):
            return jsonify({"error": "Cross-origin state-changing request rejected."}), 403
        has_cookie_only = bool(request.cookies.get("spot_admin_token")) and not (
            request.headers.get("X-Admin-Token") or request.headers.get("Authorization")
        )
        if has_cookie_only and origin is None and referer is None:
            return jsonify({"error": "Origin header required for cookie-authenticated mutations."}), 403

    token = _extract_bearer_or_admin_token()
    if not _is_valid_admin_token(token):
        return jsonify({"error": "Admin authorization required for SmartDataExtractor API."}), 401
    return None


def ensure_dirs() -> None:
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)


@contextmanager
def get_conn():
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    ensure_dirs()
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS students (
                id TEXT PRIMARY KEY,
                roll_no TEXT UNIQUE NOT NULL,
                name TEXT NOT NULL,
                username TEXT UNIQUE NOT NULL,
                department TEXT DEFAULT '',
                year TEXT DEFAULT '',
                semester TEXT DEFAULT '',
                section TEXT DEFAULT '',
                room_code TEXT DEFAULT '',
                password_salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                source_file TEXT DEFAULT '',
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS faculties (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                username TEXT UNIQUE NOT NULL,
                department TEXT DEFAULT 'General',
                year TEXT DEFAULT '',
                semester TEXT DEFAULT '',
                password_salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                source_file TEXT DEFAULT '',
                created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS extraction_jobs (
                id TEXT PRIMARY KEY,
                filename TEXT NOT NULL,
                file_format TEXT NOT NULL,
                extraction_method TEXT NOT NULL,
                total_raw INTEGER NOT NULL,
                valid_students INTEGER NOT NULL,
                valid_faculties INTEGER NOT NULL,
                invalid_count INTEGER NOT NULL,
                output_json TEXT DEFAULT '',
                output_csv TEXT DEFAULT '',
                created_at INTEGER NOT NULL
            );
            """
        )
        for tbl in ("students", "faculties"):
            cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({tbl})").fetchall()}
            if "year" not in cols:
                conn.execute(f"ALTER TABLE {tbl} ADD COLUMN year TEXT DEFAULT ''")
            if "semester" not in cols:
                conn.execute(f"ALTER TABLE {tbl} ADD COLUMN semester TEXT DEFAULT ''")


def hash_password_scrypt(password: str) -> tuple[str, str]:
    """Match Spot server.js scrypt parameters (N=16384, r=8, p=1, dklen=64)."""
    salt = secrets.token_hex(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt.encode("utf-8"),
        n=16384,
        r=8,
        p=1,
        dklen=64,
    ).hex()
    return salt, derived


def get_existing_keys() -> tuple[set[str], set[str]]:
    with get_conn() as conn:
        rolls = {row["roll_no"].upper() for row in conn.execute("SELECT roll_no FROM students").fetchall()}
        users = {row["username"].lower() for row in conn.execute("SELECT username FROM students").fetchall()}
        users.update(row["username"].lower() for row in conn.execute("SELECT username FROM faculties").fetchall())
    return rolls, users


def _prune_old_outputs(max_age_sec: int = 900) -> None:
    cutoff = time.time() - max_age_sec
    for p in OUTPUTS_DIR.glob("extracted_*"):
        try:
            if p.is_file() and p.stat().st_mtime < cutoff:
                p.unlink()
        except OSError:
            pass


def write_outputs(job_id: str, students: list[dict[str, Any]], faculties: list[dict[str, Any]], invalid: list[dict[str, Any]]) -> tuple[str, str]:
    ensure_dirs()
    _prune_old_outputs()
    json_name = f"extracted_{job_id}.json"
    csv_name = f"extracted_{job_id}.csv"

    # Keep JSON preview/download redacted for extra safety, while CSV includes the extracted/assigned password column for admin distribution
    def redact(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return [{**r, "password": "***" if r.get("password") else ""} for r in rows]

    payload = {
        "job_id": job_id,
        "generated_at": int(time.time() * 1000),
        "students": redact(students),
        "faculties": redact(faculties),
        "invalid_records": redact(invalid),
    }
    (OUTPUTS_DIR / json_name).write_text(json.dumps(payload, indent=2), encoding="utf-8")

    csv_rows = list(students) + list(faculties)
    fieldnames = ["entity_type", "roll_no", "name", "username", "password", "department", "year", "semester", "section", "room_code"]
    with (OUTPUTS_DIR / csv_name).open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        for row in csv_rows:
            writer.writerow(row)

    return json_name, csv_name


def sync_to_spot_db(students: list[dict[str, Any]], faculties: list[dict[str, Any]]) -> dict[str, Any]:
    """Optionally sync validated records directly into Spot's ../data/db.json."""
    if not SPOT_DB_PATH.exists():
        return {"synced": False, "reason": "Spot data/db.json not found."}

    raw = json.loads(SPOT_DB_PATH.read_text(encoding="utf-8"))
    raw.setdefault("admins", [])
    raw.setdefault("departments", [])
    raw.setdefault("sections", [])
    raw.setdefault("faculties", [])
    raw.setdefault("students", [])

    taken_users = (
        {a.get("username", "").lower() for a in raw["admins"]}
        | {f.get("username", "").lower() for f in raw["faculties"]}
        | {s.get("username", "").lower() for s in raw["students"]}
    )
    taken_rolls = {s.get("rollNo", "").upper() for s in raw["students"]}

    now_ms = int(time.time() * 1000)

    def ensure_dept(dept_name: str) -> str:
        clean = (dept_name or "").strip()
        if not clean:
            return ""
        for d in raw["departments"]:
            if d.get("name", "").lower() == clean.lower() or (d.get("code") and d["code"].lower() == clean.lower()):
                return d["id"]
        dept_id = secrets.token_hex(6)
        raw["departments"].append({
            "id": dept_id,
            "name": clean,
            "code": clean.upper()[:16] if len(clean) <= 6 else "",
            "createdBy": "SmartDataExtractor",
            "createdAt": now_ms,
        })
        return dept_id

    def ensure_section(dept_id: str, sec_name: str, year_val: str = "", sem_val: str = "") -> str:
        clean = (sec_name or "").strip()
        if not clean or not dept_id:
            return ""
        for sec in raw["sections"]:
            if (
                sec.get("departmentId") == dept_id
                and sec.get("name", "").lower() == clean.lower()
                and (not year_val or not sec.get("year") or sec.get("year", "").lower() == year_val.lower())
                and (not sem_val or not sec.get("semester") or sec.get("semester", "").lower() == sem_val.lower())
            ):
                return sec["id"]
        sec_id = secrets.token_hex(6)
        raw["sections"].append({
            "id": sec_id,
            "departmentId": dept_id,
            "name": clean,
            "year": year_val,
            "semester": sem_val,
            "createdBy": "SmartDataExtractor",
            "createdAt": now_ms,
        })
        return sec_id

    added_students = 0
    added_faculties = 0
    skipped: list[str] = []

    for stu in students:
        roll = stu["roll_no"].upper()
        user = stu["username"].lower()
        if roll in taken_rolls or user in taken_users:
            skipped.append(f"Student {roll} ({user}) already exists in Spot DB")
            continue
        dept_id = ensure_dept(stu.get("department", ""))
        sec_id = ensure_section(dept_id, stu.get("section", ""), stu.get("year", ""), stu.get("semester", ""))
        salt, pw_hash = hash_password_scrypt(stu["password"])
        raw["students"].append({
            "id": secrets.token_hex(6),
            "rollNo": roll,
            "name": stu["name"],
            "username": user,
            "roomCode": stu.get("room_code", ""),
            "departmentId": dept_id,
            "sectionId": sec_id,
            "year": stu.get("year", ""),
            "semester": stu.get("semester", ""),
            "createdBy": "SmartDataExtractor",
            "createdByRole": "Admin",
            "salt": salt,
            "hash": pw_hash,
            "createdAt": now_ms,
        })
        taken_rolls.add(roll)
        taken_users.add(user)
        added_students += 1

    for fac in faculties:
        user = fac["username"].lower()
        if user in taken_users:
            skipped.append(f"Faculty {fac['name']} ({user}) already exists in Spot DB")
            continue
        dept_name = fac.get("department", "General") or "General"
        dept_id = ensure_dept(dept_name) if dept_name.lower() != "general" else ""
        salt, pw_hash = hash_password_scrypt(fac["password"])
        raw["faculties"].append({
            "id": secrets.token_hex(6),
            "name": fac["name"],
            "departmentId": dept_id,
            "department": dept_name,
            "year": fac.get("year", ""),
            "semester": fac.get("semester", ""),
            "username": user,
            "createdBy": "SmartDataExtractor",
            "salt": salt,
            "hash": pw_hash,
            "createdAt": now_ms,
        })
        taken_users.add(user)
        added_faculties += 1

    tmp_path = SPOT_DB_PATH.with_suffix(".extractor.tmp")
    tmp_path.write_text(json.dumps(raw, indent=2), encoding="utf-8")
    tmp_path.replace(SPOT_DB_PATH)
    return {
        "synced": True,
        "added_students": added_students,
        "added_faculties": added_faculties,
        "skipped": skipped,
    }


init_db()


@app.route("/")
def index():
    return send_from_directory(str(FRONTEND_DIR), "index.html")


@app.route("/api/health", methods=["GET"])
def api_health():
    if not _is_valid_admin_token(_extract_bearer_or_admin_token()):
        return jsonify({"ok": True})
    with get_conn() as conn:
        stu_count = conn.execute("SELECT COUNT(*) FROM students").fetchone()[0]
        fac_count = conn.execute("SELECT COUNT(*) FROM faculties").fetchone()[0]
    return jsonify({
        "ok": True,
        "ai_enabled": bool(_get_gemini_key()),
        "spot_db_available": SPOT_DB_PATH.exists(),
        "students_count": stu_count,
        "faculties_count": fac_count,
    })


@app.route("/api/extract", methods=["POST"])
def api_extract():
    auth_err = require_extractor_auth()
    if auth_err:
        return auth_err
    ensure_dirs()
    target_type = (request.form.get("targetType") or "auto").strip().lower()
    if target_type not in ("auto", "student", "faculty"):
        target_type = "auto"
    auto_fill = (request.form.get("autoFillCredentials") or "true").lower() in ("1", "true", "yes", "on")
    use_ai = (request.form.get("useAi") or "true").lower() in ("1", "true", "yes", "on")
    default_department = (request.form.get("defaultDepartment") or "").strip()
    default_year = (request.form.get("defaultYear") or "").strip()
    default_semester = (request.form.get("defaultSemester") or "").strip()

    raw_text_input = (request.form.get("rawText") or "").strip()
    uploaded = request.files.get("file")

    if not uploaded and not raw_text_input:
        return jsonify({"error": "Upload a file (CSV, Excel, Image, PDF, JSON, TXT) or paste raw text."}), 400

    job_id = secrets.token_hex(6)
    filename = "pasted_text.txt"
    extracted: dict[str, Any]

    saved_path: Path | None = None
    try:
        if uploaded and uploaded.filename:
            safe_name = secure_filename(uploaded.filename) or f"upload_{job_id}.dat"
            saved_path = UPLOADS_DIR / f"{job_id}_{safe_name}"
            uploaded.save(str(saved_path))
            filename = safe_name
            ext = saved_path.suffix.lower()

            if ext in SUPPORTED_CSV_EXTS:
                extracted = extract_csv_file(saved_path)
            elif ext in SUPPORTED_EXCEL_EXTS:
                extracted = extract_excel_file(saved_path)
            elif ext in SUPPORTED_IMAGE_PDF_EXTS:
                extracted = extract_image_or_pdf(saved_path, target_type=target_type, use_ai=use_ai)
            else:
                return jsonify({"error": f"Unsupported file format '{ext}'."}), 400
        else:
            saved_path = UPLOADS_DIR / f"{job_id}_pasted.txt"
            saved_path.write_text(raw_text_input, encoding="utf-8")
            extracted = extract_csv_file(saved_path)
    finally:
        if saved_path and saved_path.exists():
            try:
                saved_path.unlink()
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
    existing_rolls, existing_users = get_existing_keys()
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

    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO extraction_jobs (
                id, filename, file_format, extraction_method, total_raw,
                valid_students, valid_faculties, invalid_count, output_json, output_csv, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                job_id,
                filename,
                extracted.get("format", "unknown"),
                processed.get("method", "unknown"),
                cleaned["report"]["total_raw"],
                validated["summary"]["valid_students_count"],
                validated["summary"]["valid_faculties_count"],
                validated["summary"]["invalid_count"],
                json_file,
                csv_file,
                int(time.time() * 1000),
            ),
        )

    return jsonify({
        "ok": True,
        "job_id": job_id,
        "filename": filename,
        "file_format": extracted.get("format", "unknown"),
        "extraction_method": processed.get("method", "unknown"),
        "warnings": extracted.get("warnings", []),
        "cleaning_report": cleaned["report"],
        "validation": validated,
        "output_files": {
            "json": f"/api/outputs/{json_file}",
            "csv": f"/api/outputs/{csv_file}",
        },
    })


@app.route("/api/commit", methods=["POST"])
def api_commit():
    auth_err = require_extractor_auth()
    if auth_err:
        return auth_err
    body = request.get_json(silent=True) or {}
    raw_rows = body.get("records")
    if not isinstance(raw_rows, list) or not raw_rows:
        return jsonify({"error": "No records provided to save."}), 400

    source_file = str(body.get("sourceFile") or "manual_import")[:120]
    sync_spot = bool(body.get("syncToSpot"))
    auto_fill = bool(body.get("autoFillCredentials", False))

    cleaned = clean_records(raw_rows, auto_fill_credentials=auto_fill)
    existing_rolls, existing_users = get_existing_keys()
    validated = validate_records(
        cleaned["records"],
        existing_rolls=existing_rolls,
        existing_usernames=existing_users,
        require_password=True,
    )

    valid_students = validated["valid_students"]
    valid_faculties = validated["valid_faculties"]
    now_ms = int(time.time() * 1000)

    with get_conn() as conn:
        for stu in valid_students:
            salt, pw_hash = hash_password_scrypt(stu["password"])
            conn.execute(
                """
                INSERT INTO students (
                    id, roll_no, name, username, department, year, semester, section, room_code,
                    password_salt, password_hash, source_file, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    secrets.token_hex(6),
                    stu["roll_no"],
                    stu["name"],
                    stu["username"],
                    stu["department"],
                    stu.get("year", ""),
                    stu.get("semester", ""),
                    stu["section"],
                    stu["room_code"],
                    salt,
                    pw_hash,
                    source_file,
                    now_ms,
                ),
            )

        for fac in valid_faculties:
            salt, pw_hash = hash_password_scrypt(fac["password"])
            conn.execute(
                """
                INSERT INTO faculties (
                    id, name, username, department, year, semester, password_salt, password_hash, source_file, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    secrets.token_hex(6),
                    fac["name"],
                    fac["username"],
                    fac["department"],
                    fac.get("year", ""),
                    fac.get("semester", ""),
                    salt,
                    pw_hash,
                    source_file,
                    now_ms,
                ),
            )

    spot_sync_result = sync_to_spot_db(valid_students, valid_faculties) if sync_spot else None

    return jsonify({
        "ok": True,
        "inserted_students": len(valid_students),
        "inserted_faculties": len(valid_faculties),
        "rejected": validated["invalid_records"],
        "spot_sync": spot_sync_result,
    })


@app.route("/api/records", methods=["GET"])
def api_records():
    auth_err = require_extractor_auth()
    if auth_err:
        return auth_err
    with get_conn() as conn:
        students = [
            dict(row)
            for row in conn.execute(
                """
                SELECT id, roll_no, name, username, department, year, semester, section, room_code, source_file, created_at
                FROM students ORDER BY created_at DESC, roll_no ASC
                """
            ).fetchall()
        ]
        faculties = [
            dict(row)
            for row in conn.execute(
                """
                SELECT id, name, username, department, year, semester, source_file, created_at
                FROM faculties ORDER BY created_at DESC, name ASC
                """
            ).fetchall()
        ]
        jobs = [
            dict(row)
            for row in conn.execute(
                "SELECT * FROM extraction_jobs ORDER BY created_at DESC LIMIT 30"
            ).fetchall()
        ]
    return jsonify({"ok": True, "students": students, "faculties": faculties, "jobs": jobs})


@app.route("/api/records/<entity>/<record_id>", methods=["DELETE"])
def api_delete_record(entity: str, record_id: str):
    auth_err = require_extractor_auth()
    if auth_err:
        return auth_err
    table = "students" if entity == "student" else ("faculties" if entity == "faculty" else None)
    if not table:
        return jsonify({"error": "Invalid entity type."}), 400
    with get_conn() as conn:
        cur = conn.execute(f"DELETE FROM {table} WHERE id = ?", (record_id,))
        if cur.rowcount == 0:
            return jsonify({"error": "Record not found."}), 404
    return jsonify({"ok": True})


@app.route("/api/outputs/<path:filename>", methods=["GET"])
def api_download_output(filename: str):
    auth_err = require_extractor_auth()
    if auth_err:
        return auth_err
    return send_from_directory(str(OUTPUTS_DIR), filename, as_attachment=True)


if __name__ == "__main__":
    host = os.environ.get("EXTRACTOR_HOST", "127.0.0.1")
    port = int(os.environ.get("EXTRACTOR_PORT", "5050"))
    print(f"SmartDataExtractor running at http://{host}:{port}")
    app.run(host=host, port=port, debug=False)
