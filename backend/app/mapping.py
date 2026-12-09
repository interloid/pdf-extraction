"""JSON path resolution, value formatting and mapping validation.

A mapping configuration is a list of entries:

  {"kind": "field", "fieldId": "...", "source": "element|manual|formField", "label": "...",
   "page": 0, "fieldType": "text|number|date|currency|checkbox|image",
   "jsonPath": "customer.address.city", "format": {...}, "required": true}

  {"kind": "table", "fieldId": "table-p0", "label": "...", "page": 0,
   "jsonPath": "items", "rowHeight": null, "maxRows": null,
   "columns": [{"fieldId": "<elementId>", "label": "...", "jsonPath": "description",
                "fieldType": "text", "format": {...}}]}
"""
from __future__ import annotations

import base64
import re
import urllib.request
from datetime import date, datetime
from typing import Any

FIELD_TYPES = {"text", "number", "date", "currency", "checkbox", "image"}
CURRENCY_SYMBOLS = {"USD": "$", "EUR": "€", "GBP": "£", "INR": "₹", "JPY": "¥", "AUD": "A$", "CAD": "C$"}
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August",
          "September", "October", "November", "December"]

_TOKEN_RE = re.compile(r"([^.\[\]]+)|\[(\d+)\]")


class Missing:
    """Sentinel for a path that does not resolve (distinct from a JSON null)."""

    def __repr__(self) -> str:  # pragma: no cover
        return "<missing>"


MISSING = Missing()


def parse_path(path: str) -> list[str | int]:
    tokens: list[str | int] = []
    for name, index in _TOKEN_RE.findall(path or ""):
        tokens.append(int(index) if index else name)
    return tokens


def resolve(data: Any, path: str | None) -> Any:
    """Resolve 'a.b[0].c' (also accepts a leading '$.'); returns MISSING when absent."""
    if not path:
        return MISSING
    if path.startswith("$"):
        path = path[1:].lstrip(".")
    current = data
    for token in parse_path(path):
        if isinstance(token, int):
            if not isinstance(current, list) or token >= len(current):
                return MISSING
            current = current[token]
        else:
            if not isinstance(current, dict) or token not in current:
                return MISSING
            current = current[token]
    return current


# --------------------------------------------------------------------------- formatting

def to_number(value: Any) -> float:
    if isinstance(value, bool):
        raise ValueError("boolean is not a number")
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        cleaned = re.sub(r"[^\d.\-]", "", value.replace(",", ""))
        if cleaned in ("", "-", ".", "-."):
            raise ValueError(f"'{value}' is not a number")
        return float(cleaned)
    raise ValueError(f"{type(value).__name__} is not a number")


def to_date(value: Any) -> date:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return datetime.fromtimestamp(value / (1000 if value > 1e11 else 1)).date()
    if isinstance(value, str):
        text = value.strip()
        try:
            return datetime.fromisoformat(text.replace("Z", "+00:00")).date()
        except ValueError:
            pass
        for fmt in ("%d/%m/%Y", "%m/%d/%Y", "%d-%m-%Y", "%d %b %Y", "%d %B %Y", "%b %d, %Y", "%B %d, %Y"):
            try:
                return datetime.strptime(text, fmt).date()
            except ValueError:
                continue
    raise ValueError(f"'{value}' is not a recognised date")


def to_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str) and value.strip().lower() in ("true", "yes", "y", "1", "on", "x", "checked"):
        return True
    if isinstance(value, str) and value.strip().lower() in ("false", "no", "n", "0", "off", "", "unchecked"):
        return False
    raise ValueError(f"'{value}' is not a boolean")


def format_date(d: date, pattern: str) -> str:
    pattern = pattern or "DD MMM YYYY"
    replacements = {
        "YYYY": f"{d.year:04d}", "MMMM": MONTHS[d.month - 1], "MMM": MONTHS[d.month - 1][:3],
        "MM": f"{d.month:02d}", "DD": f"{d.day:02d}", "D": str(d.day),
    }
    return re.sub(r"YYYY|MMMM|MMM|MM|DD|D", lambda m: replacements[m.group(0)], pattern)


def format_number(n: float, decimals: int | None, thousands: bool = True) -> str:
    if decimals is None:
        decimals = 0 if float(n).is_integer() else 2
    return f"{n:,.{decimals}f}" if thousands else f"{n:.{decimals}f}"


