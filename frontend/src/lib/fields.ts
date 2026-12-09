import type { ExtractionResult, FieldMapping, Mapping, SelectedElement, TableMapping } from "./types";

/**
 * Derive the list of mappable fields from the review step:
 *  - dynamic elements and manual fields  -> one field mapping each
 *  - table elements                      -> one repeating table group per page, columns sorted left->right
 *  - existing AcroForm widgets           -> optional field mappings (unmapped keeps the current value)
 * Existing mappings are kept so going back and forth never loses work.
 */
export function syncMappings(
  selected: SelectedElement[],
  extraction: ExtractionResult | null,
  existing: Mapping[],
): Mapping[] {
  const byId = new Map(existing.map((m) => [m.fieldId, m]));
  const suggestions = new Map((extraction?.detectedFields ?? []).map((d) => [d.elementId, d]));
  const out: Mapping[] = [];

  for (const el of selected) {
    if (el.classification !== "dynamic") continue;
    const prev = byId.get(el.id) as FieldMapping | undefined;
    const sug = suggestions.get(el.id);
    out.push({
      kind: "field",
      fieldId: el.id,
      source: el.manual ? "manual" : "element",
      label: prev?.label ?? el.label ?? sug?.suggestedLabel ?? (el.text.trim() || "Manual field"),
      page: el.page,
      fieldType: prev?.fieldType ?? el.suggestedType ?? sug?.suggestedType ?? "text",
      jsonPath: prev?.jsonPath ?? null,
      format: prev?.format,
      required: true,
      existingValue: el.manual ? null : el.text,
    });
  }

  const tablePages = new Map<number, SelectedElement[]>();
  for (const el of selected) {
    if (el.classification !== "table") continue;
    tablePages.set(el.page, [...(tablePages.get(el.page) ?? []), el]);
  }
  for (const [page, cells] of [...tablePages.entries()].sort((a, b) => a[0] - b[0])) {
    const id = `table-p${page}`;
    const prev = byId.get(id) as TableMapping | undefined;
    const prevCols = new Map((prev?.columns ?? []).map((c) => [c.fieldId, c]));
    out.push({
      kind: "table",
      fieldId: id,
      label: prev?.label ?? `Table on page ${page + 1}`,
      page,
      jsonPath: prev?.jsonPath ?? null,
      rowHeight: prev?.rowHeight ?? null,
      maxRows: prev?.maxRows ?? null,
      columns: [...cells]
        .sort((a, b) => a.bbox[0] - b.bbox[0])
        .map((c) => {
          const pc = prevCols.get(c.id);
          return {
            fieldId: c.id,
            label: pc?.label ?? c.label ?? (c.text.trim() || "Column"),
            jsonPath: pc?.jsonPath ?? null,
            fieldType: pc?.fieldType ?? c.suggestedType ?? suggestions.get(c.id)?.suggestedType ?? "text",
            format: pc?.format,
            existingValue: c.text,
          };
        }),
    });
  }

  for (const w of extraction?.formFields ?? []) {
    if (w.type === "button" || w.type === "signature") continue;
    const prev = byId.get(w.id) as FieldMapping | undefined;
    out.push({
      kind: "field",
      fieldId: w.id,
      source: "formField",
      label: prev?.label ?? w.label ?? w.name,
      page: w.page,
      fieldType: prev?.fieldType ?? (w.type === "checkbox" || w.type === "radio" ? "checkbox" : "text"),
      jsonPath: prev?.jsonPath ?? null,
      format: prev?.format,
      required: false,
      existingValue: w.value,
    });
  }
  return out;
}
