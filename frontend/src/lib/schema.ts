/**
 * Read a JSON Schema (draft 2020-12 / Pydantic style: $defs, $ref, anyOf, items, properties)
 * as a reference for the JSON explorer: what type, title and description a data path has.
 *
 * Paths use the explorer's absolute pattern: "valuation.cap_rate", and "comparable_sales[].price"
 * for a property of an array item.
 */
export type JsonSchema = Record<string, unknown>;

export interface SchemaInfo {
  /** e.g. "number", "string · date", "number | null", "array of SaleComp" */
  type: string;
  title?: string;
  description?: string;
  nullable: boolean;
  enumValues?: unknown[];
}

const MAX_REF_DEPTH = 32;

function deref(root: JsonSchema, node: JsonSchema | undefined, depth = 0): JsonSchema | undefined {
  let cur = node;
  while (cur && typeof cur.$ref === "string" && depth++ < MAX_REF_DEPTH) {
    const ref = cur.$ref as string;
    if (!ref.startsWith("#/")) return cur; // external refs are not followed
    let target: unknown = root;
    for (const part of ref.slice(2).split("/")) {
      const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
      target = target && typeof target === "object" ? (target as Record<string, unknown>)[key] : undefined;
    }
    // Keep sibling keywords such as a field-level description next to the $ref.
    const { $ref: _ref, ...rest } = cur;
    cur = target && typeof target === "object" ? { ...(target as JsonSchema), ...rest } : undefined;
  }
  return cur;
}

/** The non-null alternatives of anyOf/oneOf, plus whether null is allowed. */
function variants(root: JsonSchema, node: JsonSchema): { options: JsonSchema[]; nullable: boolean } {
  const alts = (node.anyOf ?? node.oneOf) as JsonSchema[] | undefined;
  const typeList = Array.isArray(node.type) ? (node.type as string[]) : null;
  if (!alts) {
    return { options: [node], nullable: !!typeList?.includes("null") };
  }
  let nullable = false;
  const options: JsonSchema[] = [];
  for (const alt of alts) {
    const d = deref(root, alt);
    if (!d) continue;
    if (d.type === "null") nullable = true;
    else options.push({ ...d, title: d.title ?? node.title, description: d.description ?? node.description });
  }
  return { options: options.length ? options : [node], nullable };
}

function typeLabel(root: JsonSchema, node: JsonSchema): string {
  const t = Array.isArray(node.type) ? (node.type as string[]).filter((x) => x !== "null").join(" | ") : (node.type as string | undefined);
  if (t === "array") {
    const items = deref(root, node.items as JsonSchema | undefined);
    if (!items) return "array";
    const name = (items.title as string | undefined) ?? (items.type as string | undefined);
    return name ? `array of ${name}` : "array";
  }
  if (t === "string" && typeof node.format === "string") return `string · ${node.format}`;
  if (t) return t;
  if (node.properties) return "object";
  if (node.enum) return "enum";
  return "any";
}

function child(root: JsonSchema, node: JsonSchema, token: string): JsonSchema | undefined {
  for (const option of variants(root, node).options) {
    if (token === "[]") {
      const items = deref(root, option.items as JsonSchema | undefined);
      if (items) return items;
      continue;
    }
    const props = option.properties as Record<string, JsonSchema> | undefined;
    if (props && token in props) return deref(root, props[token]);
    if (option.additionalProperties && typeof option.additionalProperties === "object") {
      return deref(root, option.additionalProperties as JsonSchema);
    }
  }
  return undefined;
}

/** Split "a.b[].c" or "a.b[0].c" into ["a", "b", "[]", "c"]. */
export function schemaTokens(path: string): string[] {
  return (path.replace(/^\$\.?/, "").match(/[^.[\]]+|\[\d*\]/g) ?? []).map((t) => (t.startsWith("[") ? "[]" : t));
}

export function schemaInfo(root: JsonSchema | null | undefined, path: string): SchemaInfo | null {
  if (!root) return null;
  let node: JsonSchema | undefined = deref(root, root);
  for (const token of schemaTokens(path)) {
    if (!node) return null;
    node = child(root, node, token);
  }
  if (!node) return null;
  const { options, nullable } = variants(root, node);
  const labels = [...new Set(options.map((o) => typeLabel(root, o)))];
  const main = options[0];
  return {
    type: labels.join(" | ") + (nullable ? " | null" : ""),
    title: (main.title ?? node.title) as string | undefined,
    description: (main.description ?? node.description) as string | undefined,
    nullable,
    enumValues: (main.enum ?? node.enum) as unknown[] | undefined,
  };
}

/** Join an explorer child onto its parent's absolute pattern ("" root, arrays add "[]"). */
export function childPattern(parent: string, parentIsArray: boolean, key: string): string {
  const base = parentIsArray ? `${parent}[]` : parent;
  return base ? `${base}.${key}` : key;
}
