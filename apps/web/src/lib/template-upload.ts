// Pure rules of the Upload Template wizard (/templates/upload). No React, no requests: the page keeps the state and the
// calls, this keeps what is true about the choices, so the rules are testable apart from the screen.

import { MAX_SLIDES, MIN_SLIDES } from "./template-library";
import { canvasProblem, type FigFrameSummary } from "./canvas";

/**
 * How the designer starts. `choose` only opens an existing template; it creates nothing. A Canvas design reaches the page by
 * the `?design=<id>` link (Canvas "Make template"), straight to the details step; a Figma link is a field of that step.
 */
export type Entry = "fig" | "blank" | "choose";

/** `upload` and `review` belong to the .fig path; `details` is the template information (a blank start, or `?design=`). */
export type StepId = "start" | "upload" | "review" | "details";

export const ENTRY_ORDER: readonly Entry[] = ["fig", "choose", "blank"];

/** The steps of one entry, in order (Back goes to the one before). */
export function stepsOf(entry: Entry): StepId[] {
  switch (entry) {
    case "fig": return ["start", "upload", "review"];
    case "choose": return ["start"];
    default: return ["start", "details"];
  }
}

/** The page title and line of each step. */
export const HEADINGS: Record<StepId, { title: string; subtitle: string }> = {
  start: { title: "Upload Template", subtitle: "Choose how to build your next master template." },
  upload: { title: "Upload Design", subtitle: "Import your source file to create an editable, brand-safe master template." },
  review: { title: "Import Preview", subtitle: "Review the frames and check how your source design will be imported." },
  details: { title: "Template Information", subtitle: "Add the details Marketing needs to find and use this master template correctly." },
};

/** The three steps of the .fig path, as the stepper shows them (shown from the upload step on). */
export const STEPPER = [
  { id: "upload", title: "Upload file", hint: "Choose your .fig" },
  { id: "review", title: "Review", hint: "Check import" },
  { id: "import", title: "Import", hint: "Open in Studio" },
] as const;

export const MAX_FRAMES = MAX_SLIDES;
/** The whole import (convert) must answer within this; the server's own deadline is the same. */
export const CONVERT_DEADLINE_MS = 240_000;
export const COVER_MAX_BYTES = 10 * 1024 * 1024;
export const CAPTION_MAX = 2000;

const round = (n: number) => Math.round(n);
export const sizeLabel = (f: Pick<FigFrameSummary, "width" | "height">) => `${round(f.width)} × ${round(f.height)}`;
const sizeKey = (f: Pick<FigFrameSummary, "width" | "height">) => `${round(f.width)}x${round(f.height)}`;

/** Why a frame can never be imported, or null. Sections and component sets are containers, not designs. */
export function blockedReason(f: FigFrameSummary): string | null {
  const kind = f.kind.toUpperCase();
  if (kind === "SECTION") return "A section cannot be imported. Choose a frame inside it.";
  if (kind === "COMPONENT_SET") return "A component set cannot be imported. Choose one of its components.";
  if (f.overCap) return `Too large to import: ${f.nodeCount.toLocaleString()} objects (limit 500).`;
  if (f.overTextCap) return `Too much text: ${f.textChars.toLocaleString()} characters (limit 80,000).`;
  return null;
}

const firstPicked = (frames: readonly FigFrameSummary[], picked: readonly string[]) =>
  picked.length > 0 ? frames.find((f) => f.id === picked[0]) : undefined;

/** The size slides must have: the first chosen frame's, or null while nothing is chosen (then every frame is open). */
export function targetSize(frames: readonly FigFrameSummary[], picked: readonly string[]): string | null {
  const first = firstPicked(frames, picked);
  return first ? sizeKey(first) : null;
}

/** Why a frame cannot be chosen now (not importable, one frame only, or another size than the chosen ones), or null. */
export function disabledReason(f: FigFrameSummary, frames: readonly FigFrameSummary[], picked: readonly string[], multi = true): string | null {
  const blocked = blockedReason(f);
  if (blocked) return blocked;
  if (!multi && picked.length >= 1 && !picked.includes(f.id)) return "Only one frame can be imported here.";
  const first = firstPicked(frames, picked);
  return first && sizeKey(f) !== sizeKey(first) ? `Different size (${sizeLabel(f)}). The selected frames are ${sizeLabel(first)}.` : null;
}