def format_value(value: Any, field_type: str, fmt: dict[str, Any] | None = None) -> str:
    """Turn a resolved JSON value into the text drawn on the page. Raises ValueError on bad types."""
    fmt = fmt or {}
    prefix, suffix = fmt.get("prefix", ""), fmt.get("suffix", "")
    if value is None:
        return ""
    if field_type == "number":
        text = format_number(to_number(value), fmt.get("decimals"), fmt.get("thousands", True))
    elif field_type == "currency":
        n = to_number(value)
        code = (fmt.get("currency") or "USD").upper()
        symbol = CURRENCY_SYMBOLS.get(code, code + " ")
        amount = format_number(abs(n), fmt.get("decimals", 2))
        text = f"-{symbol}{amount}" if n < 0 else f"{symbol}{amount}"
    elif field_type == "date":
        text = format_date(to_date(value), fmt.get("dateFormat", "DD MMM YYYY"))
    elif field_type == "checkbox":
        text = "X" if to_bool(value) else ""
    elif field_type == "image":
        return str(value)
    else:
        if isinstance(value, (dict, list)):
            raise ValueError("objects and arrays cannot be printed as text; pick a nested property")
        text = str(value)
    return f"{prefix}{text}{suffix}"


def load_image_bytes(value: Any) -> bytes:
    """Accept a data: URI or an http(s) URL and return raw image bytes."""
    if not isinstance(value, str) or not value:
        raise ValueError("image value must be a data URI or URL")
    if value.startswith("data:"):
        try:
            header, payload = value.split(",", 1)
        except ValueError as exc:
            raise ValueError("malformed data URI") from exc
        if ";base64" not in header:
            raise ValueError("only base64 data URIs are supported")
        return base64.b64decode(payload)
    if value.startswith(("http://", "https://")):
        with urllib.request.urlopen(value, timeout=8) as resp:  # noqa: S310 - user-provided template data
            return resp.read(10 * 1024 * 1024)
    raise ValueError("image value must be a data URI or http(s) URL")


def check_value(value: Any, field_type: str, fmt: dict[str, Any] | None) -> str | None:
    """Return an error message when the value cannot be used for this field type."""
    try:
        if field_type == "image":
            if isinstance(value, str) and value.startswith("data:image/"):
                return None
            if isinstance(value, str) and value.startswith(("http://", "https://")):
                return None
            return "expected an image data URI or URL"
        if field_type == "checkbox":
            to_bool(value)
            return None
        format_value(value, field_type, fmt)
        return None
    except (ValueError, TypeError) as exc:
        return str(exc)


# --------------------------------------------------------------------------- validation

def json_type(value: Any) -> str:
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float)):
        return "number"
    if isinstance(value, list):
        return "array"
    if isinstance(value, dict):
        return "object"
    if value is None:
        return "null"
    if isinstance(value, str) and value.startswith("data:image/"):
        return "image"
    if isinstance(value, str) and re.match(r"^\d{4}-\d{2}-\d{2}", value):
        return "date"
    return "string"


def required_field_ids(selected_elements: list[dict[str, Any]]) -> tuple[set[str], set[str]]:
    dynamic = {e["id"] for e in selected_elements if e.get("classification") == "dynamic"}
    table = {e["id"] for e in selected_elements if e.get("classification") == "table"}
    return dynamic, table


