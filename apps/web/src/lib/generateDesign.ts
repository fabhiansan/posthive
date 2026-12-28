import type { OverrideEntry } from "posthive-canvas";
import { apiFetch } from "@/lib/api";
import { COPY_FIELDS, activeCopySlides, type CopyField, type PostCopywriting } from "@/lib/copywriting";

// Generate Design (Studio): the browser asks the API for candidate Copywriting for the design's bound text layers and keeps one by a
// normal save with `copyApply`. The API re-derives everything (the layers, the limits, the text each layer shows now); this file only
// shapes the request, reads the answer and turns refusals into words. The post's SAVED Copywriting is the source, never the page's form.

export const DIRECTION_MAX = 500;
export type CopyMode = "as_written" | "rewrite";

export interface FieldResult {
  value: string;
  original: string;
  originalLength: number;
  length: number;
  limit: number | null;
  action: "kept" | "shortened" | "rewritten" | "empty";
  layers: Array<{ nodeId: string; name: string; maxChars: number | null }>;
}
export interface DesignVariant {
  index: number;
  slides: Array<{ slide: number; fields: Record<CopyField, FieldResult> }>;
}
export interface GenerateDesignResponse {
  instanceId: string;
  postId: string;
  instanceVersion: number;
  format: "single" | "carousel";
  copyMode: CopyMode;
  copywritingVersion: string;
  copywriting: PostCopywriting;
  variants: DesignVariant[];
}
export interface GenerateDesignRequest {
  instanceId: string;
  postId: string;
  instanceVersion: number;
  copyMode: CopyMode;
  direction?: string;
  variants: number;
  basicInfo?: Record<string, unknown>;
}
export interface CopyApply {
  postId: string;
  copywritingVersion: string;
  targets: Array<{ slide: number; nodeId: string; fromText: string; toText: string }>;
}

export const requestGenerateDesign = (body: GenerateDesignRequest) => apiFetch<GenerateDesignResponse>("/ai/generate-design", { method: "POST", body: JSON.stringify(body) });

/**
 * Answers an old, malformed or hostile response before the page trusts it: every variant must cover every slide and field, with
 * plain strings. (The API checks the limits; this only keeps the page from drawing or sending something broken.)
 */
export function responseProblem(res: GenerateDesignResponse, requested?: number): string | null {
  const ok =
    res &&
    typeof res.copywritingVersion === "string" &&
    (res.format === "single" || res.format === "carousel") &&
    Array.isArray(res.variants) &&
    res.variants.length >= 1 &&
    res.variants.length <= 3 &&
    (requested === undefined || res.variants.length === requested) &&
    Array.isArray(res.copywriting?.slides) &&
    res.variants.every(
      (v, i) =>
        v?.index === i + 1 &&
        Array.isArray(v.slides) &&
        // one entry per ACTIVE Copywriting slide, in order (a single image uses the first slide only)
        v.slides.length === activeCopySlides(res.format, res.copywriting).length &&
        v.slides.every((s, at) => s?.slide === at + 1 && COPY_FIELDS.every((f) => typeof s.fields?.[f]?.value === "string" && typeof s.fields[f].original === "string" && Array.isArray(s.fields[f].layers))),
    );
  return ok ? null : "The answer from the server was not what the page expected. Try again.";
}

/**
 * One target per bound layer of the chosen candidate, with the text the layer shows right now. An empty field has an empty `toText`
 * (applied as it is: the layer is cleared). Null when a layer cannot be found on the slide (the design changed).
 */
export function buildCopyApply(res: GenerateDesignResponse, variantIndex: number, textOf: (slide: number, nodeId: string) => string | undefined): CopyApply | null {
  const variant = res.variants[variantIndex];
  if (!variant) return null;
  const targets: CopyApply["targets"] = [];
  for (const s of variant.slides) {
    for (const name of COPY_FIELDS) {
      const f = s.fields[name];
      for (const layer of f.layers) {
        const fromText = textOf(s.slide, layer.nodeId);
        if (fromText === undefined) return null;
        targets.push({ slide: s.slide, nodeId: layer.nodeId, fromText, toText: f.value });
      }
    }
  }
  return targets.length > 0 ? { postId: res.postId, copywritingVersion: res.copywritingVersion, targets } : null;
}

