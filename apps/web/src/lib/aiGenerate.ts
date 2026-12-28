import { apiFetch } from "@/lib/api";

// AI Generate Text (Canvas Studio): the browser only talks to the Posthive API. The server adds the workspace's brand context
// itself, so nothing about the brand, the role or the plan is sent from here.

export const PROMPT_MAX = 300;
/** At most this many other text layers of the slide, each cut to CONTEXT_TEXT_MAX characters. */
export const OTHER_TEXTS_MAX = 20;
export const CONTEXT_TEXT_MAX = 2000;

export const AI_TYPES = [
  { value: "headline", label: "Headline" },
  { value: "caption", label: "Caption" },
  { value: "cta", label: "CTA" },
  { value: "hashtags", label: "Hashtags" },
] as const;
export const AI_TONES = [
  { value: "professional", label: "Professional" },
  { value: "friendly", label: "Friendly" },
  { value: "casual", label: "Casual" },
  { value: "persuasive", label: "Persuasive" },
] as const;
export const AI_LENGTHS = [
  { value: "short", label: "Short" },
  { value: "medium", label: "Medium" },
  { value: "long", label: "Long" },
] as const;

export type AiType = (typeof AI_TYPES)[number]["value"];
export type AiTone = (typeof AI_TONES)[number]["value"];
export type AiLength = (typeof AI_LENGTHS)[number]["value"];

/** The words of the post's "A. Basic Content Information" (Marketing's editor only). The server checks the instance and the post. */
export interface MarketingAiContext {
  instanceId: string;
  postId?: string;
  title?: string;
  caption?: string;
  cta?: string;
  pillar?: string;
  category?: string;
  format?: "single" | "carousel";
  platforms?: string[];
  designCopy?: string;
  assetNotes?: string;
}

/** The selected part of a text layer: UTF-16 offsets into its full text, and the exact pieces (nothing trimmed). */
export interface AiSelection {
  layerId: string;
  start: number;
  end: number;
  originalText: string;
  selectedText: string;
  beforeText: string;
  afterText: string;
}

export interface AiContext {
  selectedLayer?: { id: string; type: string; text?: string };
  slide?: { id: string; texts: string[] };
  designTitle?: string;
  post?: { platform?: string; caption?: string; campaign?: string };
  marketing?: MarketingAiContext;
  selection?: AiSelection;
}

export interface AiGenerateRequest {
  prompt: string;
  type: AiType;
  tone: AiTone;
  length: AiLength;
  context?: AiContext;
}

export interface AiSuggestion {
  id: string;
  text: string;
}

/**
 * Where the suggestions were meant to go, fixed the moment Generate was clicked. Later selection or slide changes never edit it:
 * a "layer" suggestion belongs to that layer on that slide for good, and is only valid while it is still there.
 */
export interface AiTarget {
  mode: "layer" | "new";
  slideId: string;
  layerId?: string;
  layerType?: string;
  layerName?: string;
  layerText?: string;
  /** Only when part of the layer's text was selected at Generate: Apply replaces just that range of `layerText`. */
  selection?: { start: number; end: number };
}

export interface AiCapture {
  target: AiTarget;
  context: AiContext;
}

/** What an editor tells the panel after Apply / Add as text layer. */
export type AiApplyResult = { ok: true; message?: string } | { ok: false; message: string };
export interface AiTargetCheck {
  valid: boolean;
  reason?: string;
}

// ── Context ─────────────────────────────────────────────────────────────────

/** The few fields of a layer the AI context needs (a Canvas node satisfies it). */
export interface AiNodeLike {
  id: string;
  type: string;
  name: string;
  text?: string;
  visible?: boolean;
}

/** Cuts to `max` UTF-16 units without leaving half an emoji at the end. */
export function clip(raw: string, max: number): string {
  const s = raw.trim();
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max).trim();
}

