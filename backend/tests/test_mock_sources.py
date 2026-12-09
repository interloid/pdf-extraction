"""Mock GET API sources: listing, data, schema, and mapping validation against the chosen source."""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ.setdefault("PDF_WIZARD_DATA_DIR", tempfile.mkdtemp(prefix="pdfwizard-test-"))

from fastapi.testclient import TestClient  # noqa: E402

from app import mock_sources  # noqa: E402
from app.main import app  # noqa: E402
from tools.make_sample_pdf import build  # noqa: E402

client = TestClient(app)


def test_sources_list_builtin_and_file_sources() -> None:
    body = client.get("/api/mock/sources").json()
    assert body["default"] == "invoice"
    ids = {s["id"]: s for s in body["sources"]}
    assert ids["invoice"]["builtin"] and not ids["invoice"]["hasSchema"]
    ce = ids["commercial_evaluation"]
    assert ce["hasSchema"] and not ce["builtin"]
    assert ce["title"] == "Commercial Evaluation Report data"  # taken from the schema's title


def test_data_and_schema_endpoints() -> None:
    assert client.get("/api/mock/data").json()["invoice"]["number"] == "INV-2026-0142"  # default stays the invoice
    ce = client.get("/api/mock/data", params={"source": "commercial_evaluation"}).json()
    assert ce["job"]["number"] == "SV260541"
    schema = client.get("/api/mock/schema", params={"source": "commercial_evaluation"}).json()
    assert "job" in schema["properties"]
    assert client.get("/api/mock/schema", params={"source": "invoice"}).status_code == 404
    assert client.get("/api/mock/data", params={"source": "nope"}).status_code == 404
    assert client.get("/api/mock/data", params={"source": "../app/main"}).status_code == 404


def test_new_files_are_discovered_without_restart(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(mock_sources, "MOCK_DIR", tmp_path)
    (tmp_path / "purchase_order.json").write_text(json.dumps({"po": {"number": "PO-1"}}), encoding="utf-8")
    (tmp_path / "broken.json").write_text("{not json", encoding="utf-8")
    ids = [s["id"] for s in client.get("/api/mock/sources").json()["sources"]]
    assert ids == ["invoice", "broken", "purchase_order"]
    assert client.get("/api/mock/data", params={"source": "purchase_order"}).json() == {"po": {"number": "PO-1"}}
    assert client.get("/api/mock/data", params={"source": "broken"}).status_code == 500


def test_mapping_is_validated_against_the_chosen_source(tmp_path: Path) -> None:
    pdf = build(tmp_path / "sample.pdf")
    with open(pdf, "rb") as fh:
        doc_id = client.post("/api/documents", files={"file": ("s.pdf", fh, "application/pdf")}).json()["documentId"]
    ex = client.post(f"/api/documents/{doc_id}/extract").json()
    el = next(e for e in ex["pages"][0]["textElements"] if e["text"].strip() == "INV-0000")
    keys = ("id", "page", "bbox", "origin", "text", "font", "size", "color", "flags", "direction")
    review = [{**{k: el[k] for k in keys}, "classification": "dynamic"}]
    assert client.put(f"/api/documents/{doc_id}/review", json={"selectedElements": review, "reviewed": True}).status_code == 200
    mapping = [{"kind": "field", "fieldId": el["id"], "source": "element", "label": "Job number", "page": 0,
                "fieldType": "text", "jsonPath": "job.number", "required": True}]

    ok = client.put(f"/api/documents/{doc_id}/mappings",
                    json={"fieldMappings": mapping, "dataSource": "commercial_evaluation"}).json()
    assert ok["validation"]["valid"], ok["validation"]["issues"]
    assert ok["config"]["dataSource"] == {"method": "GET", "url": "/api/mock/data?source=commercial_evaluation",
                                          "source": "commercial_evaluation"}

    # The same path does not exist in the invoice sample, which is still the default.
    bad = client.put(f"/api/documents/{doc_id}/mappings", json={"fieldMappings": mapping}).json()
    assert not bad["validation"]["valid"]
    assert client.put(f"/api/documents/{doc_id}/mappings",
                      json={"fieldMappings": mapping, "dataSource": "nope"}).status_code == 404

    data = client.get("/api/mock/data", params={"source": "commercial_evaluation"}).json()
    client.put(f"/api/documents/{doc_id}/mappings", json={"fieldMappings": mapping, "dataSource": "commercial_evaluation"})
    gen = client.post(f"/api/documents/{doc_id}/generate", json={"apiData": data})
    assert gen.status_code == 200, gen.text
    import pymupdf as fitz
    out = fitz.open(stream=client.get(gen.json()["generatedPdfUrl"]).content, filetype="pdf")
    assert "SV260541" in out[0].get_text() and "INV-0000" not in out[0].get_text()
