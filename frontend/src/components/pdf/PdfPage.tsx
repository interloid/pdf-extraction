import * as React from "react";
import type { PDFDocumentProxy } from "@/lib/pdf";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

interface PdfPageProps {
  pdf: PDFDocumentProxy;
  /** zero-based page index */
  pageIndex: number;
  /** multiplier on top of "fit to container width" */
  zoom?: number;
  className?: string;
  /** Overlay content, positioned in PDF points multiplied by `scale`. */
  overlay?: (scale: number) => React.ReactNode;
  overlayProps?: React.HTMLAttributes<HTMLDivElement>;
}

/**
 * Renders one PDF page with PDF.js onto a canvas sized to the container width.
 * PDF.js viewports are in visual space (rotation + crop box applied), the same space
 * the backend reports bounding boxes in, so overlays only need multiplying by `scale`.
 */
export function PdfPage({ pdf, pageIndex, zoom = 1, className, overlay, overlayProps }: PdfPageProps) {
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = React.useState(0);
  const [size, setSize] = React.useState<{ w: number; h: number; scale: number } | null>(null);
  const [rendering, setRendering] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  React.useEffect(() => {
    if (!width) return;
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    setRendering(true);
    setError(null);
    pdf
      .getPage(pageIndex + 1)
      .then((page) => {
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const scale = (width / base.width) * zoom;
        const viewport = page.getViewport({ scale });
        const dpr = window.devicePixelRatio || 1;
        const canvas = canvasRef.current!;
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        setSize({ w: viewport.width, h: viewport.height, scale });
        task = page.render({
          canvas,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        return task.promise;
      })
      .then(() => !cancelled && setRendering(false))
      .catch((err: Error) => {
        if (cancelled || err?.name === "RenderingCancelledException") return;
        setError(err.message);
        setRendering(false);
      });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, pageIndex, width, zoom]);

  return (
    <div ref={wrapRef} className={cn("w-full", className)}>
      <div
        className="relative mx-auto bg-white shadow-sm ring-1 ring-black/5"
        style={size ? { width: size.w, height: size.h } : { minHeight: 300 }}
      >
        <canvas ref={canvasRef} className="block" />
        {size && overlay && (
          <div className="absolute inset-0" {...overlayProps}>
            {overlay(size.scale)}
          </div>
        )}
        {rendering && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/60">
            <Spinner className="size-6 text-neutral-400" />
          </div>
        )}
        {error && <div className="absolute inset-0 flex items-center justify-center p-6 text-sm text-red-600">{error}</div>}
      </div>
    </div>
  );
}
