import * as React from "react";
import { AlertCircle, CheckCircle2, Download, FileJson, FilePlus2, RefreshCw } from "lucide-react";
import { StepShell } from "@/components/wizard/StepShell";
import { PdfViewer } from "@/components/pdf/PdfViewer";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import { RawJsonPanel } from "@/components/JsonViewer";
import type { RenderReport } from "@/lib/types";
import { useWizard } from "@/state/wizard";

export function GenerateStep() {
  const { state, dispatch } = useWizard();
  const [running, setRunning] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [report, setReport] = React.useState<RenderReport | null>(null);
  const [confirmReset, setConfirmReset] = React.useState(false);
  const started = React.useRef(false);

  const run = React.useCallback(async () => {
    if (!state.documentId) return;
    setRunning(true);
    setError(null);
    try {
      const data = state.apiData ?? (await api.getMockData(state.apiSource));
      const res = await api.generate(state.documentId, data);
      setReport(res.render);
      dispatch({ type: "generated", url: `${res.generatedPdfUrl}?t=${Date.now()}` });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }, [state.documentId, state.apiData, state.apiSource, dispatch]);

  React.useEffect(() => {
    if (!state.generatedPdfUrl && !started.current) {
      started.current = true;
      void run();
    }
  }, [state.generatedPdfUrl, run]);

  const stem = (state.uploadedFile?.name ?? "document.pdf").replace(/\.pdf$/i, "");

  return (
    <StepShell
      step={6}
      wide
      description="The final PDF is built on top of the original file: its layout, colours, images and fonts are preserved, and only the mapped content changes."
      status={running ? "processing" : error ? "error" : state.generatedPdfUrl ? "complete" : "waiting"}
      canNext={false}
    >
      {running && (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-14">
            <Spinner className="size-8 text-neutral-500" />
            <p className="font-medium">Generating your document…</p>
          </CardContent>
        </Card>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>Generation failed</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2">
            {error}
            <Button size="sm" variant="outline" onClick={() => void run()}><RefreshCw /> Try again</Button>
          </AlertDescription>
        </Alert>
      )}

      {state.generatedPdfUrl && !running && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Card className="min-w-0">
            <CardContent className="py-4">
              <PdfViewer url={state.generatedPdfUrl} title={`${stem}-populated.pdf`} />
            </CardContent>
          </Card>
          <div className="flex flex-col gap-4">
            <Card className="border-emerald-200 bg-emerald-50/50">
              <CardContent className="flex items-start gap-3 py-4">
                <CheckCircle2 className="mt-0.5 size-5 text-emerald-600" />
                <div className="text-sm">
                  <p className="font-medium text-emerald-900">Document generated</p>
                  {report && (
                    <p className="text-emerald-800">
                      {report.textFieldsDrawn} text values · {report.imagesPlaced} images · {report.formFieldsFilled} form fields
                    </p>
                  )}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Downloads</CardTitle>
                <CardDescription>Keep the mapping file to reuse this template configuration.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                <Button asChild>
                  <a href={state.generatedPdfUrl} download={`${stem}-populated.pdf`}><Download /> Download PDF</a>
                </Button>
                <Button asChild variant="outline">
                  <a href={api.mappingDownloadUrl(state.documentId!)} download={`${stem}.mapping.json`}><FileJson /> Download mapping JSON</a>
                </Button>
                <Button variant="ghost" onClick={() => void run()}><RefreshCw /> Regenerate</Button>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="flex flex-col gap-2 py-4">
                {!confirmReset ? (
                  <Button variant="outline" onClick={() => setConfirmReset(true)}><FilePlus2 /> Start new document</Button>
                ) : (
                  <>
                    <p className="text-sm">Start over? Your files stay on the server, but the wizard will be cleared.</p>
                    <div className="flex gap-2">
                      <Button className="flex-1" onClick={() => dispatch({ type: "reset" })}>Start new</Button>
                      <Button className="flex-1" variant="outline" onClick={() => setConfirmReset(false)}>Cancel</Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
      {state.generatedPdfUrl && !running && (
        <RawJsonPanel className="mt-4" description="what went into the final document"
          sources={[
            { label: "Field mappings", data: state.fieldMappings, filename: "field-mappings.json" },
            { label: "Selected elements", data: state.selectedElements, filename: "selected-elements.json" },
            { label: "Render report", data: report, filename: "generate-render.json" },
            { label: "API data", data: state.apiData, filename: "api-data.json" },
          ]} />
      )}
    </StepShell>
  );
}
