import { Check } from "lucide-react";
import { STEPS, stepComplete, stepReachable, useWizard } from "@/state/wizard";
import { cn } from "@/lib/utils";

/** Persistent progress indicator. Steps after the first incomplete one cannot be clicked. */
export function Stepper() {
  const { state, dispatch } = useWizard();
  const done = STEPS.filter((s) => stepComplete(state, s.id)).length;

  return (
    <nav aria-label="Progress" className="w-full">
      <ol className="grid grid-cols-6 gap-1 sm:gap-2">
        {STEPS.map((step) => {
          const complete = stepComplete(state, step.id);
          const current = state.currentStep === step.id;
          const reachable = stepReachable(state, step.id);
          return (
            <li key={step.id} className="min-w-0">
              <button
                type="button"
                disabled={!reachable}
                onClick={() => dispatch({ type: "goTo", step: step.id })}
                aria-current={current ? "step" : undefined}
                className={cn(
                  "group flex w-full flex-col gap-2 text-left disabled:cursor-not-allowed",
                  !reachable && "opacity-50",
                )}
              >
                <span
                  className={cn(
                    "h-1 w-full rounded-full transition-colors",
                    complete ? "bg-emerald-500" : current ? "bg-neutral-900" : "bg-neutral-200",
                  )}
                />
                <span className="flex items-center gap-2">
                  <span
                    className={cn(
                      "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors",
                      complete && "border-emerald-500 bg-emerald-500 text-white",
                      !complete && current && "border-neutral-900 bg-neutral-900 text-white",
                      !complete && !current && "border-neutral-300 bg-white text-neutral-500",
                    )}
                  >
                    {complete ? <Check className="size-3.5" strokeWidth={3} /> : step.id}
                  </span>
                  <span className="hidden min-w-0 flex-col md:flex">
                    <span className={cn("truncate text-sm font-medium", current ? "text-neutral-900" : "text-neutral-600")}>
                      {step.short}
                    </span>
                    <span className="truncate text-[11px] text-neutral-500">
                      {complete ? "Completed" : current ? "In progress" : reachable ? "Ready" : "Locked"}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="sr-only">{done} of 6 steps completed</p>
    </nav>
  );
}
