import * as React from "react";
import { api } from "@/lib/api";
import type {
  DocumentMeta,
  ExtractionResult,
  Mapping,
  PreviewResult,
  SelectedElement,
  UploadedFile,
  ValidationReport,
} from "@/lib/types";

/**
 * Wizard state. The first eight keys are the required application state; the rest are
 * per-step completion facts the progress indicator and Next buttons are derived from.
 */
export interface WizardState {
  documentId: string | null;
  uploadedFile: UploadedFile | null;
  extractionResult: ExtractionResult | null;
  selectedElements: SelectedElement[];
  fieldMappings: Mapping[];
  apiData: unknown | null;
  /** Which mock GET API (GET /api/mock/sources) the mappings read from. */
  apiSource: string;
  generatedPdfUrl: string | null;
  currentStep: number;

  reviewConfirmed: boolean;
  mappingsSaved: boolean;
  mappingValidation: ValidationReport | null;
  previewResult: PreviewResult | null;
}

export const initialState: WizardState = {
  documentId: null,
  uploadedFile: null,
  extractionResult: null,
  selectedElements: [],
  fieldMappings: [],
  apiData: null,
  apiSource: "invoice",
  generatedPdfUrl: null,
  currentStep: 1,
  reviewConfirmed: false,
  mappingsSaved: false,
  mappingValidation: null,
  previewResult: null,
};

type Action =
  | { type: "reset" }
  | { type: "setApiSource"; source: string }
  | { type: "restart" }
  | { type: "goTo"; step: number }
  | { type: "uploaded"; meta: DocumentMeta }
  | { type: "extracted"; result: ExtractionResult }
  | { type: "setElements"; elements: SelectedElement[] }
  | { type: "setReviewConfirmed"; value: boolean }
  | { type: "setMappings"; mappings: Mapping[] }
  | { type: "mappingsSaved"; validation: ValidationReport }
  | { type: "setApiData"; data: unknown }
  | { type: "previewed"; result: PreviewResult }
  | { type: "generated"; url: string }
  | { type: "hydrate"; patch: Partial<WizardState> };

// Downstream invalidation: whatever an edit could make stale is cleared, nothing else.
const clearAfterReview = { mappingsSaved: false, mappingValidation: null, previewResult: null, generatedPdfUrl: null };
const clearAfterMapping = { mappingsSaved: false, previewResult: null, generatedPdfUrl: null };

function reducer(state: WizardState, action: Action): WizardState {
  switch (action.type) {
    case "reset":
      return { ...initialState };
    case "restart":
      // Same PDF, fresh run: keep only the upload and go back to step 1.
      return { ...initialState, documentId: state.documentId, uploadedFile: state.uploadedFile, apiSource: state.apiSource };
    case "goTo":
      return { ...state, currentStep: Math.min(6, Math.max(1, action.step)) };
    case "uploaded":
      // A new upload starts a new document: everything downstream is discarded.
      return {
        ...initialState,
        currentStep: state.currentStep,
        apiSource: state.apiSource,
        documentId: action.meta.documentId,
        uploadedFile: {
          name: action.meta.filename,
          size: action.meta.size,
          pageCount: action.meta.pageCount,
          uploadedAt: action.meta.uploadedAt,
        },
      };
    case "extracted":
      return { ...state, extractionResult: action.result };
    case "setElements":
      return { ...state, selectedElements: action.elements, ...clearAfterReview };
    case "setReviewConfirmed":
      return { ...state, reviewConfirmed: action.value };
    case "setMappings":
      return { ...state, fieldMappings: action.mappings, ...clearAfterMapping };
    case "mappingsSaved":
      return { ...state, mappingsSaved: true, mappingValidation: action.validation };
    case "setApiSource":
      // New data source: refetch its data, and anything validated or rendered against the old one is stale.
      if (action.source === state.apiSource) return state;
      return { ...state, apiSource: action.source, apiData: null, mappingValidation: null, ...clearAfterMapping };
    case "setApiData":
      return { ...state, apiData: action.data };
    case "previewed":
      return { ...state, previewResult: action.result, generatedPdfUrl: null };
    case "generated":
      return { ...state, generatedPdfUrl: action.url };
    case "hydrate":
      return { ...state, ...action.patch };
  }
}

