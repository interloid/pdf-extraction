import type { MockSource,
  DocumentMeta,
  ExtractionResult,
  Mapping,
  PreviewResult,
  RenderReport,
  SelectedElement,
  ValidationReport,
} from "./types";

export class ApiError extends Error {
  status: number;
  details: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function messageFrom(detail: unknown, fallback: string): string {
  if (typeof detail === "string") return detail;
  if (detail && typeof detail === "object" && "message" in detail) return String((detail as { message: unknown }).message);
  if (Array.isArray(detail)) return detail.map((d) => d?.msg ?? JSON.stringify(d)).join("; ");
  return fallback;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(0, "Cannot reach the API server. Is the backend running on port 8000?");
  }
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) {
    const detail = body && typeof body === "object" ? (body as { detail?: unknown }).detail : text;
    throw new ApiError(res.status, messageFrom(detail, `Request failed (${res.status})`), detail);
  }
  return body as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  /** Upload with progress events (fetch has no upload progress, so XHR it is). */
  upload(file: File, onProgress: (pct: number) => void): Promise<DocumentMeta> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const form = new FormData();
      form.append("file", file);
      xhr.open("POST", "/api/documents");
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
      xhr.onerror = () => reject(new ApiError(0, "Upload failed: the API server could not be reached."));
      xhr.onload = () => {
        const body = safeJson(xhr.responseText) as { detail?: unknown };
        if (xhr.status >= 200 && xhr.status < 300) resolve(body as unknown as DocumentMeta);
        else reject(new ApiError(xhr.status, messageFrom(body?.detail, `Upload failed (${xhr.status})`)));
      };
      xhr.send(form);
    });
  },
  getDocument: (id: string) => request<DocumentMeta>(`/api/documents/${id}`),
  fileUrl: (id: string) => `/api/documents/${id}/file`,
  extract: (id: string) => request<ExtractionResult>(`/api/documents/${id}/extract`, { method: "POST" }),
  getExtraction: (id: string) => request<ExtractionResult>(`/api/documents/${id}/extraction`),
  getReview: (id: string) =>
    request<{ selectedElements: SelectedElement[]; reviewed: boolean }>(`/api/documents/${id}/review`),
  saveReview: (id: string, selectedElements: SelectedElement[], reviewed: boolean) =>
    request<{ selectedElements: SelectedElement[]; reviewed: boolean }>(
      `/api/documents/${id}/review`,
      json("PUT", { selectedElements, reviewed }),
    ),
  getMockSources: () => request<{ sources: MockSource[]; default: string }>("/api/mock/sources"),
  mockDataUrl: (source: string) => `/api/mock/data?source=${encodeURIComponent(source)}`,
  getMockData: (source = "invoice") =>
    request<Record<string, unknown>>(`/api/mock/data?source=${encodeURIComponent(source)}`),
  getMockSchema: (source: string) =>
    request<Record<string, unknown>>(`/api/mock/schema?source=${encodeURIComponent(source)}`),
  saveMappings: (id: string, fieldMappings: Mapping[], dataSource = "invoice") =>
    request<{ saved: boolean; validation: ValidationReport }>(
      `/api/documents/${id}/mappings`,
      json("PUT", { fieldMappings, dataSource }),
    ),
  mappingDownloadUrl: (id: string) => `/api/documents/${id}/mappings/download`,
  preview: (id: string, apiData: unknown) =>
    request<Omit<PreviewResult, "createdAt">>(`/api/documents/${id}/preview`, json("POST", { apiData })),
  generate: (id: string, apiData: unknown) =>
    request<{ validation: ValidationReport; render: RenderReport; generatedPdfUrl: string }>(
      `/api/documents/${id}/generate`,
      json("POST", { apiData }),
    ),
};
