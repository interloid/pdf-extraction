export type JsonKind = "string" | "number" | "boolean" | "date" | "image" | "array" | "object" | "null";

export interface JsonNode {
  key: string;
  path: string;
  kind: JsonKind;
  value: unknown;
  children: JsonNode[];
  /** For arrays: number of items. */
  length?: number;
}

export function jsonKind(value: unknown): JsonKind {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "object") return "object";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (typeof value === "string") {
    if (value.startsWith("data:image/")) return "image";
    if (/^\d{4}-\d{2}-\d{2}/.test(value)) return "date";
  }
  return "string";
}

function join(parent: string, key: string): string {
  return parent ? `${parent}.${key}` : key;
}

/**
 * Build an explorer tree. Arrays show the shape of their first item; the children's
 * paths are written relative to the array item (that's what table columns map to),
 * while `arrayPath` keeps the absolute location.
 */
export function buildTree(value: unknown, path = "", key = "$"): JsonNode {
  const kind = jsonKind(value);
  const node: JsonNode = { key, path, kind, value, children: [] };
  if (kind === "object") {
    node.children = Object.entries(value as Record<string, unknown>).map(([k, v]) => buildTree(v, join(path, k), k));
  } else if (kind === "array") {
    const arr = value as unknown[];
    node.length = arr.length;
    const first = arr[0];
    if (first !== undefined && jsonKind(first) === "object") {
      node.children = Object.entries(first as Record<string, unknown>).map(([k, v]) => buildTree(v, k, k));
    }
  }
  return node;
}

/** Resolve "a.b[0].c" against data. Returns undefined when absent. */
export function resolvePath(data: unknown, path: string | null | undefined): unknown {
  if (!path) return undefined;
  const tokens = path.replace(/^\$\.?/, "").match(/[^.[\]]+|\[\d+\]/g) ?? [];
  let cur: unknown = data;
  for (const t of tokens) {
    if (cur === null || cur === undefined) return undefined;
    if (t.startsWith("[")) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[Number(t.slice(1, -1))];
    } else {
      if (typeof cur !== "object" || Array.isArray(cur)) return undefined;
      if (!(t in (cur as Record<string, unknown>))) return undefined;
      cur = (cur as Record<string, unknown>)[t];
    }
  }
  return cur;
}

export function previewValue(value: unknown): string {
  const kind = jsonKind(value);
  if (kind === "image") return "[image data]";
  if (kind === "array") return `[${(value as unknown[]).length} items]`;
  if (kind === "object") return "{…}";
  if (kind === "null") return "null";
  const s = String(value);
  return s.length > 48 ? s.slice(0, 46) + "…" : s;
}

/** Which JSON kinds can feed which field types (used for hints, the backend has the final word). */
export const COMPATIBLE: Record<string, JsonKind[]> = {
  text: ["string", "number", "date", "boolean"],
  number: ["number", "string"],
  currency: ["number", "string"],
  date: ["date", "string", "number"],
  checkbox: ["boolean", "number", "string"],
  image: ["image", "string"],
};

export function suggestType(kind: JsonKind): "text" | "number" | "date" | "checkbox" | "image" {
  switch (kind) {
    case "number": return "number";
    case "date": return "date";
    case "boolean": return "checkbox";
    case "image": return "image";
    default: return "text";
  }
}
