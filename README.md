# PDF Mapping Wizard

A six-step wizard that turns any PDF into a data-driven template:

1. **Upload**: drag and drop a PDF. It is stored unchanged.
2. **Extract**: PyMuPDF and pikepdf pull out text with bounding boxes, fonts, colours, images, vector drawings, page sizes and AcroForm fields.
3. **Review**: PDF.js viewer with overlays for every element. Mark each one as static, change (fixed new text), dynamic, table or ignore. You can also draw manual fields.
4. **Map**: connect each PDF field to a JSON path from the mock GET API. Supports text, number, date, currency, checkbox, image and repeating table groups. Mappings are saved as reusable JSON.
5. **Preview**: fetches the mock API, resolves the paths, validates the values and renders a highlighted, populated preview next to the original.
6. **Generate**: builds the final PDF on top of the original file. Download the PDF and the mapping JSON.

## Requirements

- **Python 3.10+** (tested with 3.14)
- **Node.js 20+** (tested with 24)

## Quick start

```bash
npm run setup     # once: creates backend/.venv, installs Python + npm deps, builds samples/sample-invoice.pdf
npm run dev       # starts API (http://127.0.0.1:8000) + web app (http://localhost:5173)
```

Open **http://localhost:5173** and upload `samples/sample-invoice.pdf` to try it.

Shortcuts that run the same commands:

| | Windows | macOS / Linux |
|---|---|---|
| Setup | double-click `setup.cmd` | `./setup.sh` |
| Start | double-click `start.cmd` | `./start.sh` |

Other scripts:

| Command | What it does |
|---|---|
| `npm run dev:api` / `npm run dev:web` | start only one side |
| `npm test` | backend test suite: every step's endpoint plus a generation round-trip |
| `npm run build` | type-check and build the frontend into `frontend/dist` |
| `npm run sample` | regenerate the sample PDF |

To change the ports, set the environment variables first, for example `API_PORT=8100 WEB_PORT=5180 npm run dev`.

## Project layout

```
backend/
  app/main.py          FastAPI routes (one group per wizard step)
  app/extraction.py    PyMuPDF + pikepdf analysis, field suggestions, document type
  app/mapping.py       JSON path resolution, formatting, validation
  app/generation.py    PyMuPDF (forms, text redaction, images) -> ReportLab overlay -> pikepdf merge
  app/mock_data.py     the mock GET API payload
  app/storage.py       per-document folders under backend/data/
  tools/make_sample_pdf.py   sample template (normal, /Rotate 90 and offset-MediaBox pages + AcroForm)
  tests/test_api.py
frontend/
  src/state/wizard.tsx       reducer, step completion and invalidation, localStorage persistence
  src/steps/*.tsx            one component per step
  src/components/pdf/        PDF.js page renderer and viewer
  src/components/ui/         shadcn/ui components
scripts/                     cross-platform setup/dev helpers used by npm scripts
```

## How generation preserves the original

- **Text-only redaction**: template text is removed with `apply_redactions(images=NONE, graphics=NONE)`. Backgrounds, images and vector art stay untouched.
- **ReportLab overlay**: new values are drawn at the original baseline, in the original colour and size. If the PDF embeds the font un-subsetted, the same font is reused. Otherwise the closest standard font (sans, serif or mono, with bold and italic) is used.
- **pikepdf merge**: the overlay is stamped onto each page. Rotated pages and non-zero MediaBox origins are handled; `tests/test_api.py` checks both.
- **AcroForm**: existing form fields are filled in place, and appearance streams are regenerated.

## API

Interactive docs: http://127.0.0.1:8000/docs. Main routes:

| Method | Path | Step |
|---|---|---|
| POST | `/api/documents` | 1: upload (multipart `file`) |
| POST / GET | `/api/documents/{id}/extract`, `/extraction` | 2 |
| GET / PUT | `/api/documents/{id}/review` | 3 |
| GET / PUT | `/api/documents/{id}/mappings`, GET `/mappings/download` | 4 |
| GET | `/api/mock/data` | mock GET API |
| POST | `/api/documents/{id}/preview` | 5 |
| POST | `/api/documents/{id}/generate`, GET `/generated.pdf` | 6 |

## Notes

- Scanned PDFs have no text to replace. Use manual fields to place values.
- Text in the standard fonts uses WinAnsi encoding. Characters outside it (for example ₹) need a PDF that embeds a full TrueType font.
- Server data lives in `backend/data/`. Delete it to clear every document.
