"""Registry of mock GET API sources the wizard can map against.

Two kinds of source:
  * built-in: generated in code (the "invoice" sample in mock_data.py)
  * file-based: every ``<id>.json`` in MOCK_DIR (default ``backend/mocks/``), with an optional
    ``<id>.schema.json`` next to it (a JSON Schema used as a field reference in the UI)

Files are read on every request, so editing or dropping in a new pair needs no restart.
Lookups go through the discovered listing only, so a source id can never point outside MOCK_DIR.
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Callable

from .mock_data import mock_api_response

MOCK_DIR = Path(os.environ.get("PDF_WIZARD_MOCK_DIR", Path(__file__).resolve().parent.parent / "mocks"))
DEFAULT_SOURCE = "invoice"
_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")

_BUILTIN: dict[str, dict[str, Any]] = {
    DEFAULT_SOURCE: {
        "title": "Invoice (built-in sample)",
        "description": "Invoice, company, line items, totals and approval. Includes a generated logo image.",
        "load": mock_api_response,
    },
}


class UnknownSource(KeyError):
    pass


def _title_from_id(source_id: str) -> str:
    return re.sub(r"[_-]+", " ", source_id).strip().capitalize()


def _read_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def _file_sources() -> dict[str, dict[str, Path | None]]:
    found: dict[str, dict[str, Path | None]] = {}
    if not MOCK_DIR.is_dir():
        return found
    for path in sorted(MOCK_DIR.glob("*.json")):
        if path.name.endswith(".schema.json"):
            continue
        source_id = path.stem
        if not _ID_RE.match(source_id) or source_id in _BUILTIN:
            continue
        schema = path.with_name(f"{source_id}.schema.json")
        found[source_id] = {"data": path, "schema": schema if schema.is_file() else None}
    return found


def list_sources() -> list[dict[str, Any]]:
    out = [{"id": sid, "title": b["title"], "description": b["description"], "hasSchema": False, "builtin": True}
           for sid, b in _BUILTIN.items()]
    for sid, files in _file_sources().items():
        title, description = _title_from_id(sid), f"From mocks/{sid}.json"
        if files["schema"] is not None:
            try:
                schema = _read_json(files["schema"])  # type: ignore[arg-type]
                title = schema.get("title") or title
                description = schema.get("description") or description
            except (OSError, ValueError):
                pass  # a broken schema must not hide the data source
        out.append({"id": sid, "title": title, "description": description,
                    "hasSchema": files["schema"] is not None, "builtin": False})
    return out


def load_data(source_id: str | None) -> Any:
    sid = source_id or DEFAULT_SOURCE
    if sid in _BUILTIN:
        loader: Callable[[], Any] = _BUILTIN[sid]["load"]
        return loader()
    files = _file_sources().get(sid)
    if files is None:
        raise UnknownSource(sid)
    try:
        return _read_json(files["data"])  # type: ignore[arg-type]
    except ValueError as exc:
        raise ValueError(f"mocks/{sid}.json is not valid JSON: {exc}") from exc


def load_schema(source_id: str | None) -> Any | None:
    sid = source_id or DEFAULT_SOURCE
    if sid in _BUILTIN:
        return None
    files = _file_sources().get(sid)
    if files is None:
        raise UnknownSource(sid)
    if files["schema"] is None:
        return None
    return _read_json(files["schema"])
