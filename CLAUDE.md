# PDF Mapping Wizard

A six-step wizard that turns any PDF into a data-driven template:
**Upload → Extract → Review → JSON Mapping → Preview → Generate.**
It does real extraction and generation. Only the GET API (`/api/mock/data`) is mock data.

- **Frontend:** React 19 + TypeScript + Vite 7 + Tailwind v4 + shadcn-style UI + PDF.js (`pdfjs-dist` 5.7)
- **Backend:** FastAPI + PyMuPDF + pikepdf + ReportLab (+ Pillow)

A visual walkthrough of the internals is in `docs/how-it-works.html`, also published as a claude.ai artifact. Read it first for the data flow.

## Commands (run from this folder)

| Command | What it does |
|---|---|
| `npm run setup` | once: creates `backend/.venv`, installs Python and npm deps, builds `samples/sample-invoice.pdf` |
| `npm run dev` | API on http://127.0.0.1:8000 and web on http://localhost:5173 (Vite proxies `/api`) |
| `npm run dev:api` / `npm run dev:web` | start only one side |
| `npm test` | backend pytest suite (18 tests, all passing) |
| `npm run build` | `tsc -b && vite build` for the frontend (passes) |
| `npm run sample` | regenerate the sample PDF (4 pages; page 4 is a "Quotation" with an image placeholder and a striped table) |

Ports can be changed with the `API_PORT` and `WEB_PORT` environment variables. Vite uses `strictPort`.

**Windows gotcha:** when a dev server is stopped from a background task, the uvicorn and Vite child processes can be left running and keep ports 8000/5173 busy. Find the owner with `Get-NetTCPConnection -LocalPort 5173` and kill it with `taskkill /T /F /PID <pid>`. Never kill a server the user started without asking.

## Layout

```
backend/app/
  main.py         FastAPI routes, one per step; _render() is shared by preview and generate
  storage.py      backend/data/documents/<documentId>/ (override with PDF_WIZARD_DATA_DIR): original.pdf, meta.json, extraction.json, review.json, mappings.json, preview.pdf, generated.pdf
  extraction.py   PyMuPDF get_text("dict") → flat elements; images, drawings, widgets, fonts; detectedFields; documentType
  mapping.py      resolve(jsonPath), format_value(type, format), validate() → mapped | missing | unmapped | invalid
  generation.py   build_plan → fill widgets → text-only redaction → images → overlays → table expansion
  mock_data.py    built-in "invoice" mock (invoice JSON + generated logo PNG)
  mock_sources.py registry of mock GET APIs: built-ins + every backend/mocks/<id>.json (+ optional <id>.schema.json)
backend/mocks/   file-based mock sources, e.g. commercial_evaluation.json + commercial_evaluation.schema.json
backend/tests/    test_api.py (every endpoint + round trip), test_tables_images.py (rows, images, ₹, overflow),
                  test_mock_sources.py (listing, data/schema, discovery, validation against the chosen source)
frontend/src/
  state/wizard.tsx         reducer + context; persisted to localStorage key "pdf-mapping-wizard:v1"
  lib/types.ts, api.ts     shared types and the fetch client
  lib/fields.ts            syncMappings(): review.json → mapping list
  lib/schema.ts            schemaInfo(schema, "a.b[].c") → type/title/description ($ref, anyOf, items)
  steps/*Step.tsx          one component per step (Mapping 599 lines, Review 518: the biggest)
  components/pdf/          PdfPage (canvas + overlay(scale) render prop), PdfViewer
  components/wizard/       Stepper, StepShell, StartOver (restart same PDF / full reset)
  components/ui/           small shadcn-style primitives
  components/JsonViewer.tsx  the raw JSON panel shown in every step
```

## Data flow (do not break this during the redesign)

1. `POST /api/documents` checks size, the `%PDF-` header, that it opens, no password and ≥1 page, then writes `original.pdf` and `meta.json`.
2. `POST /extract` → `extraction.json`.
   - Element ids are `p{page}-b{block}-l{line}-s{span}`.
   - Every bbox is in **visual coordinates**: top-left origin, rotation applied, PDF points. Overlays are simply `bbox × scale`.
3. Review builds `selectedElements`:
   - Fields copied from each extraction element: id, page, bbox, origin, text, font, size, color, flags, direction.
   - Fields added: `classification` (static | replace | dynamic | table | ignore), `label`, `suggestedType`, `replacementText`, `manual`.
   - Static elements are not stored. Manual fields have ids like `m-<base36>`.
   - It auto-saves via `PUT /review` with a 450 ms debounce.
4. Mapping:
   - `syncMappings()` turns each dynamic element into a `{kind:"field", fieldId: el.id}`.
   - Table cells on one page become a single `{kind:"table", fieldId:"table-p<n>", jsonPath:<array>, columns:[…]}`.
   - AcroForm widgets become fields with `source:"formField"` and ids like `w-p0-x8`.
   - The user only picks `jsonPath`, `fieldType` and `format`.
   - `PUT /mappings` validates and saves a portable config (it embeds the elements and the data source).
