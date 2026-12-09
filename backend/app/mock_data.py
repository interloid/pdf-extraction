"""The mock GET API used to test mappings (the only static data in the app, by design)."""
from __future__ import annotations

import base64
from functools import lru_cache
from typing import Any

import pymupdf as fitz


@lru_cache(maxsize=1)
def _logo_data_uri() -> str:
    """A small generated PNG logo so image mappings can be tested without external files."""
    doc = fitz.open()
    page = doc.new_page(width=120, height=48)
    page.draw_rect(page.rect, color=None, fill=(0.11, 0.30, 0.85))
    page.draw_circle((24, 24), 13, color=None, fill=(1, 1, 1))
    page.insert_text((44, 30), "NORTHWIND", fontsize=11, color=(1, 1, 1), fontname="hebo")
    png = page.get_pixmap(dpi=144).tobytes("png")
    doc.close()
    return "data:image/png;base64," + base64.b64encode(png).decode()


def mock_api_response() -> dict[str, Any]:
    return {
        "invoice": {
            "number": "INV-2026-0142",
            "issueDate": "2026-12-01",
            "dueDate": "2026-12-31",
            "currency": "USD",
            "paid": True,
            "poNumber": "PO-88412",
            "notes": "Thank you for your business. Payment due within 30 days.",
        },
        "company": {
            "name": "Northwind Supplies Ltd",
            "logo": _logo_data_uri(),
            "email": "billing@northwind.example",
            "phone": "+1 (555) 010-2040",
            "address": {"line1": "500 Harbor Street", "city": "Portland", "state": "OR",
                        "postalCode": "97201", "country": "United States"},
        },
        "customer": {
            "id": 30412,
            "name": "Acme Corporation",
            "contact": "Jane Doe",
            "email": "accounts@acme.example",
            "taxId": "US-77-1234567",
            "address": {"line1": "42 Industrial Way", "city": "Springfield", "state": "IL",
                        "postalCode": "62704", "country": "United States"},
        },
        "items": [
            {"sku": "NW-1001", "description": "Ergonomic office chair", "quantity": 4, "unitPrice": 189.0, "amount": 756.0},
            {"sku": "NW-2040", "description": "Standing desk frame", "quantity": 2, "unitPrice": 349.5, "amount": 699.0},
            {"sku": "NW-3105", "description": "Monitor arm, dual", "quantity": 4, "unitPrice": 74.25, "amount": 297.0},
            {"sku": "NW-0007", "description": "Installation service (hours)", "quantity": 6, "unitPrice": 55.0, "amount": 330.0},
        ],
        "totals": {"subtotal": 2082.0, "taxRate": 8.5, "tax": 176.97, "discount": 0, "total": 2258.97},
        "approval": {"approvedBy": "Michael Chen", "approvedOn": "2026-12-02", "approved": True},
    }
