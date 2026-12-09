"""Populate the original PDF with mapped data.

Pipeline (the original file is the base; nothing is re-typeset):
  1. PyMuPDF  - fill existing AcroForm widgets, remove template/sample text that will be
                replaced (text-only redaction: images, vector art and backgrounds survive),
                place image fields inside their placeholder shapes.
  2. ReportLab - draw every new text value on a transparent overlay page, using the
                original element's size, colour and closest font (the embedded font itself
                when the PDF ships it un-subsetted, a Unicode system font for e.g. ₹).
  3. pikepdf  - stamp the overlay onto each page; then, for repeating tables with more
                data rows than the template has, open up space: the page is redrawn as a
                form XObject in clipped slices - content below the table moves down, extra
                rows reuse the design of existing rows, overflow continues on a new page -
                and the new rows' text is stamped in a second overlay.

Coordinates arrive in *visual* space (top-left origin, rotation applied, as PDF.js shows
them). `_Transform` converts them to the page's PDF user space.
"""
from __future__ import annotations

import io
import math
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pikepdf
import pymupdf as fitz
from reportlab.lib.colors import Color, HexColor
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas as rl_canvas

from .mapping import MISSING, format_value, load_image_bytes, resolve, to_bool
from .extraction import type3_style

HIGHLIGHT = {
    "mapped": Color(0.13, 0.65, 0.35, alpha=0.18),
    "replaced": Color(0.15, 0.39, 0.92, alpha=0.18),
    "missing": Color(0.86, 0.15, 0.15, alpha=0.28),
}
HIGHLIGHT_STROKE = {
    "mapped": Color(0.13, 0.65, 0.35, alpha=0.9),
    "replaced": Color(0.15, 0.39, 0.92, alpha=0.9),
    "missing": Color(0.86, 0.15, 0.15, alpha=0.9),
}

# Fonts with wide Unicode coverage, tried in order when a value has characters the
# standard 14 PDF fonts (WinAnsi) cannot show, e.g. ₹ or non-Latin scripts.
UNICODE_FONTS = [
    ("C:/Windows/Fonts/arial.ttf", "C:/Windows/Fonts/arialbd.ttf"),
    ("C:/Windows/Fonts/segoeui.ttf", "C:/Windows/Fonts/seguisb.ttf"),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
    ("/usr/share/fonts/dejavu/DejaVuSans.ttf", "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"),
    ("/System/Library/Fonts/Supplemental/Arial Unicode.ttf", None),
    ("/Library/Fonts/Arial Unicode.ttf", None),
]


@dataclass
class TextOp:
    page: int
    bbox: list[float]                # visual rect of the area being filled
    origin: list[float]              # visual baseline start
    text: str
    size: float
    color: str
    font: str                        # ReportLab font name
    max_width: float
    direction: tuple[float, float] | None = None  # unrotated text direction (from extraction)
    status: str = "mapped"           # mapped | replaced | missing
    zapf: bool = False               # draw a check mark glyph
    late: bool = False               # drawn after table expansion (new table rows)
    t3: "Type3Font | None" = None    # draw with the original Type3 glyphs instead of `font`
    tc: float = 0.0                  # letter-spacing (PDF Tc) measured on the original, Type3 path only


@dataclass
class ImageOp:
    page: int
    rect: list[float]                # visual target rect
    data: bytes
    fit: str = "contain"             # contain | cover | stretch


@dataclass
class TableExpansion:
    """Space to open below a table so extra rows can be added in the template's design."""
    page: int
    cut: float                       # visual y: content from here ...
    stop: float                      # ... to here moves down; content below `stop` stays put
    extra: float                     # visual points inserted
    tx0: float
    tx1: float
    copies: list[tuple[float, float, float]]  # (source band y0, y1, dy) row designs to repeat
    continuation: bool               # content pushed off the page goes to a new page
    top_margin: float


@dataclass
class Plan:
    text_ops: list[TextOp] = field(default_factory=list)
    redactions: dict[int, list[list[float]]] = field(default_factory=dict)
    images: list[ImageOp] = field(default_factory=list)
    widget_values: dict[int, Any] = field(default_factory=dict)       # xref -> value
    highlights: list[tuple[int, list[float], str, bool]] = field(default_factory=list)  # (page, bbox, status, late)
    expansions: list[TableExpansion] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    def redact(self, page: int, bbox: list[float]) -> None:
        self.redactions.setdefault(page, []).append(bbox)


# --------------------------------------------------------------------------- fonts

def _winansi(text: str) -> bool:
    try:
        text.encode("cp1252")
        return True
    except UnicodeEncodeError:
        return False


