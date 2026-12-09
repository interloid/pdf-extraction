"""PDF analysis with PyMuPDF (content) and pikepdf (document structure / AcroForm).

All coordinates returned to the frontend are in *visual* page space: points,
origin at the top-left of the page as displayed (rotation and CropBox applied),
which is exactly the space PDF.js renders in. Generation converts back.
"""
from __future__ import annotations

import re
from collections import Counter
from pathlib import Path
from typing import Any

import pikepdf
import pymupdf as fitz

MAX_DRAWINGS_PER_PAGE = 400  # drawings are summarised, not all shipped to the UI

WIDGET_TYPES = {
    fitz.PDF_WIDGET_TYPE_TEXT: "text",
    fitz.PDF_WIDGET_TYPE_CHECKBOX: "checkbox",
    fitz.PDF_WIDGET_TYPE_RADIOBUTTON: "radio",
    fitz.PDF_WIDGET_TYPE_COMBOBOX: "combobox",
    fitz.PDF_WIDGET_TYPE_LISTBOX: "listbox",
    fitz.PDF_WIDGET_TYPE_BUTTON: "button",
    fitz.PDF_WIDGET_TYPE_SIGNATURE: "signature",
}

# Value patterns used to suggest which text is probably variable data.
PATTERNS: list[tuple[str, str, re.Pattern[str]]] = [
    ("placeholder", "text", re.compile(r"(\{\{.+?\}\}|\[\[.+?\]\]|<<.+?>>|_{4,})")),
    ("date", "date", re.compile(
        r"\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|"
        r"\d{1,2}\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{4}|"
        r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2},\s*\d{4})\b", re.I)),
    ("currency", "currency", re.compile(r"^\s*[-(]?\s*([$€£¥₹]|USD|EUR|GBP|INR)\s?\d[\d,]*(\.\d+)?\)?\s*$|^\s*\d[\d,]*\.\d{2}\s*([$€£¥₹]|USD|EUR|GBP|INR)?\s*$")),
    ("email", "text", re.compile(r"^[\w.+-]+@[\w-]+\.[\w.]+$")),
    ("number", "number", re.compile(r"^\s*[#№]?\s*\d[\d,]*(\.\d+)?\s*%?\s*$")),
    ("identifier", "text", re.compile(r"^[A-Z]{2,5}[-/]?\d[\w-]{2,}$")),
]

DOC_KEYWORDS = {
    "Invoice": ["invoice", "bill to", "amount due", "subtotal"],
    "Receipt": ["receipt", "paid", "payment received"],
    "Purchase order": ["purchase order", "p.o.", "ship to"],
    "Statement": ["statement", "balance", "opening balance"],
    "Contract": ["agreement", "contract", "hereby", "party"],
    "Certificate": ["certificate", "certify", "awarded"],
    "Application form": ["application", "applicant", "signature"],
    "Report": ["report", "summary", "findings"],
}


def color_to_hex(value: int | None) -> str:
    value = int(value or 0)
    return f"#{(value >> 16) & 255:02x}{(value >> 8) & 255:02x}{value & 255:02x}"


def rgb_tuple_to_hex(rgb: Any) -> str | None:
    if not rgb:
        return None
    if len(rgb) == 1:  # gray
        rgb = (rgb[0], rgb[0], rgb[0])
    if len(rgb) == 4:  # cmyk -> rough rgb
        c, m, y, k = rgb
        rgb = ((1 - c) * (1 - k), (1 - m) * (1 - k), (1 - y) * (1 - k))
    return "#" + "".join(f"{max(0, min(255, round(c * 255))):02x}" for c in rgb[:3])


def _visual(rect: fitz.Rect, page: fitz.Page) -> list[float]:
    r = fitz.Rect(rect) * page.rotation_matrix
    r.normalize()
    return [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)]


def _visual_point(pt: Any, page: fitz.Page) -> list[float]:
    p = fitz.Point(pt) * page.rotation_matrix
    return [round(p.x, 2), round(p.y, 2)]


