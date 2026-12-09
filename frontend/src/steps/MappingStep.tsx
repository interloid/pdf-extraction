import * as React from "react";
import {
  AlertCircle, Braces, Calendar, Database, FileJson, CheckSquare, ChevronDown, ChevronRight, Download, Hash, Image as ImageIcon, Link2, List, Save, Search, Table2, ToggleLeft, Type, Unlink, X,
} from "lucide-react";
import { StepShell } from "@/components/wizard/StepShell";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState } from "@/components/ui/empty-state";
import { api } from "@/lib/api";
import { JsonViewer, RawJsonPanel } from "@/components/JsonViewer";
import { childPattern, schemaInfo, type JsonSchema } from "@/lib/schema";
import { syncMappings } from "@/lib/fields";
import { buildTree, jsonKind, previewValue, resolvePath, type JsonKind, type JsonNode } from "@/lib/json";
import type { FieldFormat, FieldMapping, FieldType, Mapping, MockSource, TableColumn, TableMapping } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useWizard } from "@/state/wizard";

/** What the JSON explorer is currently assigning to. */
type Target =
  | { kind: "field"; fieldId: string }
  | { kind: "table"; fieldId: string }
  | { kind: "column"; tableId: string; fieldId: string };

const FIELD_TYPES: FieldType[] = ["text", "number", "date", "currency", "checkbox", "image"];
const DATE_FORMATS = ["DD MMM YYYY", "DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD", "MMMM D, YYYY"];
const CURRENCIES = ["USD", "EUR", "GBP", "INR", "JPY", "AUD", "CAD"];

const KIND_ICON: Record<JsonKind, React.ReactNode> = {
  string: <Type />, number: <Hash />, boolean: <ToggleLeft />, date: <Calendar />, image: <ImageIcon />,
  array: <List />, object: <Braces />, null: <X />,
};