export interface AiCaptureInput {
  slideId: string;
  /** The layers of the active slide as the person sees them. */
  nodes: readonly AiNodeLike[];
  selectedId: string | null;
  designTitle?: string;
  post?: { platform?: string; caption?: string; campaign?: string };
  /** Marketing's editor only (never the designer's). Used instead of `post`. */
  marketing?: MarketingAiContext;
  /** Offsets of the highlighted text inside the selected text layer, when there is one. */
  selection?: { start: number; end: number } | null;
}

const MARKETING_LIMITS = { title: 200, caption: 5000, cta: 500, pillar: 120, category: 120, designCopy: 500, assetNotes: 500 } as const;
const SELECTION_MAX = 5000;

/** Cuts to `max` UTF-16 units without leaving half an emoji at the end, and keeps the text as it is (no trim). */
function cut(raw: string, max: number): string {
  if (raw.length <= max) return raw;
  const last = raw.charCodeAt(max - 1);
  return raw.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/** The server's shape for Marketing context: empty values are left out and every one is bounded. `null` when there is no instance. */
export function cleanMarketing(m: MarketingAiContext | null | undefined): MarketingAiContext | undefined {
  if (!m?.instanceId) return undefined;
  const out: MarketingAiContext = { instanceId: cut(m.instanceId, 64) };
  if (m.postId) out.postId = cut(m.postId, 64);
  for (const k of Object.keys(MARKETING_LIMITS) as Array<keyof typeof MARKETING_LIMITS>) {
    const v = m[k];
    if (typeof v === "string" && v.trim()) out[k] = cut(v, MARKETING_LIMITS[k]);
  }
  if (m.format === "single" || m.format === "carousel") out.format = m.format;
  const platforms = [...new Set((m.platforms ?? []).map((p) => cut(p.trim(), 64)).filter(Boolean))].slice(0, 20);
  if (platforms.length) out.platforms = platforms;
  return out;
}

/** A selection is usable when it covers at least one character inside the text and the text fits what the server takes. */
export const validSelection = (text: string, s: { start: number; end: number } | null | undefined): s is { start: number; end: number } =>
  !!s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.start >= 0 && s.end > s.start && s.end <= text.length && text.length <= SELECTION_MAX;

/**
 * The range the AI is asked about. A PARTIAL highlight loses its leading/trailing whitespace (a double-click often takes the space after
 * the word): the spaces stay in before/after, so a replacement never glues two words. The whole text keeps every character (a full
 * selection replaces everything exactly), and a highlight of only whitespace stays as it is (a real selection: only those spaces change).
 */
export function trimmedRange(text: string, s: { start: number; end: number } | null | undefined): { start: number; end: number } | null {
  if (!validSelection(text, s)) return null;
  if (s.start === 0 && s.end === text.length) return { start: 0, end: text.length };
  let { start, end } = s;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  return end > start ? { start, end } : { start: s.start, end: s.end };
}

/** The text with only the selected range replaced; everything before and after stays exactly as it was. */
export const replaceRange = (text: string, s: { start: number; end: number }, replacement: string): string => text.slice(0, s.start) + replacement + text.slice(s.end);

/**
 * The focused context of one Generate click: the selected layer (its text only when it is a text layer), the OTHER visible text of
 * the same slide (bounded), the design title and the post's own words. A missing piece is left out; no document, image, fill, role
 * or brand data is ever included.
 */
export function buildAiCapture({ slideId, nodes, selectedId, designTitle, post, marketing, selection }: AiCaptureInput): AiCapture {
  const selected = selectedId ? nodes.find((n) => n.id === selectedId) : undefined;
  const isText = selected?.type === "text";
  const context: AiContext = {};
  if (selected) {
    const text = isText && typeof selected.text === "string" ? clip(selected.text, CONTEXT_TEXT_MAX) : "";
    context.selectedLayer = { id: clip(selected.id, 64), type: selected.type, ...(text ? { text } : {}) };
  }
  const texts: string[] = [];
  for (const n of nodes) {
    if (texts.length >= OTHER_TEXTS_MAX) break;
    if (n.id === selected?.id || n.type !== "text" || n.visible === false || typeof n.text !== "string") continue;
    const t = clip(n.text, CONTEXT_TEXT_MAX);
    if (t) texts.push(t);
  }
  context.slide = { id: clip(slideId, 64), texts };
  const title = designTitle ? clip(designTitle, 200) : "";
  if (title) context.designTitle = title;
  const p = {
    platform: post?.platform ? clip(post.platform, 120) : "",
    caption: post?.caption ? clip(post.caption, CONTEXT_TEXT_MAX) : "",
    campaign: post?.campaign ? clip(post.campaign, 200) : "",
  };
  const kept = Object.entries(p).filter(([, v]) => v);
  if (kept.length) context.post = Object.fromEntries(kept);
  const mk = cleanMarketing(marketing);
  if (mk) context.marketing = mk;

  const layerText = selected && isText && typeof selected.text === "string" ? selected.text : "";
  const range = selected && isText ? trimmedRange(layerText, selection) : null;
  if (selected && range) {
    context.selection = {
      layerId: selected.id, ...range, originalText: layerText,
      selectedText: layerText.slice(range.start, range.end), beforeText: layerText.slice(0, range.start), afterText: layerText.slice(range.end),
    };
  }

  const target: AiTarget =
    selected && isText
      ? { mode: "layer", slideId, layerId: selected.id, layerType: "text", layerName: selected.name, layerText, ...(range ? { selection: range } : {}) }
      : { mode: "new", slideId, ...(selected ? { layerId: selected.id, layerType: selected.type, layerName: selected.name } : {}) };
  return { target, context };
}

/**
 * Whether a "layer" target can still be applied to (a "new" target always can), with the reason when not. `node` is the layer with
 * the target's id on the slide that is on screen now, `editable` whether this person may change it.
 */
export function aiTargetCheck(target: AiTarget, current: { slideId: string; node: AiNodeLike | undefined; editable: boolean }): AiTargetCheck {
  if (target.mode !== "layer") return { valid: true };
  const name = target.layerName ? `"${target.layerName}"` : "The layer";
  const reason =
    current.slideId !== target.slideId ? `${name} is on another slide. Go back to that slide to apply this suggestion to it.`
    : !current.node ? `${name} was deleted, so there is nothing to replace.`
    : current.node.type !== "text" ? `${name} is no longer a text layer.`
    : !current.editable ? `You can't change ${name} any more.`
    // A partial replace only makes sense for the exact text it was generated from.
    : target.selection && (current.node.text !== target.layerText || !validSelection(current.node.text ?? "", target.selection)) ? `${name} changed since this was generated. Select the text and generate again.`
    : null;
  return reason ? { valid: false, reason } : { valid: true };
}

// ── API ─────────────────────────────────────────────────────────────────────

const MESSAGES: Record<string, string> = {
  AI_DISABLED: "AI text generation is switched off for now.",
  AI_NOT_CONFIGURED: "AI text generation isn't set up yet. Ask an admin to finish the setup.",
  AI_TIMEOUT: "The AI service didn't respond in time. Try again in a moment.",
  AI_RATE_LIMITED: "You've sent a lot of requests. Wait a moment, then try again.",
  AI_PROVIDER_UNAVAILABLE: "The AI service isn't available right now. Try again in a few minutes.",
  AI_INVALID_RESPONSE: "The AI service sent back something we couldn't use. Try again.",
  AI_EMPTY_RESULT: "The AI service didn't return any text. Try rewording your prompt.",
  INVALID_REQUEST: "The request wasn't valid. Check your prompt and try again.",
  WORKSPACE_FORBIDDEN: "You don't have access to AI generation in this workspace.",
  MARKETING_CONTEXT_FORBIDDEN: "AI can't use this post's details for this design. Reopen the design from the post and try again.",
  AI_GENERATION_FAILED: "Something went wrong while generating text. Try again.",
};
const GENERIC = "Something went wrong while generating text. Try again.";

/** A short sentence safe to show for any failure of the request: never a stack, a status line or a provider's words. */
export function aiErrorMessage(err: unknown): string {
  const e = err as { status?: unknown; data?: { code?: unknown; error?: unknown }; code?: unknown } | null;
  const code = typeof e?.data?.code === "string" ? e.data.code : typeof e?.code === "string" ? e.code : null;
  if (code && MESSAGES[code]) return MESSAGES[code];
  const status = typeof e?.status === "number" ? e.status : null;
  if (status === null) return "Couldn't reach the server. Check your connection and try again.";
  if (status === 401) return "Your session has ended. Sign in again to use AI Generate.";
  if (status === 403) return MESSAGES.WORKSPACE_FORBIDDEN;
  if (status === 429) return MESSAGES.AI_RATE_LIMITED;
  // An unknown code: the server's own sentence when it is a short one, else the generic line.
  const safe = e?.data?.error;
  return typeof safe === "string" && safe.trim() && safe.length <= 200 ? safe.trim() : GENERIC;
}

// ── Image (POST /ai/generate-image) ─────────────────────────────────────────
// Four normalized PNG previews come back as data URLs. They are held in browser memory only; nothing is stored until a
// variation is applied to the design.

export const IMAGE_STYLES = ["Photo", "Illustration", "3D", "Minimal"] as const;
export const IMAGE_ASPECTS = ["1:1", "4:5", "9:16", "16:9"] as const;
export type ImageStyle = (typeof IMAGE_STYLES)[number];
export type ImageAspectRatio = (typeof IMAGE_ASPECTS)[number];
export const IMAGE_COUNT = 4;

export interface ImageGenerateRequest {
  prompt: string;
  style: ImageStyle;
  aspectRatio: ImageAspectRatio;
  /** Marketing's post words, only from Marketing's editor; absent otherwise. */
  context?: { marketing: MarketingAiContext };
}

export interface ImagePreview {
  dataUrl: string;
  width: number;
  height: number;
  mimeType: "image/png";
  bytes: number;
}

const PNG_PREFIX = "data:image/png;base64,";
const invalidImageResponse = () => Object.assign(new Error("Invalid AI image response"), { code: "AI_INVALID_RESPONSE" });

/** True for a fetch aborted by an AbortController (a cancellation, never an error to show). */
export function isAbortError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "AbortError";
}

