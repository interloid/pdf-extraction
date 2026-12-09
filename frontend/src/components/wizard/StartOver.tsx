import * as React from "react";
import { FilePlus2, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWizard } from "@/state/wizard";

/**
 * Header control to restart the wizard from step 1. Two choices: rerun the
 * current PDF from the beginning (upload is kept) or start with a new PDF.
 * Uses an inline panel instead of window.confirm.
 */
export function StartOver() {
  const { state, dispatch } = useWizard();
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!state.documentId) return null;

  const choose = (type: "restart" | "reset") => {
    dispatch({ type });
    setOpen(false);
    window.scrollTo({ top: 0 });
  };

  return (
    <div ref={ref} className="relative">
      <Button variant="outline" size="sm" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <RotateCcw /> Start over
      </Button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-80 rounded-xl border bg-white p-3 shadow-lg">
          <div className="mb-2 flex items-start justify-between gap-2">
            <div>
              <p className="text-sm font-semibold">Start the process again?</p>
              <p className="text-muted-foreground text-xs">You'll go back to step 1. Your review, mappings, preview and generated PDF will be cleared.</p>
            </div>
            <button onClick={() => setOpen(false)} aria-label="Close" className="text-neutral-400 hover:text-neutral-700">
              <X className="size-4" />
            </button>
          </div>
          <div className="flex flex-col gap-2">
            <button onClick={() => choose("restart")}
              className="flex items-start gap-3 rounded-lg border p-2.5 text-left hover:border-neutral-400 hover:bg-neutral-50">
              <RotateCcw className="mt-0.5 size-4 shrink-0 text-neutral-600" />
              <span>
                <span className="block text-sm font-medium">Restart with this PDF</span>
                <span className="text-muted-foreground block truncate text-xs">Keeps {state.uploadedFile?.name ?? "the uploaded file"}</span>
              </span>
            </button>
            <button onClick={() => choose("reset")}
              className="flex items-start gap-3 rounded-lg border p-2.5 text-left hover:border-neutral-400 hover:bg-neutral-50">
              <FilePlus2 className="mt-0.5 size-4 shrink-0 text-neutral-600" />
              <span>
                <span className="block text-sm font-medium">Start with a new PDF</span>
                <span className="text-muted-foreground block text-xs">Clears everything and opens an empty upload</span>
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
