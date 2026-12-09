import * as React from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, CircleDashed, Loader2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { STEPS, stepComplete, useWizard } from "@/state/wizard";

export type StepStatus = "complete" | "in-progress" | "processing" | "error" | "waiting";

const STATUS: Record<StepStatus, { label: string; variant: "success" | "secondary" | "info" | "destructive" | "outline"; icon: React.ReactNode }> = {
  complete: { label: "Complete", variant: "success", icon: <CheckCircle2 /> },
  "in-progress": { label: "In progress", variant: "secondary", icon: <CircleDashed /> },
  processing: { label: "Processing", variant: "info", icon: <Loader2 className="animate-spin" /> },
  error: { label: "Needs attention", variant: "destructive", icon: <AlertCircle /> },
  waiting: { label: "Not started", variant: "outline", icon: <CircleDashed /> },
};

/**
 * Frame shared by every step: number, title, description, completion status, content
 * and Previous / Next navigation. Next only moves forward when `canNext` is true.
 */
export function StepShell({ step, description, status, canNext, nextHint, actions, wide, children }: {
  step: number;
  description: string;
  status?: StepStatus;
  canNext: boolean;
  nextHint?: string;
  actions?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const { state, dispatch } = useWizard();
  const meta = STEPS[step - 1];
  const resolved: StepStatus = status ?? (stepComplete(state, step) ? "complete" : "in-progress");
  const s = STATUS[resolved];

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Step {step} of 6</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{meta.title}</h1>
          <p className="text-muted-foreground mt-1 max-w-2xl text-sm">{description}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          <Badge variant={s.variant} className="h-7 px-2.5 text-xs [&>svg]:size-3.5">
            {s.icon}
            {s.label}
          </Badge>
        </div>
      </header>

      <div className={wide ? "" : "mx-auto w-full"}>{children}</div>

      <footer className="bg-background/90 sticky bottom-0 z-10 -mx-4 flex items-center justify-between gap-3 border-t px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <Button variant="outline" disabled={step === 1} onClick={() => dispatch({ type: "goTo", step: step - 1 })}>
          <ArrowLeft /> Previous
        </Button>
        <div className="flex items-center gap-3">
          {!canNext && nextHint && <span className="text-muted-foreground hidden text-sm sm:inline">{nextHint}</span>}
          {step < 6 && (
            <Button disabled={!canNext} onClick={() => dispatch({ type: "goTo", step: step + 1 })}>
              Next <ArrowRight />
            </Button>
          )}
        </div>
      </footer>
    </section>
  );
}