function validPreview(x: unknown): x is ImagePreview {
  const p = x as Partial<ImagePreview> | null;
  return (
    typeof p === "object" && p !== null &&
    p.mimeType === "image/png" &&
    Number.isInteger(p.width) && (p.width as number) > 0 &&
    Number.isInteger(p.height) && (p.height as number) > 0 &&
    Number.isInteger(p.bytes) && (p.bytes as number) >= 0 &&
    typeof p.dataUrl === "string" && p.dataUrl.startsWith(PNG_PREFIX) && p.dataUrl.length > PNG_PREFIX.length
  );
}

/** Calls the Posthive API; always resolves to exactly four valid PNG previews or throws (never with the raw data in the error). */
export async function generateImage(request: ImageGenerateRequest, signal?: AbortSignal): Promise<ImagePreview[]> {
  const res = await apiFetch<{ images?: unknown }>("/ai/generate-image", { method: "POST", body: JSON.stringify(request), signal });
  const list = Array.isArray(res?.images) ? res.images : null;
  if (!list || list.length !== IMAGE_COUNT || !list.every(validPreview)) throw invalidImageResponse();
  return list.map((p) => ({ dataUrl: p.dataUrl, width: p.width, height: p.height, mimeType: p.mimeType, bytes: p.bytes }));
}

