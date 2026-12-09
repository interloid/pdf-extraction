import * as React from "react";
import {
  AlertCircle, FileSearch, FileType2, FormInput, Image as ImageIcon, Layers, PenTool, RefreshCw, ScanText, Sparkles, Type,
} from "lucide-react";
import { StepShell } from "@/components/wizard/StepShell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import type { ExtractionResult } from "@/lib/types";
import { JsonViewer } from "@/components/JsonViewer";
import { NativeSelect } from "@/components/ui/select";
import { useWizard } from "@/state/wizard";

const PHASES = ["Reading document structure", "Extracting text, fonts and colours", "Finding images and drawings", "Detecting form fields"];

export function ExtractStep() {
  const { state, dispatch } = useWizard();
  const [running, setRunning] = React.useState(false);
  const [phase, setPhase] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const started = React.useRef(false);

  const run = React.useCallback(async () => {
    if (!state.documentId) return;
    setRunning(true);
    setError(null);
    setPhase(0);
    const timer = window.setInterval(() => setPhase((p) => Math.min(PHASES.length - 1, p + 1)), 450);
    try {
      const result = await api.extract(state.documentId);
      dispatch({ type: "extracted", result });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      window.clearInterval(timer);
      setRunning(false);
    }
  }, [state.documentId, dispatch]);

  // Analyse automatically the first time this step is opened for a document.
  React.useEffect(() => {
    if (!state.extractionResult && !started.current) {
      started.current = true;
      void run();
    }
  }, [state.extractionResult, run]);

  const r = state.extractionResult;
  const s = r?.summary;

  return (
    <StepShell
      step={2}
      description="The uploaded PDF is analysed with PyMuPDF and pikepdf: text with coordinates, fonts, colours, images, vector drawings, page sizes and existing form fields."
      status={running ? "processing" : error ? "error" : r ? "complete" : "waiting"}
      canNext={!!r && !running}
      nextHint="Wait for the analysis to finish"
      actions={
        r && !running ? (
          <Button variant="outline" size="sm" onClick={() => void run()}>
            <RefreshCw /> Re-run analysis
          </Button>
        ) : null
      }
    >
      {running && (
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-14">
            <Spinner className="size-8 text-neutral-500" />
            <div className="text-center">
              <p className="font-medium">Analyzing {state.uploadedFile?.name}</p>
              <p className="text-muted-foreground text-sm">{PHASES[phase]}…</p>
            </div>
          </CardContent>
        </Card>
      )}

      {error && !running && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>Extraction failed</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3">
            {error}
            <Button size="sm" variant="outline" onClick={() => void run()}>
              <RefreshCw /> Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {r && s && !running && (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
            <Stat icon={<Layers />} label="Total pages" value={s.totalPages} />
            <Stat icon={<Type />} label="Text elements" value={s.totalTextElements} />
            <Stat icon={<ImageIcon />} label="Images" value={s.totalImages} />
            <Stat icon={<Sparkles />} label="Detected fields" value={s.totalDetectedFields} />
            <Stat icon={<FormInput />} label="Existing form fields" value={s.existingFormFields} />
            <Stat icon={<PenTool />} label="Vector drawings" value={s.totalDrawings} />
          </div>

          <Card>
            <CardContent className="flex flex-wrap items-center gap-x-8 gap-y-3">
              <div className="flex items-center gap-3">
                <FileSearch className="text-muted-foreground size-5" />
                <div>
                  <p className="text-muted-foreground text-xs">Document type</p>
                  <p className="font-medium">{s.documentType}</p>
                </div>
              </div>
              <Meta label="PDF version" value={r.structure.pdfVersion ?? "—"} />
              <Meta label="AcroForm" value={r.structure.hasAcroForm ? `${r.structure.acroFormFieldCount} fields` : "None"} />
              <Meta label="Fonts" value={String(s.fontCount)} />
              {r.metadata.title && <Meta label="Title" value={r.metadata.title} />}
              {r.metadata.producer && <Meta label="Producer" value={r.metadata.producer} />}
            </CardContent>
          </Card>

          {r.warnings.map((w) => (
            <Alert key={w} variant="warning">
              <ScanText />
              <AlertDescription>{w}</AlertDescription>
            </Alert>
          ))}

          <div className="grid gap-6 lg:grid-cols-5">
            <Card className="lg:col-span-3">
              <CardHeader>
                <CardTitle className="text-base">Pages</CardTitle>
                <CardDescription>Dimensions are in PDF points (1/72 inch), as displayed.</CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-muted-foreground text-left text-xs">
                    <tr className="border-b">
                      <th className="py-2 pr-3 font-medium">Page</th>
                      <th className="py-2 pr-3 font-medium">Size</th>
                      <th className="py-2 pr-3 font-medium">Rotation</th>
                      <th className="py-2 pr-3 font-medium">Text</th>
                      <th className="py-2 pr-3 font-medium">Images</th>
                      <th className="py-2 pr-3 font-medium">Drawings</th>
                      <th className="py-2 font-medium">Form fields</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.pages.map((p) => (
                      <tr key={p.index} className="border-b last:border-0">
                        <td className="py-2 pr-3 font-medium">{p.index + 1}</td>
                        <td className="py-2 pr-3 tabular-nums">{p.width.toFixed(0)} × {p.height.toFixed(0)}</td>
                        <td className="py-2 pr-3">{p.rotation}°</td>
                        <td className="py-2 pr-3 tabular-nums">{p.textElements.length}</td>
                        <td className="py-2 pr-3 tabular-nums">{p.images.length}</td>
                        <td className="py-2 pr-3 tabular-nums">{p.drawingCount}</td>
                        <td className="py-2 tabular-nums">{p.formFields.length}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            <div className="flex flex-col gap-6 lg:col-span-2">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Fonts</CardTitle>
                </CardHeader>
                <CardContent className="flex max-h-56 flex-col gap-2 overflow-auto">
                  {r.fonts.length === 0 && <p className="text-muted-foreground text-sm">No fonts (image-only document).</p>}
                  {r.fonts.map((f) => (
                    <div key={f.name} className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <FileType2 className="text-muted-foreground size-3.5 shrink-0" />
                        <span className="truncate">{f.name || `Unnamed ${f.type} font`}</span>
                      </span>
                      <span className="flex shrink-0 gap-1">
                        <Badge variant="outline">{f.type}</Badge>
                        {f.embedded ? <Badge variant="success">{f.subset ? "subset" : "embedded"}</Badge> : <Badge variant="secondary">standard</Badge>}
                      </span>
                    </div>
                  ))}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Existing form fields</CardTitle>
                </CardHeader>
                <CardContent className="flex max-h-56 flex-col gap-2 overflow-auto">
                  {r.formFields.length === 0 && <p className="text-muted-foreground text-sm">This PDF has no AcroForm fields.</p>}
                  {r.formFields.map((f) => (
                    <div key={f.id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="truncate">{f.name || `Unnamed ${f.type} font`}</span>
                      <span className="flex shrink-0 gap-1">
                        <Badge variant="outline">{f.type}</Badge>
                        <Badge variant="secondary">p.{f.page + 1}</Badge>
                      </span>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>
          </div>

          <RawExtraction result={r} fileStem={(state.uploadedFile?.name ?? "document").replace(/\.pdf$/i, "")} />
        </div>
      )}
    </StepShell>
  );
}

function Stat({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-2 py-4">
        <span className="text-muted-foreground [&>svg]:size-4">{icon}</span>
        <span className="text-2xl font-semibold tabular-nums">{value.toLocaleString()}</span>
        <span className="text-muted-foreground text-xs">{label}</span>
      </CardContent>
    </Card>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-muted-foreground text-xs">{label}</p>
      <p className="max-w-56 truncate text-sm font-medium">{value}</p>
    </div>
  );
}

const SECTIONS = [
  { value: "all", label: "Everything" },
  { value: "summary", label: "Summary" },
  { value: "textElements", label: "Text elements" },
  { value: "images", label: "Images" },
  { value: "drawings", label: "Vector drawings" },
  { value: "formFields", label: "Form fields" },
  { value: "fonts", label: "Fonts" },
  { value: "detectedFields", label: "Detected fields" },
  { value: "structure", label: "Structure & metadata" },
] as const;
type Section = (typeof SECTIONS)[number]["value"];

/** Full extraction output as JSON, narrowed by page and section. */
function RawExtraction({ result, fileStem }: { result: ExtractionResult; fileStem: string }) {
  const [page, setPage] = React.useState<"all" | number>("all");
  const [section, setSection] = React.useState<Section>("all");

  const data = React.useMemo(() => {
    const pages = page === "all" ? result.pages : [result.pages[page]];
    const onPage = <T extends { page: number }>(items: T[]) => (page === "all" ? items : items.filter((i) => i.page === page));
    const textIds = new Set(pages.flatMap((p) => p.textElements.map((t) => t.id)));
    switch (section) {
      case "summary":
        return result.summary;
      case "textElements":
        return pages.flatMap((p) => p.textElements);
      case "images":
        return pages.flatMap((p) => p.images.map((i) => ({ page: p.index, ...i })));
      case "drawings":
        return pages.flatMap((p) => p.drawings.map((d) => ({ page: p.index, ...d })));
      case "formFields":
        return onPage(result.formFields);
      case "fonts":
        return page === "all" ? result.fonts : result.fonts.filter((f) => f.pages.includes(page));
      case "detectedFields":
        return result.detectedFields.filter((d) => textIds.has(d.elementId));
      case "structure":
        return { structure: result.structure, metadata: result.metadata, warnings: result.warnings, extractedAt: result.extractedAt };
      default:
        return page === "all" ? result : result.pages[page];
    }
  }, [result, page, section]);

  const count = Array.isArray(data) ? `${data.length} item${data.length === 1 ? "" : "s"}` : null;
  const name = `${fileStem}-extraction${page === "all" ? "" : `-page${page + 1}`}${section === "all" ? "" : `-${section}`}.json`;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <CardTitle className="text-base">Extracted raw JSON</CardTitle>
            <CardDescription>
              Everything the analysis returned. Coordinates are PDF points in displayed page space, origin top-left.
              {result.pages.some((p) => p.drawingCount > p.drawings.length) && " Drawings are capped at 400 per page."}
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {count && <Badge variant="secondary">{count}</Badge>}
            <NativeSelect className="h-8 w-36 text-xs" value={String(page)}
              onChange={(e) => setPage(e.target.value === "all" ? "all" : Number(e.target.value))}>
              <option value="all">All pages</option>
              {result.pages.map((p) => <option key={p.index} value={p.index}>Page {p.index + 1}</option>)}
            </NativeSelect>
            <NativeSelect className="h-8 w-44 text-xs" value={section} onChange={(e) => setSection(e.target.value as Section)}>
              {SECTIONS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
            </NativeSelect>
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <JsonViewer key={`${page}-${section}`} data={data} filename={name} />
      </CardContent>
    </Card>
  );
}
