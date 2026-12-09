import * as React from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Code2, Pencil, RefreshCw, XCircle } from "lucide-react";
import { StepShell } from "@/components/wizard/StepShell";
import { PdfViewer } from "@/components/pdf/PdfViewer";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import { RawJsonPanel } from "@/components/JsonViewer";
import { useWizard } from "@/state/wizard";

export function PreviewStep() {
  const { state, dispatch } = useWizard();
  const [running, setRunning] = React.useState(false);
  const [phase, setPhase] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [page, setPage] = React.useState(0);
  const [origPage, setOrigPage] = React.useState(0);
  const [layout, setLayout] = React.useState<"split" | "single">("split");
  const [showJson, setShowJson] = React.useState(false);
  const started = React.useRef(false);

  const run = React.useCallback(async () => {
    if (!state.documentId) return;
    setRunning(true);
    setError(null);
    try {
      setPhase(`Fetching data from GET ${api.mockDataUrl(state.apiSource)}`);
      const data = await api.getMockData(state.apiSource);
      dispatch({ type: "setApiData", data });
      setPhase("Resolving JSON paths and populating the PDF");
      const res = await api.preview(state.documentId, data);
      dispatch({ type: "previewed", result: { ...res, previewUrl: `${res.previewUrl}?t=${Date.now()}`, createdAt: new Date().toISOString() } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }, [state.documentId, state.apiSource, dispatch]);

  React.useEffect(() => {
    if (!state.previewResult && !started.current) {
      started.current = true;
      void run();
    }
  }, [state.previewResult, run]);

  const result = state.previewResult;
  const v = result?.validation;
  const pagesAdded = Math.max(0, (result?.render.pageCount ?? 0) - (state.uploadedFile?.pageCount ?? 0));
  const fieldRows = (v?.fields ?? []).filter((f) => f.kind !== "table");
  const counts = {
    mapped: fieldRows.filter((f) => f.status === "mapped").length,
    missing: fieldRows.filter((f) => f.status === "missing" || f.status === "invalid").length,
    unmapped: fieldRows.filter((f) => f.status === "unmapped").length,
  };
  const errors = v?.issues.filter((i) => i.severity === "error") ?? [];
  const warnings = v?.issues.filter((i) => i.severity === "warning") ?? [];

  return (
    <StepShell
      step={5}
      wide
      description="The mock GET API is called, each saved JSON path is resolved and the original PDF is populated, including generated table rows. Mapped values are highlighted green, problems red."
      status={running ? "processing" : error || (v && !v.valid) ? "error" : v?.valid ? "complete" : "waiting"}
      canNext={!!v?.valid && !running}
      nextHint={v && !v.valid ? "Fix the validation errors (edit mappings)" : "Waiting for the preview"}
      actions={
        <>
          <Button variant="outline" size="sm" onClick={() => dispatch({ type: "goTo", step: 4 })}>
            <Pencil /> Edit mappings
          </Button>
          <Button variant="outline" size="sm" disabled={running} onClick={() => void run()}>
            <RefreshCw /> Refresh
          </Button>
        </>
      }
    >
      {running && (
        <Card className="mb-4">
          <CardContent className="flex items-center gap-3 py-4 text-sm">
            <Spinner /> {phase}…
          </CardContent>
        </Card>
      )}
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertCircle />
          <AlertTitle>Preview failed</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {v && result && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Summary label="Validation" value={v.valid ? "Passed" : "Failed"} tone={v.valid ? "good" : "bad"} />
            <Summary label="Mapped fields" value={String(counts.mapped)} tone="good" />
            <Summary label="Missing / invalid" value={String(counts.missing)} tone={counts.missing ? "bad" : "neutral"} />
            <Summary label="Unmapped" value={String(counts.unmapped)} tone={counts.unmapped ? "warn" : "neutral"} />
          </div>

          {(errors.length > 0 || warnings.length > 0) && (
            <Card>
              <CardHeader className="pb-0">
                <CardTitle className="text-base">Validation details</CardTitle>
              </CardHeader>
              <CardContent className="flex max-h-56 flex-col gap-1.5 overflow-auto text-sm">
                {errors.map((i, n) => (
                  <p key={`e${n}`} className="flex items-start gap-2 text-red-700">
                    <XCircle className="mt-0.5 size-4 shrink-0" /><span><strong>{i.label}</strong>: {i.message}</span>
                  </p>
                ))}
                {warnings.map((i, n) => (
                  <p key={`w${n}`} className="flex items-start gap-2 text-amber-800">
                    <AlertTriangle className="mt-0.5 size-4 shrink-0" /><span><strong>{i.label}</strong>: {i.message}</span>
                  </p>
                ))}
              </CardContent>
            </Card>
          )}

          <div className="flex justify-end">
            <div className="flex rounded-md border bg-white p-0.5 text-xs">
              {(["split", "single"] as const).map((l) => (
                <button key={l} onClick={() => setLayout(l)}
                  className={`rounded px-2.5 py-1 ${layout === l ? "bg-neutral-900 text-white" : "text-neutral-600"}`}>
                  {l === "split" ? "Original vs populated" : "Populated only (large)"}
                </button>
              ))}
            </div>
          </div>
          {pagesAdded > 0 && (
            <p className="text-muted-foreground text-xs">
              {pagesAdded} page{pagesAdded > 1 ? "s were" : " was"} added because a table grew past its page, so the two
              viewers page independently.
            </p>
          )}
          <div className={`grid gap-4 ${layout === "split" ? "lg:grid-cols-2" : ""}`}>
            {layout === "split" && (
              <Card className="min-w-0">
                <CardContent className="py-4">
                  <PdfViewer url={state.documentId ? api.fileUrl(state.documentId) : null} title="Original"
                    controlledPage={pagesAdded > 0 ? origPage : page} onPageChange={pagesAdded > 0 ? setOrigPage : setPage} />
                </CardContent>
              </Card>
            )}
            <Card className="min-w-0">
              <CardContent className="py-4">
                <PdfViewer
                  url={result.previewUrl}
                  controlledPage={page}
                  onPageChange={setPage}
                  title={
                    <span className="flex items-center gap-3">
                      Populated
                      <span className="flex items-center gap-2 text-[11px] font-normal text-neutral-600">
                        <Swatch className="border-emerald-600 bg-emerald-500/20" /> mapped
                        <Swatch className="border-blue-600 bg-blue-500/20" /> changed
                        <Swatch className="border-red-600 bg-red-500/30" /> missing
                      </span>
                    </span>
                  }
                />
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader className="pb-0"><CardTitle className="text-base">Field values</CardTitle></CardHeader>
              <CardContent className="max-h-80 overflow-auto">
                <table className="w-full text-sm">
                  <thead className="text-muted-foreground text-left text-xs">
                    <tr className="border-b"><th className="py-2 pr-2 font-medium">Field</th><th className="py-2 pr-2 font-medium">Value</th><th className="py-2 font-medium">Status</th></tr>
                  </thead>
                  <tbody>
                    {fieldRows.map((f) => (
                      <tr key={f.fieldId} className="border-b last:border-0">
                        <td className="max-w-48 truncate py-1.5 pr-2">{f.label}</td>
                        <td className="max-w-56 truncate py-1.5 pr-2 font-mono text-xs">
                          {f.formatted ?? (f.rows !== undefined ? `${f.rows} rows` : "—")}
                        </td>
                        <td className="py-1.5">
                          <Badge variant={f.status === "mapped" ? "success" : f.status === "unmapped" ? "warning" : "destructive"} className="capitalize">
                            {f.status}
                          </Badge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-0">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base">API response</CardTitle>
                  <Button variant="ghost" size="sm" onClick={() => setShowJson((s) => !s)}><Code2 /> {showJson ? "Hide" : "Show"} JSON</Button>
                </div>
              </CardHeader>
              <CardContent className="text-sm">
                <p className="text-muted-foreground">
                  Fetched from <span className="font-mono">GET /api/mock/data</span> at {new Date(result.createdAt).toLocaleTimeString()}.
                  {" "}{result.render.textFieldsDrawn} text values, {result.render.imagesPlaced} images and {result.render.formFieldsFilled} form fields were populated
                  {result.render.rowsAdded ? `; ${result.render.rowsAdded} table row${result.render.rowsAdded > 1 ? "s were" : " was"} added in the template's row design` : ""}.
                </p>
                {showJson && (
                  <pre className="mt-3 max-h-64 overflow-auto rounded-md bg-neutral-950 p-3 text-[11px] text-neutral-100">
                    {JSON.stringify(state.apiData, (_k, val) => (typeof val === "string" && val.startsWith("data:image") ? `${val.slice(0, 40)}…` : val), 2)}
                  </pre>
                )}
              </CardContent>
            </Card>
          </div>
          <RawJsonPanel description="API data, validation and render report"
            sources={[
              { label: "API response", data: state.apiData, filename: "api-response.json" },
              { label: "Validation", data: v, filename: "preview-validation.json" },
              { label: "Render report", data: result.render, filename: "preview-render.json" },
            ]} />
        </div>
      )}
    </StepShell>
  );
}

function Summary({ label, value, tone }: { label: string; value: string; tone: "good" | "bad" | "warn" | "neutral" }) {
  const icon = tone === "good" ? <CheckCircle2 className="text-emerald-600" /> : tone === "bad" ? <XCircle className="text-red-600" /> : tone === "warn" ? <AlertTriangle className="text-amber-600" /> : <CheckCircle2 className="text-neutral-400" />;
  return (
    <Card>
      <CardContent className="flex items-center gap-3 py-4">
        <span className="[&>svg]:size-5">{icon}</span>
        <div>
          <p className="text-lg leading-tight font-semibold">{value}</p>
          <p className="text-muted-foreground text-xs">{label}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function Swatch({ className }: { className: string }) {
  return <span className={`inline-block h-2.5 w-3 rounded-[2px] border ${className}`} />;
}
