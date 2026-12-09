export type Bbox = [number, number, number, number];

export interface FontFlags {
  bold: boolean;
  italic: boolean;
  serif: boolean;
  mono: boolean;
}

export interface TextElement {
  id: string;
  page: number;
  block: number;
  line: number;
  text: string;
  bbox: Bbox;
  origin: [number, number];
  font: string;
  size: number;
  color: string;
  flags: FontFlags;
  direction: [number, number];
}

export interface FormField {
  id: string;
  page: number;
  xref: number;
  name: string;
  label: string;
  type: string;
  value: string | null;
  bbox: Bbox;
  onState: string | null;
  choices: string[] | null;
  readOnly: boolean;
}

export interface PageInfo {
  index: number;
  width: number;
  height: number;
  rotation: number;
  mediabox: number[];
  textElements: TextElement[];
  images: { id: string; xref: number; bbox: Bbox; width: number; height: number; colorspace?: string }[];
  drawings: { bbox: Bbox; type: string; stroke: string | null; fill: string | null }[];
  drawingCount: number;
  formFields: FormField[];
}

export type FieldType = "text" | "number" | "date" | "currency" | "checkbox" | "image";

export interface DetectedField {
  elementId: string;
  reason: string;
  suggestedType: FieldType;
  suggestedLabel: string;
}

export interface ExtractionResult {
  documentId: string;
  status: string;
  extractedAt: string;
  summary: {
    totalPages: number;
    totalTextElements: number;
    totalImages: number;
    totalDrawings: number;
    totalDetectedFields: number;
    existingFormFields: number;
    documentType: string;
    fontCount: number;
  };
  structure: {
    hasAcroForm: boolean;
    acroFormFieldCount: number;
    hasXfa: boolean;
    needAppearances: boolean;
    pdfVersion: string | null;
    isLinearized: boolean;
  };
  metadata: Record<string, string | null>;
  pages: PageInfo[];
  fonts: { name: string; type: string; embedded: boolean; subset: boolean; pages: number[] }[];
  formFields: FormField[];
  detectedFields: DetectedField[];
  warnings: string[];
}

/** A mock GET API the mapping step can read from (GET /api/mock/sources). */
export interface MockSource {
  id: string;
  title: string;
  description: string;
  hasSchema: boolean;
  builtin: boolean;
}

export type Classification = "static" | "replace" | "dynamic" | "table" | "ignore";

export interface SelectedElement {
  id: string;
  page: number;
  bbox: Bbox;
  origin?: [number, number];
  text: string;
  font?: string;
  size?: number;
  color?: string;
  flags?: FontFlags;
  direction?: [number, number];
  classification: Classification;
  replacementText?: string;
  label?: string;
  manual?: boolean;
  suggestedType?: FieldType;
}

export interface FieldFormat {
  dateFormat?: string;
  currency?: string;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  /** Image fields: "auto" fills the box/shape drawn around the placeholder text; "element" uses the text's own box. */
  imageArea?: "auto" | "element";
  /** Image fields: keep aspect ratio inside the area, crop to fill it, or stretch to it. */
  imageFit?: "contain" | "cover" | "stretch";
}

export interface FieldMapping {
  kind: "field";
  fieldId: string;
  source: "element" | "manual" | "formField";
  label: string;
  page: number;
  fieldType: FieldType;
  jsonPath: string | null;
  format?: FieldFormat;
  required?: boolean;
  existingValue?: string | null;
}

export interface TableColumn {
  fieldId: string;
  label: string;
  jsonPath: string | null;
  fieldType: FieldType;
  format?: FieldFormat;
  existingValue?: string | null;
}

export interface TableMapping {
  kind: "table";
  fieldId: string;
  label: string;
  page: number;
  jsonPath: string | null;
  rowHeight?: number | null;
  maxRows?: number | null;
  /** Remove the template's sample rows before drawing data (default true). */
  clearSampleRows?: boolean;
  /** Rows beyond the template's get the design of the existing rows and push content below down (default true). */
  expandRows?: boolean;
  columns: TableColumn[];
}

export type Mapping = FieldMapping | TableMapping;

export type IssueSeverity = "error" | "warning";

export interface ValidationIssue {
  fieldId: string | null;
  label: string;
  message: string;
  severity: IssueSeverity;
}

export interface FieldStatus {
  fieldId: string;
  label: string;
  status: "mapped" | "missing" | "unmapped" | "invalid";
  page?: number;
  value?: unknown;
  formatted?: string;
  rows?: number;
  kind?: string;
}

export interface ValidationReport {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: ValidationIssue[];
  fields: FieldStatus[];
}

export interface RenderReport {
  warnings: string[];
  textFieldsDrawn: number;
  imagesPlaced: number;
  formFieldsFilled: number;
  /** Table rows added beyond the template's own rows. */
  rowsAdded?: number;
  /** Pages in the output; more than the original when a growing table needed a continuation page. */
  pageCount?: number;
  pagesModified: number[];
}

export interface PreviewResult {
  validation: ValidationReport;
  render: RenderReport;
  previewUrl: string;
  createdAt: string;
}

export interface UploadedFile {
  name: string;
  size: number;
  pageCount: number;
  uploadedAt: string;
}

export interface DocumentMeta {
  documentId: string;
  filename: string;
  size: number;
  pageCount: number;
  uploadedAt: string;
}