export function MappingStep() {
  const { state, dispatch } = useWizard();
  const [loadingData, setLoadingData] = React.useState(false);
  const [dataError, setDataError] = React.useState<string | null>(null);
  const [target, setTarget] = React.useState<Target | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [sources, setSources] = React.useState<MockSource[] | null>(null);
  const [sourcesError, setSourcesError] = React.useState<string | null>(null);
  const [schema, setSchema] = React.useState<JsonSchema | null>(null);
  const [explorerView, setExplorerView] = React.useState<"data" | "schema">("data");

  const source = state.apiSource;
  const sourceInfo = sources?.find((s) => s.id === source);
  const sourceRef = React.useRef(source);
  sourceRef.current = source;

  // Which mock GET APIs exist (built-in + backend/mocks/*.json). A stored source that is gone falls back to the default.
  React.useEffect(() => {
    api.getMockSources()
      .then((r) => {
        setSources(r.sources);
        if (!r.sources.some((s) => s.id === sourceRef.current)) dispatch({ type: "setApiSource", source: r.default });
      })
      .catch((e: Error) => setSourcesError(e.message));
  }, [dispatch]);

  // The source's JSON Schema, when it ships one, is a reference: types and titles in the explorer, and a Schema tab.
  const hasSchema = !!sourceInfo?.hasSchema;
  React.useEffect(() => {
    setSchema(null);
    if (!hasSchema) {
      setExplorerView("data");
      return;
    }
    let cancelled = false;
    api.getMockSchema(source).then((s) => !cancelled && setSchema(s)).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [source, hasSchema]);

  // Mock GET API data drives the explorer (and path validation on save).
  const loadData = React.useCallback(() => {
    const wanted = source;
    setLoadingData(true);
    setDataError(null);
    api.getMockData(wanted)
      // Ignore a late answer for a source the user already switched away from.
      .then((data) => sourceRef.current === wanted && dispatch({ type: "setApiData", data }))
      .catch((e: Error) => sourceRef.current === wanted && setDataError(e.message))
      .finally(() => setLoadingData(false));
  }, [dispatch, source]);
  React.useEffect(() => {
    if (state.apiData === null) loadData();
  }, [state.apiData, loadData]);

  // Keep the mapping list in sync with the review step without losing existing work.
  React.useEffect(() => {
    const next = syncMappings(state.selectedElements, state.extractionResult, state.fieldMappings);
    if (JSON.stringify(next) !== JSON.stringify(state.fieldMappings)) dispatch({ type: "setMappings", mappings: next });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.selectedElements, state.extractionResult]);

  const mappings = state.fieldMappings;
  const data = state.apiData;

  const patch = (fieldId: string, change: Partial<FieldMapping> | Partial<TableMapping>) =>
    dispatch({
      type: "setMappings",
      mappings: mappings.map((m) => (m.fieldId === fieldId ? ({ ...m, ...change } as Mapping) : m)),
    });
  const patchColumn = (tableId: string, colId: string, change: Partial<TableColumn>) =>
    dispatch({
      type: "setMappings",
      mappings: mappings.map((m) =>
        m.fieldId === tableId && m.kind === "table"
          ? { ...m, columns: m.columns.map((c) => (c.fieldId === colId ? { ...c, ...change } : c)) }
          : m,
      ),
    });

  /** Order in which "map and move on" walks through unmapped targets. */
  const targetsInOrder: Target[] = React.useMemo(() => {
    const out: Target[] = [];
    for (const m of mappings) {
      if (m.kind === "field") out.push({ kind: "field", fieldId: m.fieldId });
      else {
        out.push({ kind: "table", fieldId: m.fieldId });
        for (const c of m.columns) out.push({ kind: "column", tableId: m.fieldId, fieldId: c.fieldId });
      }
    }
    return out;
  }, [mappings]);

  const pathOf = (t: Target): string | null => {
    if (t.kind === "column") {
      const tbl = mappings.find((m) => m.fieldId === t.tableId) as TableMapping | undefined;
      return tbl?.columns.find((c) => c.fieldId === t.fieldId)?.jsonPath ?? null;
    }
    return mappings.find((m) => m.fieldId === t.fieldId)?.jsonPath ?? null;
  };

  const assign = (t: Target, node: JsonNode) => {
    if (t.kind === "table" && node.kind !== "array") return;
    if (t.kind !== "table" && (node.kind === "array" || node.kind === "object")) return;
    let nextMappings: Mapping[];
    if (t.kind === "column") {
      nextMappings = mappings.map((m) =>
        m.fieldId === t.tableId && m.kind === "table"
          ? { ...m, columns: m.columns.map((c) => (c.fieldId === t.fieldId ? { ...c, jsonPath: node.path, fieldType: c.jsonPath ? c.fieldType : autoType(c.fieldType, node.kind) } : c)) }
          : m,
      );
    } else {
      nextMappings = mappings.map((m) => {
        if (m.fieldId !== t.fieldId) return m;
        if (m.kind === "table") return { ...m, jsonPath: node.path };
        return { ...m, jsonPath: node.path, fieldType: m.jsonPath ? m.fieldType : autoType(m.fieldType, node.kind) };
      });
    }
    dispatch({ type: "setMappings", mappings: nextMappings });
    // Move on to the next target that still has no path.
    const idx = targetsInOrder.findIndex((x) => x.fieldId === t.fieldId && x.kind === t.kind);
    const nextT = targetsInOrder.slice(idx + 1).find((x) => !pathOf(x));
    setTarget(nextT ?? null);
  };

  const save = async () => {
    if (!state.documentId) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await api.saveMappings(state.documentId, mappings, source);
      dispatch({ type: "mappingsSaved", validation: res.validation });
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // ---- explorer root: whole payload, or the item shape of the active table's array
  const activeTable =
    target && target.kind === "column" ? (mappings.find((m) => m.fieldId === target.tableId) as TableMapping | undefined) : undefined;
  const explorerRoot = React.useMemo(() => {
    if (data === null) return null;
    if (activeTable) {
      const arr = resolvePath(data, activeTable.jsonPath);
      if (Array.isArray(arr) && arr.length && jsonKind(arr[0]) === "object") return buildTree(arr[0], "", `${activeTable.jsonPath}[]`);
      return null;
    }
    return buildTree(data);
  }, [data, activeTable]);
  // Absolute pattern of the explorer root, so schema lookups work inside a table's item view too.
  const explorerBase = activeTable?.jsonPath ? `${activeTable.jsonPath}[]` : "";

  const fields = mappings.filter((m): m is FieldMapping => m.kind === "field");
  const tables = mappings.filter((m): m is TableMapping => m.kind === "table");
  const docFields = fields.filter((f) => f.source !== "formField");
  const formFields = fields.filter((f) => f.source === "formField");
  const mappedCount =
    fields.filter((f) => f.jsonPath).length + tables.reduce((n, t) => n + t.columns.filter((c) => c.jsonPath).length + (t.jsonPath ? 1 : 0), 0);
  const totalCount = fields.length + tables.reduce((n, t) => n + t.columns.length + 1, 0);

  const validation = state.mappingValidation;
  const statusById = new Map((validation?.fields ?? []).map((f) => [f.fieldId, f.status]));
  const issuesById = new Map<string, string[]>();
  for (const i of validation?.issues ?? []) {
    if (!i.fieldId) continue;
    issuesById.set(i.fieldId, [...(issuesById.get(i.fieldId) ?? []), i.message]);
  }

  const localStatus = (path: string | null, base?: unknown): "mapped" | "missing" | "unmapped" => {
    if (!path) return "unmapped";
    return resolvePath(base ?? data, path) === undefined ? "missing" : "mapped";
  };

  const isTarget = (t: Target) =>
    !!target && target.kind === t.kind && target.fieldId === t.fieldId;

  const nothingToMap = mappings.length === 0;

  return (
    <StepShell
      step={4}
      wide
      description="Select a PDF field on the left, then click (or drag) a property in the JSON explorer on the right. Saved mappings become a reusable JSON configuration, validated against the mock GET API response."
      status={saving ? "processing" : validation && !validation.valid && state.mappingsSaved ? "error" : undefined}
      canNext={state.mappingsSaved && !!validation?.valid}
      nextHint={!state.mappingsSaved ? "Save and validate your mappings" : "Fix the validation errors"}
      actions={
        <>
          {state.mappingsSaved && state.documentId && (
            <Button asChild variant="outline" size="sm">
              <a href={api.mappingDownloadUrl(state.documentId)} download><Download /> Mapping JSON</a>
            </Button>
          )}
          <Button size="sm" onClick={() => void save()} disabled={saving || nothingToMap}>
            {saving ? <Spinner /> : <Save />} {state.mappingsSaved ? "Saved" : "Save mappings"}
          </Button>
        </>
      }
    >
      {saveError && (
        <Alert variant="destructive" className="mb-4">
          <AlertCircle />
          <AlertTitle>Could not save mappings</AlertTitle>
          <AlertDescription>{saveError}</AlertDescription>
        </Alert>
      )}
      {validation && state.mappingsSaved && (
        <Alert variant={validation.valid ? "success" : "destructive"} className="mb-4">
          {validation.valid ? <CheckSquare /> : <AlertCircle />}
          <AlertTitle>
            {validation.valid ? "Mappings saved and valid" : `${validation.errorCount} problem${validation.errorCount === 1 ? "" : "s"} to fix`}
            {validation.warningCount > 0 && ` · ${validation.warningCount} warning${validation.warningCount === 1 ? "" : "s"}`}
          </AlertTitle>
          {!validation.valid && (
            <AlertDescription>
              <ul className="mt-1 list-disc pl-4">
                {validation.issues.filter((i) => i.severity === "error").slice(0, 6).map((i, n) => (
                  <li key={n}><strong>{i.label}</strong>: {i.message}</li>
                ))}
              </ul>
            </AlertDescription>
          )}
        </Alert>
      )}

      {nothingToMap ? (
        <EmptyState icon={<Link2 />} title="No fields to map"
          description="Go back to the review step and mark elements as Dynamic or Table, or draw manual fields. Existing form fields appear here automatically." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* ---------- PDF fields ---------- */}
          <Card className="min-w-0">
            <CardHeader className="pb-1">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">PDF fields</CardTitle>
                <Badge variant="secondary">{mappedCount} / {totalCount} mapped</Badge>
              </div>
              <CardDescription>Click a field to choose its data source.</CardDescription>
            </CardHeader>
            <CardContent className="flex max-h-[68vh] flex-col gap-4 overflow-auto">
              {docFields.length > 0 && <Section title="Document fields">
                {docFields.map((f) => (
                  <FieldRow key={f.fieldId} m={f} active={isTarget({ kind: "field", fieldId: f.fieldId })}
                    status={statusFor(state.mappingsSaved, statusById.get(f.fieldId), localStatus(f.jsonPath))}
                    issues={issuesById.get(f.fieldId)}
                    onSelect={() => setTarget({ kind: "field", fieldId: f.fieldId })}
                    onPatch={(c) => patch(f.fieldId, c)}
                    onDropPath={(node) => assign({ kind: "field", fieldId: f.fieldId }, node)} />
                ))}
              </Section>}

              {tables.map((t) => {
                const rows = resolvePath(data, t.jsonPath);
                const item = Array.isArray(rows) ? rows[0] : undefined;
                return (
                  <Section key={t.fieldId} title={<span className="flex items-center gap-1.5"><Table2 className="size-3.5" /> Repeating table · page {t.page + 1}</span>}>
                    <div
                      onClick={() => setTarget({ kind: "table", fieldId: t.fieldId })}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => dropNode(e, (n) => assign({ kind: "table", fieldId: t.fieldId }, n))}
                      className={cn("cursor-pointer rounded-lg border p-3 transition-colors",
                        isTarget({ kind: "table", fieldId: t.fieldId }) ? "border-neutral-900 ring-2 ring-neutral-900/10" : "hover:border-neutral-400")}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Input className="h-8 max-w-56" value={t.label} onClick={(e) => e.stopPropagation()}
                          onChange={(e) => patch(t.fieldId, { label: e.target.value })} />
                        <StatusBadge status={statusFor(state.mappingsSaved, statusById.get(t.fieldId), localStatus(t.jsonPath))} />
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-muted-foreground">Rows from array</span>
                        <PathChip path={t.jsonPath} placeholder="choose an array" onClear={() => patch(t.fieldId, { jsonPath: null })} />
                        {Array.isArray(rows) && <span className="text-muted-foreground">{rows.length} rows in sample data</span>}
                      </div>
                      <div className="mt-2 flex gap-3 text-xs" onClick={(e) => e.stopPropagation()}>
                        <label className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">Row height</span>
                          <Input type="number" min={4} step={0.5} className="h-7 w-20" placeholder="auto" value={t.rowHeight ?? ""}
                            onChange={(e) => patch(t.fieldId, { rowHeight: e.target.value ? Number(e.target.value) : null })} />
                        </label>
                        <label className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">Max rows</span>
                          <Input type="number" min={1} className="h-7 w-20" placeholder="fit page" value={t.maxRows ?? ""}
                            onChange={(e) => patch(t.fieldId, { maxRows: e.target.value ? Number(e.target.value) : null })} />
                        </label>
                      </div>
                      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs" onClick={(e) => e.stopPropagation()}>
                        <label className="flex items-center gap-1.5" title="Remove all text in the template's existing rows (sample data) before drawing the data rows">
                          <input type="checkbox" className="accent-primary" checked={t.clearSampleRows !== false}
                            onChange={(e) => patch(t.fieldId, { clearSampleRows: e.target.checked })} />
                          Clear sample rows
                        </label>
                        <label className="flex items-center gap-1.5" title="Extra data rows reuse the existing rows' design (stripes, borders) and push the content below the table down; overflow continues on a new page">
                          <input type="checkbox" className="accent-primary" checked={t.expandRows !== false}
                            onChange={(e) => patch(t.fieldId, { expandRows: e.target.checked })} />
                          Add rows with template design
                        </label>
                      </div>
                    </div>
                    <div className="ml-3 flex flex-col gap-2 border-l pl-3">
                      {t.columns.map((c) => (
                        <FieldRow key={c.fieldId} m={c} compact
                          active={isTarget({ kind: "column", tableId: t.fieldId, fieldId: c.fieldId })}
                          status={statusFor(state.mappingsSaved, statusById.get(c.fieldId), item ? localStatus(c.jsonPath, item) : c.jsonPath ? "missing" : "unmapped")}
                          issues={issuesById.get(c.fieldId)}
                          disabledHint={!t.jsonPath ? "Choose the table's array first" : undefined}
                          onSelect={() => setTarget(t.jsonPath ? { kind: "column", tableId: t.fieldId, fieldId: c.fieldId } : { kind: "table", fieldId: t.fieldId })}
                          onPatch={(ch) => patchColumn(t.fieldId, c.fieldId, ch)}
                          onDropPath={(node) => t.jsonPath && assign({ kind: "column", tableId: t.fieldId, fieldId: c.fieldId }, node)} />
                      ))}
                    </div>
                  </Section>
                );
              })}

              {formFields.length > 0 && <Section title="Existing form fields (optional)">
                {formFields.map((f) => (
                  <FieldRow key={f.fieldId} m={f} active={isTarget({ kind: "field", fieldId: f.fieldId })}
                    status={statusFor(state.mappingsSaved, statusById.get(f.fieldId), localStatus(f.jsonPath))}
                    issues={issuesById.get(f.fieldId)?.filter((i) => !i.includes("existing value is kept"))}
                    onSelect={() => setTarget({ kind: "field", fieldId: f.fieldId })}
                    onPatch={(c) => patch(f.fieldId, c)}
                    onDropPath={(node) => assign({ kind: "field", fieldId: f.fieldId }, node)} />
                ))}
              </Section>}
            </CardContent>
          </Card>

          {/* ---------- JSON explorer ---------- */}
          <Card className="min-w-0 lg:sticky lg:top-44 lg:self-start">
            <CardHeader className="pb-1">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-base">JSON explorer</CardTitle>
                <Badge variant="outline" className="max-w-[60%] truncate font-mono" title={`GET ${api.mockDataUrl(source)}`}>
                  GET {api.mockDataUrl(source)}
                </Badge>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label htmlFor="api-source" className="text-muted-foreground flex shrink-0 items-center gap-1.5 text-sm">
                  <Database className="size-4" /> Data source
                </label>
                <div className="min-w-48 flex-1">
                  <NativeSelect id="api-source" className="h-8" value={source}
                    onChange={(e) => dispatch({ type: "setApiSource", source: e.target.value })}>
                    {(sources ?? [{ id: source, title: source } as MockSource]).map((s) => (
                      <option key={s.id} value={s.id}>{s.title}</option>
                    ))}
                  </NativeSelect>
                </div>
                {hasSchema && (
                  <div className="inline-flex rounded-md border p-0.5 text-xs" role="group" aria-label="Explorer view">
                    {(["data", "schema"] as const).map((v) => (
                      <button key={v} onClick={() => setExplorerView(v)} aria-pressed={explorerView === v}
                        className={cn("flex items-center gap-1 rounded px-2.5 py-1 font-medium capitalize",
                          explorerView === v ? "bg-neutral-900 text-white" : "text-muted-foreground hover:bg-neutral-100")}>
                        {v === "data" ? <Braces className="size-3.5" /> : <FileJson className="size-3.5" />} {v}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {sourcesError && <p className="text-xs text-red-600">Could not list data sources: {sourcesError}</p>}
              {sourceInfo && (
                <p className="text-muted-foreground text-xs">
                  {sourceInfo.description}
                  {hasSchema && " · Types and descriptions from its JSON Schema are shown next to each property."}
                </p>
              )}
              <CardDescription>
                {target ? <TargetHint target={target} mappings={mappings} /> : "Select a PDF field first, then pick a property here."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {explorerView === "schema" ? (
                schema ? <JsonViewer data={schema} filename={`${source}.schema.json`} maxHeight="58vh" />
                  : <div className="flex h-40 items-center justify-center"><Spinner /></div>
              ) : <>
              <div className="relative">
                <Search className="text-muted-foreground absolute top-1/2 left-2.5 size-4 -translate-y-1/2" />
                <Input className="pl-8" placeholder="Search JSON paths, e.g. customer.name" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              <div className="max-h-[58vh] overflow-auto rounded-lg border bg-neutral-50/60 p-1.5 font-mono text-[13px]">
                {loadingData && <div className="flex h-40 items-center justify-center"><Spinner /></div>}
                {dataError && (
                  <div className="p-4 text-sm text-red-600">
                    {dataError} <Button variant="link" size="sm" onClick={loadData}>Retry</Button>
                  </div>
                )}
                {!loadingData && !dataError && activeTable && !explorerRoot && (
                  <p className="text-muted-foreground p-4 font-sans text-sm">The selected array has no object items to map columns to.</p>
                )}
                {explorerRoot && (
                  <TreeNode node={explorerRoot} depth={0} search={search.trim().toLowerCase()} target={target}
                    schema={schema} abs={explorerBase} onPick={(n) => target && assign(target, n)} />
                )}
              </div>
              </>}
            </CardContent>
          </Card>
        </div>
      )}
      {!nothingToMap && (
        <RawJsonPanel className="mt-4" description="mapping configuration and validation"
          sources={[
            { label: "Field mappings", data: mappings, filename: "field-mappings.json" },
            { label: "Validation", data: validation, filename: "mapping-validation.json" },
            { label: "Mock API response", data: data, filename: `${source}.json` },
            ...(schema ? [{ label: "API schema", data: schema, filename: `${source}.schema.json` }] : []),
          ]} />
      )}
    </StepShell>
  );
}

function autoType(current: FieldType, kind: JsonKind): FieldType {
  if (current !== "text") return current;
  if (kind === "number") return "number";
  if (kind === "date") return "date";
  if (kind === "boolean") return "checkbox";
  if (kind === "image") return "image";
  return "text";
}

/** After a save, the server's verdict wins; before that, show the local path check. */
function statusFor(saved: boolean, server: string | undefined, local: string): string {
  return saved && server ? server : local;
}

function dropNode(e: React.DragEvent, cb: (n: JsonNode) => void) {
  e.preventDefault();
  e.stopPropagation();
  const raw = e.dataTransfer.getData("application/x-json-node");
  if (raw) cb(JSON.parse(raw) as JsonNode);
}

function Section({ title, children }: { title: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{title}</p>
      {children}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const v = status === "mapped" ? "success" : status === "unmapped" ? "outline" : "destructive";
  return <Badge variant={v} className="capitalize">{status}</Badge>;
}

function PathChip({ path, placeholder, onClear }: { path: string | null; placeholder: string; onClear: () => void }) {
  if (!path) return <span className="text-muted-foreground rounded border border-dashed px-1.5 py-0.5 font-mono text-[11px]">{placeholder}</span>;
  return (
    <span className="inline-flex items-center gap-1 rounded bg-neutral-900 px-1.5 py-0.5 font-mono text-[11px] text-white">
      <Link2 className="size-3" /> {path}
      <button onClick={(e) => { e.stopPropagation(); onClear(); }} aria-label="Remove mapping" className="opacity-70 hover:opacity-100">
        <Unlink className="size-3" />
      </button>
    </span>
  );
}

function FieldRow({ m, active, status, issues, compact, disabledHint, onSelect, onPatch, onDropPath }: {
  m: FieldMapping | TableColumn;
  active: boolean;
  status: string;
  issues?: string[];
  compact?: boolean;
  disabledHint?: string;
  onSelect: () => void;
  onPatch: (c: Partial<FieldMapping> & Partial<TableColumn>) => void;
  onDropPath: (n: JsonNode) => void;
}) {
  const [over, setOver] = React.useState(false);
  const fmt = m.format ?? {};
  const setFmt = (c: Partial<FieldFormat>) => onPatch({ format: { ...fmt, ...c } });
  const page = "page" in m ? m.page : undefined;
  const source = "source" in m ? m.source : undefined;

  return (
    <div
      onClick={onSelect}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); dropNode(e, onDropPath); }}
      className={cn("cursor-pointer rounded-lg border bg-white p-3 transition-colors",
        active ? "border-neutral-900 ring-2 ring-neutral-900/10" : "hover:border-neutral-400",
        over && "border-sky-500 bg-sky-50")}
    >
      <div className="flex items-center justify-between gap-2">
        <Input className="h-8 max-w-60 font-medium" value={m.label} onClick={(e) => e.stopPropagation()}
          onChange={(e) => onPatch({ label: e.target.value })} />
        <div className="flex shrink-0 items-center gap-1.5">
          {page !== undefined && <Badge variant="secondary">p.{page + 1}</Badge>}
          {source === "formField" && <Badge variant="warning">form</Badge>}
          {source === "manual" && <Badge variant="warning">manual</Badge>}
          <StatusBadge status={status} />
        </div>
      </div>
      <div className={cn("mt-2 grid gap-2", compact ? "grid-cols-[1fr_auto]" : "grid-cols-[1fr_auto]")}>
        <div className="flex min-w-0 flex-col gap-1 text-xs">
          <span className="text-muted-foreground truncate">
            Existing value: <span className="text-foreground">{m.existingValue ? `"${m.existingValue}"` : "—"}</span>
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-muted-foreground">JSON</span>
            <PathChip path={m.jsonPath} placeholder={disabledHint ?? (active ? "pick a property →" : "not mapped")} onClear={() => onPatch({ jsonPath: null })} />
          </div>
        </div>
        <div onClick={(e) => e.stopPropagation()} className="w-32">
          <NativeSelect className="h-8 text-xs" value={m.fieldType} onChange={(e) => onPatch({ fieldType: e.target.value as FieldType })}>
            {FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </NativeSelect>
        </div>
      </div>
      {(m.fieldType === "date" || m.fieldType === "currency" || m.fieldType === "number") && (
        <div className="mt-2 flex flex-wrap gap-2 text-xs" onClick={(e) => e.stopPropagation()}>
          {m.fieldType === "date" && (
            <NativeSelect className="h-7 w-40 text-xs" value={fmt.dateFormat ?? "DD MMM YYYY"} onChange={(e) => setFmt({ dateFormat: e.target.value })}>
              {DATE_FORMATS.map((d) => <option key={d}>{d}</option>)}
            </NativeSelect>
          )}
          {m.fieldType === "currency" && (
            <NativeSelect className="h-7 w-24 text-xs" value={fmt.currency ?? "USD"} onChange={(e) => setFmt({ currency: e.target.value })}>
              {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
            </NativeSelect>
          )}
          {(m.fieldType === "number" || m.fieldType === "currency") && (
            <label className="flex items-center gap-1.5">
              <span className="text-muted-foreground">Decimals</span>
              <Input type="number" min={0} max={6} className="h-7 w-16" placeholder="auto" value={fmt.decimals ?? ""}
                onChange={(e) => setFmt({ decimals: e.target.value === "" ? undefined : Number(e.target.value) })} />
            </label>
          )}
        </div>
      )}
      {m.fieldType === "image" && (
        <div className="mt-2 flex flex-wrap gap-2 text-xs" onClick={(e) => e.stopPropagation()}>
          {!("source" in m && m.source === "manual") && (
            <label className="flex items-center gap-1.5" title="Auto: fill the box or shape drawn around the placeholder text">
              <span className="text-muted-foreground">Area</span>
              <NativeSelect className="h-7 w-44 text-xs" value={fmt.imageArea ?? "auto"}
                onChange={(e) => setFmt({ imageArea: e.target.value as FieldFormat["imageArea"] })}>
                <option value="auto">Placeholder box (auto)</option>
                <option value="element">Text size only</option>
              </NativeSelect>
            </label>
          )}
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">Fit</span>
            <NativeSelect className="h-7 w-40 text-xs" value={fmt.imageFit ?? "contain"}
              onChange={(e) => setFmt({ imageFit: e.target.value as FieldFormat["imageFit"] })}>
              <option value="contain">Contain (keep ratio)</option>
              <option value="cover">Cover (crop to fill)</option>
              <option value="stretch">Stretch</option>
            </NativeSelect>
          </label>
        </div>
      )}
      {issues && issues.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-red-600">
          {issues.slice(0, 3).map((i, n) => <li key={n}>• {i}</li>)}
        </ul>
      )}
    </div>
  );
}

function TargetHint({ target, mappings }: { target: Target; mappings: Mapping[] }) {
  if (target.kind === "table") {
    const t = mappings.find((m) => m.fieldId === target.fieldId);
    return <>Pick the <strong>array</strong> that provides rows for “{t?.label}”.</>;
  }
  if (target.kind === "column") {
    const t = mappings.find((m) => m.fieldId === target.tableId) as TableMapping | undefined;
    const c = t?.columns.find((x) => x.fieldId === target.fieldId);
    return <>Pick a property of each <span className="font-mono">{t?.jsonPath}</span> item for column “{c?.label}”.</>;
  }
  const f = mappings.find((m) => m.fieldId === target.fieldId);
  return <>Pick a value for “{f?.label}”.</>;
}

function matches(node: JsonNode, q: string): boolean {
  if (!q) return true;
  if (node.path.toLowerCase().includes(q) || node.key.toLowerCase().includes(q)) return true;
  return node.children.some((c) => matches(c, q));
}

function TreeNode({ node, depth, search, target, onPick, schema, abs }: {
  node: JsonNode; depth: number; search: string; target: Target | null; onPick: (n: JsonNode) => void;
  /** JSON Schema of the source (optional) and this node's absolute pattern, e.g. "comparable_sales[].price". */
  schema: JsonSchema | null; abs: string;
}) {
  const [open, setOpen] = React.useState(depth < 2);
  const info = React.useMemo(() => (schema && depth > 0 ? schemaInfo(schema, abs) : null), [schema, abs, depth]);
  const childAbs = (c: JsonNode) => childPattern(abs, node.kind === "array", c.key);
  if (!matches(node, search)) return null;
  const container = node.kind === "object" || node.kind === "array";
  const pickable = !!target && (target.kind === "table" ? node.kind === "array" : !container) && depth > 0;
  const expanded = open || !!search;

  if (depth === 0) {
    return (
      <div>
        {node.children.map((c) => <TreeNode key={c.path + c.key} node={c} depth={1} search={search} target={target} onPick={onPick}
          schema={schema} abs={childAbs(c)} />)}
      </div>
    );
  }

  return (
    <div>
      <div
        draggable={!container || node.kind === "array"}
        onDragStart={(e) => e.dataTransfer.setData("application/x-json-node", JSON.stringify({ ...node, value: null, children: [] }))}
        onClick={() => (pickable ? onPick(node) : container && setOpen(!open))}
        className={cn("group flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-1",
          pickable ? "hover:bg-sky-100" : "hover:bg-neutral-100")}
        style={{ paddingLeft: 6 + (depth - 1) * 14 }}
        title={[node.path, info?.title && info.title !== node.key ? info.title : null, info?.type, info?.description].filter(Boolean).join("\n")}
      >
        {container ? (
          <button onClick={(e) => { e.stopPropagation(); setOpen(!open); }} className="text-muted-foreground" aria-label="Toggle">
            {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        ) : <span className="w-3.5" />}
        <span className="text-muted-foreground [&>svg]:size-3.5">{KIND_ICON[node.kind]}</span>
        <span className="font-medium text-neutral-800">{node.key}</span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate">
          {node.kind === "array" ? `[${node.length}]` : container ? "" : previewValue(node.value)}
        </span>
        {info ? (
          <span className="max-w-40 shrink-0 truncate font-sans text-[11px] text-violet-700">{info.type}</span>
        ) : (
          <span className="text-muted-foreground hidden text-[10px] group-hover:inline">{node.kind}</span>
        )}
        {pickable && <Link2 className="size-3.5 text-sky-600 opacity-0 group-hover:opacity-100" />}
      </div>
      {container && expanded && node.children.map((c) => (
        <TreeNode key={c.path + c.key} node={c} depth={depth + 1} search={search}
          target={node.kind === "array" ? null : target} onPick={onPick} schema={schema} abs={childAbs(c)} />
      ))}
    </div>
  );
}

