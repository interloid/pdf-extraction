import { FileText, X } from "lucide-react";
import { useState } from "react";
import { Stepper } from "@/components/wizard/Stepper";
import { StartOver } from "@/components/wizard/StartOver";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { useWizard } from "@/state/wizard";
import { UploadStep } from "@/steps/UploadStep";
import { ExtractStep } from "@/steps/ExtractStep";
import { ReviewStep } from "@/steps/ReviewStep";
import { MappingStep } from "@/steps/MappingStep";
import { PreviewStep } from "@/steps/PreviewStep";
import { GenerateStep } from "@/steps/GenerateStep";

const STEP_COMPONENTS = [UploadStep, ExtractStep, ReviewStep, MappingStep, PreviewStep, GenerateStep];

export default function App() {
  const { state, hydrating, hydrateError } = useWizard();
  const [dismissed, setDismissed] = useState(false);
  const Step = STEP_COMPONENTS[state.currentStep - 1] ?? UploadStep;

  return (
    <div className="min-h-screen bg-neutral-50">
      <header className="sticky top-0 z-20 border-b bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1600px] flex-col gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="flex size-8 items-center justify-center rounded-lg bg-neutral-900 text-white">
                <FileText className="size-4" />
              </div>
              <div>
                <p className="text-sm leading-tight font-semibold">PDF Mapping Wizard</p>
                <p className="text-muted-foreground text-xs leading-tight">Extract · map · generate</p>
              </div>
            </div>
            <div className="flex min-w-0 items-center gap-3">
              {state.uploadedFile && (
                <div className="text-muted-foreground hidden min-w-0 items-center gap-2 text-xs sm:flex">
                  <FileText className="size-3.5 shrink-0" />
                  <span className="truncate">{state.uploadedFile.name}</span>
                </div>
              )}
              <StartOver />
            </div>
          </div>
          <Stepper />
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-4 pt-8 sm:px-6">
        {hydrateError && !dismissed && (
          <Alert variant="warning" className="mb-6">
            <AlertDescription className="flex items-center justify-between gap-4">
              {hydrateError}
              <button onClick={() => setDismissed(true)} aria-label="Dismiss"><X className="size-4" /></button>
            </AlertDescription>
          </Alert>
        )}
        {hydrating ? (
          <div className="text-muted-foreground flex h-64 items-center justify-center gap-2 text-sm">
            <Spinner /> Restoring your document…
          </div>
        ) : (
          <Step key={state.currentStep} />
        )}
      </main>
    </div>
  );
}
