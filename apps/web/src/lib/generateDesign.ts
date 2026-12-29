import type { OverrideEntry } from "posthive-canvas";
import { apiFetch } from "@/lib/api";
import { COPY_FIELDS, FIELD_LABELS, activeCopySlides, type CopyField, type PostCopywriting } from "@/lib/copywriting";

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
/** Where the main subject of a photo sits, normalized 0..1 (x from the left, y from the top). */
export interface FocalPoint {
  x: number;
  y: number;
}
/** The photo the AI chose for a slide's bound photo layer. `assetId` is the DesignAsset the server made (the design is not changed until Keep). */
export interface PhotoResult {
  slide: number;
  nodeId: string;
  supportingUrl: string;
  assetId: string;
  name: string;
  focalPoint: FocalPoint | null;
  fit: "cover" | "contain";
}
export interface DesignVariant {
  index: number;
  /** `photo` is null (or absent, an older server) when the slide has no bound photo layer. */
  slides: Array<{ slide: number; fields: Record<CopyField, FieldResult>; photo?: PhotoResult | null }>;
}
/** The workspace's AI requests this calendar month, as the server counts them (never a number the page made up). */
export interface AiUsage {
  used: number;
  limit: number;
  /** "YYYY-MM" */
  period: string;
  periodStart: string;
  periodEnd: string;
}
export const isAiUsage = (u: unknown): u is AiUsage => {
  const x = u as Partial<AiUsage> | null | undefined;
  return typeof x === "object" && x !== null && Number.isFinite(x.used) && Number.isFinite(x.limit) && (x.used as number) >= 0 && (x.limit as number) >= 0;
};
/** The usage the server holds now; throws when the server cannot say (the page then shows no usage rather than a guess). */
export async function getAiUsage(): Promise<AiUsage> {
  const res = await apiFetch<{ usage?: unknown }>("/ai/usage");
  if (!isAiUsage(res?.usage)) throw new Error("The AI usage could not be read.");
  return res.usage;
}

export interface GenerateDesignResponse {
  instanceId: string;
  postId: string;
  instanceVersion: number;
  format: "single" | "carousel";
  copyMode: CopyMode;
  copywritingVersion: string;
  copywriting: PostCopywriting;
  /** A fingerprint of the photos the AI could choose from (absent from an older server). */
  supportingAssetsVersion?: string;
  variants: DesignVariant[];
  /** This month's usage after the request (the server's own count). */
  usage?: AiUsage;
}
export interface GenerateDesignRequest {
  instanceId: string;
  postId: string;
  instanceVersion: number;
  copyMode: CopyMode;
  direction?: string;
  /** Regenerate's one-time instruction: sent only when the person typed one; it never replaces the direction, mode or variant count. */
  regenerateInstruction?: string;
  variants: number;
  basicInfo?: Record<string, unknown>;
}
export const REGENERATE_INSTRUCTION_MAX = 500;
/** One photo the kept candidate puts on a slide's bound photo layer (the server checks `fromAssetId` against what the layer shows now). */
export interface PhotoApply {
  slide: number;
  nodeId: string;
  fromAssetId: string;
  toAssetId: string;
  focalPoint: FocalPoint | null;
  fit: "cover" | "contain";
}
export interface CopyApply {
  postId: string;
  copywritingVersion: string;
  targets: Array<{ slide: number; nodeId: string; fromText: string; toText: string }>;
  /** The photos of the same candidate, applied together with the text (all or nothing). Absent when the design has no photo layer. */
  photos?: PhotoApply[];
  /** The fingerprint of the photos the candidates were made from; required with `photos`. */
  supportingAssetsVersion?: string;
}

/** Cover needs a focal point to crop around; without one the whole photo is shown (never an invented focal point). */
export const photoFit = (p: Pick<PhotoResult, "focalPoint" | "fit">): "cover" | "contain" => (p.fit === "cover" && p.focalPoint ? "cover" : "contain");

/** `signal` lets the page cancel the wait (Cancel); the server then stops what it can and does not count the request. */
export const requestGenerateDesign = (body: GenerateDesignRequest, signal?: AbortSignal) =>
  apiFetch<GenerateDesignResponse>("/ai/generate-design", { method: "POST", body: JSON.stringify(body), ...(signal ? { signal } : {}) });

export { isAbortError } from "@/lib/aiGenerate";

