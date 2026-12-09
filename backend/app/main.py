"""FastAPI application: one router per wizard step, all state persisted under DATA_DIR."""
from __future__ import annotations

import os
from typing import Any

import pymupdf as fitz
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from . import storage
from .extraction import extract
from .generation import generate
from .mapping import validate
from . import mock_sources

MAX_UPLOAD_BYTES = int(os.environ.get("PDF_WIZARD_MAX_UPLOAD_MB", "50")) * 1024 * 1024

app = FastAPI(title="PDF Mapping Wizard API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("PDF_WIZARD_CORS", "http://localhost:5173,http://127.0.0.1:5173").split(","),
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(storage.DocumentNotFound)
async def _not_found(_request: Any, _exc: storage.DocumentNotFound) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": "Document not found. Upload the PDF again."})


def _pdf_response(document_id: str, name: str, download_name: str) -> FileResponse:
    path = storage.file_path(document_id, name)
    if not path.exists():
        raise HTTPException(404, f"{name} has not been created yet.")
    return FileResponse(path, media_type="application/pdf", filename=download_name,
                        content_disposition_type="inline", headers={"Cache-Control": "no-store"})


def _require(document_id: str, name: str, step: str) -> Any:
    data = storage.read_json(document_id, name)
    if data is None:
        raise HTTPException(409, f"Complete the {step} step first.")
    return data


# --------------------------------------------------------------------------- health & mock API

@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok", "pymupdf": fitz.VersionBind}


def _mock_or_404(fn: Any, source: str | None) -> Any:
    try:
        return fn(source)
    except mock_sources.UnknownSource:
        raise HTTPException(404, f"Unknown mock data source '{source}'.") from None
    except ValueError as exc:
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/mock/sources")
def mock_source_list() -> dict[str, Any]:
    """Every mock GET API the mapping step can use: built-in ones plus backend/mocks/*.json."""
    return {"sources": mock_sources.list_sources(), "default": mock_sources.DEFAULT_SOURCE}


@app.get("/api/mock/data")
def mock_data(source: str | None = None) -> Any:
    """Mock GET API: the sample payload mappings are tested and previewed against."""
    return _mock_or_404(mock_sources.load_data, source)


@app.get("/api/mock/schema")
def mock_schema(source: str | None = None) -> Any:
    """The JSON Schema shipped next to a file-based source (reference for mapping)."""
    schema = _mock_or_404(mock_sources.load_schema, source)
    if schema is None:
        raise HTTPException(404, f"Mock source '{source or mock_sources.DEFAULT_SOURCE}' has no schema.")
    return schema


# --------------------------------------------------------------------------- step 1: upload

@app.post("/api/documents", status_code=201)
async def upload_document(file: UploadFile = File(...)) -> dict[str, Any]:
    content = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, f"File is larger than {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.")
    if not content.startswith(b"%PDF-") and b"%PDF-" not in content[:1024]:
        raise HTTPException(400, "This file is not a PDF.")
    try:
        doc = fitz.open(stream=content, filetype="pdf")
    except Exception as exc:
        raise HTTPException(400, f"The PDF could not be opened: {exc}") from exc
    if doc.needs_pass:
        doc.close()
        raise HTTPException(400, "Password-protected PDFs are not supported.")
    if doc.page_count == 0:
        doc.close()
        raise HTTPException(400, "The PDF has no pages.")
    page_count = doc.page_count
    doc.close()

    document_id = storage.new_document_id()
    folder = storage.create_doc_dir(document_id)
    (folder / "original.pdf").write_bytes(content)
    meta = {
        "documentId": document_id,
        "filename": os.path.basename(file.filename or "document.pdf"),
        "size": len(content),
        "pageCount": page_count,
        "uploadedAt": storage.now_iso(),
    }
    storage.write_json(document_id, "meta.json", meta)
    return meta


@app.get("/api/documents/{document_id}")
def get_document(document_id: str) -> dict[str, Any]:
    meta = _require(document_id, "meta.json", "upload")
    folder = storage.doc_dir(document_id)
    return {**meta, "hasExtraction": (folder / "extraction.json").exists(),
            "hasReview": (folder / "review.json").exists(), "hasMappings": (folder / "mappings.json").exists(),
            "hasGenerated": (folder / "generated.pdf").exists()}


@app.get("/api/documents/{document_id}/file")
def get_original(document_id: str) -> FileResponse:
    meta = _require(document_id, "meta.json", "upload")
    return _pdf_response(document_id, "original.pdf", meta["filename"])


# --------------------------------------------------------------------------- step 2: extraction

@app.post("/api/documents/{document_id}/extract")
def run_extraction(document_id: str) -> dict[str, Any]:
    path = storage.file_path(document_id, "original.pdf")
    try:
        result = extract(path, document_id)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:  # surface parser failures to the UI instead of a bare 500
        raise HTTPException(500, f"Extraction failed: {exc}") from exc
    result["extractedAt"] = storage.now_iso()
    storage.write_json(document_id, "extraction.json", result)
    return result


@app.get("/api/documents/{document_id}/extraction")
def get_extraction(document_id: str) -> dict[str, Any]:
    return _require(document_id, "extraction.json", "extraction")


# --------------------------------------------------------------------------- step 3: review

class ReviewBody(BaseModel):
    selectedElements: list[dict[str, Any]] = Field(default_factory=list)
    reviewed: bool = False


@app.get("/api/documents/{document_id}/review")
def get_review(document_id: str) -> dict[str, Any]:
    return storage.read_json(document_id, "review.json") or {"selectedElements": [], "reviewed": False}