/** Select all: the importable frames of the chosen size, or of the first importable frame's size when nothing is chosen. */
export function selectAllIds(frames: readonly FigFrameSummary[], picked: readonly string[]): string[] {
  const open = frames.filter((f) => !blockedReason(f));
  const first = firstPicked(frames, picked) ?? open[0];
  const ids = first ? open.filter((f) => sizeKey(f) === sizeKey(first)).map((f) => f.id) : [];
  return [...picked.filter((id) => ids.includes(id)), ...ids.filter((id) => !picked.includes(id))]; // the slide order already chosen stays
}

/** The first chosen frame whose size is not slide 1's, or null. */
export function firstMismatch(frames: readonly FigFrameSummary[], picked: readonly string[]): FigFrameSummary | null {
  const target = targetSize(frames, picked);
  for (const id of picked) {
    const f = frames.find((x) => x.id === id);
    if (f && sizeKey(f) !== target) return f;
  }
  return null;
}

export const isOverCap = (picked: readonly unknown[]) => picked.length > MAX_FRAMES;

export function frameCounter(picked: number, total: number): string {
  if (picked === 0) return `0 of ${total} frames`;
  if (picked > MAX_FRAMES) return `${picked} of ${total} frames · too many for one carousel`;
  return `${picked} of ${total} frames · ${picked === 1 ? "single design" : "one carousel"}`;
}

export function moveId(ids: readonly string[], at: number, by: -1 | 1): string[] {
  const to = at + by;
  if (to < 0 || to >= ids.length) return [...ids];
  const next = [...ids];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

export const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

export const EXPIRED = "That import expired. Choose the file again.";

/** The server's refusal code (`error.data.code`), when it sent one. */
export const refusalCode = (err: unknown): string | null => {
  const code = (err as { data?: { code?: unknown } } | null)?.data?.code;
  return typeof code === "string" ? code : null;
};

/** A plain sentence for a failed import call. */
export function figProblem(err: unknown, fallback: string): string {
  const code = refusalCode(err);
  if (code === "FIG_BUSY") return "Another Figma import is in progress. Try again in a moment.";
  if (code === "FIG_NOT_FOUND") return EXPIRED;
  if (code === "IMPORT_TIMEOUT") return "The import took longer than 4 minutes and nothing was saved. Try again with fewer frames.";
  if (code === "IMPORT_IN_PROGRESS") return "This import is still being saved. Wait a few seconds and try again.";
  return canvasProblem(err, fallback);
}

/** What the "Template information" step holds. */
export interface Draft {
  category: string | null;
  format: string;
  slides: string;
  linkError: string | null;
  /** The linked design is a deck: the format is carousel and the slide count is the deck's. */
  deckSlides: number | null;
  cover: File | null;
}

export const coverProblem = (file: File): string | null =>
  !/^image\/(jpeg|png|webp|gif)$/.test(file.type) ? "Choose a JPG, PNG, WebP or GIF image." : file.size > COVER_MAX_BYTES ? "The cover image is larger than 10 MB." : null;

/** The slide count to send: a deck's own, else the typed count of a carousel, else none. */
export function slideCountOf(d: Pick<Draft, "format" | "slides" | "deckSlides">): number | null {
  if (d.deckSlides !== null) return d.deckSlides;
  if (d.format !== "carousel" || d.slides.trim() === "") return null;
  return Number(d.slides);
}

export function canSave(d: Draft): boolean {
  if (!d.category || d.linkError) return false;
  const n = slideCountOf(d);
  if (d.format === "carousel" && d.deckSlides === null && n !== null && (!Number.isInteger(n) || n < MIN_SLIDES || n > MAX_SLIDES)) return false;
  return !d.cover || coverProblem(d.cover) === null;
}

/** True when any layer of the document (or of any slide of a deck) is editable by Marketing. */
export function hasEditableLayer(document: unknown): boolean {
  const docs = Array.isArray((document as { slides?: unknown } | null)?.slides) ? ((document as { slides: unknown[] }).slides) : [document];
  return docs.some((d) => {
    const nodes = (d as { nodes?: unknown } | null)?.nodes;
    return Array.isArray(nodes) && nodes.some((n) => (n as { permission?: unknown } | null)?.permission === "text" || (n as { permission?: unknown } | null)?.permission === "image");
  });
}

/** An id the address may carry (`?design=`, `?template=`): anything else is ignored. */
export const SAFE_ID = /^[\w-]{1,64}$/;
