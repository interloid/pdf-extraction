import * as React from "react";
import {
  AlertCircle, CloudCheck, Eye, EyeOff, MousePointer2, SquareDashedMousePointer, Search, Sparkles, Trash2,
} from "lucide-react";
import { StepShell } from "@/components/wizard/StepShell";
import { PdfPage } from "@/components/pdf/PdfPage";
import { ViewerToolbar, useEscape } from "@/components/pdf/PdfViewer";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState } from "@/components/ui/empty-state";
import { api } from "@/lib/api";
import { RawJsonPanel } from "@/components/JsonViewer";
import { usePdfDocument } from "@/lib/pdf";
import type { Bbox, Classification, FieldType, SelectedElement, TextElement } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useWizard } from "@/state/wizard";

export const CLASSES: { value: Classification; label: string; hint: string }[] = [
  { value: "static", label: "Static", hint: "Keep as is" },
  { value: "replace", label: "Change", hint: "Replace with fixed text" },
  { value: "dynamic", label: "Dynamic", hint: "Fill from JSON data" },
  { value: "table", label: "Table", hint: "Repeating row cell" },
  { value: "ignore", label: "Ignore", hint: "Exclude from processing" },
];

const BOX: Record<Classification, string> = {
  static: "border-neutral-400/40 hover:bg-neutral-500/10",
  replace: "border-blue-500 bg-blue-500/15",
  dynamic: "border-emerald-500 bg-emerald-500/15",
  table: "border-violet-500 bg-violet-500/15",
  ignore: "border-neutral-400 border-dashed bg-neutral-400/10 opacity-60",
};

export const BADGE: Record<Classification, "outline" | "info" | "success" | "violet" | "secondary"> = {
  static: "outline",
  replace: "info",
  dynamic: "success",
  table: "violet",
  ignore: "secondary",
};

type AnyElement = TextElement | SelectedElement;