export const STEPS = [
  { id: 1, short: "Upload", title: "Upload your PDF template" },
  { id: 2, short: "Extract", title: "Analyze your PDF" },
  { id: 3, short: "Review", title: "Review your PDF content" },
  { id: 4, short: "Map", title: "Connect your data fields" },
  { id: 5, short: "Preview", title: "Preview your populated document" },
  { id: 6, short: "Generate", title: "Your document is ready" },
] as const;

export function stepComplete(state: WizardState, step: number): boolean {
  switch (step) {
    case 1: return !!state.documentId && !!state.uploadedFile;
    case 2: return !!state.extractionResult;
    case 3: return state.reviewConfirmed;
    case 4: return state.mappingsSaved && !!state.mappingValidation?.valid;
    case 5: return !!state.previewResult?.validation.valid;
    case 6: return !!state.generatedPdfUrl;
    default: return false;
  }
}

/** A step is reachable when every step before it is complete (no skipping ahead). */
export function stepReachable(state: WizardState, step: number): boolean {
  for (let s = 1; s < step; s++) if (!stepComplete(state, s)) return false;
  return true;
}

// ------------------------------------------------------------------ persistence

const STORAGE_KEY = "pdf-mapping-wizard:v1";
// Large or re-fetchable values stay on the server and are re-hydrated by documentId.
const NOT_PERSISTED: (keyof WizardState)[] = ["extractionResult", "apiData"];

function loadPersisted(): WizardState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialState;
    return { ...initialState, ...(JSON.parse(raw) as Partial<WizardState>) };
  } catch {
    return initialState;
  }
}

interface WizardContextValue {
  state: WizardState;
  dispatch: React.Dispatch<Action>;
  hydrating: boolean;
  hydrateError: string | null;
}

const WizardContext = React.createContext<WizardContextValue | null>(null);

export function WizardProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = React.useReducer(reducer, undefined, loadPersisted);
  const [hydrating, setHydrating] = React.useState(false);
  const [hydrateError, setHydrateError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const copy: Partial<WizardState> = { ...state };
    for (const k of NOT_PERSISTED) delete copy[k];
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
    } catch {
      /* quota exceeded: the server still has everything that matters */
    }
  }, [state]);

  // After a reload, fetch the server-side copy of the extraction for the current document.
  const docId = state.documentId;
  // Only restore when the user is past the analysis step: on steps 1-2 (e.g. right after
  // "Restart with this PDF") the extraction step runs a fresh analysis instead.
  const needsExtraction = !!docId && !state.extractionResult && state.currentStep >= 3;
  React.useEffect(() => {
    // Always clear the flag here too: dispatching the extraction re-runs this effect, whose
    // cleanup cancels the request before its .finally could reset `hydrating`.
    if (!docId || !needsExtraction) {
      setHydrating(false);
      return;
    }
    let cancelled = false;
    setHydrating(true);
    api
      .getDocument(docId)
      .then((meta) => (meta as unknown as { hasExtraction: boolean }).hasExtraction ? api.getExtraction(docId) : null)
      .then((result) => {
        if (cancelled) return;
        setHydrating(false);
        if (result) dispatch({ type: "extracted", result });
      })
      .catch((err: { status?: number; message: string }) => {
        if (cancelled) return;
        if (err.status === 404) {
          // The server lost the document (data folder cleared): start over cleanly.
          dispatch({ type: "reset" });
          setHydrateError("Your previous document is no longer on the server, so the wizard was reset.");
        } else setHydrateError(err.message);
      })
      .finally(() => !cancelled && setHydrating(false));
    return () => {
      cancelled = true;
    };
  }, [docId, needsExtraction]);

  const value = React.useMemo(() => ({ state, dispatch, hydrating, hydrateError }), [state, hydrating, hydrateError]);
  return <WizardContext.Provider value={value}>{children}</WizardContext.Provider>;
}

export function useWizard() {
  const ctx = React.useContext(WizardContext);
  if (!ctx) throw new Error("useWizard must be used inside <WizardProvider>");
  return ctx;
}
