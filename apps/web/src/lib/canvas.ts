// Canvas client helpers: editor fonts, image assets (upload and private download), and saved designs.

import type { CanvasDocument, CanvasNode, OverrideEntry as EngineOverrideEntry } from "posthive-canvas"; // types only: Konva must stay out of server rendering
import type { CopyApply } from "./generateDesign";
import { CANVAS_FONTS, googleFontQuery, type CanvasFont } from "posthive-canvas/fonts"; // the data-only entry point: no Konva on the server

// Paints and blend modes are the engine's own types (apps/canvas/src/document.ts), so the two can never drift. A node's `fills`,
// `strokes` and `blendMode` are optional there: a document saved before gradients (only `fill` / `stroke` / `strokeWidth`) is still valid.
export type { BlendMode, GradientStop, Paint, StrokePaint } from "posthive-canvas";
import { API_BASE, apiFetch, errorText } from "./api";

const FONT_TIMEOUT_MS = 10_000;
// Built-ins are served by next/font; every face they ship is loaded before the editor opens because
// Konva does not redraw when a font arrives late. Google faces are loaded on demand (ensureFonts).
const BUILTIN_FONT_VARS: Readonly<Record<string, string>> = { Inter: "--font-inter", Barlow: "--font-barlow" };
const FONT_FACES: Array<[weight: number, variable: string]> = [
  [400, "--font-inter"],
  [500, "--font-inter"],
  [600, "--font-inter"],
  [700, "--font-inter"],
  [400, "--font-barlow"],
  [500, "--font-barlow"],
  [600, "--font-barlow"],
];

