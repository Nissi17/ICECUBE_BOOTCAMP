"""Excel (.xlsx, .xlsm, .xls) extraction with pure-Python OOXML fallback."""

from __future__ import annotations

import csv
import io
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from csv_extractor import decode_bytes, _rows_to_records

try:
    from bs4 import BeautifulSoup  # type: ignore
except ImportError:
    BeautifulSoup = None


def _col_ref_to_index(cell_ref: str) -> int:
    letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return max(0, idx - 1)


def _extract_xlsx_ooxml(file_path: Path) -> tuple[list[dict[str, Any]], list[str]]:
    """Read .xlsx/.xlsm workbooks via stdlib zipfile + ElementTree (no openpyxl needed)."""
    records: list[dict[str, Any]] = []
    sheet_names: list[str] = []

    with zipfile.ZipFile(file_path, "r") as zf:
        names = set(zf.namelist())
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in ss_root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    parts = [el.text or "" for el in si.iter() if (el.tag.endswith("}t") or el.tag == "t")]
                    shared_strings.append("".join(parts))

        if "xl/workbook.xml" in names:
            wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
            for el in wb_root.iter():
                if el.tag.endswith("}sheet") or el.tag == "sheet":
                    if "name" in el.attrib:
                        sheet_names.append(el.attrib["name"])

        sheet_files = sorted(
            n for n in names
            if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)
        )
        for s_idx, sf in enumerate(sheet_files):
            root = ET.fromstring(zf.read(sf))
            rows: list[list[str]] = []
            for row_el in root.iter():
                if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                    continue
                row_vals: dict[int, str] = {}
                max_col = -1
                seq_col = 0
                for cell in row_el:
                    if not (cell.tag.endswith("}c") or cell.tag == "c"):
                        continue
                    ref = cell.attrib.get("r", "")
                    c_idx = _col_ref_to_index(ref) if ref else seq_col
                    seq_col = c_idx + 1
                    c_type = cell.attrib.get("t", "")
                    val_text = ""

                    if c_type == "inlineStr":
                        parts = [el.text or "" for el in cell.iter() if (el.tag.endswith("}t") or el.tag == "t")]
                        val_text = "".join(parts)
                    else:
                        v_el = next((el for el in cell if el.tag.endswith("}v") or el.tag == "v"), None)
                        if v_el is not None and v_el.text is not None:
                            raw_v = v_el.text
                            if c_type == "s" and raw_v.isdigit():
                                s_pos = int(raw_v)
                                val_text = shared_strings[s_pos] if s_pos < len(shared_strings) else raw_v
                            elif c_type == "b":
                                val_text = "TRUE" if raw_v == "1" else "FALSE"
                            else:
                                val_text = raw_v
                    row_vals[c_idx] = val_text.strip()
                    if c_idx > max_col:
                        max_col = c_idx
                if max_col >= 0:
                    rows.append([row_vals.get(i, "") for i in range(max_col + 1)])

            sheet_label = sheet_names[s_idx] if s_idx < len(sheet_names) else Path(sf).stem
            sheet_records = _rows_to_records(rows)
            for rec in sheet_records:
                rec.setdefault("_sheet", sheet_label)
            records.extend(sheet_records)

    return records, sheet_names


def _extract_html_or_xml_table(text: str) -> list[dict[str, Any]]:
    if BeautifulSoup is not None and "<tr" in text.lower():
        soup = BeautifulSoup(text, "html.parser")
        rows: list[list[str]] = []
        for tr in soup.find_all("tr"):
            cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
            if any(cells):
                rows.append(cells)
        return _rows_to_records(rows)
    return []


def extract_excel_file(file_path: str | Path) -> dict[str, Any]:
    """Extract tabular records from .xlsx, .xlsm, or .xls workbooks."""
    path = Path(file_path)
    ext = path.suffix.lower()
    warnings: list[str] = []

    # Try pandas + installed Excel engine first when available
    try:
        import pandas as pd  # type: ignore

        engine = "openpyxl" if ext in (".xlsx", ".xlsm") else None
        xls = pd.read_excel(path, sheet_name=None, dtype=str, engine=engine)
        records: list[dict[str, Any]] = []
        for sheet_name, df in xls.items():
            df = df.dropna(how="all").fillna("")
            for row in df.to_dict(orient="records"):
                cleaned = {str(k).strip(): str(v).strip() for k, v in row.items()}
                cleaned.setdefault("_sheet", str(sheet_name))
                records.append(cleaned)
        return {"format": ext.lstrip("."), "records": records, "raw_text": "", "warnings": warnings}
    except Exception:
        pass

    # Pure-Python OOXML fallback for .xlsx / .xlsm
    if ext in (".xlsx", ".xlsm") or zipfile.is_zipfile(path):
        try:
            records, _sheets = _extract_xlsx_ooxml(path)
            return {"format": "xlsx_ooxml", "records": records, "raw_text": "", "warnings": warnings}
        except Exception as exc:
            warnings.append(f"OOXML Excel parser warning: {exc}")

    # Legacy .xls exports are often HTML tables, TSV, or CSV
    raw_bytes = path.read_bytes()
    text = decode_bytes(raw_bytes)
    html_records = _extract_html_or_xml_table(text)
    if html_records:
        return {"format": "xls_html", "records": html_records, "raw_text": text, "warnings": warnings}

    if "\t" in text or "," in text:
        delim = "\t" if text.count("\t") >= text.count(",") else ","
        rows = list(csv.reader(io.StringIO(text), delimiter=delim))
        csv_records = _rows_to_records(rows)
        if csv_records:
            return {"format": "xls_delimited", "records": csv_records, "raw_text": text, "warnings": warnings}

    warnings.append("Binary .xls file could not be parsed without xlrd; save as .xlsx or .csv for best results.")
    return {"format": "xls", "records": [], "raw_text": "", "warnings": warnings}