def _flags_from_name(name: str, flags: int = 0) -> dict[str, bool]:
    name = name.lower()
    return {
        "bold": bool(flags & fitz.TEXT_FONT_BOLD) or "bold" in name or "black" in name or "heavy" in name,
        "italic": bool(flags & fitz.TEXT_FONT_ITALIC) or "italic" in name or "oblique" in name,
        "serif": bool(flags & fitz.TEXT_FONT_SERIFED) or any(s in name for s in ("times", "serif", "georgia", "garamond"))
        and "sans" not in name,
        "mono": bool(flags & fitz.TEXT_FONT_MONOSPACED) or any(s in name for s in ("courier", "mono", "consol")),
    }


_TYPE3_NAME = re.compile(r"^Type3 \((\d+) 0 R\)$")

# PDF FontDescriptor /Flags bits (PDF 32000-1, table 123).
_FD_FIXED_PITCH, _FD_SERIF, _FD_ITALIC, _FD_FORCE_BOLD = 1, 2, 64, 1 << 18


def type3_style(doc: fitz.Document, font_name: str | None) -> dict[str, bool] | None:
    """Style flags for a span whose font PyMuPDF reports as "Type3 (<xref> 0 R)".

    Type3 fonts have no usable name, so PyMuPDF reports every style flag as off. PDFium
    (Chrome's "Save as PDF") writes all fonts this way, but it still records the real
    face in the font's /FontDescriptor (e.g. /FontName /NotoSans-Bold, /FontWeight 700,
    /Flags with the fixed-pitch bit). Returns None when the name isn't a Type3 reference
    or the font has no descriptor.
    """
    m = _TYPE3_NAME.match(font_name or "")
    if not m:
        return None
    try:
        kind, ref = doc.xref_get_key(int(m.group(1)), "FontDescriptor")
        if kind != "xref":
            return None
        fd = int(ref.split()[0])

        def key(k: str) -> str:
            kind, value = doc.xref_get_key(fd, k)
            return value if kind != "null" else ""

        real_name = key("FontName").lstrip("/")
        family = key("FontFamily").strip("()")
        bits = int(float(key("Flags") or 0))
        weight = float(key("FontWeight") or 0)
        italic_angle = float(key("ItalicAngle") or 0)
    except (ValueError, RuntimeError, IndexError):
        return None
    style = _flags_from_name(f"{real_name} {family}")
    style["bold"] = style["bold"] or weight >= 600 or bool(bits & _FD_FORCE_BOLD)
    style["italic"] = style["italic"] or italic_angle != 0 or bool(bits & _FD_ITALIC)
    style["mono"] = style["mono"] or bool(bits & _FD_FIXED_PITCH)
    style["serif"] = (style["serif"] or bool(bits & _FD_SERIF)) and not style["mono"]
    return style


def _font_flags(span: dict[str, Any], doc: fitz.Document | None = None) -> dict[str, bool]:
    flags = _flags_from_name(span.get("font", ""), span.get("flags", 0))
    t3 = type3_style(doc, span.get("font")) if doc is not None else None
    return {k: flags[k] or t3[k] for k in flags} if t3 else flags


def _structure_info(path: Path) -> dict[str, Any]:
    """Document-level facts that PyMuPDF does not expose directly, read with pikepdf."""
    info: dict[str, Any] = {"hasAcroForm": False, "acroFormFieldCount": 0, "hasXfa": False,
                            "needAppearances": False, "pdfVersion": None, "isLinearized": False}
    with pikepdf.open(path) as pdf:
        info["pdfVersion"] = pdf.pdf_version
        info["isLinearized"] = bool(pdf.is_linearized)
        acro = pdf.Root.get("/AcroForm")
        if acro is not None:
            info["hasAcroForm"] = True
            info["hasXfa"] = "/XFA" in acro
            info["needAppearances"] = bool(acro.get("/NeedAppearances", False))

            def count(fields: Any, depth: int = 0) -> int:
                total = 0
                for f in fields:
                    kids = f.get("/Kids")
                    # A field with kids that themselves have /T is a non-terminal node.
                    if kids is not None and depth < 20 and any("/T" in k for k in kids):
                        total += count(kids, depth + 1)
                    else:
                        total += 1
                return total

            info["acroFormFieldCount"] = count(acro.get("/Fields", []))
    return info