class Type3Font:
    """A Type3 font of the original PDF, reused to draw new values with the template's own glyphs.

    Type3 glyphs are small drawings stored in the PDF, so a value whose characters all exist
    in the (subset) font can be drawn exactly like the original text. Built from the font's
    ToUnicode CMap and /Differences; codes that point at the "missing glyph" placeholder
    are left out, so `covers()` is only true when every character really exists.
    """

    def __init__(self, xref: int, codes: dict[str, int], widths: dict[int, float]):
        self.xref = xref
        self.codes = codes          # unicode char -> single-byte code
        self.widths = widths        # code -> advance in text space per 1 pt of font size
        self.resource = f"WZT3x{xref}"

    def covers(self, text: str) -> bool:
        return bool(text) and all(ch in self.codes for ch in text)

    def width(self, text: str, size: float, tc: float = 0.0) -> float:
        return sum(self.widths.get(self.codes[ch], 0.0) for ch in text) * size + tc * max(0, len(text) - 1)

    def tracking(self, original: str, box_width: float, size: float) -> float:
        """Letter-spacing of the original text: its drawn width minus the glyphs' own widths,
        per gap between characters (CSS letter-spacing, as PDFium writes it)."""
        if len(original) < 2 or not self.covers(original):
            return 0.0
        tc = (box_width - self.width(original, size)) / (len(original) - 1)
        return tc if 0.02 <= abs(tc) <= size * 0.25 else 0.0

    def hex(self, text: str) -> str:
        return "".join(f"{self.codes[ch]:02X}" for ch in text)

    @classmethod
    def load(cls, doc: fitz.Document, font_name: str | None) -> "Type3Font | None":
        m = re.match(r"^Type3 \((\d+) 0 R\)$", font_name or "")
        if not m:
            return None
        xref = int(m.group(1))
        try:
            def value(key: str) -> str:
                kind, v = doc.xref_get_key(xref, key)
                if kind == "xref":  # indirect object: read it
                    return doc.xref_object(int(v.split()[0]))
                return v if kind != "null" else ""

            def numbers(raw: str) -> list[float]:
                return [float(x) for x in re.findall(r"-?\d*\.?\d+", raw)]

            matrix = numbers(value("FontMatrix"))
            if len(matrix) != 6 or matrix[1] or matrix[2] or not matrix[0]:
                return None  # skewed or rotated glyph space: not worth the risk
            first = int(float(value("FirstChar") or 0))
            widths_raw = numbers(value("Widths"))

            # PyMuPDF may return the array compactly ("[0/g0/g0/g3...]"), so tokenize properly.
            diff_tokens = re.findall(r"/[^\s/\[\]<>()]+|-?\d+(?:\.\d+)?", value("Encoding/Differences"))
            glyph_of: dict[int, str] = {}
            code = 0
            for tok in diff_tokens:
                if not tok.startswith("/"):
                    code = int(float(tok))
                else:
                    glyph_of[code] = tok
                    code += 1
            # The placeholder for characters the subset lacks is mapped from many codes.
            uses: dict[str, int] = {}
            for g in glyph_of.values():
                uses[g] = uses.get(g, 0) + 1
            missing = {g for g, n in uses.items() if n > 2} | {"/.notdef"}

            kind, tu = doc.xref_get_key(xref, "ToUnicode")
            if kind != "xref":
                return None
            cmap = doc.xref_stream(int(tu.split()[0])).decode("latin-1")
        except (ValueError, RuntimeError, IndexError):
            return None

        to_uni: dict[int, str] = {}
        for block in re.findall(r"beginbfchar(.*?)endbfchar", cmap, re.S):
            for a, b in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
                if len(b) == 4:
                    to_uni[int(a, 16)] = chr(int(b, 16))
        for block in re.findall(r"beginbfrange(.*?)endbfrange", cmap, re.S):
            for a, b, u in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
                if len(u) == 4:
                    for i in range(int(a, 16), int(b, 16) + 1):
                        to_uni[i] = chr(int(u, 16) + i - int(a, 16))

        codes: dict[str, int] = {}
        widths: dict[int, float] = {}
        for c, g in glyph_of.items():
            ch = to_uni.get(c)
            if ch is None or ch == "\ufffd" or g in missing or c > 255 or not 0 <= c - first < len(widths_raw):
                continue
            codes.setdefault(ch, c)
            widths[c] = widths_raw[c - first] * abs(matrix[0])
        return cls(xref, codes, widths) if codes else None


class FontResolver:
    """Pick a ReportLab font for an extracted span, reusing embedded TrueType fonts when possible."""

    def __init__(self, doc: fitz.Document, fonts: list[dict[str, Any]]):
        self.doc = doc
        self.by_name = {self._clean(f["name"]): f for f in fonts}
        self.registered: dict[str, str] = {}
        self.unicode: dict[bool, str | None] = {}
        self.type3_fonts: dict[str, Type3Font | None] = {}

    def type3(self, font_name: str | None) -> Type3Font | None:
        """The original Type3 font behind `font_name`, if it can be reused (see Type3Font)."""
        key = font_name or ""
        if key not in self.type3_fonts:
            self.type3_fonts[key] = Type3Font.load(self.doc, font_name)
        return self.type3_fonts[key]

    @staticmethod
    def _clean(name: str) -> str:
        return re.sub(r"^[A-Z]{6}\+", "", name or "")

    def standard(self, flags: dict[str, bool] | None) -> str:
        flags = flags or {}
        bold, italic = flags.get("bold"), flags.get("italic")
        if flags.get("mono"):
            base, b, i, bi = "Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"
        elif flags.get("serif"):
            base, b, i, bi = "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"
        else:
            base, b, i, bi = "Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"
        return bi if bold and italic else b if bold else i if italic else base

    @staticmethod
    def covers(font: str, text: str) -> bool:
        f = pdfmetrics.getFont(font)
        face = getattr(f, "face", None)
        if face is not None and hasattr(face, "charToGlyph"):
            return all(ord(ch) in face.charToGlyph for ch in text if not ch.isspace())
        return _winansi(text)

    def unicode_font(self, bold: bool) -> str | None:
        if bold in self.unicode:
            return self.unicode[bold]
        chosen = None
        for regular, bold_path in UNICODE_FONTS:
            path = bold_path if bold and bold_path and os.path.exists(bold_path) else regular
            if not os.path.exists(path):
                continue
            name = "uni_" + re.sub(r"\W", "_", os.path.basename(path))
            try:
                if name not in pdfmetrics.getRegisteredFontNames():
                    pdfmetrics.registerFont(TTFont(name, path))
                chosen = name
                break
            except Exception:
                continue
        self.unicode[bold] = chosen
        return chosen

    def _embedded(self, font_name: str | None) -> str | None:
        info = self.by_name.get(self._clean(font_name or ""))
        if not info or info.get("subset") or not info.get("embedded"):
            return None
        key = self._clean(info["name"])
        if key in self.registered:
            return self.registered[key] or None
        try:
            _name, ext, _type, buffer = self.doc.extract_font(info["xref"])
            if ext != "ttf" or not buffer:
                raise ValueError("not a TrueType font")
            rl_name = "emb_" + re.sub(r"\W", "_", key)
            pdfmetrics.registerFont(TTFont(rl_name, io.BytesIO(buffer)))
            self.registered[key] = rl_name
            return rl_name
        except Exception:  # broken/unsupported embedded font -> fall back
            self.registered[key] = ""
            return None

    def resolve(self, font_name: str | None, flags: dict[str, bool] | None, text: str) -> str:
        # Type3 fonts carry no style flags; read their FontDescriptor instead. This also fixes
        # documents analysed before extraction learned to do this (their flags are all false).
        t3 = type3_style(self.doc, font_name)
        if t3:
            flags = {k: bool((flags or {}).get(k)) or v for k, v in t3.items()}
        for candidate in (self._embedded(font_name), self.standard(flags)):
            if candidate and self.covers(candidate, text):
                return candidate
        uni = self.unicode_font(bool((flags or {}).get("bold")))
        return uni or self.standard(flags)