def validate(field_mappings: list[dict[str, Any]], selected_elements: list[dict[str, Any]],
             data: Any) -> dict[str, Any]:
    """Check every mapping against `data`. Returns per-field status plus a flat issue list.

    Errors block the wizard; warnings are informational.
    """
    issues: list[dict[str, Any]] = []
    fields: list[dict[str, Any]] = []
    dynamic_ids, table_ids = required_field_ids(selected_elements)
    mapped_dynamic: set[str] = set()
    mapped_table: set[str] = set()

    def issue(field_id: str, label: str, message: str, severity: str = "error") -> None:
        issues.append({"fieldId": field_id, "label": label, "message": message, "severity": severity})

    for m in field_mappings:
        label = m.get("label") or m.get("fieldId")
        if m.get("kind") == "table":
            arr = resolve(data, m.get("jsonPath"))
            status = "mapped"
            rows = 0
            if not m.get("jsonPath"):
                issue(m["fieldId"], label, "Table group has no JSON array selected.")
                status = "unmapped"
            elif arr is MISSING:
                issue(m["fieldId"], label, f"JSON path '{m['jsonPath']}' was not found in the data.")
                status = "missing"
            elif not isinstance(arr, list):
                issue(m["fieldId"], label, f"'{m['jsonPath']}' is a {json_type(arr)}, expected an array.")
                status = "invalid"
            else:
                rows = len(arr)
                if rows == 0:
                    issue(m["fieldId"], label, "The data array is empty; the table will have no rows.", "warning")
            for col in m.get("columns", []):
                col_label = f"{label} › {col.get('label') or col['fieldId']}"
                col_status = status
                if not col.get("jsonPath"):
                    issue(col["fieldId"], col_label, "Column is not mapped to a property of the array items.")
                    col_status = "unmapped"
                elif isinstance(arr, list):
                    mapped_table.add(col["fieldId"])
                    for i, item in enumerate(arr):
                        v = resolve(item, col["jsonPath"])
                        if v is MISSING:
                            issue(col["fieldId"], col_label, f"Row {i + 1}: '{col['jsonPath']}' is missing.", "warning")
                            continue
                        err = check_value(v, col.get("fieldType", "text"), col.get("format"))
                        if err:
                            issue(col["fieldId"], col_label, f"Row {i + 1}: {err}")
                            col_status = "invalid"
                else:
                    mapped_table.add(col["fieldId"])
                fields.append({"fieldId": col["fieldId"], "label": col_label, "status": col_status,
                               "page": m.get("page"), "rows": rows, "tableId": m["fieldId"]})
            fields.append({"fieldId": m["fieldId"], "label": label, "status": status, "page": m.get("page"),
                           "rows": rows, "kind": "table"})
            continue

        path = m.get("jsonPath")
        ftype = m.get("fieldType", "text")
        required = m.get("required", m.get("source") != "formField")
        entry = {"fieldId": m["fieldId"], "label": label, "page": m.get("page"), "jsonPath": path,
                 "fieldType": ftype, "source": m.get("source")}
        if ftype not in FIELD_TYPES:
            issue(m["fieldId"], label, f"Unknown field type '{ftype}'.")
        if not path:
            entry["status"] = "unmapped"
            if required:
                issue(m["fieldId"], label, "Field is not mapped to a JSON path.")
            else:
                issue(m["fieldId"], label, "Form field not mapped; its existing value is kept.", "warning")
            fields.append(entry)
            continue
        value = resolve(data, path)
        if m["fieldId"] in dynamic_ids:
            mapped_dynamic.add(m["fieldId"])
        if value is MISSING:
            entry["status"] = "missing"
            issue(m["fieldId"], label, f"JSON path '{path}' was not found in the data.",
                  "error" if required else "warning")
        else:
            err = check_value(value, ftype, m.get("format"))
            if err:
                entry["status"] = "invalid"
                issue(m["fieldId"], label, f"{path}: {err}")
            else:
                entry["status"] = "mapped"
                entry["value"] = value if ftype != "image" else "[image]"
                entry["formatted"] = format_value(value, ftype, m.get("format")) if ftype != "image" else "[image]"
        fields.append(entry)

    labels = {e["id"]: (e.get("label") or e.get("text") or e["id"]) for e in selected_elements}
    for fid in sorted(dynamic_ids - mapped_dynamic):
        if not any(f["fieldId"] == fid for f in fields):
            issue(fid, labels.get(fid, fid), "Dynamic field has no mapping entry.")
            fields.append({"fieldId": fid, "label": labels.get(fid, fid), "status": "unmapped"})
    for fid in sorted(table_ids - mapped_table):
        if not any(f["fieldId"] == fid for f in fields):
            issue(fid, labels.get(fid, fid), "Table cell is not part of a mapped table group.")
            fields.append({"fieldId": fid, "label": labels.get(fid, fid), "status": "unmapped"})

    errors = [i for i in issues if i["severity"] == "error"]
    return {
        "valid": not errors,
        "errorCount": len(errors),
        "warningCount": len(issues) - len(errors),
        "issues": issues,
        "fields": fields,
    }