/** Decodes a validated preview's data URL to a PNG Blob. A bad one throws the same safe AI_INVALID_RESPONSE error. */
export function dataUrlToPngBlob(dataUrl: string): Blob {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(PNG_PREFIX)) throw invalidImageResponse();
  let binary: string;
  try {
    binary = atob(dataUrl.slice(PNG_PREFIX.length));
  } catch {
    throw invalidImageResponse();
  }
  if (!binary.length) throw invalidImageResponse();
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "image/png" });
}

const IMAGE_MESSAGES: Record<string, string> = {
  AI_DISABLED: "AI image generation is switched off for now.",
  AI_NOT_CONFIGURED: "AI image generation isn't set up yet. Ask an admin to finish the setup.",
  CANVAS_STORAGE_UNSUPPORTED: "Image generation isn't available with this workspace's storage yet.",
  AI_TIMEOUT: "The AI service didn't respond in time. Try again in a moment.",
  AI_RATE_LIMITED: "You've sent a lot of requests. Wait a moment, then try again.",
  AI_PROVIDER_UNAVAILABLE: "The AI service isn't available right now. Try again in a few minutes.",
  AI_INVALID_RESPONSE: "The AI service sent back something we couldn't use. Try again.",
  AI_EMPTY_RESULT: "The AI service didn't return any images. Try again or reword your description.",
  INVALID_REQUEST: "The request wasn't valid. Check your description and try again.",
  WORKSPACE_FORBIDDEN: "You don't have access to AI generation in this workspace.",
  MARKETING_CONTEXT_FORBIDDEN: "AI can't use this post's details for this design. Reopen the design from the post and try again.",
  AI_CANCELLED: "Image generation was cancelled. Try again.",
  AI_GENERATION_FAILED: "Something went wrong while creating images. Try again.",
};
const IMAGE_GENERIC = "Couldn't generate images. Please try again.";