def _suggest(elements: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Heuristically flag text elements that look like variable data."""
    suggestions: list[dict[str, Any]] = []
    by_line: dict[tuple[int, int, int], list[dict[str, Any]]] = {}
    for el in elements:
        by_line.setdefault((el["page"], el["block"], el["line"]), []).append(el)

    for el in elements:
        text = el["text"].strip()
        if not text:
            continue
        reason, ftype = None, "text"
        for name, typ, pattern in PATTERNS:
            if pattern.search(text) if name in ("placeholder", "date") else pattern.match(text):
                reason, ftype = name, typ
                break
        label = None
        siblings = by_line[(el["page"], el["block"], el["line"])]
        idx = siblings.index(el)
        if idx > 0 and siblings[idx - 1]["text"].strip().endswith(":"):
            label = siblings[idx - 1]["text"].strip().rstrip(":")
            reason = reason or "label-value"
        horizontal = (el["bbox"][2] - el["bbox"][0]) >= (el["bbox"][3] - el["bbox"][1]) * 0.8 or len(text) < 3
        if not label and horizontal:
            # Look for a "Label:" element immediately to the left on the same visual row.
            for other in elements:
                if other["page"] != el["page"] or other is el:
                    continue
                ot = other["text"].strip()
                if ot.endswith(":") and abs(other["bbox"][1] - el["bbox"][1]) < 3 and 0 <= el["bbox"][0] - other["bbox"][2] < 120:
                    label = ot.rstrip(":")
                    reason = reason or "label-value"
                    break
        if reason:
            suggestions.append({"elementId": el["id"], "reason": reason, "suggestedType": ftype,
                                "suggestedLabel": label or text[:40]})
    return suggestions


def _document_type(full_text: str, structure: dict[str, Any], text_count: int, pages: list[dict[str, Any]]) -> str:
    lower = full_text.lower()
    scores = {k: sum(lower.count(w) for w in words) for k, words in DOC_KEYWORDS.items()}
    category, score = max(scores.items(), key=lambda kv: kv[1])
    category = category if score > 0 else "General document"

    if structure["hasXfa"]:
        kind = "XFA form"
    elif structure["acroFormFieldCount"] > 0:
        kind = "Fillable AcroForm"
    else:
        image_heavy = sum(
            1 for p in pages
            if p["images"] and max((i["bbox"][2] - i["bbox"][0]) * (i["bbox"][3] - i["bbox"][1]) for i in p["images"])
            > 0.5 * p["width"] * p["height"]
        )
        if text_count < 5 * len(pages) and image_heavy:
            kind = "Scanned (image-based)"
        elif image_heavy:
            kind = "Mixed text and scanned"
        else:
            kind = "Digital text PDF"
    return f"{category} · {kind}"


def extract(path: Path, document_id: str) -> dict[str, Any]:
    structure = _structure_info(path)
    doc = fitz.open(path)
    if doc.needs_pass:
        raise ValueError("The PDF is password protected.")

    pages: list[dict[str, Any]] = []
    all_text: list[dict[str, Any]] = []
    fonts: dict[str, dict[str, Any]] = {}
    form_fields: list[dict[str, Any]] = []
    full_text_parts: list[str] = []
    totals = Counter()

    for pno, page in enumerate(doc):
        text_elements: list[dict[str, Any]] = []
        raw = page.get_text("dict", flags=fitz.TEXT_PRESERVE_WHITESPACE | fitz.TEXT_MEDIABOX_CLIP)
        for b_idx, block in enumerate(raw["blocks"]):
            if block.get("type") != 0:
                continue
            for l_idx, line in enumerate(block["lines"]):
                direction = line.get("dir", (1, 0))
                for s_idx, span in enumerate(line["spans"]):
                    if not span["text"].strip():
                        continue
                    el = {
                        "id": f"p{pno}-b{b_idx}-l{l_idx}-s{s_idx}",
                        "page": pno,
                        "block": b_idx,
                        "line": l_idx,
                        "text": span["text"],
                        "bbox": _visual(fitz.Rect(span["bbox"]), page),
                        "origin": _visual_point(span["origin"], page),
                        "font": span["font"],
                        "size": round(span["size"], 2),
                        "color": color_to_hex(span["color"]),
                        "ascender": round(span.get("ascender", 0.9), 3),
                        "descender": round(span.get("descender", -0.2), 3),
                        "flags": _font_flags(span, doc),
                        "direction": [round(direction[0], 3), round(direction[1], 3)],
                    }
                    text_elements.append(el)
                    full_text_parts.append(span["text"])

        images = []
        for info in page.get_image_info(xrefs=True):
            images.append({
                "id": f"p{pno}-img{len(images)}",
                "xref": info.get("xref", 0),
                "bbox": _visual(fitz.Rect(info["bbox"]), page),
                "width": info.get("width"),
                "height": info.get("height"),
                "colorspace": info.get("cs-name") or info.get("colorspace"),
            })

        drawings_raw = page.get_drawings()
        drawings = []
        for d in drawings_raw[:MAX_DRAWINGS_PER_PAGE]:
            drawings.append({
                "bbox": _visual(fitz.Rect(d["rect"]), page),
                "type": d.get("type"),
                "stroke": rgb_tuple_to_hex(d.get("color")),
                "fill": rgb_tuple_to_hex(d.get("fill")),
                "width": d.get("width"),
            })

        widgets = []
        for w in page.widgets() or []:
            field = {
                "id": f"w-p{pno}-x{w.xref}",
                "page": pno,
                "xref": w.xref,
                "name": w.field_name,
                "label": w.field_label or w.field_name,
                "type": WIDGET_TYPES.get(w.field_type, w.field_type_string.lower()),
                "value": w.field_value if not isinstance(w.field_value, bool) else str(w.field_value),
                "bbox": _visual(w.rect, page),
                "onState": (w.on_state() if w.field_type in (fitz.PDF_WIDGET_TYPE_CHECKBOX, fitz.PDF_WIDGET_TYPE_RADIOBUTTON) else None),
                "choices": w.choice_values if w.field_type in (fitz.PDF_WIDGET_TYPE_COMBOBOX, fitz.PDF_WIDGET_TYPE_LISTBOX) else None,
                "fontSize": w.text_fontsize,
                "readOnly": bool(w.field_flags & 1),
            }
            widgets.append(field)
            form_fields.append(field)

        for f in page.get_fonts(full=True):
            # (xref, ext, type, basefont, name, encoding, referencer)
            xref, ext, ftype, basefont = f[0], f[1], f[2], f[3]
            basefont = basefont or f"Unnamed {ftype} font (xref {xref})"
            entry = fonts.setdefault(basefont, {
                "name": basefont, "type": ftype, "embedded": ext not in ("n/a", ""), "subset": "+" in basefont[:7],
                "xref": xref, "pages": [],
            })
            if pno not in entry["pages"]:
                entry["pages"].append(pno)

        totals["text"] += len(text_elements)
        totals["images"] += len(images)
        totals["drawings"] += len(drawings_raw)
        all_text.extend(text_elements)
        pages.append({
            "index": pno,
            "width": round(page.rect.width, 2),
            "height": round(page.rect.height, 2),
            "rotation": page.rotation,
            "mediabox": [round(v, 2) for v in page.mediabox],
            "textElements": text_elements,
            "images": images,
            "drawings": drawings,
            "drawingCount": len(drawings_raw),
            "formFields": widgets,
        })

    suggestions = _suggest(all_text)
    doc_type = _document_type(" ".join(full_text_parts), structure, totals["text"], pages)
    meta = doc.metadata or {}
    page_count = doc.page_count
    doc.close()

    return {
        "documentId": document_id,
        "status": "complete",
        "summary": {
            "totalPages": page_count,
            "totalTextElements": totals["text"],
            "totalImages": totals["images"],
            "totalDrawings": totals["drawings"],
            "totalDetectedFields": len(suggestions) + len(form_fields),
            "existingFormFields": len(form_fields),
            "documentType": doc_type,
            "fontCount": len(fonts),
        },
        "structure": structure,
        "metadata": {k: meta.get(k) for k in ("title", "author", "subject", "creator", "producer", "format")},
        "pages": pages,
        "fonts": sorted(fonts.values(), key=lambda f: f["name"]),
        "formFields": form_fields,
        "detectedFields": suggestions,
        "warnings": (["Document appears to be scanned; text can only be added with manual fields."]
                     if "Scanned" in doc_type else []),
    }