export function ReviewStep() {
  const { state, dispatch } = useWizard();
  const extraction = state.extractionResult;
  const fileUrl = state.documentId ? api.fileUrl(state.documentId) : null;
  const { pdf, error: pdfError, loading } = usePdfDocument(fileUrl);

  const [page, setPage] = React.useState(0);
  const [zoom, setZoom] = React.useState(1);
  const [fullscreen, setFullscreen] = React.useState(false);
  useEscape(fullscreen, React.useCallback(() => setFullscreen(false), []));
  const [hoverId, setHoverId] = React.useState<string | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [drawMode, setDrawMode] = React.useState(false);
  const [showStatic, setShowStatic] = React.useState(true);
  const [draft, setDraft] = React.useState<{ start: [number, number]; end: [number, number]; scale: number } | null>(null);
  const [search, setSearch] = React.useState("");
  const [filter, setFilter] = React.useState<Classification | "all">("all");
  const [save, setSave] = React.useState<{ status: "idle" | "saving" | "saved" | "error"; message?: string }>({ status: "idle" });

  const classified = React.useMemo(
    () => new Map(state.selectedElements.map((e) => [e.id, e])),
    [state.selectedElements],
  );
  const suggestions = React.useMemo(
    () => new Map((extraction?.detectedFields ?? []).map((d) => [d.elementId, d])),
    [extraction],
  );
  const pageInfo = extraction?.pages[page];
  const pageElements: AnyElement[] = React.useMemo(() => {
    if (!pageInfo) return [];
    const manual = state.selectedElements.filter((e) => e.manual && e.page === page);
    return [...pageInfo.textElements, ...manual];
  }, [pageInfo, state.selectedElements, page]);

  const classOf = (id: string): Classification => classified.get(id)?.classification ?? "static";

  // ---- persistence (debounced autosave to the backend)
  const first = React.useRef(true);
  React.useEffect(() => {
    if (!state.documentId) return;
    if (first.current) {
      first.current = false;
      if (state.reviewConfirmed) setSave({ status: "saved" });
      return;
    }
    setSave({ status: "saving" });
    const t = window.setTimeout(() => {
      api
        .saveReview(state.documentId!, state.selectedElements, state.reviewConfirmed)
        .then(() => setSave({ status: "saved" }))
        .catch((e: Error) => setSave({ status: "error", message: e.message }));
    }, 450);
    return () => window.clearTimeout(t);
  }, [state.selectedElements, state.reviewConfirmed, state.documentId]);

  const update = (el: AnyElement, classification: Classification, extra: Partial<SelectedElement> = {}) => {
    const prev = classified.get(el.id);
    const isManual = "manual" in el && !!el.manual;
    // No-op edits (re-clicking the same class, blurring an unchanged input) must not
    // invalidate saved mappings downstream.
    const current = prev?.classification ?? "static";
    if (current === classification &&
        Object.entries(extra).every(([k, v]) => (prev as Record<string, unknown> | undefined)?.[k] === v)) return;
    let next = state.selectedElements.filter((e) => e.id !== el.id);
    if (classification !== "static" || isManual) {
      const base: SelectedElement = {
        id: el.id,
        page: el.page,
        bbox: el.bbox,
        origin: el.origin,
        text: el.text,
        font: el.font,
        size: el.size,
        color: el.color,
        flags: el.flags,
        direction: el.direction,
        manual: isManual || undefined,
        label: prev?.label ?? ("label" in el ? el.label : undefined) ?? suggestions.get(el.id)?.suggestedLabel,
        suggestedType: prev?.suggestedType ?? suggestions.get(el.id)?.suggestedType,
        replacementText: prev?.replacementText,
        classification,
      };
      next = [...next, { ...base, ...extra }];
    }
    dispatch({ type: "setElements", elements: next });
  };

  const applySuggestions = () => {
    const next = [...state.selectedElements];
    for (const d of extraction?.detectedFields ?? []) {
      if (classified.has(d.elementId)) continue;
      const el = extraction!.pages.flatMap((p) => p.textElements).find((t) => t.id === d.elementId);
      if (!el) continue;
      next.push({
        id: el.id, page: el.page, bbox: el.bbox, origin: el.origin, text: el.text, font: el.font, size: el.size,
        color: el.color, flags: el.flags, direction: el.direction, classification: "dynamic",
        label: d.suggestedLabel, suggestedType: d.suggestedType,
      });
    }
    dispatch({ type: "setElements", elements: next });
  };

  const unappliedSuggestions = (extraction?.detectedFields ?? []).filter((d) => !classified.has(d.elementId)).length;

  // ---- manual field drawing
  const toPoints = (e: React.MouseEvent, scale: number): [number, number] => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return [(e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale];
  };
  const finishDraft = () => {
    if (!draft) return;
    const [x0, y0] = draft.start;
    const [x1, y1] = draft.end;
    const bbox: Bbox = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    setDraft(null);
    if (bbox[2] - bbox[0] < 4 || bbox[3] - bbox[1] < 4) return;
    const count = state.selectedElements.filter((e) => e.manual).length + 1;
    const id = `m-${Date.now().toString(36)}`;
    const h = bbox[3] - bbox[1];
    const el: SelectedElement = {
      id, page, bbox, text: "", manual: true, classification: "dynamic", label: `Manual field ${count}`,
      size: Math.max(6, Math.min(14, h * 0.7)), color: "#000000",
    };
    dispatch({ type: "setElements", elements: [...state.selectedElements, el] });
    setSelectedId(id);
    setDrawMode(false);
  };

  const selected: AnyElement | undefined =
    (selectedId && (classified.get(selectedId) ?? pageElements.find((e) => e.id === selectedId))) || undefined;

  const listed = pageElements.filter(
    (e) => (filter === "all" || classOf(e.id) === filter) && (!search || (e.text || ("label" in e ? e.label ?? "" : "")).toLowerCase().includes(search.toLowerCase())),
  );

  const counts = React.useMemo(() => {
    const c: Record<Classification, number> = { static: 0, replace: 0, dynamic: 0, table: 0, ignore: 0 };
    for (const e of state.selectedElements) c[e.classification]++;
    return c;
  }, [state.selectedElements]);

  if (!extraction) {
    return (
      <StepShell step={3} description="" canNext={false}>
        <EmptyState icon={<AlertCircle />} title="No extraction result" description="Go back and analyze the PDF first." />
      </StepShell>
    );
  }

  const pageCount = extraction.pages.length;
  const canNext = state.reviewConfirmed && save.status !== "saving" && save.status !== "error";

  return (
    <StepShell
      step={3}
      wide
      description="Hover to inspect, click to select. Mark each element as static, changed, dynamic, table content or ignored, and draw manual fields where the template has empty space to fill."
      status={save.status === "error" ? "error" : state.reviewConfirmed ? "complete" : "in-progress"}
      canNext={canNext}
      nextHint={!state.reviewConfirmed ? "Confirm that you've reviewed the document" : "Saving…"}
      actions={
        <span className="text-muted-foreground flex items-center gap-1.5 text-xs">
          {save.status === "saving" && <><Spinner className="size-3" /> Saving</>}
          {save.status === "saved" && <><CloudCheck className="size-3.5" /> Saved</>}
          {save.status === "error" && <span className="text-red-600">Save failed: {save.message}</span>}
        </span>
      }
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* ---------- viewer ---------- */}
        <Card className={cn("min-w-0 overflow-hidden", fullscreen && "fixed inset-0 z-50 flex flex-col rounded-none")}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => setShowStatic((v) => !v)}>
                {showStatic ? <Eye /> : <EyeOff />} Boxes
              </Button>
              <Button variant={drawMode ? "default" : "outline"} size="sm" onClick={() => setDrawMode((v) => !v)}>
                {drawMode ? <SquareDashedMousePointer /> : <MousePointer2 />}
                {drawMode ? "Drag to draw a field" : "Add manual field"}
              </Button>
            </div>
            <ViewerToolbar zoom={zoom} setZoom={setZoom} page={page} count={pageCount} setPage={setPage}
              fullscreen={fullscreen} setFullscreen={setFullscreen} />
          </div>
          <div className={cn("bg-muted/60 overflow-auto p-3", fullscreen ? "min-h-0 flex-1" : "h-[calc(100vh-14rem)] min-h-[560px]")}>
            {loading && <div className="flex h-96 items-center justify-center"><Spinner className="size-6 text-neutral-400" /></div>}
            {pdfError && <EmptyState icon={<AlertCircle />} title="Could not render PDF" description={pdfError} />}
            {pdf && (
              <PdfPage
                pdf={pdf}
                pageIndex={page}
                zoom={zoom}
                overlayProps={{
                  className: cn("absolute inset-0", drawMode && "cursor-crosshair"),
                }}
                overlay={(scale) => (
                  <div
                    className="absolute inset-0"
                    onMouseDown={(e) => {
                      if (!drawMode) return;
                      const p = toPoints(e, scale);
                      setDraft({ start: p, end: p, scale });
                    }}
                    onMouseMove={(e) => draft && setDraft({ ...draft, end: toPoints(e, scale) })}
                    onMouseUp={finishDraft}
                    onMouseLeave={() => draft && finishDraft()}
                  >
                    {pageInfo?.formFields.map((w) => (
                      <div key={w.id} title={`Form field: ${w.name}`}
                        className="pointer-events-none absolute rounded-[2px] border border-dashed border-orange-500 bg-orange-400/10"
                        style={boxStyle(w.bbox, scale)} />
                    ))}
                    {pageElements.map((el) => {
                      const cls = classOf(el.id);
                      const isSel = el.id === selectedId;
                      const isHover = el.id === hoverId;
                      if (!showStatic && cls === "static" && !isSel && !isHover) return null;
                      const manual = "manual" in el && el.manual;
                      return (
                        <button
                          key={el.id}
                          type="button"
                          title={el.text || ("label" in el ? el.label : "")}
                          onMouseEnter={() => setHoverId(el.id)}
                          onMouseLeave={() => setHoverId(null)}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedId(el.id);
                          }}
                          className={cn(
                            "absolute rounded-[2px] border transition-colors",
                            BOX[cls],
                            manual && "border-2 border-amber-500 bg-amber-400/20",
                            drawMode && "pointer-events-none",
                            isHover && "border-sky-500 bg-sky-400/25",
                            isSel && "z-10 border-2 border-neutral-900 ring-2 ring-neutral-900/20",
                          )}
                          style={boxStyle(el.bbox, scale)}
                        >
                          {manual && (
                            <span className="absolute -top-4 left-0 rounded bg-amber-500 px-1 text-[9px] leading-3.5 font-medium whitespace-nowrap text-white">
                              {"label" in el ? el.label : "Manual"}
                            </span>
                          )}
                        </button>
                      );
                    })}
                    {draft && (
                      <div className="absolute border-2 border-dashed border-amber-500 bg-amber-400/20"
                        style={boxStyle([
                          Math.min(draft.start[0], draft.end[0]), Math.min(draft.start[1], draft.end[1]),
                          Math.max(draft.start[0], draft.end[0]), Math.max(draft.start[1], draft.end[1]),
                        ], scale)} />
                    )}
                  </div>
                )}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-3 border-t px-3 py-2 text-[11px] text-neutral-600">
            <Legend className="border-neutral-400" label="Static" />
            <Legend className="border-blue-500 bg-blue-500/15" label="Change" />
            <Legend className="border-emerald-500 bg-emerald-500/15" label="Dynamic" />
            <Legend className="border-violet-500 bg-violet-500/15" label="Table" />
            <Legend className="border-dashed border-neutral-400" label="Ignore" />
            <Legend className="border-amber-500 bg-amber-400/20" label="Manual field" />
            <Legend className="border-dashed border-orange-500" label="Form field" />
          </div>
        </Card>

        {/* ---------- side panel ---------- */}
        <div className="flex min-w-0 flex-col gap-4">
          {unappliedSuggestions > 0 && (
            <Card className="border-sky-200 bg-sky-50/60">
              <CardContent className="flex items-center justify-between gap-3 py-3">
                <p className="text-sm text-sky-900">
                  <Sparkles className="mr-1 inline size-4" />
                  {unappliedSuggestions} value{unappliedSuggestions === 1 ? "" : "s"} look like variable data.
                </p>
                <Button size="sm" variant="outline" onClick={applySuggestions}>Mark dynamic</Button>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardContent className="flex flex-col gap-4 py-4">
              {selected ? (
                <ElementDetails
                  key={selected.id}
                  el={selected}
                  classification={classOf(selected.id)}
                  sel={classified.get(selected.id)}
                  onChange={(cls, extra) => update(selected, cls, extra)}
                  onDelete={() => {
                    dispatch({ type: "setElements", elements: state.selectedElements.filter((e) => e.id !== selected.id) });
                    setSelectedId(null);
                  }}
                />
              ) : (
                <p className="text-muted-foreground py-6 text-center text-sm">Select an element on the page or in the list below to inspect it.</p>
              )}
            </CardContent>
          </Card>

          <Card className="flex min-h-0 flex-col">
            <div className="flex flex-col gap-2 border-b p-3">
              <div className="relative">
                <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
                <Input className="pl-8" placeholder="Search text on this page" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-1">
                {(["all", ...CLASSES.map((c) => c.value)] as const).map((f) => (
                  <button key={f} onClick={() => setFilter(f)}
                    className={cn("rounded-md border px-2 py-0.5 text-xs capitalize", filter === f ? "border-neutral-900 bg-neutral-900 text-white" : "bg-white hover:bg-neutral-50")}>
                    {f === "replace" ? "change" : f}
                    {f !== "all" && f !== "static" && counts[f] > 0 && <span className="ml-1 opacity-70">{counts[f]}</span>}
                  </button>
                ))}
              </div>
            </div>
            <ul className="max-h-80 overflow-auto p-1">
              {listed.length === 0 && <li className="text-muted-foreground p-4 text-center text-sm">No elements match.</li>}
              {listed.map((el) => {
                const cls = classOf(el.id);
                return (
                  <li key={el.id}>
                    <button
                      onMouseEnter={() => setHoverId(el.id)}
                      onMouseLeave={() => setHoverId(null)}
                      onClick={() => setSelectedId(el.id)}
                      className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-neutral-100",
                        selectedId === el.id && "bg-neutral-100")}
                    >
                      <span className="truncate">{el.text || <em className="text-muted-foreground">{"label" in el ? el.label : "Manual field"}</em>}</span>
                      <Badge variant={BADGE[cls]} className="capitalize">{cls === "replace" ? "change" : cls}</Badge>
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card className={cn(state.reviewConfirmed && "border-emerald-300 bg-emerald-50/50")}>
            <CardContent className="py-4">
              <Label className="cursor-pointer items-start leading-snug">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-neutral-900"
                  checked={state.reviewConfirmed}
                  onChange={(e) => dispatch({ type: "setReviewConfirmed", value: e.target.checked })}
                />
                <span>
                  I've reviewed the document
                  <span className="text-muted-foreground block text-xs font-normal">
                    {counts.dynamic} dynamic · {counts.table} table · {counts.replace} changed · {counts.ignore} ignored
                  </span>
                </span>
              </Label>
            </CardContent>
          </Card>
        </div>
      </div>
      <RawJsonPanel className="mt-4" description="classifications sent to PUT /review"
        sources={[
          { label: "Selected elements", data: state.selectedElements, filename: "review-selected-elements.json" },
          { label: `Page ${page + 1} extracted elements`, data: pageInfo ?? null, filename: `extraction-page${page + 1}.json` },
        ]} />
    </StepShell>
  );
}

function boxStyle(b: Bbox | number[], scale: number): React.CSSProperties {
  return { left: b[0] * scale, top: b[1] * scale, width: Math.max(2, (b[2] - b[0]) * scale), height: Math.max(2, (b[3] - b[1]) * scale) };
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={cn("inline-block h-3 w-4 rounded-[2px] border", className)} />
      {label}
    </span>
  );
}

function ElementDetails({ el, classification, sel, onChange, onDelete }: {
  el: AnyElement;
  classification: Classification;
  sel?: SelectedElement;
  onChange: (cls: Classification, extra?: Partial<SelectedElement>) => void;
  onDelete: () => void;
}) {
  const manual = "manual" in el && !!el.manual;
  const options = manual ? CLASSES.filter((c) => c.value === "dynamic" || c.value === "table" || c.value === "replace") : CLASSES;
  const [x0, y0, x1, y1] = el.bbox;

  return (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-muted-foreground text-xs">{manual ? "Manual field" : "Text element"} · page {el.page + 1}</p>
          <p className="mt-0.5 font-medium break-words">{el.text || sel?.label || "—"}</p>
        </div>
        {manual && (
          <Button variant="ghost" size="icon-sm" onClick={onDelete} aria-label="Delete manual field"><Trash2 /></Button>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
        <Detail label="Position (x, y)" value={`${x0.toFixed(1)}, ${y0.toFixed(1)}`} />
        <Detail label="Size (w × h)" value={`${(x1 - x0).toFixed(1)} × ${(y1 - y0).toFixed(1)}`} />
        <Detail label="Font" value={el.font ?? "Auto (Helvetica)"} />
        <Detail label="Font size" value={el.size ? `${el.size} pt` : "—"} />
        <div className="col-span-2 flex items-center gap-2">
          <dt className="text-muted-foreground">Color</dt>
          <dd className="flex items-center gap-1.5 font-mono">
            <span className="inline-block size-3.5 rounded-sm border" style={{ background: el.color ?? "#000" }} />
            {el.color ?? "#000000"}
          </dd>
        </div>
      </dl>

      <div className="flex flex-col gap-2">
        <p className="text-xs font-medium">Treat this element as</p>
        <div className="grid grid-cols-3 gap-1.5">
          {options.map((c) => (
            <button key={c.value} title={c.hint} onClick={() => onChange(c.value)}
              className={cn("rounded-md border px-2 py-1.5 text-xs font-medium transition-colors",
                classification === c.value ? "border-neutral-900 bg-neutral-900 text-white" : "bg-white hover:bg-neutral-50")}>
              {c.label}
            </button>
          ))}
        </div>
        <p className="text-muted-foreground text-xs">{CLASSES.find((c) => c.value === classification)?.hint}</p>
      </div>

      {classification === "replace" && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="replacement" className="text-xs">New text</Label>
          <Input id="replacement" placeholder="Leave empty to remove the text" defaultValue={sel?.replacementText ?? ""}
            onBlur={(e) => onChange("replace", { replacementText: e.target.value })} />
        </div>
      )}
      {(classification === "dynamic" || classification === "table") && (
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="flabel" className="text-xs">Field label</Label>
            <Input id="flabel" defaultValue={sel?.label ?? ""} placeholder="e.g. Invoice number"
              onBlur={(e) => onChange(classification, { label: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ftype" className="text-xs">Expected type</Label>
            <NativeSelect id="ftype" value={sel?.suggestedType ?? "text"}
              onChange={(e) => onChange(classification, { suggestedType: e.target.value as FieldType })}>
              {["text", "number", "date", "currency", "checkbox", "image"].map((t) => <option key={t} value={t}>{t}</option>)}
            </NativeSelect>
          </div>
        </div>
      )}
    </>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate font-mono">{value}</dd>
    </div>
  );
}
