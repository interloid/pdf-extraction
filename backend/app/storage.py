"""File-system persistence for documents, extraction results, reviews and mappings.

Every document lives in its own folder:  <DATA_DIR>/documents/<documentId>/
    original.pdf     the uploaded template (never modified)
    meta.json        filename, size, page count, upload time
    extraction.json  output of the analysis step
    review.json      element classifications from the review step
    mappings.json    saved field -> JSON path configuration
    preview.pdf      last populated preview (with highlights)
    generated.pdf    last final document
"""
from __future__ import annotations

import json
import os
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DATA_DIR = Path(os.environ.get("PDF_WIZARD_DATA_DIR", Path(__file__).resolve().parent.parent / "data"))
DOCS_DIR = DATA_DIR / "documents"

_ID_RE = re.compile(r"^[a-f0-9]{32}$")


class DocumentNotFound(Exception):
    pass


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_document_id() -> str:
    return uuid.uuid4().hex


def doc_dir(document_id: str) -> Path:
    # The id is used as a folder name, so only accept our own uuid4-hex format.
    if not _ID_RE.match(document_id or ""):
        raise DocumentNotFound(document_id)
    path = DOCS_DIR / document_id
    if not path.is_dir():
        raise DocumentNotFound(document_id)
    return path


def create_doc_dir(document_id: str) -> Path:
    path = DOCS_DIR / document_id
    path.mkdir(parents=True, exist_ok=False)
    return path


def file_path(document_id: str, name: str) -> Path:
    return doc_dir(document_id) / name


def read_json(document_id: str, name: str) -> Any | None:
    path = doc_dir(document_id) / name
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(document_id: str, name: str, data: Any) -> None:
    path = doc_dir(document_id) / name
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)  # atomic on the same volume


def delete_files(document_id: str, *names: str) -> None:
    folder = doc_dir(document_id)
    for name in names:
        (folder / name).unlink(missing_ok=True)