def string_width(text: str, font: str, size: float) -> float:
    return pdfmetrics.stringWidth(text, font, size)


def fit_text(text: str, font: str, size: float, max_width: float) -> tuple[str, float]:
    """Decide how a value that may be wider than its slot is drawn. Returns (text, font_size)."""
    if max_width <= 0 or string_width(text, font, size) <= max_width:
        return text, size
    # Shrink down to 70% of the original size, then truncate with an ellipsis.
    min_size = size * 0.7
    shrunk = size * max_width / string_width(text, font, size)
    if shrunk >= min_size:
        return text, round(shrunk, 2)
    # Still too wide at the minimum size: truncate with an ellipsis so the value
    # never runs into neighbouring text (e.g. the next table column).
    while text and string_width(text + "…", font, min_size) > max_width:
        text = text[:-1]
    return text.rstrip() + "…", min_size


def t3_fit(font: "Type3Font", text: str, size: float, max_width: float, tc: float = 0.0) -> float | None:
    """Font size for drawing `text` with a Type3 font, or None when it would need truncating
    (the subset has no "…" glyph), in which case the standard-font path is used instead.
    Letter-spacing shrinks along with the size."""
    width = font.width(text, size, tc)
    if max_width <= 0 or width <= max_width:
        return size
    shrunk = size * max_width / width
    return shrunk if shrunk >= size * 0.7 else None


# --------------------------------------------------------------------------- geometry

class _Transform:
    """visual (top-left, rotated) point -> overlay coordinates (PDF user space minus MediaBox origin)."""

    def __init__(self, page: fitz.Page, mediabox: list[float]):
        self.m = page.derotation_matrix * ~page.transformation_matrix
        self.derot = page.derotation_matrix
        self.inv_tm = ~page.transformation_matrix
        self.ox, self.oy = float(mediabox[0]), float(mediabox[1])

    def point(self, x: float, y: float) -> tuple[float, float]:
        p = fitz.Point(x, y) * self.m
        return p.x - self.ox, p.y - self.oy

    def angle(self, origin: list[float], direction: tuple[float, float] | None) -> float:
        """Rotation (degrees) of the baseline in overlay space."""
        if direction is not None:
            o_u = fitz.Point(origin) * self.derot           # unrotated MuPDF space
            e_u = o_u + fitz.Point(direction) * 10
            a, b = o_u * self.inv_tm, e_u * self.inv_tm
        else:
            a = fitz.Point(origin) * self.m
            b = fitz.Point(origin[0] + 10, origin[1]) * self.m
        return math.degrees(math.atan2(b.y - a.y, b.x - a.x))


def _unrotated_rect(page: fitz.Page, bbox: list[float]) -> fitz.Rect:
    r = fitz.Rect(bbox) * page.derotation_matrix
    r.normalize()
    return r


def _available_width(el: dict[str, Any], page_elements: list[dict[str, Any]], page_width: float,
                     exclude: set[str]) -> float:
    """Room to the right of an element before the next text on the same row (or the page margin)."""
    x0, y0, x1, y1 = el["bbox"]
    h = max(y1 - y0, 1)
    limit = page_width - 24
    for other in page_elements:
        if other["id"] == el["id"] or other["id"] in exclude:
            continue
        ox0, oy0, _ox1, oy1 = other["bbox"]
        overlap = min(y1, oy1) - max(y0, oy0)
        if overlap > 0.5 * h and ox0 >= x1 - 1:
            limit = min(limit, ox0 - 4)
    return max(limit - x0, x1 - x0)


def _area(b: list[float]) -> float:
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def image_target_rect(el: dict[str, Any], page_info: dict[str, Any], area_mode: str) -> list[float]:
    """Where an image field is drawn.

    A text element ("LOGO HERE", "Image placeholder") usually sits inside a larger box the
    template designer drew for the picture. In "auto" mode the smallest drawn shape or
    image that encloses the text (and is clearly larger than it) becomes the target.
    Manual fields are already the box the user drew.
    """
    bbox = list(el["bbox"])
    if el.get("manual") or area_mode == "element":
        return bbox
    W, H = page_info["width"], page_info["height"]
    tol = 1.0
    shapes = [d["bbox"] for d in page_info.get("drawings", [])] + [i["bbox"] for i in page_info.get("images", [])]
    best = None
    for s in shapes:
        if not (s[0] <= bbox[0] + tol and s[1] <= bbox[1] + tol and s[2] >= bbox[2] - tol and s[3] >= bbox[3] - tol):
            continue
        a = _area(s)
        if a < _area(bbox) * 1.5 or a > 0.6 * W * H:
            continue  # not a placeholder: same size as the text, or a page background
        if best is None or a < _area(best):
            best = s
    if best is None:
        return bbox
    inset = min(3.0, (best[2] - best[0]) * 0.03, (best[3] - best[1]) * 0.03)
    return [best[0] + inset, best[1] + inset, best[2] - inset, best[3] - inset]


# --------------------------------------------------------------------------- planning

def _style(el: dict[str, Any], fonts: FontResolver, text: str) -> tuple[str, float, str]:
    size = float(el.get("size") or max(6.0, (el["bbox"][3] - el["bbox"][1]) * 0.75))
    font = fonts.resolve(el.get("font"), el.get("flags"), text)
    return font, size, el.get("color") or "#000000"


def _origin(el: dict[str, Any], size: float) -> list[float]:
    if el.get("origin"):
        return el["origin"]
    # Manual field: baseline sits ~22% of the box height above its bottom edge.
    x0, y0, x1, y1 = el["bbox"]
    return [x0 + 1, y1 - max((y1 - y0) * 0.22, size * 0.2)]


