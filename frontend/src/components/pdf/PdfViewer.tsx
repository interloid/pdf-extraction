import * as React from "react";
import { ChevronLeft, ChevronRight, FileWarning, Maximize2, Minimize2, MoveHorizontal, ZoomIn, ZoomOut } from "lucide-react";
import { usePdfDocument } from "@/lib/pdf";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";
import { PdfPage } from "./PdfPage";

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;
const STEP = 0.25;

/** Zoom / page / full-screen toolbar shared by the viewers. */
export function ViewerToolbar({ zoom, setZoom, page, count, setPage, fullscreen, setFullscreen, children }: {
  zoom: number;
  setZoom: (z: number) => void;
  page: number;
  count: number;
  setPage: (p: number) => void;
  fullscreen: boolean;
  setFullscreen: (f: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {children}
      <Button variant="ghost" size="icon-sm" onClick={() => setZoom(Math.max(ZOOM_MIN, zoom - STEP))} aria-label="Zoom out"><ZoomOut /></Button>
      <span className="text-muted-foreground w-11 text-center text-xs tabular-nums">{Math.round(zoom * 100)}%</span>
      <Button variant="ghost" size="icon-sm" onClick={() => setZoom(Math.min(ZOOM_MAX, zoom + STEP))} aria-label="Zoom in"><ZoomIn /></Button>
      <Button variant="ghost" size="icon-sm" onClick={() => setZoom(1)} aria-label="Fit to width" title="Fit to width"><MoveHorizontal /></Button>
      <span className="bg-border mx-1 h-5 w-px" />
      <Button variant="ghost" size="icon-sm" disabled={page <= 0} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft /></Button>
      <span className="text-muted-foreground text-xs tabular-nums">{count ? page + 1 : 0} / {count}</span>
      <Button variant="ghost" size="icon-sm" disabled={page >= count - 1} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight /></Button>
      <span className="bg-border mx-1 h-5 w-px" />
      <Button variant="ghost" size="icon-sm" onClick={() => setFullscreen(!fullscreen)} aria-label={fullscreen ? "Exit full screen" : "Full screen"}
        title={fullscreen ? "Exit full screen (Esc)" : "Full screen"}>
        {fullscreen ? <Minimize2 /> : <Maximize2 />}
      </Button>
    </div>
  );
}

/** Esc leaves full screen. */
export function useEscape(active: boolean, onEscape: () => void) {
  React.useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onEscape();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onEscape]);
}

/** Paged viewer with zoom and full screen, used for previews and the final document. */
export function PdfViewer({ url, title, className, controlledPage, onPageChange }: {
  url: string | null;
  title?: React.ReactNode;
  className?: string;
  controlledPage?: number;
  onPageChange?: (page: number) => void;
}) {
  const { pdf, error, loading } = usePdfDocument(url);
  const [ownPage, setOwnPage] = React.useState(0);
  const [zoom, setZoom] = React.useState(1);
  const [fullscreen, setFullscreen] = React.useState(false);
  const page = controlledPage ?? ownPage;
  const setPage = (p: number) => (onPageChange ? onPageChange(p) : setOwnPage(p));
  const count = pdf?.numPages ?? 0;
  useEscape(fullscreen, React.useCallback(() => setFullscreen(false), []));

  React.useEffect(() => {
    if (count && page >= count) setPage(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  return (
    <div className={cn(fullscreen ? "fixed inset-0 z-50 flex flex-col bg-white p-4" : "", className)}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">{title}</div>
        <ViewerToolbar zoom={zoom} setZoom={setZoom} page={page} count={count} setPage={setPage}
          fullscreen={fullscreen} setFullscreen={setFullscreen} />
      </div>
      <div className={cn("bg-muted/60 overflow-auto rounded-lg border p-3",
        fullscreen ? "min-h-0 flex-1" : "h-[calc(100vh-15rem)] min-h-[520px]")}>
        {loading && (
          <div className="flex h-80 items-center justify-center">
            <Spinner className="size-6 text-neutral-400" />
          </div>
        )}
        {error && <EmptyState icon={<FileWarning />} title="Could not display PDF" description={error} />}
        {pdf && <PdfPage pdf={pdf} pageIndex={Math.min(page, count - 1)} zoom={zoom} />}
      </div>
    </div>
  );
}