@app.put("/api/documents/{document_id}/review")
def save_review(document_id: str, body: ReviewBody) -> dict[str, Any]:
    _require(document_id, "extraction.json", "extraction")
    allowed = {"static", "replace", "dynamic", "table", "ignore"}
    for el in body.selectedElements:
        if el.get("classification") not in allowed:
            raise HTTPException(422, f"Invalid classification for {el.get('id')}.")
        if not isinstance(el.get("bbox"), list) or len(el["bbox"]) != 4:
            raise HTTPException(422, f"Element {el.get('id')} needs a bbox [x0, y0, x1, y1].")
    data = {"selectedElements": body.selectedElements, "reviewed": body.reviewed, "updatedAt": storage.now_iso()}
    storage.write_json(document_id, "review.json", data)
    return data


# --------------------------------------------------------------------------- step 4: mapping

class MappingBody(BaseModel):
    fieldMappings: list[dict[str, Any]]
    # Which mock GET API the paths were picked from (validated against its data).
    dataSource: str = mock_sources.DEFAULT_SOURCE


def _mapping_config(document_id: str, mappings: list[dict[str, Any]], review: dict[str, Any],
                    source: str = mock_sources.DEFAULT_SOURCE) -> dict[str, Any]:
    meta = storage.read_json(document_id, "meta.json") or {}
    used = {m["fieldId"] for m in mappings} | {c["fieldId"] for m in mappings for c in m.get("columns", [])}
    return {
        "version": 1,
        "document": {"id": document_id, "filename": meta.get("filename"), "pageCount": meta.get("pageCount")},
        "fieldMappings": mappings,
        # Geometry and style of every element the mappings touch, so the config is reusable on its own.
        "elements": [e for e in review.get("selectedElements", [])
                     if e["id"] in used or e.get("classification") == "replace"],
        "dataSource": {"method": "GET", "url": f"/api/mock/data?source={source}", "source": source},
        "updatedAt": storage.now_iso(),
    }


@app.get("/api/documents/{document_id}/mappings")
def get_mappings(document_id: str) -> dict[str, Any]:
    return storage.read_json(document_id, "mappings.json") or {"fieldMappings": []}


@app.put("/api/documents/{document_id}/mappings")
def save_mappings(document_id: str, body: MappingBody) -> dict[str, Any]:
    review = _require(document_id, "review.json", "review")
    data = _mock_or_404(mock_sources.load_data, body.dataSource)
    report = validate(body.fieldMappings, review["selectedElements"], data)
    config = _mapping_config(document_id, body.fieldMappings, review, body.dataSource)
    config["validation"] = {k: report[k] for k in ("valid", "errorCount", "warningCount")}
    storage.write_json(document_id, "mappings.json", config)
    return {"saved": True, "config": config, "validation": report}


@app.get("/api/documents/{document_id}/mappings/download")
def download_mappings(document_id: str) -> FileResponse:
    _require(document_id, "mappings.json", "mapping")
    meta = storage.read_json(document_id, "meta.json") or {}
    stem = os.path.splitext(meta.get("filename") or "document")[0]
    return FileResponse(storage.file_path(document_id, "mappings.json"), media_type="application/json",
                        filename=f"{stem}.mapping.json")


# --------------------------------------------------------------------------- steps 5 & 6: preview / generate

class DataBody(BaseModel):
    apiData: Any


def _render(document_id: str, data: Any, name: str, highlight: bool, require_valid: bool = False) -> dict[str, Any]:
    extraction = _require(document_id, "extraction.json", "extraction")
    review = _require(document_id, "review.json", "review")
    mappings = _require(document_id, "mappings.json", "mapping")["fieldMappings"]
    report = validate(mappings, review["selectedElements"], data)
    if require_valid and not report["valid"]:
        raise HTTPException(422, {"message": "Validation failed; fix the mappings first.", "validation": report})
    try:
        render = generate(storage.file_path(document_id, "original.pdf"), extraction, review["selectedElements"],
                          mappings, data, storage.file_path(document_id, name), highlight=highlight)
    except Exception as exc:
        raise HTTPException(500, f"PDF generation failed: {exc}") from exc
    for w in render["warnings"]:
        report["issues"].append({"fieldId": None, "label": "Rendering", "message": w, "severity": "warning"})
        report["warningCount"] += 1
    return {"validation": report, "render": render}


@app.post("/api/documents/{document_id}/preview")
def preview(document_id: str, body: DataBody) -> dict[str, Any]:
    result = _render(document_id, body.apiData, "preview.pdf", highlight=True)
    result["previewUrl"] = f"/api/documents/{document_id}/preview.pdf"
    return result


@app.get("/api/documents/{document_id}/preview.pdf")
def get_preview(document_id: str) -> FileResponse:
    return _pdf_response(document_id, "preview.pdf", "preview.pdf")


@app.post("/api/documents/{document_id}/generate")
def generate_final(document_id: str, body: DataBody) -> dict[str, Any]:
    result = _render(document_id, body.apiData, "generated.pdf", highlight=False, require_valid=True)
    result["generatedPdfUrl"] = f"/api/documents/{document_id}/generated.pdf"
    return result


@app.get("/api/documents/{document_id}/generated.pdf")
def get_generated(document_id: str) -> FileResponse:
    meta = _require(document_id, "meta.json", "upload")
    stem = os.path.splitext(meta["filename"])[0]
    return _pdf_response(document_id, "generated.pdf", f"{stem}-populated.pdf")