def build_plan(extraction: dict[str, Any], selected: list[dict[str, Any]], mappings: list[dict[str, Any]],
               data: Any, fonts: FontResolver, highlight: bool) -> Plan:
    plan = Plan()
    pages = {p["index"]: p for p in extraction["pages"]}
    page_elements = {p["index"]: p["textElements"] for p in extraction["pages"]}
    page_size = {p["index"]: (p["width"], p["height"]) for p in extraction["pages"]}
    base = {el["id"]: el for p in extraction["pages"] for el in p["textElements"]}
    widgets = {w["id"]: w for w in extraction.get("formFields", [])}
    elements: dict[str, dict[str, Any]] = {}
    for s in selected:
        merged = {**base.get(s["id"], {}), **s}
        elements[s["id"]] = merged
    replaced_ids = {s["id"] for s in selected if s.get("classification") in ("replace", "dynamic", "table")}

    def add_text(el: dict[str, Any], text: str, status: str, max_width: float | None = None,
                 offset_y: float = 0.0, check: bool = False, late: bool = False) -> None:
        font, size, color = _style(el, fonts, text)
        origin = _origin(el, size)
        bbox = list(el["bbox"])
        if offset_y:
            origin = [origin[0], origin[1] + offset_y]
            bbox = [bbox[0], bbox[1] + offset_y, bbox[2], bbox[3] + offset_y]
        width = max_width if max_width is not None else _available_width(
            el, page_elements.get(el["page"], []), page_size[el["page"]][0], replaced_ids)
        # Reuse the template's own Type3 glyphs when every character exists in the font and
        # the text is plain horizontal text on an unrotated page (new table rows excluded).
        t3, tc = None, 0.0
        if text and not check and not late and pages[el["page"]].get("rotation", 0) % 360 == 0 \
                and tuple(el.get("direction") or (1, 0)) == (1, 0):
            t3 = fonts.type3(el.get("font"))
            if t3:
                ob = el["bbox"]
                tc = t3.tracking(el.get("text") or "", ob[2] - ob[0], size)
            if t3 and (not t3.covers(text) or t3_fit(t3, text, size, width, tc) is None):
                t3, tc = None, 0.0
            if t3 and el.get("origin"):  # the real baseline, not the estimate used for other fonts
                origin = [el["origin"][0], el["origin"][1] + offset_y]
        if text or check:
            plan.text_ops.append(TextOp(page=el["page"], bbox=bbox, origin=origin, text=text, size=size,
                                        color=color, font=font, max_width=width,
                                        direction=tuple(el["direction"]) if el.get("direction") else None,
                                        status=status, zapf=check, late=late, t3=t3, tc=tc))
        if highlight:
            if text and not check:  # cover the new value, which may be wider than the template text
                drawn = t3.width(text, size, tc) if t3 else string_width(text, font, size)
                bbox = [bbox[0], bbox[1], max(bbox[2], bbox[0] + min(drawn, width)), bbox[3]]
            plan.highlights.append((el["page"], bbox, status, late))

    # Static content that the user asked to change to a fixed text.
    for el in elements.values():
        if el.get("classification") == "replace":
            plan.redact(el["page"], el["bbox"])
            add_text(el, el.get("replacementText") or "", "replaced")

    handled: set[str] = set()
    for m in mappings:
        if m.get("kind") == "table":
            _plan_table(m, elements, pages, data, plan, highlight, add_text)
            handled.update(c["fieldId"] for c in m.get("columns", []))
            continue

        fid = m["fieldId"]
        handled.add(fid)
        value = resolve(data, m.get("jsonPath")) if m.get("jsonPath") else MISSING
        ftype = m.get("fieldType", "text")
        fmt = m.get("format") or {}

        if m.get("source") == "formField":
            w = widgets.get(fid)
            if not w:
                plan.warnings.append(f"Form field {m.get('label')} no longer exists.")
                continue
            if value is not MISSING:
                try:
                    if w["type"] in ("checkbox", "radio"):
                        plan.widget_values[w["xref"]] = to_bool(value)
                    else:
                        plan.widget_values[w["xref"]] = format_value(value, ftype if ftype != "checkbox" else "text", fmt)
                except ValueError as exc:
                    plan.warnings.append(f"{m.get('label')}: {exc}")
            if highlight:
                plan.highlights.append((w["page"], w["bbox"], "mapped" if value is not MISSING else "missing", False))
            continue

        el = elements.get(fid)
        if not el:
            plan.warnings.append(f"Field {m.get('label') or fid} has no element on the page; skipped.")
            continue
        plan.redact(el["page"], el["bbox"])
        if value is MISSING or value is None:
            add_text(el, "", "missing")
            continue
        try:
            if ftype == "image":
                rect = image_target_rect(el, pages[el["page"]], fmt.get("imageArea", "auto"))
                plan.images.append(ImageOp(el["page"], rect, load_image_bytes(value), fmt.get("imageFit", "contain")))
                if highlight:
                    plan.highlights.append((el["page"], rect, "mapped", False))
            elif ftype == "checkbox":
                add_text(el, "4" if to_bool(value) else "", "mapped", check=to_bool(value))
            else:
                add_text(el, format_value(value, ftype, fmt), "mapped")
        except Exception as exc:  # bad value: leave the slot empty and report it
            plan.warnings.append(f"{m.get('label') or fid}: {exc}")
            add_text(el, "", "missing")

    # Dynamic/table elements that never got a mapping: clear the sample text, flag in preview.
    for el in elements.values():
        if el.get("classification") in ("dynamic", "table") and el["id"] not in handled:
            plan.redact(el["page"], el["bbox"])
            if highlight:
                plan.highlights.append((el["page"], el["bbox"], "missing", False))
    return plan


def detect_row_height(columns: list[dict[str, Any]], page_elements: list[dict[str, Any]]) -> float:
    first = min(columns, key=lambda c: c["bbox"][0])
    size = float(first.get("size") or 10)
    base_y = first["bbox"][1]
    template_ids = {c["id"] for c in columns}
    below = [e["bbox"][1] - base_y for e in page_elements
             if e["id"] not in template_ids and abs(e["bbox"][0] - first["bbox"][0]) < 3 and e["bbox"][1] > base_y + 1]
    if below:
        gap = min(below)
        if gap < size * 6:
            return round(gap, 2)
    return round(size * 1.8, 2)


@dataclass
class TableGeometry:
    top: float                       # top of the template row's text
    text_h: float
    row_height: float
    tx0: float
    tx1: float
    offsets: list[float]             # text-top offset of each existing row from `top` (row 0 = 0)
    edges: list[float]               # band edges: row j spans edges[j]..edges[j+1]

    @property
    def rows(self) -> int:
        return len(self.offsets)

    @property
    def bottom(self) -> float:
        return self.edges[-1]


