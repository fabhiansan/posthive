// The Studio export on a compose draft (content.canvasExport). One entry per post: a re-save replaces it, so the draft
// never collects duplicates. Only the addresses the client sent are read; the files themselves are checked against the
// Upload rows (lib/mediaDelete.ts), exactly like any other media. A Carousel is one multi-page PDF (LinkedIn) and/or
// one ordered image per slide (Instagram); the slide number is the key that keeps the order explicit.

import { isStoredUploadPath } from "./mediaUrl.js";

export type DesignExportFormat = "png" | "jpeg" | "pdf";

export interface DesignExportFile {
  format: DesignExportFormat;
  mediaUrl: string;
  /** 1-based slide number for a carousel image; absent for a single image and for a PDF (which holds every page). */
  slide?: number;
  /** The Marketing slide's stable identity; absent on a legacy file. Two slides may clone the same base. */
  slideId?: string;
  /** A hash of the composed slide the preview was drawn from; a newer hash means the file is stale. */
  hash?: string;
}

export interface DesignExport {
  instanceId: string;
  version: number;
  format: "single" | "carousel";
  slides: number;
  files: DesignExportFile[];
  /** A compare-and-swap counter for the attached preview set; absent on a legacy export (0). */
  exportVersion?: number;
}

const SLIDE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SLIDE_HASH = /^[0-9a-f]{1,64}$/;

export const MAX_EXPORT_SLIDES = 20;
export const MAX_EXPORT_FILES = MAX_EXPORT_SLIDES + 1; // one PDF plus one image per slide

const EXT: Record<DesignExportFormat, readonly string[]> = {
  png: [".png"],
  jpeg: [".jpg", ".jpeg"],
  pdf: [".pdf"],
};

/** The extension is the only format evidence a stored upload carries; the upload route picks it from the content type. */
const hasFormatExtension = (format: DesignExportFormat, url: string): boolean => {
  const path = url.split(/[?#]/, 1)[0].toLowerCase();
  return EXT[format].some((ext) => path.endsWith(ext));
};

/**
 * Why these files cannot be the export (null: fine). One file per format would be wrong for a carousel: one PDF is
 * allowed, plus one image per slide in order. A LinkedIn-only save is the PDF alone; an Instagram-only save is the N
 * images; both together are the PDF and the N images.
 */
export function designExportProblem(files: readonly DesignExportFile[], format: "single" | "carousel", slides: number): string | null {
  if (format === "single" && slides !== 1) return "A single image has one slide.";
  if (format === "carousel" && (slides < 2 || slides > MAX_EXPORT_SLIDES)) return `A carousel has 2 to ${MAX_EXPORT_SLIDES} slides.`;
  if (files.length === 0) return "Attach at least one generated file.";
  if (files.length > MAX_EXPORT_FILES) return `A carousel takes one PDF and ${MAX_EXPORT_SLIDES} images at most.`;

  const pdfs = files.filter((f) => f.format === "pdf");
  if (pdfs.length > 1) return "Only one PDF can be attached.";
  const images = files.filter((f) => f.format !== "pdf");
  const seen = new Set<number>();
  const seenIds = new Set<string>();
  for (const file of files) {
    if (!isStoredUploadPath(file.mediaUrl)) return "A generated design must be a file this app stored.";
    if (!hasFormatExtension(file.format, file.mediaUrl)) return `The ${file.format.toUpperCase()} file does not have the right extension.`;
    if (file.slideId !== undefined) {
      if (!SLIDE_ID.test(file.slideId)) return "A preview names an invalid slide.";
      if (seenIds.has(file.slideId)) return "One slide can have one preview.";
      seenIds.add(file.slideId);
    }
    if (file.hash !== undefined && !SLIDE_HASH.test(file.hash)) return "A preview carries an invalid content hash.";
    if (file.format === "pdf") {
      if (file.slide !== undefined) return "A PDF holds every slide; it does not name one.";
      continue;
    }
    if (file.slide === undefined || !Number.isInteger(file.slide) || file.slide < 1 || file.slide > slides) return "Every image must name its slide.";
    if (seen.has(file.slide)) return "A slide can have one image.";
    seen.add(file.slide);
  }
  // Images, when there are any, must be the complete ordered set: no missing slide, no stray number.
  if (images.length > 0 && seen.size !== slides) return "A carousel needs one image per slide, in order.";
  // With no images, only a PDF can represent the deck.
  if (images.length === 0 && pdfs.length === 0) return "Attach a PDF or the slide images.";
  return null;
}

/** The stored export, or null for anything that is not exactly the shape the route writes (a stale or hand-written value). */
export function designExportOf(value: unknown): DesignExport | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.instanceId !== "string" || !v.instanceId) return null;
  if (typeof v.version !== "number" || !Number.isSafeInteger(v.version) || v.version < 1) return null;
  if (!Array.isArray(v.files) || v.files.length === 0) return null;
  const files: DesignExportFile[] = [];
  for (const entry of v.files) {
    if (typeof entry !== "object" || entry === null) return null;
    const f = entry as Record<string, unknown>;
    if (f.format !== "png" && f.format !== "jpeg" && f.format !== "pdf") return null;
    if (typeof f.mediaUrl !== "string" || !f.mediaUrl) return null;
    const slide = typeof f.slide === "number" && Number.isSafeInteger(f.slide) && f.slide >= 1 ? f.slide : undefined;
    const slideId = typeof f.slideId === "string" && SLIDE_ID.test(f.slideId) ? f.slideId : undefined;
    const hash = typeof f.hash === "string" && SLIDE_HASH.test(f.hash) ? f.hash : undefined;
    files.push({ format: f.format, mediaUrl: f.mediaUrl, ...(slide === undefined ? {} : { slide }), ...(slideId === undefined ? {} : { slideId }), ...(hash === undefined ? {} : { hash }) });
  }
  // Older exports (before carousels) carry no format/slides: they were one single-image attachment.
  const format = v.format === "carousel" ? "carousel" : "single";
  const slides = typeof v.slides === "number" && Number.isSafeInteger(v.slides) && v.slides >= 1 ? v.slides : 1;
  const exportVersion = typeof v.exportVersion === "number" && Number.isSafeInteger(v.exportVersion) && v.exportVersion >= 0 ? v.exportVersion : undefined;
  return { instanceId: v.instanceId, version: v.version, format, slides, files, ...(exportVersion === undefined ? {} : { exportVersion }) };
}

/** The picture files of a stored export (never the PDF), slide 1 first. Empty for anything that is not a stored export. */
export function designExportImages(value: unknown): string[] {
  return (designExportOf(value)?.files ?? [])
    .filter((f) => f.format !== "pdf")
    .sort((a, b) => (a.slide ?? 0) - (b.slide ?? 0))
    .map((f) => f.mediaUrl);
}

/** How many templates one draft remembers a saved design for; more than a post will use, and it bounds the JSON. */
export const MAX_TEMPLATE_PREVIEWS = 20;

/**
 * The saved design of each template a draft has made one from (`content.canvasPreviews`): template id → the export of
 * the instance created for that template. It is what lets a template card keep its own design after another template is
 * picked. Anything that is not exactly a stored export is dropped, and the number of entries is capped.
 */
export function designPreviewsOf(value: unknown): Record<string, DesignExport> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, DesignExport> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_TEMPLATE_PREVIEWS) break;
    const preview = designExportOf(entry);
    if (preview) out[key] = preview;
  }
  return out;
}
