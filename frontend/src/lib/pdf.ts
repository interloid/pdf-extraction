import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useEffect, useState } from "react";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export type { PDFDocumentProxy };

export function loadPdf(src: string | ArrayBuffer) {
  return pdfjsLib.getDocument(typeof src === "string" ? { url: src } : { data: src }).promise;
}

/** Load a PDF by URL; reloads when the URL changes and cleans up the worker-side document. */
export function usePdfDocument(url: string | null) {
  const [state, setState] = useState<{ pdf: PDFDocumentProxy | null; error: string | null; loading: boolean }>({
    pdf: null,
    error: null,
    loading: !!url,
  });

  useEffect(() => {
    if (!url) {
      setState({ pdf: null, error: null, loading: false });
      return;
    }
    let cancelled = false;
    let doc: PDFDocumentProxy | null = null;
    setState({ pdf: null, error: null, loading: true });
    const task = pdfjsLib.getDocument({ url });
    task.promise.then(
      (pdf) => {
        doc = pdf;
        if (!cancelled) setState({ pdf, error: null, loading: false });
      },
      (err: Error) => {
        if (!cancelled) setState({ pdf: null, error: err.message || "Could not load PDF", loading: false });
      },
    );
    return () => {
      cancelled = true;
      if (doc) void doc.destroy();
      else void task.destroy();
    };
  }, [url]);

  return state;
}