def table_geometry(cells: list[dict[str, Any]], page_info: dict[str, Any], row_height: float | None) -> TableGeometry:
    """Find the table's existing data rows (template row + sample rows) and their bands.

    A row below the template counts when at least two of its text elements (one for a
    single-column table) start at a template column's x position, roughly one row height
    further down. Band edges are snapped to the table's drawn borders/backgrounds.
    """
    elements = page_info["textElements"]
    drawings = page_info.get("drawings", [])
    W = page_info["width"]
    top = min(c["bbox"][1] for c in cells)
    text_h = max(c["bbox"][3] for c in cells) - top
    col_xs = sorted(c["bbox"][0] for c in cells)
    col_x1 = max(c["bbox"][2] for c in cells)
    h = float(row_height or detect_row_height(cells, elements))

    # Table width: drawn shapes on the template row that overlap the columns.
    on_row = [d["bbox"] for d in drawings
              if min(d["bbox"][3], top + text_h) - max(d["bbox"][1], top) > 0
              and d["bbox"][2] > col_xs[0] and d["bbox"][0] < col_x1 and (d["bbox"][2] - d["bbox"][0]) < W * 0.98]
    tx0 = max(0.0, min([b[0] for b in on_row] + [col_xs[0] - 6]))
    tx1 = min(W, max([b[2] for b in on_row] + [col_x1 + 6]))

    template_ids = {c["id"] for c in cells}
    need = 1 if len(col_xs) == 1 else 2
    offsets = [0.0]
    cur = top
    while len(offsets) < 500:
        expect = cur + h
        row = [e for e in elements if e["id"] not in template_ids and abs(e["bbox"][1] - expect) < 0.35 * h
               and e["bbox"][0] >= tx0 - 2 and e["bbox"][2] <= tx1 + 2]
        # A cell lines up with a template column on its left edge, right edge (amounts) or centre.
        aligned = [e for e in row if any(
            abs(e["bbox"][0] - c["bbox"][0]) < 8 or abs(e["bbox"][2] - c["bbox"][2]) < 8
            or abs((e["bbox"][0] + e["bbox"][2]) / 2 - (c["bbox"][0] + c["bbox"][2]) / 2) < 8 for c in cells)]
        if len(aligned) < need:
            break
        cur = min(e["bbox"][1] for e in aligned)
        offsets.append(cur - top)

    def snap(y: float) -> float:
        width = tx1 - tx0
        cands = [d["bbox"][3] for d in drawings
                 if abs(d["bbox"][3] - y) < 0.3 * h
                 and min(d["bbox"][2], tx1) - max(d["bbox"][0], tx0) > 0.4 * width]
        return max(cands) if cands else y

    pad = max(0.0, (h - text_h) / 2)
    edges = [snap(top - pad)]
    for j, off in enumerate(offsets):
        nxt = offsets[j + 1] if j + 1 < len(offsets) else off + h
        edges.append(snap(top + off + text_h + max(0.0, (nxt - off - text_h) / 2)))
    for j in range(1, len(edges)):  # keep bands ordered even if snapping misbehaves
        edges[j] = max(edges[j], edges[j - 1] + 1)
    return TableGeometry(top, text_h, h, tx0, tx1, offsets, edges)


def _page_boxes(info: dict[str, Any]) -> list[list[float]]:
    """Everything drawn on a page, minus full-page backgrounds/frames."""
    H = info["height"]
    return ([e["bbox"] for e in info["textElements"]] + [i["bbox"] for i in info.get("images", [])]
            + [d["bbox"] for d in info.get("drawings", []) if d["bbox"][3] - d["bbox"][1] < 0.5 * H])


def _footer_top(boxes: list[list[float]], H: float) -> float | None:
    """Top of the page footer: a compact cluster of content at the very bottom of the page,
    separated from the body by a clear gap. Footers stay anchored when tables grow."""
    low = sorted((b for b in boxes if b[1] >= H * 0.85), key=lambda b: b[1], reverse=True)
    if not low:
        return None
    top = low[0][1]
    for b in low[1:]:
        if top - b[3] >= 10:            # clear gap: the body ends here
            break
        top = min(top, b[1])
    else:
        others = [b for b in boxes if b[3] <= top + 0.5 and b[1] < top]
        if others and top - max(b[3] for b in others) < 10:
            return None
    return top if top >= H * 0.85 else None


def _shift_region(info: dict[str, Any], cut: float, extra: float) -> tuple[float, bool]:
    """How far down content has to move to make `extra` points of room below a table.

    Content right under the table (totals, notes) flows with it. Walking down from the
    table, the first empty band at least `extra` tall absorbs the new rows, and anything
    below it stays where it is; so does a page footer. Returns (stop, overflow): content
    between `cut` and `stop` moves. With overflow (no room even above the footer), `stop`
    is the footer top (or the page bottom) and what is pushed past it continues on a new page.
    """
    H = info["height"]
    boxes = _page_boxes(info)
    footer = _footer_top(boxes, H)
    limit = footer if footer is not None and footer > cut else H
    below = sorted((b for b in boxes if b[3] > cut + 0.5 and b[1] < limit), key=lambda b: b[1])
    bottom = cut
    for b in below:
        if b[1] < cut + 0.5:            # straddles the table bottom: its lower part moves
            bottom = max(bottom, b[3])
            continue
        if b[1] - bottom >= extra + 2:
            return bottom + 1, False
        bottom = max(bottom, b[3])
    if bottom + extra <= limit - (0 if limit < H else 12):
        return min(bottom + 1, limit), False
    return limit, True