const unit = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
const text = (s: unknown) => typeof s === "string" && s.length > 0;
/** A slide's photo as the server answers it: null or absent (no bound photo layer), or a complete, well-formed choice for THAT slide. */
function photoOk(p: unknown, slide: number): boolean {
  if (p === null || p === undefined) return true;
  const x = p as Partial<PhotoResult>;
  const f = x.focalPoint;
  return (
    typeof p === "object" &&
    x.slide === slide &&
    text(x.nodeId) &&
    text(x.supportingUrl) &&
    text(x.assetId) &&
    text(x.name) &&
    (x.fit === "cover" || x.fit === "contain") &&
    (f === null || (typeof f === "object" && f !== undefined && unit(f.x) && unit(f.y)))
  );
}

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
    (res.supportingAssetsVersion === undefined || typeof res.supportingAssetsVersion === "string") &&
    res.variants.every(
      (v, i) =>
        v?.index === i + 1 &&
        Array.isArray(v.slides) &&
        // one entry per ACTIVE Copywriting slide, in order (a single image uses the first slide only)
        v.slides.length === activeCopySlides(res.format, res.copywriting).length &&
        v.slides.every((s, at) => s?.slide === at + 1 && COPY_FIELDS.every((f) => typeof s.fields?.[f]?.value === "string" && typeof s.fields[f].original === "string" && Array.isArray(s.fields[f].layers)) && photoOk(s.photo, s.slide)),
    );
  return ok ? null : "The answer from the server was not what the page expected. Try again.";
}

/**
 * One target per bound layer of the chosen candidate, with the text the layer shows right now. An empty field has an empty `toText`
 * (applied as it is: the layer is cleared). Null when a layer cannot be found on the slide (the design changed).
 */
export function buildCopyApply(
  res: GenerateDesignResponse,
  variantIndex: number,
  textOf: (slide: number, nodeId: string) => string | undefined,
  /** The asset a photo layer shows now (a candidate with a photo needs it as `fromAssetId`). */
  imageOf?: (slide: number, nodeId: string) => string | undefined,
): CopyApply | null {
  const variant = res.variants[variantIndex];
  if (!variant) return null;
  const targets: CopyApply["targets"] = [];
  const photos: PhotoApply[] = [];
  for (const s of variant.slides) {
    if (s.photo) {
      const fromAssetId = imageOf?.(s.slide, s.photo.nodeId);
      if (fromAssetId === undefined) return null;
      const fit = photoFit(s.photo);
      // The server's rule: cover has a focal point, contain has none.
      photos.push({ slide: s.slide, nodeId: s.photo.nodeId, fromAssetId, toAssetId: s.photo.assetId, focalPoint: fit === "cover" ? s.photo.focalPoint : null, fit });
    }
    for (const name of COPY_FIELDS) {
      const f = s.fields[name];
      for (const layer of f.layers) {
        const fromText = textOf(s.slide, layer.nodeId);
        if (fromText === undefined) return null;
        targets.push({ slide: s.slide, nodeId: layer.nodeId, fromText, toText: f.value });
      }
    }
  }
  if (targets.length === 0 && photos.length === 0) return null; // targets may be empty only for a photo-only design
  if (photos.length > 0 && !res.supportingAssetsVersion) return null; // a photo cannot be applied without the version it was chosen from
  return { postId: res.postId, copywritingVersion: res.copywritingVersion, targets, ...(photos.length > 0 ? { photos, supportingAssetsVersion: res.supportingAssetsVersion } : {}) };
}

/** The most a text layer can hold (the Canvas engine's own limit); a field's own limit is never above it for the check. */
export const TEXT_LAYER_MAX = 5000;
/** Every text field of the candidate that has a layer is within its limit (and the layer maximum). Judged from the numbers the server gave. */
export const textFits = (v: DesignVariant): boolean =>
  v.slides.every((s) => COPY_FIELDS.every((name) => s.fields[name].layers.length === 0 || s.fields[name].length <= Math.min(s.fields[name].limit ?? TEXT_LAYER_MAX, TEXT_LAYER_MAX)));

/**
 * What the AI did in one candidate, as sentences for the person to check: only what the response says (the counts, the action, the photo
 * and its crop), never a reason the server did not give. `human`: the sentence asks the person to check the meaning.
 */