/** What to show for a failed image request: a rejected prompt gets its own card; every other message is fixed, safe text. */
export function aiImageError(err: unknown): { promptRejected: boolean; message: string } {
  const e = err as { status?: unknown; data?: { code?: unknown }; code?: unknown } | null;
  const code = typeof e?.data?.code === "string" ? e.data.code : typeof e?.code === "string" ? e.code : null;
  const status = typeof e?.status === "number" ? e.status : null;
  if (code === "AI_PROMPT_REJECTED" || (code === null && status === 422)) return { promptRejected: true, message: "This prompt can't be used" };
  if (code && IMAGE_MESSAGES[code]) return { promptRejected: false, message: IMAGE_MESSAGES[code] };
  if (status === null) return { promptRejected: false, message: "Couldn't reach the server. Check your connection and try again." };
  if (status === 401) return { promptRejected: false, message: "Your session has ended. Sign in again to use AI Generate." };
  if (status === 403) return { promptRejected: false, message: IMAGE_MESSAGES.WORKSPACE_FORBIDDEN };
  if (status === 429) return { promptRejected: false, message: IMAGE_MESSAGES.AI_RATE_LIMITED };
  return { promptRejected: false, message: IMAGE_GENERIC };
}

/** Calls the Posthive API; always resolves to exactly three non-empty suggestions or throws. */
export async function generateText(request: AiGenerateRequest): Promise<AiSuggestion[]> {
  const res = await apiFetch<{ suggestions?: unknown }>("/ai/generate-text", { method: "POST", body: JSON.stringify(request) });
  const list = Array.isArray(res?.suggestions) ? res.suggestions : [];
  const out = list
    .map((s, i) => {
      const x = s as { id?: unknown; text?: unknown } | null;
      return typeof x?.text === "string" && x.text.trim() ? { id: typeof x.id === "string" && x.id ? x.id : `suggestion-${i + 1}`, text: x.text } : null;
    })
    .filter((s): s is AiSuggestion => s !== null);
  if (out.length !== 3) throw Object.assign(new Error("Invalid AI response"), { code: "AI_INVALID_RESPONSE" });
  return out;
}