def _plan_table(m: dict[str, Any], elements: dict[str, dict[str, Any]], pages: dict[int, dict[str, Any]],
                data: Any, plan: Plan, highlight: bool, add_text: Any) -> None:
    columns = [(c, elements.get(c["fieldId"])) for c in m.get("columns", [])]
    columns = [(c, el) for c, el in columns if el]
    label = m.get("label") or "Table"
    if not columns:
        plan.warnings.append(f"Table {label} has no columns on the page.")
        return
    page = columns[0][1]["page"]
    info = pages[page]
    W, H = info["width"], info["height"]
    geo = table_geometry([el for _c, el in columns], info, m.get("rowHeight"))

    for _c, el in columns:
        plan.redact(page, el["bbox"])
    if m.get("clearSampleRows", True):
        # Remove every piece of text inside the template's existing rows (sample data,
        # currency symbols in separate spans, ...) so new values never overlap old ones.
        for j in range(geo.rows):
            y0, y1 = geo.edges[j], geo.edges[j + 1]
            for e in info["textElements"]:
                cy = (e["bbox"][1] + e["bbox"][3]) / 2
                cx = (e["bbox"][0] + e["bbox"][2]) / 2
                if y0 <= cy <= y1 and geo.tx0 <= cx <= geo.tx1:
                    plan.redact(page, e["bbox"])

    rows = resolve(data, m.get("jsonPath"))
    if not isinstance(rows, list):
        if highlight:
            for _c, el in columns:
                plan.highlights.append((page, el["bbox"], "missing", False))
        return

    max_rows = int(m["maxRows"]) if m.get("maxRows") else None
    items = rows[:max_rows] if max_rows else rows
    can_expand = (m.get("expandRows", True) and info.get("rotation", 0) == 0
                  and not any(x.page == page for x in plan.expansions))

    # Offsets (relative to the template row) at which each data row's text is drawn.
    row_offsets: list[tuple[float, bool]] = []
    copies: list[tuple[float, float, float]] = []
    k = geo.rows
    cursor = geo.bottom
    footer = _footer_top(_page_boxes(info), H)
    floor = footer - 4 if footer is not None and footer > geo.bottom else H - 24  # rows stop above the footer
    dropped = 0
    for i in range(len(items)):
        if i < k:
            row_offsets.append((geo.offsets[i], False))
            continue
        if can_expand:
            # Alternate the last two existing rows so zebra striping continues.
            s = k - 2 + ((i - k) % 2) if k >= 2 else 0
            band_h = geo.edges[s + 1] - geo.edges[s]
            if cursor + band_h > floor:
                dropped = len(items) - i
                break
            dy = cursor - geo.edges[s]
            copies.append((geo.edges[s], geo.edges[s + 1], dy))
            row_offsets.append((geo.offsets[s] + dy, True))
            cursor += band_h
        else:
            off = geo.offsets[-1] + (i - k + 1) * geo.row_height
            if geo.top + off + geo.text_h > floor:
                dropped = len(items) - i
                break
            row_offsets.append((off, False))
    if dropped:
        plan.warnings.append(f"Table {label}: {dropped} of {len(items)} rows did not fit on the page.")
    if not can_expand and len(items) > k:
        why = ("row expansion is turned off" if not m.get("expandRows", True)
               else "the page is rotated" if info.get("rotation", 0)
               else "another table on this page already added rows")
        plan.warnings.append(f"Table {label}: rows beyond the template's {k} were drawn without "
                             f"adding space ({why}).")

    if copies:
        extra = cursor - geo.bottom
        stop, overflow = _shift_region(info, geo.bottom, extra)
        text_tops = [e["bbox"][1] for e in info["textElements"]]
        top_margin = min(72.0, max(18.0, min(text_tops) if text_tops else 36.0))
        plan.expansions.append(TableExpansion(page, geo.bottom, stop, extra, geo.tx0, geo.tx1, copies, overflow,
                                              top_margin))
        if overflow:
            plan.warnings.append(f"Table {label}: content below the table moved to a new page to make room "
                                 f"for {len(copies)} added row{'s' if len(copies) > 1 else ''}.")

    xs = sorted(el["bbox"][0] for _c, el in columns)
    for i, (off, late) in enumerate(row_offsets):
        item = items[i]
        for c, el in columns:
            nxt = [x for x in xs if x > el["bbox"][0] + 1]
            width = (nxt[0] - 4 - el["bbox"][0]) if nxt else (geo.tx1 - 4 - el["bbox"][0])
            v = resolve(item, c.get("jsonPath")) if c.get("jsonPath") else MISSING
            if v is MISSING or v is None:
                add_text(el, "", "missing", width, offset_y=off, late=late)
                continue
            try:
                add_text(el, format_value(v, c.get("fieldType", "text"), c.get("format")), "mapped", width,
                         offset_y=off, late=late)
            except ValueError as exc:
                plan.warnings.append(f"{label} row {i + 1}: {exc}")
                add_text(el, "", "missing", width, offset_y=off, late=late)


# --------------------------------------------------------------------------- rendering

def _fill_widgets(doc: fitz.Document, values: dict[int, Any]) -> None:
    if not values:
        return
    for page in doc:
        for w in page.widgets() or []:
            if w.xref not in values:
                continue
            v = values[w.xref]
            if w.field_type in (fitz.PDF_WIDGET_TYPE_CHECKBOX, fitz.PDF_WIDGET_TYPE_RADIOBUTTON):
                w.field_value = w.on_state() if v else "Off"
            else:
                w.field_value = str(v)
            w.update()  # regenerates the appearance stream so viewers show the value


def _apply_redactions(doc: fitz.Document, redactions: dict[int, list[list[float]]]) -> None:
    for pno, boxes in redactions.items():
        page = doc[pno]
        for bbox in boxes:
            r = _unrotated_rect(page, bbox)
            # Inset a little so glyphs of neighbouring spans that touch the box survive.
            dy = min(r.height * 0.2, 2.5)
            r = fitz.Rect(r.x0 + 0.3, r.y0 + dy, r.x1 - 0.3, r.y1 - dy)
            if r.is_empty:
                continue
            page.add_redact_annot(r, fill=False)
        # Text only: keep images, vector graphics and backgrounds exactly as they are.
        page.apply_redactions(images=fitz.PDF_REDACT_IMAGE_NONE, graphics=fitz.PDF_REDACT_LINE_ART_NONE,
                              text=fitz.PDF_REDACT_TEXT_REMOVE)


def _cover_crop(data: bytes, rect: fitz.Rect) -> bytes:
    """Crop the image (centred) to the target's aspect ratio so it fills the box."""
    from PIL import Image

    img = Image.open(io.BytesIO(data))
    target = rect.width / max(rect.height, 1e-6)
    w, h = img.size
    if w / h > target:
        nw = int(h * target)
        img = img.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    else:
        nh = int(w / target)
        img = img.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))
    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def _insert_images(doc: fitz.Document, images: list[ImageOp]) -> None:
    for op in images:
        page = doc[op.page]
        rect = _unrotated_rect(page, op.rect)
        data = op.data
        keep = op.fit == "contain"
        if op.fit == "cover":
            data = _cover_crop(data, fitz.Rect(op.rect))
        page.insert_image(rect, stream=data, keep_proportion=keep, rotate=(-page.rotation) % 360)


