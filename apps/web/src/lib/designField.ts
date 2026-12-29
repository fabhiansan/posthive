import { apiFetch } from "@/lib/api";
import { errorCode, generateProblem, type AiUsage } from "@/lib/generateDesign";

// Fix a field with AI (Studio, Step 8): the browser asks the API for new text for ONE selected text layer. The API re-derives the layer, its
// limit and its permission and never writes; the page decides what to apply (a quick change at once, alternatives and custom only on Use).

export type FieldAction = "shorten_fit" | "formal" | "casual" | "translate_id" | "alternatives" | "custom";
/** The quick changes of the panel, in the mockup's order. `3 alternatives` is the one that needs a Use. */
export const FIELD_ACTIONS: ReadonlyArray<{ action: Exclude<FieldAction, "custom">; label: string }> = [
  { action: "shorten_fit", label: "Shorten to fit" },
  { action: "formal", label: "More formal" },
  { action: "casual", label: "More casual" },
  { action: "translate_id", label: "Translate to Bahasa" },
  { action: "alternatives", label: "3 alternatives" },
];
export const FIELD_INSTRUCTION_MAX = 500;
/** One answer that replaces the text at once (a quick change); alternatives and custom wait for the person's Use. */
export const isQuickAction = (a: FieldAction): boolean => a !== "alternatives" && a !== "custom";

export interface DesignFieldRequest {
  instanceId: string;
  postId: string;
  instanceVersion: number;
  /** 1-based. */
  slide: number;
  nodeId: string;
  action: FieldAction;
  /** The text the layer shows now (the server refuses the request when it no longer matches). */
  fromText: string;
  /** Required for `custom` (1 to 500 characters); never sent otherwise. */
  instruction?: string;
}
export interface DesignFieldResponse {
  action: FieldAction;
  slide: number;
  nodeId: string;
  limit: number | null;
  results: string[];
  usage?: AiUsage;
}

/** `signal` lets the page stop waiting; the server then stops what it can and does not count the request. */
export const requestDesignField = (body: DesignFieldRequest, signal?: AbortSignal) =>
  apiFetch<DesignFieldResponse>("/ai/design-field", { method: "POST", body: JSON.stringify(body), ...(signal ? { signal } : {}) });

const TEXT_MAX = 5000;

/**
 * Answers a malformed or hostile response before the page trusts it: it must be for the field that was asked, have the number of results
 * the action gives (1 for a quick change, 3 for alternatives, 1 to 3 for custom) and plain non-empty text within the limit. Null when fine.
 */
export function designFieldProblem(res: DesignFieldResponse, req: Pick<DesignFieldRequest, "action" | "slide" | "nodeId">): string | null {
  const n = Array.isArray(res?.results) ? res.results.length : -1;
  const count = req.action === "alternatives" ? n === 3 : req.action === "custom" ? n >= 1 && n <= 3 : n === 1;
  const limit = res?.limit;
  const ok =
    res &&
    res.action === req.action &&
    res.slide === req.slide &&
    res.nodeId === req.nodeId &&
    (limit === null || (typeof limit === "number" && Number.isFinite(limit) && limit >= 1)) &&
    count &&
    res.results.every((r) => typeof r === "string" && r.trim() !== "" && r.length <= TEXT_MAX && (limit === null || r.length <= limit));
  return ok ? null : "The answer from the server was not what the page expected. Try again.";
}

const FIELD_WORDS: Record<string, string> = {
  TARGET_STALE: "This field changed since the request was made. Select it again and try again.",
  EMPTY_FIELD: "This field is empty, so there is nothing to change. Type some text first.",
  VERSION_CONFLICT: "This design was changed somewhere else. Reload the latest version, then try again.",
  AI_DISABLED: "AI changes to a field are turned off right now.",
  AI_NOT_CONFIGURED: "AI changes to a field are not set up on this server yet.",
  REQUEST_CANCELLED: "The request was cancelled.",
  FORBIDDEN: "You can't change this field.",
};

/** What a refused or failed request says, in the field's own words; any other code falls back to the shared sentences. */
export function fieldErrorMessage(err: unknown, fallback = "The AI could not change this field. Try again."): string {
  return FIELD_WORDS[errorCode(err)] ?? generateProblem(err, fallback);
}
