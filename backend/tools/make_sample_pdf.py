"""Build a sample invoice template for trying the wizard and for the test-suite.

Page 1: invoice with label/value pairs, a two-row item table, a logo box,
        an AcroForm text field and checkbox.
Page 2: same kind of content on a page with /Rotate 90.
Page 3: a page whose MediaBox does not start at (0, 0).
Page 4: quotation with a striped (zebra) item table holding two sample rows, content
        below the table, and a large image placeholder box with centred text.

Usage:  python tools/make_sample_pdf.py [output.pdf]
"""
from __future__ import annotations

import io
import sys
from pathlib import Path

import pikepdf
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas


def build(out: Path) -> Path:
    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=A4)
    w, h = A4

    # ---- page 1
    c.setFillColor(colors.HexColor("#1e3a8a"))
    c.rect(0, h - 90, w, 90, stroke=0, fill=1)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 26)
    c.drawString(40, h - 58, "INVOICE")
    c.setFillColor(colors.HexColor("#dbeafe"))
    c.rect(w - 170, h - 75, 130, 52, stroke=0, fill=1)
    c.setFillColor(colors.HexColor("#1e3a8a"))
    c.setFont("Helvetica", 9)
    c.drawString(w - 135, h - 52, "LOGO HERE")

    c.setFillColor(colors.black)
    rows = [("Invoice No:", "INV-0000"), ("Issue Date:", "01/01/2026"), ("Due Date:", "31/01/2026")]
    y = h - 130
    for label, value in rows:
        c.setFont("Helvetica-Bold", 10)
        c.drawString(40, y, label)
        c.setFont("Helvetica", 10)
        c.drawString(120, y, value)
        y -= 16

    c.setFont("Helvetica-Bold", 10)
    c.drawString(330, h - 130, "Bill To:")
    c.setFont("Times-Roman", 11)
    c.setFillColor(colors.HexColor("#334155"))
    c.drawString(330, h - 146, "Customer Name")
    c.drawString(330, h - 161, "Street Address")
    c.drawString(330, h - 176, "City, Postcode")
    c.setFillColor(colors.black)

    top = h - 240
    c.setFillColor(colors.HexColor("#e2e8f0"))
    c.rect(40, top - 6, w - 80, 20, stroke=0, fill=1)
    c.setFillColor(colors.black)
    c.setFont("Helvetica-Bold", 10)
    for x, title in ((48, "Description"), (330, "Qty"), (390, "Unit price"), (480, "Amount")):
        c.drawString(x, top, title)
    c.setFont("Helvetica", 10)
    for i, (desc, qty, unit, amt) in enumerate([("Sample item", "1", "$0.00", "$0.00"),
                                                 ("Second sample", "2", "$0.00", "$0.00")]):
        yy = top - 22 - i * 18
        for x, val in ((48, desc), (330, qty), (390, unit), (480, amt)):
            c.drawString(x, yy, val)
    c.setStrokeColor(colors.HexColor("#94a3b8"))
    c.line(40, top - 140, w - 40, top - 140)

    c.setFont("Helvetica-Bold", 11)
    c.drawString(390, top - 160, "Total:")
    c.drawString(480, top - 160, "$0.00")

    c.setFont("Helvetica", 10)
    c.drawString(40, 150, "Approved by:")
    c.drawString(40, 120, "Approved:")
    form = c.acroForm
    form.textfield(name="approved_by", tooltip="Approved by", x=120, y=144, width=180, height=18,
                   fontSize=10, borderWidth=0.5, value="")
    form.checkbox(name="approved", tooltip="Approved", x=120, y=114, size=14, checked=False, buttonStyle="check")
    c.setFont("Helvetica-Oblique", 8)
    c.setFillColor(colors.HexColor("#64748b"))
    c.drawString(40, 60, "Payment terms: 30 days. Thank you for your business.")
    c.showPage()

    # ---- page 2 (gets /Rotate 90 below)
    c.setFillColor(colors.black)
    c.setFont("Helvetica-Bold", 14)
    c.drawString(60, h - 80, "Delivery note")
    c.setFont("Helvetica", 11)
    c.drawString(60, h - 110, "Reference:")
    c.drawString(140, h - 110, "REF-0000")
    c.showPage()

    # ---- page 3 (gets an offset MediaBox below)
    c.setFont("Helvetica", 11)
    c.drawString(100, h - 120, "Customer:")
    c.drawString(180, h - 120, "Placeholder Co")
    c.showPage()

    # ---- page 4: zebra table + image placeholder
    c.setFillColor(colors.black)
    c.setFont("Helvetica-Bold", 20)
    c.drawString(40, h - 60, "Quotation")
    c.setFont("Helvetica", 10)
    c.drawString(40, h - 85, "Client:")
    c.drawString(100, h - 85, "Client name")
    c.setFillColor(colors.HexColor("#f1f5f9"))
    c.setStrokeColor(colors.HexColor("#94a3b8"))
    c.rect(w - 200, h - 170, 160, 120, stroke=1, fill=1)
    c.setFillColor(colors.HexColor("#64748b"))
    c.setFont("Helvetica", 9)
    c.drawCentredString(w - 120, h - 113, "Image placeholder")

    top = h - 230
    c.setFillColor(colors.HexColor("#1e3a8a"))
    c.rect(40, top - 7, w - 80, 22, stroke=0, fill=1)
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 10)
    for x, title in ((48, "Item"), (330, "Qty"), (400, "Rate"), (490, "Amount")):
        c.drawString(x, top, title)
    stripes = [colors.HexColor("#ffffff"), colors.HexColor("#e0e7ff")]
    for i, vals in enumerate([("Sample product", "1", "Rs 0.00", "Rs 0.00"),
                              ("Another product", "2", "Rs 0.00", "Rs 0.00")]):
        yy = top - 22 - i * 22
        c.setFillColor(stripes[i % 2])
        c.rect(40, yy - 7, w - 80, 22, stroke=0, fill=1)
        c.setStrokeColor(colors.HexColor("#c7d2fe"))
        c.line(40, yy - 7, w - 40, yy - 7)
        c.setFillColor(colors.black)
        c.setFont("Helvetica", 10)
        for x, val in zip((48, 330, 400, 490), vals):
            c.drawString(x, yy, val)

    below = top - 22 - 2 * 22 - 28
    c.setFont("Helvetica-Bold", 11)
    c.drawString(400, below, "Subtotal:")
    c.drawString(490, below, "Rs 0.00")
    c.setFont("Helvetica", 9)
    c.drawString(40, below - 30, "Notes: prices valid for 30 days.")
    c.setFont("Helvetica-Oblique", 8)
    c.setFillColor(colors.HexColor("#64748b"))
    c.drawString(40, 40, "Quotation footer - page bottom")
    c.showPage()
    c.save()

    with pikepdf.open(io.BytesIO(buf.getvalue())) as pdf:
        pdf.pages[1].Rotate = 90
        pdf.pages[2].MediaBox = pikepdf.Array([50, 50, w - 20, h - 20])
        pdf.docinfo["/Title"] = "Sample invoice template"
        out.parent.mkdir(parents=True, exist_ok=True)
        pdf.save(out)
    return out


if __name__ == "__main__":
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[2] / "samples" / "sample-invoice.pdf"
    print(build(target))