def _draw_overlay(doc: fitz.Document, pdf: pikepdf.Pdf, ops: list[TextOp],
                  highlights: list[tuple[int, list[float], str, bool]], index: dict[int, int] | None = None) -> None:
    pages = sorted({op.page for op in ops} | {h[0] for h in highlights})
    if not pages:
        return
    index = index or {}
    buf = io.BytesIO()
    c = rl_canvas.Canvas(buf, pageCompression=1)
    for pno in pages:
        target = pdf.pages[index.get(pno, pno)]
        mb = [float(v) for v in target.mediabox]
        c.setPageSize((mb[2] - mb[0], mb[3] - mb[1]))
        tf = _Transform(doc[pno], mb)

        for hp, bbox, status, _late in highlights:
            if hp != pno:
                continue
            x0, y0, x1, y1 = bbox
            pts = [tf.point(x0 - 1, y0 - 1), tf.point(x1 + 1, y0 - 1), tf.point(x1 + 1, y1 + 1), tf.point(x0 - 1, y1 + 1)]
            path = c.beginPath()
            path.moveTo(*pts[0])
            for p in pts[1:]:
                path.lineTo(*p)
            path.close()
            c.setFillColor(HIGHLIGHT[status])
            c.setStrokeColor(HIGHLIGHT_STROKE[status])
            c.setLineWidth(0.6)
            c.drawPath(path, fill=1, stroke=1)

        for op in ops:
            if op.page != pno or op.t3:
                continue
            x, y = tf.point(*op.origin)
            angle = tf.angle(op.origin, op.direction)
            c.saveState()
            c.translate(x, y)
            c.rotate(angle)
            c.setFillColor(HexColor(op.color))
            if op.zapf:
                c.setFont("ZapfDingbats", op.size)
                c.drawString(0, 0, "4")
            else:
                text, size = fit_text(op.text, op.font, op.size, op.max_width)
                c.setFont(op.font, size)
                c.drawString(0, 0, text)
            c.restoreState()
        c.showPage()
    c.save()

    overlay = pikepdf.open(io.BytesIO(buf.getvalue()))
    for idx, pno in enumerate(pages):
        target = pdf.pages[index.get(pno, pno)]
        # QPDF counter-rotates overlays so they look upright on rotated pages. Our overlay is
        # already drawn in the target's unrotated PDF space, so give it the same /Rotate and
        # the two transformations cancel out.
        rotation = int(target.obj.get("/Rotate", 0)) % 360
        if rotation:
            overlay.pages[idx].Rotate = rotation
        target.add_overlay(overlay.pages[idx], pikepdf.Rectangle(*[float(v) for v in target.mediabox]))
        _draw_type3(doc, pdf, target, pno, [op for op in ops if op.page == pno and op.t3])


def _pin_type3_fonts(doc: fitz.Document, ops: list[TextOp]) -> None:
    """Give each page a resource entry for the Type3 fonts its new values use.

    Done in the fitz stage, where xrefs are still the original's (they are renumbered on
    save), and after redaction, which may have dropped the font's last use on the page.
    """
    for op in ops:
        if op.t3:
            doc.xref_set_key(doc[op.page].xref, f"Resources/Font/{op.t3.resource}", f"{op.t3.xref} 0 R")


def _draw_type3(doc: fitz.Document, pdf: pikepdf.Pdf, target: pikepdf.Page, pno: int, ops: list[TextOp]) -> None:
    """Draw values with the template's Type3 glyphs, as a separate content stream on top."""
    if not ops:
        return
    mb = [float(v) for v in target.mediabox]
    tf = _Transform(doc[pno], mb)
    parts = ["q"]
    for op in ops:
        size = t3_fit(op.t3, op.text, op.size, op.max_width, op.tc) or op.size
        tc = op.tc * size / op.size
        x, y = tf.point(*op.origin)
        rgb = HexColor(op.color)
        parts.append(
            f"BT /{op.t3.resource} {size:.4f} Tf {tc:.4f} Tc 0 Tw 100 Tz 0 Tr 0 Ts "
            f"{rgb.red:.4f} {rgb.green:.4f} {rgb.blue:.4f} rg "
            f"1 0 0 1 {x + mb[0]:.4f} {y + mb[1]:.4f} Tm <{op.t3.hex(op.text)}> Tj ET"
        )
    parts.append("Q")
    target.contents_add(pikepdf.Stream(pdf, "\n".join(parts).encode("latin-1")), prepend=False)


def _page_form(pdf: pikepdf.Pdf, page: pikepdf.Page) -> pikepdf.Object:
    """Freeze the page's current drawing into a form XObject.

    The content bytes are copied now. pikepdf's `as_form_xobject` pipes the page's
    /Contents lazily at save time, which would see the content we replace it with.
    """
    contents = page.obj.get("/Contents")
    streams = list(contents) if isinstance(contents, pikepdf.Array) else ([contents] if contents is not None else [])
    data = b"\n".join(s.read_bytes() for s in streams)
    form = pdf.make_stream(data)
    form.Type = pikepdf.Name.XObject
    form.Subtype = pikepdf.Name.Form
    form.BBox = pikepdf.Array([float(v) for v in page.mediabox])
    form.Resources = page.obj.get("/Resources", pikepdf.Dictionary())
    return pdf.make_indirect(form)