/**
 * The override a kept text becomes, built like the server builds it: a layer the person already replaced whole keeps its other
 * properties and only its text changes; any other layer gets a plain text entry. The editor then normalizes it with setOverride.
 */
export const copyEntry = (current: OverrideEntry | undefined, nodeId: string, text: string): OverrideEntry =>
  current && "node" in current && current.node.type === "text" ? { nodeId, node: { ...current.node, text } } : { nodeId, text };

const CODE_WORDS: Record<string, string> = {
  AI_DISABLED: "Generate Design is turned off right now.",
  AI_NOT_CONFIGURED: "Generate Design is not set up on this server yet.",
  VERSION_CONFLICT: "This design was changed somewhere else. Reload the latest version, then try again.",
  POST_NOT_LINKED: "This design is not the one linked to the post. Open it from the post's Edit Content page.",
  COPYWRITING_INVALID: "The post's saved Copywriting could not be read. Open Edit Content, fix it and save.",
  COPYWRITING_CHANGED: "The Copywriting was saved again since these candidates were made. Generate again.",
  POST_FORMAT_INVALID: "Choose this post's format (single image or carousel) and save the post, then try again.",
  FORMAT_MISMATCH: "This post's format is not the format of the design's template. Change the post's format or start a design from a matching template.",
  COPY_MAPPING_INVALID: "The Copywriting does not fit this design. Check the template's bound layers and the slide count, then try again.",
  COPY_APPLY_INVALID: "The design changed since these candidates were made. Generate again.",
  FORBIDDEN: "You can't change this design.",
};
/** The API's own sentence for these is already the instruction (it names the two formats), so it is shown as it is. */
const SERVER_SENTENCE = new Set(["FORMAT_MISMATCH", "POST_FORMAT_INVALID"]);
/** A refusal that means the candidates (or what they were made from) are out of date: they are thrown away, never retried. */
const STALE_CODES = new Set(["COPYWRITING_CHANGED", "COPYWRITING_INVALID", "FORMAT_MISMATCH", "POST_FORMAT_INVALID", "COPY_MAPPING_INVALID", "VERSION_CONFLICT", "COPY_APPLY_INVALID"]);

/** The API's error code carried by a failed request (apiFetch puts the JSON body on `data`), or "". */
export function errorCode(err: unknown): string {
  const code = typeof err === "object" && err !== null ? (err as { data?: { code?: unknown } }).data?.code : undefined;
  return typeof code === "string" ? code : "";
}
export const isStaleError = (err: unknown): boolean => STALE_CODES.has(errorCode(err));

/** What a refused or failed request says: the API's own sentence, its list of problems when it has one, else words for the code. */
export function generateProblem(err: unknown, fallback: string): string {
  const status = typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
  const data = typeof err === "object" && err !== null ? (err as { data?: { code?: unknown; error?: unknown; problems?: unknown } }).data : undefined;
  const code = typeof data?.code === "string" ? data.code : "";
  if (status === 429) return "You are doing that too fast. Wait a moment and try again.";
  const problems = Array.isArray(data?.problems) ? data.problems.flatMap((p: { message?: unknown }) => (typeof p?.message === "string" ? [p.message] : [])) : [];
  if (problems.length > 0) return problems.slice(0, 3).join(" ");
  const sentence = err instanceof Error && err.message && !/^\d{3} error$/.test(err.message) ? err.message : "";
  if (SERVER_SENTENCE.has(code) && sentence) return sentence;
  if (CODE_WORDS[code]) return CODE_WORDS[code];
  if (typeof status === "number" && status >= 500) return code === "AI_INVALID_RESPONSE" && err instanceof Error ? err.message : "The server had a problem. Try again in a moment.";
  return err instanceof Error && err.message && !/^\d{3} error$/.test(err.message) ? err.message : fallback;
}
