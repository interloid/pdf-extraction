"""End-to-end tests: each wizard step's endpoint, plus a generation round-trip that
re-extracts the output to prove values land where the template text was."""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

import pymupdf as fitz
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ["PDF_WIZARD_DATA_DIR"] = tempfile.mkdtemp(prefix="pdfwizard-test-")

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from tools.make_sample_pdf import build  # noqa: E402

client = TestClient(app)


@pytest.fixture(scope="module")
def sample_pdf(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return build(tmp_path_factory.mktemp("fx") / "sample.pdf")


@pytest.fixture(scope="module")
def doc(sample_pdf: Path) -> dict:
    with open(sample_pdf, "rb") as fh:
        r = client.post("/api/documents", files={"file": ("sample.pdf", fh, "application/pdf")})
    assert r.status_code == 201, r.text
    meta = r.json()
    ex = client.post(f"/api/documents/{meta['documentId']}/extract")
    assert ex.status_code == 200, ex.text
    return {"id": meta["documentId"], "meta": meta, "extraction": ex.json()}


def el_by_text(extraction: dict, text: str, page: int = 0) -> dict:
    for el in extraction["pages"][page]["textElements"]:
        if el["text"].strip() == text:
            return el
    raise AssertionError(f"{text!r} not found on page {page}")


def classify(el: dict, classification: str, **extra) -> dict:
    keys = ("id", "page", "bbox", "origin", "text", "font", "size", "color", "flags", "direction")
    return {**{k: el[k] for k in keys}, "classification": classification, **extra}


# ---------------------------------------------------------------- step 1 & 2

def test_upload_rejects_non_pdf() -> None:
    r = client.post("/api/documents", files={"file": ("x.pdf", b"hello", "application/pdf")})
    assert r.status_code == 400


def test_upload_and_extraction_summary(doc: dict) -> None:
    assert doc["meta"]["pageCount"] == 4
    s = doc["extraction"]["summary"]
    assert s["totalPages"] == 4
    assert s["existingFormFields"] == 2
    assert s["totalTextElements"] >= 30
    assert "Invoice" in s["documentType"]
    assert client.get(f"/api/documents/{doc['id']}/file").content.startswith(b"%PDF")


def test_unknown_document_404() -> None:
    assert client.get("/api/documents/" + "0" * 32).status_code == 404
    assert client.get("/api/documents/../../etc").status_code == 404


# ---------------------------------------------------------------- steps 3-6 round trip

@pytest.fixture(scope="module")
def mapped(doc: dict) -> dict:
    ex = doc["extraction"]
    inv = el_by_text(ex, "INV-0000")
    issue = el_by_text(ex, "01/01/2026")
    customer = el_by_text(ex, "Customer Name")
    total = el_by_text(ex, "$0.00")  # first match is a table cell; pick the bold total instead
    total = next(e for e in ex["pages"][0]["textElements"] if e["text"] == "$0.00" and e["size"] == 11)
    cells = [el_by_text(ex, t) for t in ("Sample item",)] + [
        next(e for e in ex["pages"][0]["textElements"] if e["bbox"][1] == el_by_text(ex, "Sample item")["bbox"][1]
             and e["bbox"][0] == x) for x in (330.0, 390.0, 480.0)]
    second_row = [e for e in ex["pages"][0]["textElements"]
                  if abs(e["bbox"][1] - el_by_text(ex, "Second sample")["bbox"][1]) < 0.5]
    ref = el_by_text(ex, "REF-0000", page=1)
    placeholder = el_by_text(ex, "Placeholder Co", page=2)
    logo = el_by_text(ex, "LOGO HERE")
    manual_logo = {"id": "m-logo", "page": 0, "bbox": [460.0, 22.0, 590.0, 74.0], "text": "", "manual": True,
                   "classification": "dynamic", "label": "Logo"}

    selected = [
        classify(inv, "dynamic", label="Invoice No"),
        classify(issue, "dynamic", label="Issue date"),
        classify(customer, "dynamic", label="Customer"),
        classify(total, "dynamic", label="Total"),
        classify(ref, "dynamic", label="Reference"),
        classify(placeholder, "dynamic", label="Customer p3"),
        classify(logo, "replace", replacementText=""),
        manual_logo,
        *[classify(c, "table") for c in cells],
        *[classify(c, "replace", replacementText="") for c in second_row],
    ]
    r = client.put(f"/api/documents/{doc['id']}/review", json={"selectedElements": selected, "reviewed": True})
    assert r.status_code == 200, r.text

    widgets = {w["name"]: w for w in ex["formFields"]}
    mappings = [
        {"kind": "field", "fieldId": inv["id"], "source": "element", "label": "Invoice No", "page": 0,
         "fieldType": "text", "jsonPath": "invoice.number"},
        {"kind": "field", "fieldId": issue["id"], "source": "element", "label": "Issue date", "page": 0,
         "fieldType": "date", "jsonPath": "invoice.issueDate", "format": {"dateFormat": "DD MMM YYYY"}},
        {"kind": "field", "fieldId": customer["id"], "source": "element", "label": "Customer", "page": 0,
         "fieldType": "text", "jsonPath": "customer.name"},
        {"kind": "field", "fieldId": total["id"], "source": "element", "label": "Total", "page": 0,
         "fieldType": "currency", "jsonPath": "totals.total", "format": {"currency": "USD"}},
        {"kind": "field", "fieldId": ref["id"], "source": "element", "label": "Reference", "page": 1,
         "fieldType": "text", "jsonPath": "invoice.poNumber"},
        {"kind": "field", "fieldId": placeholder["id"], "source": "element", "label": "Customer p3", "page": 2,
         "fieldType": "text", "jsonPath": "customer.contact"},
        {"kind": "field", "fieldId": "m-logo", "source": "manual", "label": "Logo", "page": 0,
         "fieldType": "image", "jsonPath": "company.logo"},
        {"kind": "field", "fieldId": widgets["approved_by"]["id"], "source": "formField", "label": "Approved by",
         "page": 0, "fieldType": "text", "jsonPath": "approval.approvedBy", "required": False},
        {"kind": "field", "fieldId": widgets["approved"]["id"], "source": "formField", "label": "Approved",
         "page": 0, "fieldType": "checkbox", "jsonPath": "approval.approved", "required": False},
        {"kind": "table", "fieldId": "table-p0", "label": "Items", "page": 0, "jsonPath": "items", "columns": [
            {"fieldId": cells[0]["id"], "label": "Description", "jsonPath": "description", "fieldType": "text"},
            {"fieldId": cells[1]["id"], "label": "Qty", "jsonPath": "quantity", "fieldType": "number"},
            {"fieldId": cells[2]["id"], "label": "Unit", "jsonPath": "unitPrice", "fieldType": "currency"},
            {"fieldId": cells[3]["id"], "label": "Amount", "jsonPath": "amount", "fieldType": "currency"},
        ]},
    ]
    r = client.put(f"/api/documents/{doc['id']}/mappings", json={"fieldMappings": mappings})
    assert r.status_code == 200, r.text
    return {"validation": r.json()["validation"], "inv": inv, "ref": ref, "placeholder": placeholder,
            "cells": cells, "mappings": mappings}


def test_mapping_validation_passes(mapped: dict) -> None:
    v = mapped["validation"]
    assert v["valid"], v["issues"]


def test_mapping_validation_catches_bad_path(doc: dict, mapped: dict) -> None:
    bad = [dict(m) for m in mapped["mappings"]]
    bad[0]["jsonPath"] = "invoice.doesNotExist"
    r = client.put(f"/api/documents/{doc['id']}/mappings", json={"fieldMappings": bad})
    assert not r.json()["validation"]["valid"]
    client.put(f"/api/documents/{doc['id']}/mappings", json={"fieldMappings": mapped["mappings"]})


def test_preview_and_generate_round_trip(doc: dict, mapped: dict) -> None:
    data = client.get("/api/mock/data").json()
    pv = client.post(f"/api/documents/{doc['id']}/preview", json={"apiData": data})
    assert pv.status_code == 200, pv.text
    assert pv.json()["validation"]["valid"], pv.json()["validation"]["issues"]
    assert client.get(pv.json()["previewUrl"]).content.startswith(b"%PDF")

    gen = client.post(f"/api/documents/{doc['id']}/generate", json={"apiData": data})
    assert gen.status_code == 200, gen.text
    pdf_bytes = client.get(gen.json()["generatedPdfUrl"]).content
    out = fitz.open(stream=pdf_bytes, filetype="pdf")

    def words_in(page: fitz.Page, bbox: list[float], pad: float = 3) -> str:
        r = fitz.Rect(bbox) * page.derotation_matrix
        r.normalize()
        r = fitz.Rect(r.x0 - pad, r.y0 - pad, r.x1 + 200, r.y1 + pad)
        return page.get_text("text", clip=r)

    p0, p1, p2 = out[0], out[1], out[2]
    text0 = p0.get_text()
    # Values landed in the template slots; the sample text is gone; neighbours survived.
    assert "INV-2026-0142" in words_in(p0, mapped["inv"]["bbox"])
    assert "INV-0000" not in text0
    assert "Invoice No:" in text0 and "Bill To:" in text0
    assert "01 Dec 2026" in text0
    assert "Acme Corporation" in text0
    assert "$2,258.97" in text0
    # Repeating table: four rows rendered, sample rows removed.
    for s in ("Ergonomic office chair", "Standing desk frame", "Monitor arm, dual", "Installation service (hours)",
              "$349.50", "$756"):
        assert s in text0, s
    assert "Sample item" not in text0 and "Second sample" not in text0
    # Rotated page and offset MediaBox page.
    assert "PO-88412" in words_in(p1, mapped["ref"]["bbox"])
    assert "REF-0000" not in p1.get_text() and "Reference:" in p1.get_text()
    assert "Jane Doe" in words_in(p2, mapped["placeholder"]["bbox"])
    assert "Customer:" in p2.get_text()
    # AcroForm values filled and visible; image placed; background art kept.
    widgets = {w.field_name: w for w in p0.widgets()}
    assert widgets["approved_by"].field_value == "Michael Chen"
    assert widgets["approved"].field_value not in ("Off", "", False)
    assert len(p0.get_images()) >= 1
    assert len(p0.get_drawings()) >= len(fitz.open(str(ROOT.parent / "samples" / "sample-invoice.pdf"))[0].get_drawings()) - 1 \
        if (ROOT.parent / "samples" / "sample-invoice.pdf").exists() else True


def test_mapping_options_survive_save(doc: dict, mapped: dict) -> None:
    opts = [dict(m) for m in mapped["mappings"]]
    for m in opts:
        if m["kind"] == "table":
            m.update(clearSampleRows=False, expandRows=False)
        elif m.get("fieldType") == "image":
            m["format"] = {"imageFit": "cover", "imageArea": "element"}
    client.put(f"/api/documents/{doc['id']}/mappings", json={"fieldMappings": opts})
    saved = client.get(f"/api/documents/{doc['id']}/mappings").json()["fieldMappings"]
    table = next(m for m in saved if m["kind"] == "table")
    image = next(m for m in saved if m.get("fieldType") == "image")
    assert table["clearSampleRows"] is False and table["expandRows"] is False
    assert image["format"] == {"imageFit": "cover", "imageArea": "element"}
    client.put(f"/api/documents/{doc['id']}/mappings", json={"fieldMappings": mapped["mappings"]})


def test_generate_blocked_when_invalid(doc: dict, mapped: dict) -> None:
    r = client.post(f"/api/documents/{doc['id']}/generate", json={"apiData": {"invoice": {}}})
    assert r.status_code == 422
    assert client.get(f"/api/documents/{doc['id']}/mappings/download").json()["version"] == 1
