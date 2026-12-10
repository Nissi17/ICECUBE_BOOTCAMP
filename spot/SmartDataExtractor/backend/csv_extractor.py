"""CSV, TSV, JSON, and plain-text extraction utilities for SmartDataExtractor."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path
from typing import Any


def decode_bytes(raw_bytes: bytes) -> str:
    """Decode bytes using common encodings without crashing on mixed characters."""
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def _detect_delimiter(sample_lines: list[str]) -> str:
    sample = "\n".join(sample_lines[:15])
    if "\t" in sample and sample.count("\t") >= sample.count(","):
        return "\t"
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        return dialect.delimiter
    except csv.Error:
        counts = {d: sample.count(d) for d in (",", ";", "\t", "|")}
        best = max(counts, key=counts.get)
        return best if counts[best] > 0 else ","


def _rows_to_records(rows: list[list[str]]) -> list[dict[str, Any]]:
    non_empty = [[str(c).strip() for c in row] for row in rows if any(str(c).strip() for c in row)]
    if not non_empty:
        return []

    # Find first likely header row (>= 2 non-empty columns and max or near-max width)
    max_cols = max(len(r) for r in non_empty[:10])
    header_idx = 0
    if max_cols >= 2:
        for idx, row in enumerate(non_empty[:10]):
            filled = sum(1 for c in row if c)
            if filled >= 2 and filled >= max_cols - 1:
                header_idx = idx
                break

    raw_headers = non_empty[header_idx]
    headers: list[str] = []
    seen: dict[str, int] = {}
    for i, h in enumerate(raw_headers):
        col = h or f"col_{i + 1}"
        if col in seen:
            seen[col] += 1
            col = f"{col}_{seen[col]}"
        else:
            seen[col] = 1
        headers.append(col)

    records: list[dict[str, Any]] = []
    for row in non_empty[header_idx + 1:]:
        if not any(c for c in row):
            continue
        rec: dict[str, Any] = {}
        for i, header in enumerate(headers):
            rec[header] = row[i] if i < len(row) else ""
        records.append(rec)
    return records


def extract_csv_file(file_path: str | Path) -> dict[str, Any]:
    """Extract tabular records or raw text from CSV, TSV, JSON, or TXT files."""
    path = Path(file_path)
    ext = path.suffix.lower()
    raw_bytes = path.read_bytes()
    text = decode_bytes(raw_bytes)

    if ext == ".json":
        try:
            parsed = json.loads(text)
            records: list[dict[str, Any]] = []
            if isinstance(parsed, list):
                records = [r for r in parsed if isinstance(r, dict)]
            elif isinstance(parsed, dict):
                for key in ("students", "faculties", "faculty", "records", "data", "rows", "items"):
                    val = parsed.get(key)
                    if isinstance(val, list):
                        records.extend(r for r in val if isinstance(r, dict))
                if not records:
                    records = [parsed]
            return {
                "format": "json",
                "records": records,
                "raw_text": text,
                "warnings": [] if records else ["JSON contained no object records; falling back to text parser."]
            }
        except json.JSONDecodeError as exc:
            return {"format": "txt", "records": [], "raw_text": text, "warnings": [f"Invalid JSON ({exc}); parsed as text."]}

    lines = [ln for ln in text.splitlines() if ln.strip()]
    if ext == ".txt":
        # Treat TXT as delimited table only if almost every line shares the same separator cleanly
        delim = _detect_delimiter(lines)
        if lines and delim in (",", "\t", "|", ";"):
            sep_counts = [ln.count(delim) for ln in lines[:10]]
            if len(sep_counts) >= 2 and min(sep_counts) >= 1 and max(sep_counts) == min(sep_counts):
                rows = list(csv.reader(io.StringIO(text), delimiter=delim))
                records = _rows_to_records(rows)
                if records:
                    return {"format": "delimited_txt", "records": records, "raw_text": text, "warnings": []}
        return {"format": "txt", "records": [], "raw_text": text, "warnings": []}

    delim = "\t" if ext == ".tsv" else _detect_delimiter(lines)
    rows = list(csv.reader(io.StringIO(text), delimiter=delim))
    records = _rows_to_records(rows)
    return {
        "format": ext.lstrip(".") or "csv",
        "records": records,
        "raw_text": text,
        "warnings": [] if records else ["No tabular rows detected in CSV; trying AI/text parser."]
    }
