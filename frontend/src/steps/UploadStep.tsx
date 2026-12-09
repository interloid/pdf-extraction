import * as React from "react";
import { CheckCircle2, FileText, RefreshCw, UploadCloud, AlertCircle } from "lucide-react";
import { StepShell } from "@/components/wizard/StepShell";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { api } from "@/lib/api";
import { loadPdf } from "@/lib/pdf";
import { cn, formatBytes } from "@/lib/utils";
import { useWizard } from "@/state/wizard";

const MAX_MB = 50;

export function UploadStep() {
  const { state, dispatch } = useWizard();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = React.useState(false);
  const [pending, setPending] = React.useState<{ name: string; size: number; pageCount: number | null } | null>(null);
  const [progress, setProgress] = React.useState(0);
  const [uploading, setUploading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const handleFile = async (file: File) => {
    setError(null);
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setError("Please choose a PDF file.");
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      setError(`The file is ${formatBytes(file.size)}; the limit is ${MAX_MB} MB.`);
      return;
    }
    setPending({ name: file.name, size: file.size, pageCount: null });
    // Read the page count locally first so the user sees it immediately.
    try {
      const pdf = await loadPdf(await file.arrayBuffer());
      setPending({ name: file.name, size: file.size, pageCount: pdf.numPages });
      void pdf.destroy();
    } catch {
      setError("This PDF could not be read. It may be damaged or password protected.");
      setPending(null);
      return;
    }
    setUploading(true);
    setProgress(0);
    try {
      const meta = await api.upload(file, setProgress);
      setProgress(100);
      dispatch({ type: "uploaded", meta });
      setPending(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  };

  const file = state.uploadedFile;
  const showDropzone = !file || pending || uploading;

  return (
    <StepShell
      step={1}
      description="Choose the PDF you want to use as a template. The original file is stored unchanged and used as the base for the final document."
      status={uploading ? "processing" : error ? "error" : file ? "complete" : "waiting"}
      canNext={!!state.documentId && !uploading}
      nextHint="Upload a PDF to continue"
    >
      <div className="mx-auto flex max-w-3xl flex-col gap-4">
        {file && !pending && !uploading && (
          <Card>
            <CardContent className="flex items-center gap-4">
              <div className="flex size-12 items-center justify-center rounded-lg bg-red-50 text-red-600">
                <FileText className="size-6" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{file.name}</p>
                <p className="text-muted-foreground text-sm">
                  {formatBytes(file.size)} · {file.pageCount} page{file.pageCount === 1 ? "" : "s"} · uploaded{" "}
                  {new Date(file.uploadedAt).toLocaleString()}
                </p>
              </div>
              <div className="flex items-center gap-2 text-sm text-emerald-700">
                <CheckCircle2 className="size-4" /> Uploaded
              </div>
            </CardContent>
          </Card>
        )}

        {showDropzone ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => !uploading && inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed bg-white px-6 py-14 text-center transition-colors",
              dragging ? "border-neutral-900 bg-neutral-50" : "border-neutral-300 hover:border-neutral-400",
              uploading && "cursor-default",
            )}
          >
            <div className="rounded-full bg-neutral-100 p-3">
              <UploadCloud className="size-6 text-neutral-600" />
            </div>
            {pending ? (
              <div className="w-full max-w-sm">
                <p className="truncate font-medium">{pending.name}</p>
                <p className="text-muted-foreground mb-3 text-sm">
                  {formatBytes(pending.size)}
                  {pending.pageCount !== null && ` · ${pending.pageCount} page${pending.pageCount === 1 ? "" : "s"}`}
                </p>
                <Progress value={progress} />
                <p className="text-muted-foreground mt-2 text-xs">{uploading ? `Uploading… ${progress}%` : "Reading file…"}</p>
              </div>
            ) : (
              <>
                <div>
                  <p className="font-medium">Drag and drop your PDF here</p>
                  <p className="text-muted-foreground text-sm">or click to browse · PDF up to {MAX_MB} MB</p>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={(e) => { e.stopPropagation(); inputRef.current?.click(); }}>
                  Select file
                </Button>
              </>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-lg border bg-white px-4 py-3">
            <p className="text-muted-foreground text-sm">
              Replacing the file starts a new document and clears extraction, review and mappings.
            </p>
            <Button variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
              <RefreshCw /> Replace file
            </Button>
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
            e.target.value = "";
          }}
        />

        {error && (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>Upload failed</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </StepShell>
  );
}