/** How long a person waits for faces before the editor offers a retry. */
async function withFontTimeout<T>(loading: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Fonts took too long to load")), FONT_TIMEOUT_MS);
  });
  try {
    return await Promise.race([loading, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Loads the built-in faces the editor draws text with. Next's font loader gives each family a generated
 * name, exposed on <html> as --font-inter / --font-barlow, so the real name is read from there.
 * Rejects if a face fails to load or takes longer than 10s, so the loader can offer a retry.
 */
export async function loadEditorFonts(): Promise<void> {
  const root = getComputedStyle(document.documentElement);
  await withFontTimeout(
    Promise.all(
      FONT_FACES.map(([weight, variable]) => {
        const family = root.getPropertyValue(variable).trim() || "sans-serif";
        return document.fonts.load(`${weight} 16px ${family}`);
      }),
    ),
  );
}

/**
 * The host of a thumbnail stage in px: exactly the artboard at the stage's minimum zoom. The stage fits the artboard inside its host
 * minus a 48px margin, which in a host this small always clamps to minZoom, so the whole slide shows centred, uncropped, in its own ratio.
 */
export function thumbBox(doc: { width: number; height: number }, minZoom: number): { width: number; height: number } {
  return { width: doc.width * minZoom, height: doc.height * minZoom };
}

/** The real font-family behind each name the editor offers, for the Konva stage. */
export function editorFonts(): Record<string, string> {
  const root = getComputedStyle(document.documentElement);
  const family = (variable: string) => root.getPropertyValue(variable).trim() || "sans-serif";
  const out: Record<string, string> = {};
  for (const font of CANVAS_FONTS) out[font.name] = font.google ? font.name : family(BUILTIN_FONT_VARS[font.name] ?? "--font-inter");
  return out;
}

// One stylesheet per Google family per session. A failed request is forgotten so a later export can retry.
const fontRequests = new Map<string, Promise<void>>();

function loadGoogleFont(font: CanvasFont): Promise<void> {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = `https://fonts.googleapis.com/css2?family=${googleFontQuery(font)}&display=swap`;
  const sheet = new Promise<void>((resolve, reject) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener("error", () => reject(new Error(`The font ${font.name} could not be loaded.`)), { once: true });
  });
  document.head.appendChild(link);
  return sheet
    .then(() => Promise.all(font.weights.map((weight) => document.fonts.load(`${weight} 16px "${font.name}"`))))
    .then(() => undefined);
}

/**
 * Loads the Google families a document actually uses, once each. Built-ins (already loaded by
 * loadEditorFonts) and names outside the catalogue are ignored. Never injects the whole collection.
 */
export function ensureFonts(names: readonly string[]): Promise<void> {
  if (typeof document === "undefined" || typeof document.fonts === "undefined") return Promise.resolve();
  const wanted = names.flatMap((name) => {
    const font = CANVAS_FONTS.find((candidate) => candidate.name === name && candidate.google);
    return font ? [font] : [];
  });
  return withFontTimeout(
    Promise.all(
      wanted.map((font) => {
        let request = fontRequests.get(font.name);
        if (!request) {
          request = loadGoogleFont(font).catch((err: unknown) => {
            fontRequests.delete(font.name);
            throw err;
          });
          fontRequests.set(font.name, request);
        }
        return request;
      }),
    ),
  ).then(() => undefined);
}

/** Distinct font families a document draws, for loading them before a client-side export. */
export function documentFonts(doc: CanvasDocument): readonly string[] {
  return [...new Set(doc.nodes.flatMap((n) => (n.type === "text" ? [n.fontFamily] : [])))];
}

// ── Image assets ────────────────────────────────────────────────────────────

/**
 * What the API returns for an asset. The storage path is never sent. `url` is kept for other API clients, but the
 * editor does not read it: it loads an image from its id alone (see assetContentUrl), because an id is the only
 * thing a saved design can name.
 */
export interface CanvasAsset {
  id: string;
  width: number;
  height: number;
  url: string;
}

/** Same pattern as LIMITS.id in apps/canvas/src/limits.ts (the web reads the engine only through a dynamic import). lib/canvas.test.ts checks they match. */
export const ASSET_ID = /^[A-Za-z0-9_-]{1,64}$/;

// UNSUPPORTED: the server's storage cannot serve private images (501 CANVAS_STORAGE_UNSUPPORTED). A retry cannot change that.
export type AssetErrorCode = "INVALID_ID" | "BAD_API_BASE" | "NOT_FOUND" | "UNSUPPORTED" | "FAILED";

/**
 * Said when the images of a design cannot be shown because of how the server stores files (not a connection problem). The one
 * sentence a person ever sees about this: the technical reason (the storage setting) stays in the server's log, never in the UI.
 */
export const STORAGE_UNSUPPORTED_MESSAGE = "Image previews are unavailable in this environment. You can continue editing, but image layers may appear as placeholders.";

// What fetch() rejects with when nothing answered: Chrome "Failed to fetch", Safari "Load failed" (or "The network connection was lost."),
// Firefox "NetworkError when attempting to fetch resource.", Node "fetch failed". Matched at the START, so a bug that merely mentions
// "fetch" ("... reading 'fetch'") is not "offline".
const OFFLINE_TYPE_ERROR = /^(failed to fetch|load failed|networkerror|fetch failed|the network connection)/i;

/**
 * A short, plain sentence for a failed Canvas call. `apiFetch` rethrows what the server said (with a `status`), but a lost
 * connection arrives as the browser's own "Failed to fetch" TypeError with no status, and a 429 or 503 (from the limits
 * and the sign-in gate, with a Retry-After) was shown as the server's raw text or as "check your connection". The server's own
 * message is kept for anything it sent on purpose (a 400 or 409 says what to fix).
 */
export function canvasProblem(err: unknown, fallback = "Something went wrong. Try again."): string {
  const status = typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
  const message = err instanceof Error ? err.message : "";
  if (typeof status !== "number") {
    // fetch() rejects with a TypeError when there is no answer at all (OFFLINE_TYPE_ERROR lists the wordings). A TypeError that is not
    // one of those is a bug in the page, not the person's connection, so it gets the generic sentence rather than a false "offline". Any
    // other error without a status is ours (for example "The file is larger than 10 MB.") and says what it means.
    if (err instanceof TypeError) return OFFLINE_TYPE_ERROR.test(message) ? "You seem to be offline. Check your connection and try again." : fallback;
    return message || fallback;
  }
  if (status === 429) return "You are doing that too fast. Wait a moment and try again.";
  if (status === 503) return "Lilt is busy right now. Try again in a moment.";
  // 501 is not a fault: it is the server saying on purpose that it cannot do this (Canvas images need local storage), and a retry
  // cannot help. Its own text names the server setting, which is for the log, not for a person: they get the one plain sentence.
  if (status === 501) return STORAGE_UNSUPPORTED_MESSAGE;
  if (status >= 500) return "Lilt had a problem on its side. Try again in a moment.";
  return message && !/^\d{3} error$/.test(message) ? message : fallback; // apiFetch's own "400 error" says nothing
}

/** Why an image could not be loaded. `code` lets the editor tell a missing image from a broken setup or a bad connection. */
export class AssetLoadError extends Error {
  code: AssetErrorCode;
  constructor(code: AssetErrorCode, message: string) {
    super(message);
    this.name = "AssetLoadError";
    this.code = code;
  }
}

/**
 * The one address an asset's bytes can come from: `<API base>/canvas/assets/<id>/content`. Nothing stored in a
 * design can change where it points: the only stored value that reaches it is the id, which must match ASSET_ID
 * (no `/`, `.`, `?`, `#`, `%`, `\` or space, so it cannot alter the path, query or host), and the base is the
 * build-time API_BASE. The base must be an absolute http(s) URL: an empty or relative one would send the request
 * to the web origin (Next.js, not the API), so it is refused here instead of being sent anywhere. Trailing
 * slashes on the base are dropped, so `…/api/` cannot give `//canvas`. `base` is a parameter only so tests can vary it.
 */
export function assetContentUrl(assetId: string, base: string = API_BASE): string {
  if (typeof assetId !== "string" || !ASSET_ID.test(assetId)) throw new AssetLoadError("INVALID_ID", "This image reference is not valid.");
  const badBase = () => new AssetLoadError("BAD_API_BASE", "Images can't be loaded because the API address is not configured.");
  // The host must start right after "//": URL() would otherwise quietly repair "http:/x", "http:x" or "https:\\x" into a destination nobody wrote.
  if (typeof base !== "string" || !/^https?:\/\/[^\s/?#\\]/i.test(base) || /[\s?#\\]/.test(base)) throw badBase();
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw badBase();
  }
  if (url.username || url.password) throw badBase();
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}/canvas/assets/${assetId}/content`;
}

const MAX_ASSET_BYTES = 10_000_000;

/** Imports a PNG or SVG. The server checks the real content; this only spares an obviously too-large upload. */
export async function uploadCanvasAsset(file: File): Promise<CanvasAsset> {
  if (file.size > MAX_ASSET_BYTES) throw new Error("The file is larger than 10 MB.");
  const body = new FormData();
  body.append("file", file);
  return apiFetch<CanvasAsset>("/canvas/assets", { method: "POST", body });
}

/** Makes one of the post's PNG/JPG supporting assets a Canvas asset (private PNG copy; the original file is untouched). `url` is the stored address from the post. */
export const supportingAssetToCanvasAsset = (postId: string, url: string) =>
  apiFetch<CanvasAsset>(`/canvas/posts/${encodeURIComponent(postId)}/supporting-assets/canvas-asset`, { method: "POST", body: JSON.stringify({ url }) });

/**
 * The address of one prepared image of a Figma import session: `<API base>/canvas/imports/<id>/assets/<hash>`. Both parts
 * must match ASSET_ID (an import id is a UUID, a hash is hex; neither can alter the path, query or host), and the base goes
 * through the same check as assetContentUrl.
 */
export function importAssetUrl(importId: string, hash: string, base: string = API_BASE): string {
  if (typeof importId !== "string" || !ASSET_ID.test(importId) || typeof hash !== "string" || !ASSET_ID.test(hash)) {
    throw new AssetLoadError("INVALID_ID", "This image reference is not valid.");
  }
  // The base is validated and normalised by assetContentUrl; its fixed tail is replaced.
  return assetContentUrl("x", base).replace(/\/canvas\/assets\/x\/content$/, `/canvas/imports/${importId}/assets/${hash}`);
}

async function fetchAssetBlob(url: string): Promise<Blob> {
  // The caller built `url` with a validated builder, before anything is sent. The address is the API's (which in
  // production sits under /api): a bare relative fetch would reach Next.js and 404.
  const get = () => fetch(url, { credentials: "include", cache: "no-store" });
  let res: Response;
  try {
    res = await get();
    if (res.status === 401) {
      // The access token may just have expired: let the shared refresh run (through a JSON call), then retry once.
      await apiFetch("/auth/session").catch(() => {});
      res = await get();
    }
  } catch {
    throw new AssetLoadError("FAILED", "The image could not be loaded.");
  }
  if (res.status === 404) throw new AssetLoadError("NOT_FOUND", "This image no longer exists.");
  if (res.status === 501) throw new AssetLoadError("UNSUPPORTED", STORAGE_UNSUPPORTED_MESSAGE); // not worth a retry: nothing about it changes
  if (!res.ok) throw new AssetLoadError("FAILED", "The image could not be loaded.");
  try {
    return await res.blob();
  } catch {
    throw new AssetLoadError("FAILED", "The image could not be loaded.");
  }
}

/**
 * Downloads a private asset by its id, with the person's cookies, and decodes it into an image the stage can
 * draw. It takes an id and nothing else, and never a URL (see assetContentUrl). The bytes live in memory for
 * this editor session only: nothing is cached by the browser (the API answers no-store) or written to storage,
 * so every open of the editor is authorized again. A blob URL is same-origin to the page, so exporting a
 * design never taints the canvas.
 */
export async function loadAsset(assetId: string): Promise<HTMLImageElement> {
  return decodeBlob(await fetchAssetBlob(assetContentUrl(assetId)));
}

/** An image prepared for a Figma import preview (designer only, private, `no-store`): same fetch, 401 retry and decode as loadAsset. */
export async function loadImportAsset(importId: string, hash: string): Promise<HTMLImageElement> {
  return decodeBlob(await fetchAssetBlob(importAssetUrl(importId, hash)));
}

async function decodeBlob(blob: Blob): Promise<HTMLImageElement> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = objectUrl;
    await img.decode();
    return img;
  } catch {
    throw new AssetLoadError("FAILED", "The image could not be read.");
  } finally {
    // Once decoded the element keeps its own pixels, so the blob can be released at once instead of on unmount.
    URL.revokeObjectURL(objectUrl);
  }
}

// ── Saved designs ───────────────────────────────────────────────────────────
// Designer only (the API refuses anyone else). A failed call throws what apiFetch throws: an Error with `status` and `data`.

/** A published, immutable revision of a design. */
export interface RevisionInfo {
  number: number;
  designVersion: number;
  createdAt: string;
  /** The generated preview urls of this revision, one per slide (the template wizard's default cover). */
  previewUrls?: string[];
}

export interface DesignSummary {
  id: string;
  name: string;
  /** Figma imports only: single (one frame) or carousel (two or more); null for manual designs. */
  format?: string | null;
  version: number;
  updatedAt: string;
  /** The template this design is made for (null: not attached to one). */
  template: { id: string; category: string; published: boolean; format: string | null; slides: number | null } | null;
  /** Its latest published revision (null: none yet). */
  latestRevision: RevisionInfo | null;
}

export interface Design extends DesignSummary {
  /** A single image (v1) or a carousel deck (v2). */
  document: CanvasDocument | CanvasDeck;
}

/** A carousel design: independent documents plus stable slide ids (display numbers come from the order). */
export interface CanvasDeck {
  schemaVersion: 2;
  format: "carousel";
  slides: CanvasDocument[];
  slideIds: string[];
}

export const isCanvasDeck = (raw: unknown): raw is CanvasDeck => {
  const d = raw as Partial<CanvasDeck> | null;
  return typeof d === "object" && d !== null && d.schemaVersion === 2 && d.format === "carousel" && Array.isArray(d.slides) && Array.isArray(d.slideIds) && d.slides.length === d.slideIds.length;
};

/** Deterministic ids for a legacy carousel's repeated documents. */
export const legacySlideIds = (count: number): string[] => Array.from({ length: count }, (_, i) => `legacy-slide-${i + 1}`);

/**
 * A stored design as a deck. v2 is used as it is; a v1 document becomes the template's slide count (a legacy carousel) or
 * one slide. Nothing is written here: the editor only writes a deck for a carousel template.
 */
export function designDeck(raw: CanvasDocument | CanvasDeck, slides = 1): CanvasDeck {
  if (isCanvasDeck(raw)) return raw;
  const n = Math.min(MAX_SLIDES, Math.max(1, Math.trunc(slides) || 1));
  return { schemaVersion: 2, format: "carousel", slides: Array.from({ length: n }, () => raw), slideIds: n === 1 ? ["slide-1"] : legacySlideIds(n) };
}

/** What is stored: a carousel keeps the whole deck; a single image stays one v1 document. */
export const storedArt = (deck: CanvasDeck, carousel: boolean): CanvasDocument | CanvasDeck => (carousel ? deck : deck.slides[0]);

// ── Deck edits (pure, so the rules are testable apart from the editor) ──────
// A slide's id is fixed when it is made and travels with its document; the number is only its place in the array.

/** Appends a copy of the active slide's CURRENT state at the end, under a new id (no change at the maximum). */
export function addSlideCopy(deck: CanvasDeck, at: number, id: string): CanvasDeck {
  if (deck.slides.length >= MAX_SLIDES) return deck;
  const index = Math.min(at, deck.slides.length - 1);
  return { ...deck, slides: [...deck.slides, deck.slides[index]], slideIds: [...deck.slideIds, id] };
}

/** Removes one slide, keeping every other document and id in order (no change at the two-slide minimum). */
export function deleteSlideAt(deck: CanvasDeck, at: number): CanvasDeck {
  if (deck.slides.length <= 2) return deck;
  return { ...deck, slides: deck.slides.filter((_, i) => i !== at), slideIds: deck.slideIds.filter((_, i) => i !== at) };
}

/** Swaps the slide at `at` with its neighbour (no change past either end). Its id and content move together. */
export function moveSlideBy(deck: CanvasDeck, at: number, by: -1 | 1): CanvasDeck {
  const to = at + by;
  if (to < 0 || to >= deck.slides.length) return deck;
  const slides = deck.slides.slice();
  const slideIds = deck.slideIds.slice();
  [slides[at], slides[to]] = [slides[to], slides[at]];
  [slideIds[at], slideIds[to]] = [slideIds[to], slideIds[at]];
  return { ...deck, slides, slideIds };
}

/** The list shows at most this many designs (the API's cap). */
export const DESIGN_LIST_MAX = 200;

/**
 * A back target read from a query string: only our own pages, never a protocol or a path that can leave the app.
 * `/canvas`, a Template Detail, an Edit Content draft or a post's revision page; anything else is the safe fallback.
 */
export function canvasReturnPath(value: string | null | undefined, fallback: string): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  if (/^\/templates\/upload\?design=[A-Za-z0-9_-]{1,64}(&step=review)?$/.test(value)) return value; // the template wizard's details or Review step
  if (/^\/jobs\/[A-Za-z0-9_-]+\/edit\?new=1$/.test(value)) return value; // a post started in Add Content (it keeps that title)
  if (/[?#]/.test(value)) return fallback;
  const path = value.replace(/\/+$/, "");
  return /^\/(canvas|templates\/[A-Za-z0-9_-]+|jobs\/[A-Za-z0-9_-]+\/(edit|revision))$/.test(path) ? path : fallback;
}

const designPath = (id: string) => `/canvas/designs/${encodeURIComponent(id)}`;

export const listDesigns = () => apiFetch<{ designs: DesignSummary[] }>("/canvas/designs");
export const createDesign = (name?: string) => apiFetch<{ design: DesignSummary }>("/canvas/designs", { method: "POST", body: JSON.stringify(name === undefined ? {} : { name }) });
export const getDesign = (id: string) => apiFetch<{ design: Design }>(designPath(id));
/** Saves the document (and the name, when it changed) on top of `version`. Answers with the new version, or 409 when `version` is no longer the stored one. */
export const saveDesign = (id: string, body: { version: number; document: CanvasDocument | CanvasDeck; name?: string }) =>
  apiFetch<{ version: number }>(designPath(id), {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "X-Canvas-Paint": "1" },
  });
export const deleteDesign = (id: string) => apiFetch<{ ok: true }>(designPath(id), { method: "DELETE" });

// ── Figma (.fig) import ─────────────────────────────────────────────────────
// Designer only. The server owns the upload between these calls; cancel or convert releases it.
// Unsupported Figma features are reported, never copied: the converted design only holds the Canvas v1 node types.

export interface FigImportPage { id: string; name: string }

export interface FigImportOpened {
  importId: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  pages: FigImportPage[];
  /** Server times in ms. `sessionMs` always; the rest are sent by newer servers. `openMs` is the importer start (validation, worker boot, parse); `stagingMs` is the server receiving the upload. */
  timings: {
    sessionMs: number;
    readMs?: number;
    parserInitMs?: number;
    validationMs?: number;
    workerBootMs?: number;
    openMs?: number;
    stagingMs?: number;
    totalMs?: number;
  };
  /** Inactivity and absolute limits of the server session, epoch milliseconds; a heartbeat moves only the first. */
  expiresAt?: number;
  hardExpiresAt?: number;
}

/** The answer of a heartbeat: the same two limits, epoch milliseconds. */
export interface FigImportHeartbeat { importId: string; expiresAt: number; hardExpiresAt: number }

/**
 * What an upload reports while it runs. `uploading` carries real byte counts from the browser (null when they are not
 * known: the 401 retry cannot measure them); `parsing` means the request body was fully sent and the server is starting the importer.
 */
export type FigUploadEvent = { stage: "uploading"; loaded: number | null; total: number | null } | { stage: "parsing" };

export interface FigFrameSummary {
  id: string;
  name: string;
  kind: string;
  width: number;
  height: number;
  depth: number;
  nodeCount: number;
  textChars: number;
  overCap: boolean;
  overTextCap: boolean;
  unsupportedEstimate: number;
}

export interface FigImportWarning {
  code: string;
  message: string;
  nodeId?: string;
  nodeName?: string;
  nodeType?: string;
  count?: number;
}

export interface FigUnsupportedRecord {
  nodeId: string;
  nodeName: string;
  nodeType: string;
  reason: string;
  count: number;
}

export interface FigImportCounts {
  sourceNodes: number;
  convertedNodes: number;
  unsupportedNodes: number;
  textNodes: number;
  imageNodes: number;
  groupNodes: number;
  maskNodes?: number;
  clippedContainers?: number;
  /** Gradient paints imported as real gradients (the API does not send this yet; the banner shows it only when present). */
  gradientPaints?: number;
  warningCount: number;
}

/** One imported frame of the answer (the first one is also `frame`). */
export interface FigImportedFrame {
  id: string;
  name: string;
  width: number;
  height: number;
  nodeCount: number;
  textNodes: number;
  imageNodes: number;
  warningCount: number;
}

export interface FigImportReport {
  designId: string;
  /** The design's version after the save (the optimistic lock Studio and the next convert use). Optional for an older server. */
  version?: number;
  frame: { id: string; name: string; width: number; height: number; nodeCount: number; textChars: number };
  /** Every imported frame in request order. Optional only for a report stored by an older server (sessionStorage). */
  frames?: FigImportedFrame[];
  /** The saved deck's `slideIds` (`slide-1`..`slide-N`); [] for one frame. Optional like `frames`. */
  slides?: string[];
  warnings: FigImportWarning[];
  warningSummary: { countByCode: Record<string, number>; omittedWarnings: number };
  counts: FigImportCounts;
  unsupported: FigUnsupportedRecord[];
  assets: { saved: number; failed: number };
  timings: { loadPageMs: number; buildIrMs: number; convertMs: number };
}

export const FIG_IMPORT_MAX_BYTES = 50_000_000;

/** Where the report of a just-finished import waits for the editor page to read it once. */
export const figImportReportKey = (designId: string) => `posthive:fig-import-report:${designId}`;

/** One multipart POST by XMLHttpRequest: the only way a browser reports how many request bytes were sent. */
function postFigFile(body: FormData, signal: AbortSignal | undefined, onEvent: (event: FigUploadEvent) => void) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const aborted = () => new DOMException("The upload was cancelled.", "AbortError");
    if (signal?.aborted) return reject(aborted());
    const xhr = new XMLHttpRequest();
    const onAbort = () => {
      xhr.abort();
      reject(aborted());
    };
    const done = () => signal?.removeEventListener("abort", onAbort);
    signal?.addEventListener("abort", onAbort, { once: true });
    xhr.open("POST", `${API_BASE}/canvas/imports`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onEvent({ stage: "uploading", loaded: event.loaded, total: event.total });
    };
    xhr.upload.onload = () => onEvent({ stage: "parsing" });
    xhr.onload = () => {
      done();
      resolve({ status: xhr.status, text: xhr.responseText });
    };
    xhr.onerror = () => {
      done();
      reject(new TypeError("Failed to fetch"));
    };
    xhr.send(body);
  });
}

/**
 * Uploads the .fig and opens the server session. `onEvent` reports real upload progress, then the switch to parsing once
 * the body is fully sent. A 401 falls back once to `apiFetch` (silent refresh, one retry); that retry cannot measure bytes,
 * so it reports an unmeasured upload. Errors carry `status` and `data` like `apiFetch` errors.
 */
export async function startFigImport(file: File, signal?: AbortSignal, onEvent: (event: FigUploadEvent) => void = () => undefined) {
  const form = () => {
    const body = new FormData();
    body.append("file", file);
    return body;
  };
  onEvent({ stage: "uploading", loaded: 0, total: file.size });
  const res = await postFigFile(form(), signal, onEvent);
  if (res.status === 401) {
    onEvent({ stage: "uploading", loaded: null, total: null });
    return apiFetch<FigImportOpened>("/canvas/imports", { method: "POST", body: form(), signal });
  }
  let json: unknown;
  try { json = JSON.parse(res.text); } catch {}
  if (res.status < 200 || res.status >= 300) {
    const j = json as { error?: unknown; message?: unknown } | undefined;
    const message = errorText(j?.error) ?? (typeof j?.message === "string" ? j.message : null) ?? `${res.status} error`;
    throw Object.assign(new Error(message), { status: res.status, data: json });
  }
  return json as FigImportOpened;
}

export const listFigFrames = (importId: string, pageId: string, signal?: AbortSignal) =>
  apiFetch<{ page: FigImportPage; frames: FigFrameSummary[]; timings: { loadPageMs: number; countMs: number } }>(
    `/canvas/imports/${encodeURIComponent(importId)}/pages/${encodeURIComponent(pageId)}/frames`,
    { signal },
  );

/**
 * One request for 1..20 unique frames of ONE page, in slide order: always `{ frameIds }` (never with `frameId`: both is a 400
 * INVALID_REQUEST); a string is one frame. Refusals: 400 FRAME_NOT_IMPORTABLE, 422 FRAME_SIZE_MISMATCH / DECK_TOO_LARGE,
 * 409 DECK_WRITE_DISABLED / PAINT_WRITE_DISABLED, 504 IMPORT_TIMEOUT, 499 FIG_ABORTED.
 * `keepSession` keeps the import session alive after the attempt (Review is reopened from Studio); `designId` + `version`
 * update that existing design instead of creating a new one.
 */
export interface FigConvertTarget { keepSession?: true; designId?: string; version?: number }

export const convertFigImport = (importId: string, frameIds: string | string[], signal?: AbortSignal, target?: FigConvertTarget) =>
  apiFetch<FigImportReport>(`/canvas/imports/${encodeURIComponent(importId)}/convert`, {
    method: "POST",
    body: JSON.stringify({ frameIds: typeof frameIds === "string" ? [frameIds] : frameIds, ...target }),
    signal,
  });

/** What the import would make of the chosen frames, in request order, with the counts and warnings of the conversion. */
export interface FigPreviewResult {
  /** The exact imported document (v1 for one frame, v2 deck for several): what Studio would open. Its image ids are import-session hashes. */
  art?: CanvasDocument | CanvasDeck;
  /** Slide order of `art`. */
  frameIds?: string[];
  warnings: FigImportWarning[];
  counts: FigImportCounts;
  /** Unique image files this preview prepared (what convert would store) and those that could not be. Absent in older responses. */
  assets?: { saved: number; failed: number };
}

/**
 * Renders the chosen frames (1..20 of ONE page, in slide order) as the import would save them, without saving anything.
 * Unlike convert it never ends the session. Same refusals as convert for a bad choice; rate limited (10 a minute).
 */
export const previewFigImport = (importId: string, frameIds: string[], signal?: AbortSignal) =>
  apiFetch<FigPreviewResult>(`/canvas/imports/${encodeURIComponent(importId)}/preview`, {
    method: "POST",
    body: JSON.stringify({ frameIds }),
    signal,
  });

export const cancelFigImport = (importId: string) =>
  apiFetch<void>(`/canvas/imports/${encodeURIComponent(importId)}`, { method: "DELETE" });

/** Keeps the open session alive while the dialog is up. A 404 means it expired. */
export const heartbeatFigImport = (importId: string) =>
  apiFetch<FigImportHeartbeat>(`/canvas/imports/${encodeURIComponent(importId)}/heartbeat`, { method: "POST" });

/** The same DELETE for a page that is closing (`pagehide`): keepalive lets it outlive the page; no refresh or retry is possible. */
export function cancelFigImportKeepalive(importId: string) {
  void fetch(`${API_BASE}/canvas/imports/${encodeURIComponent(importId)}`, { method: "DELETE", keepalive: true, credentials: "include" }).catch(() => undefined);
}

// ── Revisions and templates (phase 4) ───────────────────────────────────────
// Publishing a revision freezes the saved design and the layers Marketing may change. It does not make anything visible to
// Marketing: that is the template's own Publish. `version` is the one the editor last saved (a 409 VERSION_CONFLICT otherwise).
// Error codes the pages read from `error.data.code`: NO_CHANGES, INVALID_PUBLISH, UNKNOWN_ASSET, TEMPLATE_HAS_DESIGN,
// DESIGN_LINKED, DESIGN_NEEDS_REVISION, SOURCE_REQUIRED.
// `previews` is one URL per slide, in order, from uploadDesignPreview (the server refuses a new revision without them).
export const publishDesign = (id: string, version: number, previews: string[]) =>
  apiFetch<{ revision: RevisionInfo }>(`${designPath(id)}/publish`, { method: "POST", body: JSON.stringify({ version, previews }) });

/** Uploads one slide preview the editor drew from its own scene; returns the URL to send with publishDesign. */
export async function uploadDesignPreview(designId: string, blob: Blob): Promise<string> {
  const body = new FormData();
  body.append("file", blob, "preview.png");
  return (await apiFetch<{ url: string }>(`${designPath(designId)}/previews`, { method: "POST", body })).url;
}

const templateDesignPath = (templateId: string) => `/canvas/templates/${encodeURIComponent(templateId)}/design`;
/** Creates a blank design named after the template's category and attaches it, in one step on the server: if it fails, nothing is left behind. */
export const createDesignForTemplate = (templateId: string) =>
  apiFetch<{ design: { id: string; name: string; version: number } }>(templateDesignPath(templateId), { method: "POST", body: JSON.stringify({}) });
export const attachDesign = (templateId: string, designId: string) =>
  apiFetch<{ designId: string }>(templateDesignPath(templateId), { method: "PUT", body: JSON.stringify({ designId }) });
export const detachDesign = (templateId: string) => apiFetch<{ ok: true }>(templateDesignPath(templateId), { method: "DELETE" });

// ── Marketing's designs: instances (phase 5) ────────────────────────────────
// A Marketing design stores no document: it pins one published revision and keeps only what the person changed. Every call
// is for the signed-in content editor and their own designs (a designer, or anyone else's design, is refused or a 404).
// Error codes the pages read from `error.data.code`: NO_CANVAS_REVISION, INVALID_OVERRIDES, DUPLICATE_NODE, UNKNOWN_NODE,
// LOCKED_NODE, INVALID_LAYER, TEXT_TOO_LONG, TOO_MANY_LAYERS, UNKNOWN_ASSET, INVALID_NAME, VERSION_CONFLICT, INVALID_LIMIT,
// INVALID_CURSOR.

/** One changed field: new text for a text layer, another asset for an image layer, or the whole layer with its properties changed. The engine's own type (types only, like CanvasDocument), so the two can never drift. */
export type OverrideEntry = EngineOverrideEntry;

/** One slide's changes. The slide index is the array position. */
export type SlideOverrides = readonly OverrideEntry[];

/** The most slides one carousel may have (mirrors the API and the template editor). */
export const MAX_SLIDES = 20;

/** The instance deck (Path A): N slides cloned from one published revision, each with its own changes. v1 (one slide) is upgraded on the next save. */
export interface InstanceOverrides {
  schemaVersion: 2;
  format: "single" | "carousel";
  slides: number;
  fields: SlideOverrides[];
  /** The cloned base each slide starts from, parallel to `fields` (absent on v1/older decks: base by index). */
  baseSlideIds?: string[];
  /** One stable identity per slide, parallel to `fields`; independent of `baseSlideIds`, which may repeat. */
  slideIds?: string[];
  /**
   * The layers the person added to this design, parallel to `fields` (absent: none). They are drawn on top of the
   * revision's layers and belong only to this design: the pinned revision and its template are never changed. Their
   * permission is `protected`, so the design team's manifest can never list one.
   */
  added?: CanvasNode[][];
}

/** The two independent facts about a design's review (phase 6): the answer to the latest submission, and whether there is more work since. */
export type ReviewStatus = "pending" | "approved" | "changes_requested" | "superseded";

export interface ReviewSummary {
  /** The status of the NEWEST submission's review. An edit never changes it. null: nothing was submitted. */
  latestReviewStatus: ReviewStatus | null;
  hasChangesSinceSubmitted: boolean;
  submissionNumber: number | null;
  submittedVersion: number | null;
  workingVersion: number;
  submittedAt: string | null;
  latestReviewId: string | null;
  comment: string | null;
  decidedAt: string | null;
}

/** Marketing may submit when nothing was submitted yet, or when the work differs from the newest submission (the API's submit rule is the real check). */
export const canSubmitReview = (r: Pick<ReviewSummary, "latestReviewStatus" | "hasChangesSinceSubmitted">): boolean => r.latestReviewStatus === null || r.hasChangesSinceSubmitted;

/** What was last submitted, as the editor needs it to compare with what is on screen. */
export interface SubmittedState {
  name: string;
  overrides: InstanceOverrides;
}

/**
 * The review facts as they are NOW, while the person types: the answer to the newest submission is the server's and never
 * changes with an edit; whether there are unsubmitted changes is recomputed from what is on screen (the name and the changes,
 * the same two things the server compares), so it follows an edit, and a revert to what was submitted, without a request.
 * `same` is the engine's sameOverrides. Nothing submitted: no changes to report.
 */
export function liveReview(
  base: ReviewSummary,
  submitted: SubmittedState | null,
  now: SubmittedState,
  same: (a: InstanceOverrides, b: InstanceOverrides) => boolean,
): ReviewSummary {
  if (!submitted) return base;
  return { ...base, hasChangesSinceSubmitted: submitted.name !== now.name || !same(submitted.overrides, now.overrides) };
}

/** Two decks hold the same slides with the same changes, from the same bases, in the same order. */
export function sameInstanceOverrides(a: InstanceOverrides, b: InstanceOverrides, sameSlide: (a: readonly EngineOverrideEntry[], b: readonly EngineOverrideEntry[]) => boolean): boolean {
  const sameBases = a.baseSlideIds === undefined ? b.baseSlideIds === undefined : b.baseSlideIds !== undefined && a.baseSlideIds.length === b.baseSlideIds.length && a.baseSlideIds.every((id, i) => id === b.baseSlideIds![i]);
  const sameIds = a.slideIds === undefined ? b.slideIds === undefined : b.slideIds !== undefined && a.slideIds.length === b.slideIds.length && a.slideIds.every((id, i) => id === b.slideIds![i]);
  return a.format === b.format && a.slides === b.slides && sameBases && sameIds && a.fields.length === b.fields.length && a.fields.every((f, i) => sameSlide(f, b.fields[i])) && sameAdded(a, b);
}

/** The same layers added to each slide (absent and an empty list are the same thing, like the server's own comparison). */
const sameAdded = (a: InstanceOverrides, b: InstanceOverrides): boolean => {
  const layers = (d: InstanceOverrides) => Array.from({ length: d.slides }, (_, i) => JSON.stringify(d.added?.[i] ?? [])).join("\n");
  return layers(a) === layers(b);
};

/**
 * One unique id per slide, in order. The server sends them with every deck; this derives the same shape for a legacy
 * deck or a single image (always `slide-1`). It never uses `baseSlideIds`: two slides may clone the same base.
 */
export function slideIdsOf(deck: InstanceOverrides, baseIds?: readonly string[]): string[] {
  if (deck.slideIds?.length === deck.slides) return deck.slideIds;
  const bases = deck.baseSlideIds ?? baseIds ?? [];
  const used = new Set<string>();
  return Array.from({ length: deck.slides }, (_, i) => {
    const root = bases[i] && /^[A-Za-z0-9_-]{1,50}$/.test(bases[i]) ? bases[i] : `slide-${i + 1}`;
    let id = root;
    let n = 2;
    while (used.has(id)) id = `${root}-${n++}`.slice(0, 64);
    used.add(id);
    return id;
  });
}

export interface InstanceSummary {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Set once the person has archived a design that was submitted: it can no longer be edited or submitted, only read. */
  archivedAt: string | null;
  review: ReviewSummary;
  /** The published revision this design was made from, which never changes. */
  baseRevision: { number: number };
}

/** One page of "my designs", newest created first. `nextCursor` is null on the last page. */
export interface InstancePage {
  instances: InstanceSummary[];
  nextCursor: string | null;
}

/** Set only on a hidden Studio instance opened from a direct-upload revision: its post and submission, and review target id -> slide id. */
export interface RevisionStudioLink {
  postJobId: string;
  submissionId: string;
  slideByTargetId: Record<string, string>;
  /** true: the persisted overrides were already exported to the post's media by the last save; false/missing: unexported edits (or an older API). */
  saved?: boolean;
}

/** A design ready to draw: the pinned revision's document and manifest, and what the person changed on top of it. */
export interface InstanceDetail {
  id: string;
  name: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  overrides: InstanceOverrides;
  review: ReviewSummary;
  /** The name and changes of the newest submission (null: nothing submitted). */
  submitted: { name: string; overrides: InstanceOverrides } | null;
  baseRevision: { number: number; createdAt: string };
  document: CanvasDocument;
  manifest: { schemaVersion: 1; fields: Array<{ nodeId: string; kind: "text" | "image" }> };
  /** A cloned carousel's base slides, in order; each has the manifest frozen with the same revision. */
  slides?: Array<{ id: string; document: CanvasDocument; manifest: { schemaVersion: 1; fields: Array<{ nodeId: string; kind: "text" | "image" }> } }>;
  /** Where each Canvas image came from, when it is one of the post's Supporting Assets (asset id -> stored URL). */
  assetSources?: Record<string, string>;
  revisionStudio?: RevisionStudioLink;
}

const instancePath = (id: string) => `/canvas/instances/${encodeURIComponent(id)}`;

/** Starts a design from a published template. The server picks the revision (the latest) and names the design after the template. */
export const createInstance = (templateId: string) =>
  apiFetch<{ instance: { id: string; name: string; version: number; createdAt: string; baseRevision: { number: number; createdAt: string } } }>("/canvas/instances", {
    method: "POST",
    body: JSON.stringify({ templateId }),
  });
/** One page of my designs. Pass the previous page's `nextCursor` for the next one. */
export const listInstances = (cursor?: string | null, limit?: number, archived?: boolean) => {
  const query = new URLSearchParams();
  if (limit !== undefined) query.set("limit", String(limit));
  if (cursor) query.set("cursor", cursor);
  if (archived) query.set("archived", "1"); // the archived designs, whose history stays readable
  const qs = query.toString();
  return apiFetch<InstancePage>(`/canvas/instances${qs ? `?${qs}` : ""}`);
};
/** The server may send a one-slide deck in the old flat shape; the editor always reads the v2 deck. */
type WireInstance = Omit<InstanceDetail, "overrides" | "submitted"> & {
  overrides: InstanceOverrides | OverrideEntry[];
  submitted: { name: string; overrides: InstanceOverrides | OverrideEntry[] } | null;
};
const asDeck = (overrides: InstanceOverrides | OverrideEntry[]): InstanceOverrides =>
  Array.isArray(overrides) ? { schemaVersion: 2, format: "single", slides: 1, fields: [overrides] } : overrides;
export async function getInstance(id: string): Promise<{ instance: InstanceDetail }> {
  const { instance } = await apiFetch<{ instance: WireInstance }>(instancePath(id));
  return {
    instance: {
      ...instance,
      overrides: asDeck(instance.overrides),
      submitted: instance.submitted ? { ...instance.submitted, overrides: asDeck(instance.submitted.overrides) } : null,
    },
  };
}
/**
 * Saves the COMPLETE set of changes (not a patch): a field left out goes back to the revision's value, and [] resets
 * everything. Answers with the new version, or 409 when `version` is no longer the stored one.
 */
export const saveInstance = (id: string, body: { version: number; overrides: InstanceOverrides; name?: string; backgroundApply?: { slide: number; nodeId: string }; copyApply?: CopyApply }) =>
  apiFetch<{ version: number }>(instancePath(id), { method: "PUT", body: JSON.stringify(body) });
/** Saves a revision Studio's drawn slides (ordered PNG/JPG uploads) as the post's design; the server checks the link and the post's state. */
export const saveRevisionStudio = (jobId: string, body: { instanceId: string; mediaUrls: string[] }) =>
  apiFetch<{ mediaUrls: string[] }>(`/jobs/${encodeURIComponent(jobId)}/revision-studio/save`, { method: "POST", body: JSON.stringify(body) });
/**
 * Removes one of my designs. One that was never submitted is deleted for good; one that has been submitted is ARCHIVED
 * instead (`archived: true`): it can no longer be edited or submitted, and its history stays. Asking again answers the same.
 */
export const deleteInstance = (id: string) => apiFetch<{ ok: true; archived?: true }>(instancePath(id), { method: "DELETE" });

// ── Design review (phase 6) ─────────────────────────────────────────────────
// Marketing submits one of its designs; the design team approves it or asks for changes. A submission is a snapshot the SERVER
// made from the pinned revision and the saved changes. Names are the people's current names, never an email; "Former team
// member" stands for an account that no longer exists. Error codes the pages read from `error.data.code`: NO_CHANGES,
// NO_REVIEWER, VERSION_CONFLICT, UNKNOWN_ASSET, DESIGN_ARCHIVED, NOT_PENDING, INVALID_REQUEST.

/** Submits the design at the version the editor last saved, with an optional note for the designer. */
export const submitInstance = (id: string, version: number, note?: string) =>
  apiFetch<{ submission: { id: string; number: number; createdAt: string }; review: { id: string; status: ReviewStatus } }>(`${instancePath(id)}/submit`, {
    method: "POST",
    body: JSON.stringify(note ? { version, note } : { version }),
  });

export interface SubmissionEntry {
  number: number;
  name: string;
  note: string | null;
  createdAt: string;
  status: ReviewStatus | null;
  comment: string | null;
  decidedAt: string | null;
  /** The designer who answered, by name; null while it waits. */
  reviewer: string | null;
}

/** A date and time as the Canvas pages show them. */
export const formatWhen = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** My submissions of one design, newest first (also for an archived design). `nextCursor` is the number to continue from; `archived` says the design can no longer be edited or submitted. */
export const listSubmissions = (id: string, cursor?: string | null) =>
  apiFetch<{ submissions: SubmissionEntry[]; nextCursor: string | null; archived: boolean }>(`${instancePath(id)}/submissions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);

export interface SubmissionDetail extends SubmissionEntry {
  baseRevision: { number: number };
  /** The document as it was submitted, ready to draw read-only. */
  document: CanvasDocument;
}
export const getSubmission = (id: string, number: number) => apiFetch<{ submission: SubmissionDetail }>(`${instancePath(id)}/submissions/${number}`);

/** One APPROVED version of one of my designs, as Add Content offers it. Only approved ones are listed: a draft, a pending review or "changes requested" never is. */
export interface ApprovedDesign {
  submissionId: string;
  instanceId: string;
  /** The version: 1, 2, 3 per design. */
  number: number;
  name: string;
  submittedAt: string;
  approvedAt: string | null;
  archived: boolean;
}
/** `cursor` is the opaque text the server gave; it is only meaningful to the person and the workspace it was issued to. */
export const listApprovedDesigns = (cursor?: string | null) => apiFetch<{ designs: ApprovedDesign[]; nextCursor: string | null }>(`/canvas/approved${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
/** The picture of an approved design, stored unchanged: it is a PNG of the design's own size, or the server refuses it. */
export function uploadDesignImage(submissionId: string, png: Blob) {
  const body = new FormData();
  body.append("file", png, "design.png");
  return apiFetch<{ url: string; bytes: number }>(`/canvas/submissions/${encodeURIComponent(submissionId)}/image`, { method: "POST", body });
}

export interface ReviewQueueEntry {
  id: string;
  status: ReviewStatus;
  createdAt: string;
  decidedAt: string | null;
  number: number;
  name: string;
  note: string | null;
  baseRevisionNumber: number;
  submitter: string | null;
  /** The person archived the design after submitting. The review is still decided like any other. */
  archivedBySubmitter: boolean;
}
export interface FieldChange {
  nodeId: string;
  name: string;
  kind: "text" | "image";
  before: string;
  after: string;
}
export interface ReviewDetail {
  review: { id: string; status: ReviewStatus; comment: string | null; createdAt: string; decidedAt: string | null; reviewer: string | null };
  submission: { number: number; name: string; note: string | null; createdAt: string; submitter: string | null; baseRevision: { number: number }; document: CanvasDocument };
  changes: FieldChange[];
  /** The design was renamed since the previous submission (null: not, or this is the first). */
  rename: { before: string; after: string } | null;
  history: Array<{ number: number; name: string; createdAt: string; reviewId: string | null; status: ReviewStatus | null; decidedAt: string | null }>;
  archivedBySubmitter: boolean;
}

/** The design team's side. `view` is what waits ("pending") or what was answered ("decided"). */
export const reviewSummaryCount = () => apiFetch<{ pending: number; latestSubmittedAt: string | null }>("/canvas/reviews/summary");
export const listReviews = (view: "pending" | "decided", cursor?: string | null) => {
  const query = new URLSearchParams({ status: view });
  if (cursor) query.set("cursor", cursor);
  return apiFetch<{ reviews: ReviewQueueEntry[]; nextCursor: string | null }>(`/canvas/reviews?${query}`);
};
export const getReview = (id: string) => apiFetch<ReviewDetail>(`/canvas/reviews/${encodeURIComponent(id)}`);
export const decideReview = (id: string, decision: "approve" | "request_changes", comment?: string) =>
  apiFetch<{ ok: true; review: { id: string; status: ReviewStatus } }>(`/canvas/reviews/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    body: JSON.stringify(comment ? { decision, comment } : { decision }),
  });