5. Preview and Generate post `apiData` and always start from `original.pdf`.
   - `build_plan` joins mappings to elements **by id** for position and style, and resolves `jsonPath` against `apiData` for the value.
   - Generate returns 422 unless validation is clean.

Wire-format invariants: the API routes, the JSON shapes in `lib/types.ts`, the ids, the five classification names and the localStorage key. If the state shape changes, migrate the stored state instead of breaking it.

## Mock data sources

- `GET /api/mock/sources` → `{sources:[{id,title,description,hasSchema,builtin}], default:"invoice"}`
- `GET /api/mock/data?source=<id>` (no `source` = invoice) and `GET /api/mock/schema?source=<id>` (404 if none)
- Add a source by dropping `backend/mocks/<id>.json` (id: letters, digits, `_`, `-`) and optionally `<id>.schema.json`.
  - Files are read per request, so no restart is needed.
  - The schema's `title` and `description` become the source's name and description.
  - The folder can be moved with `PDF_WIZARD_MOCK_DIR`.
- The frontend keeps the choice in `state.apiSource` (persisted; old stored state defaults to "invoice"; kept on restart and new upload).
  - Changing it refetches `apiData` and clears the saved, validated and preview state. JSON paths are kept.
- `PUT /mappings` takes `dataSource` and validates against that source's data. The saved config records `dataSource.source`.
- In Mapping, a "Data source" select plus Data/Schema tabs. With a schema, each explorer row shows its schema type (violet), with the title and description in the tooltip.
- The commercial_evaluation image URLs use `images.example.test` (unresolvable), so image fields mapped to them render with a warning until real URLs or data URIs are used.

## Generation internals (generation.py)

- **Pipeline:**
  1. fitz: fill widgets, text-only redactions (`PDF_REDACT_TEXT_REMOVE`, images and line art kept), insert images.
  2. Snapshot the clean page forms.
  3. Overlay #1: early text ops.
  4. `_expand_tables`: the page becomes a form XObject drawn in clipped slices, plus row-band copies, plus an optional continuation page.
  5. Overlay #2: late ops (new rows), through a page index map.
- **`_page_form`** copies content bytes eagerly, because pikepdf `as_form_xobject` reads `/Contents` lazily at save time.
- **Tables:**
  - Rows are detected by alignment.
  - Band edges snap to drawings spanning ≥40% of the table width.
  - New rows alternate the last two row designs.
  - `_footer_top` anchors the footer.
  - `_shift_region` finds free space; overflow inserts a continuation page.
  - Each copy's clip is inset by T=0.75 to avoid hairlines.
  - Options: `clearSampleRows` and `expandRows` (both default true).
- **Images:** `format.imageArea` is `auto` (the enclosing drawn box, >1.5× the text and <60% of the page, inset ≤3pt) or `element`. `imageFit` is `contain`, `cover` (Pillow crop) or `stretch`.
- **Text:** `fit_text` shrinks to 70%, then truncates with an ellipsis, within `_available_width`.
- **Fonts:** `FontResolver` tries the standard 14 fonts (WinAnsi), then embedded TTFs, then a Unicode fallback (Arial / Segoe UI / DejaVu / Arial Unicode). The fallback is what makes ₹ render.
- **Render report:** `textFieldsDrawn`, `imagesPlaced`, `formFieldsFilled`, `rowsAdded`, `pageCount`, `pagesModified`, `warnings`. Preview shows "pages added" when `pageCount` > the uploaded page count.

## Current status (2026-12-09)

**Done and verified:**
- All six steps work end to end on the sample and on a real user document (a commercial evaluation report).
- A raw JSON panel in every step.
- The PDF viewer can be enlarged.
- Start over (restart or reset).
- Table rows are added in the template's design, with no overlap and the footer anchored.
- The image fills the placeholder.
- ₹ renders through the font fallback.
- Multiple mock data sources with schema hints (commercial_evaluation verified end to end: map → save valid → preview).

**Known limits:**
- Row expansion only works on rotation-0 pages, with one expansion per page.
- Template text that already shows ■ (a glyph missing from its font) only changes if it's marked `replace`.
- Data comes from mock sources only (built-in invoice + backend/mocks/*.json). There's no UI yet for a real API URL or headers.

**Next: UX redesign (a new session).** Goals:
- A friendlier, clearer flow.
- Better guidance in Review and Mapping, the two densest screens.
- Visual polish.

Constraints:
- Keep the backend contract and data flow above unchanged.
- Keep the existing features: raw JSON panels, the large viewer, start over, table/image options, the pages-added note.
- Run `npm run build` and `npm test` after changes, and check the real UI with `samples/sample-invoice.pdf`.

## Working conventions

- Implement fully. **Never leave TODO(human) or "Learn by Doing" handoffs.**
- Don't modify files outside `pdf-mapping-wizard/`.
- Commit only when asked. This folder is its own git repo (branch `master`).
