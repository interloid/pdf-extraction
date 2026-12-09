"""Repeating tables that grow past the template's rows, image placeholders and Unicode values.

Uses page 4 of the sample: a striped table with two sample rows, text below it and a large
"Image placeholder" box.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pymupdf as fitz
import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.extraction import extract  # noqa: E402
from app.generation import generate  # noqa: E402
from app.mock_data import mock_api_response  # noqa: E402
from tools.make_sample_pdf import build  # noqa: E402

PAGE = 3


@pytest.fixture(scope="module")
def setup(tmp_path_factory: pytest.TempPathFactory) -> dict:
    tmp = tmp_path_factory.mktemp("tbl")
    pdf = build(tmp / "sample.pdf")
    ex = extract(pdf, "t")
    els = ex["pages"][PAGE]["textElements"]

    def find(text: str) -> dict:
        return next(e for e in els if e["text"].strip() == text)

    first = find("Sample product")
    row = sorted([e for e in els if abs(e["bbox"][1] - first["bbox"][1]) < 0.5], key=lambda e: e["bbox"][0])
    assert len(row) == 4
    placeholder = find("Image placeholder")
    selected = [{**e, "classification": "table"} for e in row] + [{**placeholder, "classification": "dynamic"}]
    cols = [("description", "text", {}), ("quantity", "number", {}),
            ("unitPrice", "currency", {"currency": "INR"}), ("amount", "currency", {"currency": "INR"})]
    table = {"kind": "table", "fieldId": "t", "label": "Items", "page": PAGE, "jsonPath": "items",
             "columns": [{"fieldId": e["id"], "label": p, "jsonPath": p, "fieldType": t, "format": f}
                         for e, (p, t, f) in zip(row, cols)]}
    image = {"kind": "field", "fieldId": placeholder["id"], "source": "element", "label": "Logo", "page": PAGE,
             "fieldType": "image", "jsonPath": "company.logo"}
    return {"tmp": tmp, "pdf": pdf, "ex": ex, "row": row, "placeholder": placeholder,
            "selected": selected, "mappings": [table, image], "find": find}


def run(setup: dict, data: dict, name: str, mappings: list | None = None) -> tuple[fitz.Document, dict]:
    out = setup["tmp"] / name
    info = generate(setup["pdf"], setup["ex"], setup["selected"], mappings or setup["mappings"], data, out)
    return fitz.open(out), info


def spans(page: fitz.Page) -> list[tuple[str, fitz.Rect]]:
    res = []
    for b in page.get_text("dict")["blocks"]:
        for line in b.get("lines", []):
            for s in line["spans"]:
                if s["text"].strip():
                    res.append((s["text"], fitz.Rect(s["bbox"])))
    return res


def test_rows_added_with_template_design_and_no_overlap(setup: dict) -> None:
    data = mock_api_response()
    assert len(data["items"]) == 4  # template has 2 rows -> 2 must be added
    out, info = run(setup, data, "four.pdf")
    assert info["rowsAdded"] == 2
    assert out.page_count == 4
    page = out[PAGE]
    text = page.get_text()
    for item in data["items"]:
        assert item["description"] in text
    assert "Sample product" not in text and "Another product" not in text and "Rs 0.00\n" not in text.split("Subtotal")[0]

    # No two text spans overlap anywhere on the page.
    s = spans(page)
    for i in range(len(s)):
        for j in range(i + 1, len(s)):
            inter = s[i][1] & s[j][1]
            assert inter.is_empty or inter.get_area() < 2, (s[i][0], s[j][0])

    # Rows are evenly spaced (22pt) and the content below moved down by two rows.
    tops = sorted(r.y0 for t, r in s if t in [i["description"] for i in data["items"]])
    gaps = [round(b - a) for a, b in zip(tops, tops[1:])]
    assert gaps == [22, 22, 22], gaps
    orig_sub = setup["find"]("Subtotal:")["bbox"][1]
    new_sub = next(r.y0 for t, r in s if t.startswith("Subtotal"))
    assert abs((new_sub - orig_sub) - 44) < 1.5
    assert "Quotation footer" in text

    # The added rows repeat the stripe colours of the existing rows.
    stripe = (0xe0 / 255, 0xe7 / 255, 0xff / 255)
    fills = [d["rect"] for d in page.get_drawings()
             if d.get("fill") and all(abs(a - b) < 0.02 for a, b in zip(d["fill"], stripe))]
    row4_top = tops[3]
    assert any(r.y0 - 1 <= row4_top <= r.y1 for r in fills), "row 4 should be striped like row 2"


def test_rupee_symbol_renders(setup: dict) -> None:
    out, _ = run(setup, mock_api_response(), "rupee.pdf")
    text = out[PAGE].get_text()
    assert "₹" in text
    assert "�" not in text


def test_image_fills_placeholder_box(setup: dict) -> None:
    out, info = run(setup, mock_api_response(), "img.pdf")
    assert info["imagesPlaced"] == 1
    page = out[PAGE]
    rects = [page.get_image_rects(x[0])[0] for x in page.get_images()]
    assert rects
    r = max(rects, key=lambda r: r.get_area())
    # Box is 160 x 120; the text bbox is ~75 x 11. "contain" keeps the aspect ratio,
    # so one side should nearly fill the box.
    assert r.width > 140 or r.height > 105, r
    assert "Image placeholder" not in page.get_text()


def test_image_options(setup: dict) -> None:
    table, image = setup["mappings"]
    stretch = {**image, "format": {"imageFit": "stretch"}}
    out, _ = run(setup, mock_api_response(), "stretch.pdf", [table, stretch])
    r = max((out[PAGE].get_image_rects(x[0])[0] for x in out[PAGE].get_images()), key=lambda r: r.get_area())
    assert r.width > 140 and r.height > 105
    small = {**image, "format": {"imageArea": "element"}}
    out, _ = run(setup, mock_api_response(), "small.pdf", [table, small])
    r = max((out[PAGE].get_image_rects(x[0])[0] for x in out[PAGE].get_images()), key=lambda r: r.get_area())
    assert r.height < 20


def test_overflow_continues_on_new_page(setup: dict) -> None:
    data = mock_api_response()
    data["items"] = [{**data["items"][i % 4], "description": f"Line item {i + 1}"} for i in range(26)]
    out, info = run(setup, data, "many.pdf")
    assert out.page_count == 5
    assert any("new page" in w for w in info["warnings"])
    page, moved = out[PAGE].get_text(), out[PAGE + 1].get_text()
    # The page footer is anchored; content that followed the table continues on the new page.
    assert "Quotation footer" in page and "Quotation footer" not in moved
    assert "Subtotal" in moved and "Notes:" in moved and "Subtotal" not in page
    # Rows fill the page down to the footer, never over it.
    footer_top = next(r.y0 for t, r in spans(out[PAGE]) if t.startswith("Quotation footer"))
    last = max(r.y1 for t, r in spans(out[PAGE]) if t.startswith("Line item"))
    assert last < footer_top
    n = info["rowsAdded"] + 2
    assert 20 <= n < 26 and f"Line item {n}" in page and f"Line item {n + 1}" not in page
    assert any("did not fit" in w for w in info["warnings"])


def test_expansion_can_be_turned_off(setup: dict) -> None:
    table, image = setup["mappings"]
    out, info = run(setup, mock_api_response(), "noexp.pdf", [{**table, "expandRows": False}, image])
    assert info["rowsAdded"] == 0
    assert any("without adding space" in w for w in info["warnings"])
