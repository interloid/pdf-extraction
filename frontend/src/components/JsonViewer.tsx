import * as React from "react";
import { Check, ChevronDown, ChevronRight, Copy, Download, ListTree, Code2, ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const PAGE = 200; // children rendered per batch in large arrays/objects

/** Long base64 images make raw JSON unreadable; shorten them for display only. */
function displayReplacer(_k: string, v: unknown) {
  return typeof v === "string" && v.startsWith("data:") && v.length > 80 ? `${v.slice(0, 60)}… (${v.length} chars)` : v;
}

/**
 * Inspect any JSON value as a collapsible tree or as pretty-printed raw text,
 * with copy and download. Download always contains the full, untruncated data.
 */
export function JsonViewer({ data, filename = "data.json", className, maxHeight = "60vh", defaultMode = "tree" }: {
  data: unknown;
  filename?: string;
  className?: string;
  maxHeight?: string;
  defaultMode?: "tree" | "raw";
}) {
  const [mode, setMode] = React.useState<"tree" | "raw">(defaultMode);
  const [copied, setCopied] = React.useState(false);
  // Bumping this key remounts the tree with every node opened/closed.
  const [expand, setExpand] = React.useState<{ key: number; open: boolean | null }>({ key: 0, open: null });

  const full = React.useMemo(() => JSON.stringify(data, null, 2), [data]);
  const raw = React.useMemo(() => (mode === "raw" ? JSON.stringify(data, displayReplacer, 2) : ""), [data, mode]);
  const size = new Blob([full]).size;

  const copy = async () => {
    await navigator.clipboard.writeText(full);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([full], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className={cn("flex flex-col overflow-hidden rounded-lg border bg-white", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-neutral-50 px-2 py-1.5">
        <div className="flex items-center gap-1">
          <div className="flex rounded-md border bg-white p-0.5">
            <button onClick={() => setMode("tree")}
              className={cn("flex items-center gap-1 rounded px-2 py-0.5 text-xs", mode === "tree" ? "bg-neutral-900 text-white" : "text-neutral-600")}>
              <ListTree className="size-3.5" /> Tree
            </button>
            <button onClick={() => setMode("raw")}
              className={cn("flex items-center gap-1 rounded px-2 py-0.5 text-xs", mode === "raw" ? "bg-neutral-900 text-white" : "text-neutral-600")}>
              <Code2 className="size-3.5" /> Raw
            </button>
          </div>
          {mode === "tree" && (
            <>
              <Button variant="ghost" size="sm" className="h-7" onClick={() => setExpand((e) => ({ key: e.key + 1, open: true }))}>
                <ChevronsUpDown /> Expand
              </Button>
              <Button variant="ghost" size="sm" className="h-7" onClick={() => setExpand((e) => ({ key: e.key + 1, open: false }))}>
                <ChevronsDownUp /> Collapse
              </Button>
            </>
          )}
        </div>
        <div className="flex items-center gap-1">
          <span className="text-muted-foreground mr-1 text-[11px]">{(size / 1024).toFixed(1)} KB</span>
          <Button variant="ghost" size="sm" className="h-7" onClick={() => void copy()}>
            {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
          </Button>
          <Button variant="ghost" size="sm" className="h-7" onClick={download}>
            <Download /> Download
          </Button>
        </div>
      </div>
      <div className="overflow-auto p-2 font-mono text-[12px] leading-5" style={{ maxHeight }}>
        {mode === "raw" ? (
          <pre className="whitespace-pre text-neutral-800">{raw}</pre>
        ) : (
          <Node key={expand.key} name={null} value={data} depth={0} forceOpen={expand.open} />
        )}
      </div>
    </div>
  );
}

function Node({ name, value, depth, forceOpen }: { name: string | null; value: unknown; depth: number; forceOpen: boolean | null }) {
  const isArr = Array.isArray(value);
  const isObj = value !== null && typeof value === "object";
  const [open, setOpen] = React.useState(forceOpen ?? depth < 2);
  const [limit, setLimit] = React.useState(PAGE);

  const label = name !== null && (
    <span className="text-violet-700">{/^\d+$/.test(name) ? name : `"${name}"`}<span className="text-neutral-400">: </span></span>
  );

  if (!isObj) {
    return (
      <div style={{ paddingLeft: depth * 14 }} className="truncate">
        {label}
        <Primitive value={value} />
      </div>
    );
  }

  const entries: [string, unknown][] = isArr ? (value as unknown[]).map((v, i) => [String(i), v]) : Object.entries(value as object);
  const summary = isArr ? `Array(${entries.length})` : `{${entries.length} ${entries.length === 1 ? "key" : "keys"}}`;

  return (
    <div>
      <button onClick={() => setOpen(!open)} style={{ paddingLeft: depth * 14 }}
        className="flex w-full items-center gap-0.5 rounded text-left hover:bg-neutral-100">
        {open ? <ChevronDown className="size-3 shrink-0 text-neutral-400" /> : <ChevronRight className="size-3 shrink-0 text-neutral-400" />}
        {label}
        <span className="text-neutral-500">{open ? (isArr ? "[" : "{") : summary}</span>
      </button>
      {open && (
        <>
          {entries.slice(0, limit).map(([k, v]) => (
            <Node key={k} name={k} value={v} depth={depth + 1} forceOpen={forceOpen === false ? false : forceOpen && depth < 3 ? true : null} />
          ))}
          {entries.length > limit && (
            <button onClick={() => setLimit((l) => l + PAGE)} style={{ paddingLeft: (depth + 1) * 14 + 12 }}
              className="text-sky-700 hover:underline">
              … show {Math.min(PAGE, entries.length - limit)} more of {entries.length - limit} remaining
            </button>
          )}
          <div style={{ paddingLeft: depth * 14 + 12 }} className="text-neutral-500">{isArr ? "]" : "}"}</div>
        </>
      )}
    </div>
  );
}

function Primitive({ value }: { value: unknown }) {
  if (value === null || value === undefined) return <span className="text-neutral-400">null</span>;
  if (typeof value === "boolean") return <span className="text-amber-700">{String(value)}</span>;
  if (typeof value === "number") return <span className="text-blue-700">{value}</span>;
  const s = String(value);
  if (/^#[0-9a-f]{6}$/i.test(s)) {
    return (
      <span className="text-emerald-700">
        <span className="mr-1 inline-block size-2.5 rounded-sm border align-middle" style={{ background: s }} />"{s}"
      </span>
    );
  }
  const shown = s.startsWith("data:") && s.length > 80 ? `${s.slice(0, 60)}… (${s.length} chars)` : s;
  return <span className="text-emerald-700" title={s.length > 120 ? s.slice(0, 500) : undefined}>"{shown}"</span>;
}

/** Collapsed-by-default card showing one or more named JSON payloads for a step. */
export function RawJsonPanel({ title = "Raw JSON", description, sources, className }: {
  title?: string;
  description?: string;
  sources: { label: string; data: unknown; filename: string }[];
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const current = sources[Math.min(active, sources.length - 1)];
  return (
    <div className={cn("rounded-xl border bg-white shadow-xs", className)}>
      <button onClick={() => setOpen(!open)} className="flex w-full items-center justify-between gap-3 px-5 py-3 text-left">
        <span className="flex items-center gap-2">
          <Code2 className="text-muted-foreground size-4" />
          <span className="text-sm font-medium">{title}</span>
          {description && <span className="text-muted-foreground hidden text-xs sm:inline">{description}</span>}
        </span>
        {open ? <ChevronDown className="size-4 text-neutral-400" /> : <ChevronRight className="size-4 text-neutral-400" />}
      </button>
      {open && (
        <div className="flex flex-col gap-2 px-5 pb-5">
          {sources.length > 1 && (
            <div className="flex flex-wrap gap-1">
              {sources.map((s, i) => (
                <button key={s.label} onClick={() => setActive(i)}
                  className={cn("rounded-md border px-2 py-0.5 text-xs", i === active ? "border-neutral-900 bg-neutral-900 text-white" : "bg-white hover:bg-neutral-50")}>
                  {s.label}
                </button>
              ))}
            </div>
          )}
          <JsonViewer key={current.label} data={current.data} filename={current.filename} maxHeight="50vh" />
        </div>
      )}
    </div>
  );
}