def _expand_tables(doc: fitz.Document, pdf: pikepdf.Pdf, expansions: list[TableExpansion],
                   clean: dict[int, pikepdf.Object]) -> dict[int, int]:
    """Open up space below tables. Returns original page number -> page index in `pdf`.

    The page's current content becomes one form XObject that is drawn several times
    through clipping rectangles: the part above the table bottom in place, the part
    below it shifted down, and one slice per added row copied from an existing row's
    band (backgrounds, borders, column rules). Content further down stays put once an
    empty band has absorbed the new rows; content pushed past the bottom edge is drawn on
    a continuation page inserted right after.
    """
    inserted_after: list[int] = []
    for ex in sorted(expansions, key=lambda e: e.page, reverse=True):
        page = pdf.pages[ex.page]
        mx0, my0, mx1, my1 = [float(v) for v in page.mediabox]
        width = mx1 - mx0
        tf = _Transform(doc[ex.page], [mx0, my0, mx1, my1])

        def pdf_y(y: float) -> float:
            return tf.point(0, y)[1] + my0

        def pdf_x(x: float) -> float:
            return tf.point(x, 0)[0] + mx0

        cut = pdf_y(ex.cut)
        stop = max(my0, pdf_y(ex.stop))
        e = ex.extra
        form = _page_form(pdf, page)
        # Each copied band is clipped T below its top edge: an exact clip at a boundary shared
        # with a neighbouring fill (e.g. the header) lets anti-aliasing leak a hairline of that
        # fill. The sliver is painted by whatever precedes it instead: the original table
        # bottom for the first copy, the previous copy for the others.
        T = 0.75
        # above the table bottom: unchanged
        ops = [f"q {mx0:.3f} {cut - T:.3f} {width:.3f} {my1 - cut + T:.3f} re W n /PMWPage Do Q"]
        # [stop, cut] (totals, notes, ...) moves down by e. Without overflow it ends inside
        # the empty band that absorbed the rows; with overflow it is cut off at `stop` (the
        # footer top) and the rest continues on a new page.
        lo = stop if ex.continuation else max(my0, stop - e)
        if cut - e - lo > 0:
            ops.append(f"q {mx0:.3f} {lo:.3f} {width:.3f} {cut - e - lo:.3f} re W n 1 0 0 1 0 {-e:.3f} cm /PMWPage Do Q")
        # below that (rest of the empty band, footer): unchanged
        if lo > my0:
            ops.append(f"q {mx0:.3f} {my0:.3f} {width:.3f} {lo - my0:.3f} re W n /PMWPage Do Q")
        x0, x1 = pdf_x(ex.tx0), pdf_x(ex.tx1)
        # Row designs come from the page as it was before any new text was stamped, so a
        # copied row brings its background and rules but not the values of the row it copies.
        for n, (s0, s1, dy) in enumerate(ex.copies):
            hi = pdf_y(s0 + dy) - T
            lo = pdf_y(s1 + dy) - (T if n + 1 < len(ex.copies) else 0)
            ops.append(f"q {x0:.3f} {lo:.3f} {x1 - x0:.3f} {hi - lo:.3f} re W n 1 0 0 1 0 {-dy:.3f} cm /PMWClean Do Q")
        page.obj.Contents = pdf.make_stream("\n".join(ops).encode())
        page.obj.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(PMWPage=form, PMWClean=clean[ex.page]))

        for annot in page.obj.get("/Annots", []) or []:
            r = [float(v) for v in annot.get("/Rect", [])]
            if len(r) == 4 and max(r[1], r[3]) <= cut + 0.01 and min(r[1], r[3]) >= stop - 0.01:
                annot.Rect = pikepdf.Array([r[0], r[1] - e, r[2], r[3] - e])

        if ex.continuation:
            src_hi = min(cut, stop + e)          # original slice [stop, src_hi] was pushed out
            ty = (my1 - ex.top_margin) - src_hi  # its top lands at the top margin
            clip_lo = stop + ty
            content = (f"q {mx0:.3f} {clip_lo:.3f} {width:.3f} {src_hi - stop:.3f} re W n "
                       f"1 0 0 1 0 {ty:.3f} cm /PMWPage Do Q").encode()
            new_page = pikepdf.Dictionary(
                Type=pikepdf.Name.Page,
                MediaBox=page.obj.MediaBox,
                Resources=pikepdf.Dictionary(XObject=pikepdf.Dictionary(PMWPage=form)),
                Contents=pdf.make_stream(content),
            )
            pdf.pages.insert(ex.page + 1, pikepdf.Page(pdf.make_indirect(new_page)))
            inserted_after.append(ex.page)

    return {p: p + sum(1 for q in inserted_after if q < p) for p in range(doc.page_count)}


def generate(original: Path, extraction: dict[str, Any], selected: list[dict[str, Any]],
             mappings: list[dict[str, Any]], data: Any, out_path: Path, highlight: bool = False) -> dict[str, Any]:
    doc = fitz.open(original)
    fonts = FontResolver(doc, extraction.get("fonts", []))
    plan = build_plan(extraction, selected, mappings, data, fonts, highlight)

    expanded_pages = {ex.page for ex in plan.expansions}
    for op in plan.text_ops:  # pages that become form XObjects keep the standard-font path
        if op.t3 and op.page in expanded_pages:
            op.t3 = None
    _fill_widgets(doc, plan.widget_values)
    _apply_redactions(doc, plan.redactions)
    _insert_images(doc, plan.images)
    _pin_type3_fonts(doc, plan.text_ops)
    staged = doc.tobytes(garbage=1, deflate=True)

    early_ops = [o for o in plan.text_ops if not o.late]
    late_ops = [o for o in plan.text_ops if o.late]
    early_hl = [h for h in plan.highlights if not h[3]]
    late_hl = [h for h in plan.highlights if h[3]]

    with pikepdf.open(io.BytesIO(staged)) as pdf:
        clean = {ex.page: _page_form(pdf, pdf.pages[ex.page]) for ex in plan.expansions}
        _draw_overlay(doc, pdf, early_ops, early_hl)
        index = _expand_tables(doc, pdf, plan.expansions, clean) if plan.expansions else None
        _draw_overlay(doc, pdf, late_ops, late_hl, index)
        with pdf.open_metadata(set_pikepdf_as_editor=False) as meta:
            meta["pdf:Producer"] = "PDF Mapping Wizard (PyMuPDF + ReportLab + pikepdf)"
        pdf.save(out_path, compress_streams=True, object_stream_mode=pikepdf.ObjectStreamMode.generate)
        page_count = len(pdf.pages)
    doc.close()

    return {
        "warnings": plan.warnings,
        "textFieldsDrawn": len([o for o in plan.text_ops if o.text or o.zapf]),
        "imagesPlaced": len(plan.images),
        "formFieldsFilled": len(plan.widget_values),
        "rowsAdded": sum(len(x.copies) for x in plan.expansions),
        "pageCount": page_count,
        "pagesModified": sorted(set(plan.redactions) | {o.page for o in plan.text_ops} | {i.page for i in plan.images}),
    }