export function variantNotes(v: DesignVariant): Array<{ text: string; human: boolean }> {
  const many = v.slides.length > 1;
  const notes: Array<{ text: string; human: boolean }> = [];
  for (const s of v.slides) {
    const at = many ? `Slide ${s.slide} · ` : "";
    for (const name of COPY_FIELDS) {
      const f = s.fields[name];
      if (f.layers.length === 0) continue;
      const label = FIELD_LABELS[name];
      if (f.action === "shortened") notes.push({ text: `${at}${label} shortened to fit: ${f.originalLength} → ${f.length} characters. Check the meaning`, human: true });
      else if (f.action === "rewritten") notes.push({ text: `${at}${label} rewritten by the AI: ${f.originalLength} → ${f.length} characters. Check the meaning`, human: true });
      else if (f.action === "kept") notes.push({ text: `${at}${label} placed as written`, human: false });
    }
    const p = s.photo;
    if (p) {
      const crop = !p.focalPoint ? "shown whole, no reliable focal point was found" : photoFit(p) === "contain" ? "shown whole, not cropped" : "cropped around the main subject";
      notes.push({ text: `${at}Photo: ${p.name} (${crop})`, human: false });
    }
  }
  return notes;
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
  TARGET_STALE: "The design changed since these candidates were made. Generate again.",
  SUPPORTING_ASSETS_CHANGED: "The post's photos changed since these candidates were made. Generate again.",
  AI_VISION_UNSUPPORTED: "The configured AI model cannot read images. Configure a vision-capable model to select photos.",
  NO_ELIGIBLE_PHOTOS: "This post has no usable photo. Upload a PNG or JPG in Supporting assets to fill the design's Photo layer.",
  CANVAS_STORAGE_UNSUPPORTED: "Photos can't be used with this server's file storage yet. Fill the photo manually.",
  REQUEST_CANCELLED: "The request was cancelled.",
  FORBIDDEN: "You can't change this design.",
  AI_QUOTA_EXCEEDED: "This workspace has used all its AI requests for this month. The limit resets at the start of next month. You can still fill the fields manually.",
};
/** The API's own sentence for these is already the instruction (it names the two formats), so it is shown as it is. */
const SERVER_SENTENCE = new Set(["FORMAT_MISMATCH", "POST_FORMAT_INVALID"]);
/** A refusal that means the candidates (or what they were made from) are out of date: they are thrown away, never retried. */
const STALE_CODES = new Set(["COPYWRITING_CHANGED", "COPYWRITING_INVALID", "FORMAT_MISMATCH", "POST_FORMAT_INVALID", "COPY_MAPPING_INVALID", "VERSION_CONFLICT", "COPY_APPLY_INVALID", "TARGET_STALE", "SUPPORTING_ASSETS_CHANGED"]);

/** The API's error code carried by a failed request (apiFetch puts the JSON body on `data`), or "". */
export function errorCode(err: unknown): string {
  const code = typeof err === "object" && err !== null ? (err as { data?: { code?: unknown } }).data?.code : undefined;
  return typeof code === "string" ? code : "";
}
/** The usage a quota refusal carries (429 AI_QUOTA_EXCEEDED), or null. */
export function quotaUsage(err: unknown): AiUsage | null {
  const usage = typeof err === "object" && err !== null ? (err as { data?: { usage?: unknown } }).data?.usage : undefined;
  return errorCode(err) === "AI_QUOTA_EXCEEDED" && isAiUsage(usage) ? usage : null;
}
/** The codes of the problems a 422 lists (a copyApply refusal may carry its code there instead of on the body). */
function problemCodes(err: unknown): string[] {
  const problems = typeof err === "object" && err !== null ? (err as { data?: { problems?: unknown } }).data?.problems : undefined;
  return Array.isArray(problems) ? problems.flatMap((p: { code?: unknown }) => (typeof p?.code === "string" ? [p.code] : [])) : [];
}
export const isStaleError = (err: unknown): boolean => STALE_CODES.has(errorCode(err)) || problemCodes(err).some((c) => STALE_CODES.has(c));

/** What a refused or failed request says: the API's own sentence, its list of problems when it has one, else words for the code. */
export function generateProblem(err: unknown, fallback: string): string {
  const status = typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
  const data = typeof err === "object" && err !== null ? (err as { data?: { code?: unknown; error?: unknown; problems?: unknown } }).data : undefined;
  const code = typeof data?.code === "string" ? data.code : "";
  if (code === "AI_QUOTA_EXCEEDED") return CODE_WORDS.AI_QUOTA_EXCEEDED; // before the plain 429 (too fast): the wait is a month, not a moment
  if (status === 429) return "You are doing that too fast. Wait a moment and try again.";
  // The photos of the post changed: the same clear sentence wherever the server put the code (the body, or one of its listed problems).
  if (code === "SUPPORTING_ASSETS_CHANGED" || problemCodes(err).includes("SUPPORTING_ASSETS_CHANGED")) return CODE_WORDS.SUPPORTING_ASSETS_CHANGED;
  const problems = Array.isArray(data?.problems) ? data.problems.flatMap((p: { message?: unknown }) => (typeof p?.message === "string" ? [p.message] : [])) : [];
  if (problems.length > 0) return problems.slice(0, 3).join(" ");
  const sentence = err instanceof Error && err.message && !/^\d{3} error$/.test(err.message) ? err.message : "";
  if (SERVER_SENTENCE.has(code) && sentence) return sentence;
  if (CODE_WORDS[code]) return CODE_WORDS[code];
  if (typeof status === "number" && status >= 500) return code === "AI_INVALID_RESPONSE" && err instanceof Error ? err.message : "The server had a problem. Try again in a moment.";
  return err instanceof Error && err.message && !/^\d{3} error$/.test(err.message) ? err.message : fallback;
}
