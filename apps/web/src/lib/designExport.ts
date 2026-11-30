// The Studio's saved preview on a compose draft (content.canvasExport). One entry per post: a re-save replaces it, so
// a draft never collects duplicates. Save stores one PNG snapshot per slide; the Compose cards show them read-only.
// Posts from before Step 3 may still carry a PDF/JPEG export here, and it is read the same way.

import { apiFetch } from "./api";

export type DesignExportFormat = "png" | "jpeg" | "pdf";

export interface DesignExportFile {
  format: DesignExportFormat;
  /** A stored upload path, as POST /upload returned it. */
  mediaUrl: string;
  /** 1-based slide number for a carousel image; absent for a single image and for a PDF (which holds every page). */
  slide?: number;
  /** The Marketing slide's stable id, so a preview can be reused or removed without looking at its position. */
  slideId?: string;
  /** A hash of the composed slide the preview was drawn from; a newer hash means it must be drawn again. */
  hash?: string;
}

export interface DesignExport {
  /** The Canvas instance the preview came from. */
  instanceId: string;
  /** The instance version the preview was drawn from. */
  version: number;
  /** The instance's format and actual slide count. Older exports (before carousels) read as one single image. */
  format: "single" | "carousel";
  slides: number;
  files: DesignExportFile[];
  /** A compare-and-swap counter for the attached preview set; absent on a legacy export (0). */
  exportVersion?: number;
}

export const DESIGN_EXPORT_CHANNEL = "ph-design-export";

const FORMATS: readonly DesignExportFormat[] = ["png", "jpeg", "pdf"];

/** The stored export, or null for anything that is not exactly the shape the server writes. */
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
    if (typeof f.format !== "string" || !FORMATS.includes(f.format as DesignExportFormat)) return null;
    if (typeof f.mediaUrl !== "string" || !f.mediaUrl) return null;
    const slide = typeof f.slide === "number" && Number.isSafeInteger(f.slide) && f.slide >= 1 ? f.slide : undefined;
    const slideId = typeof f.slideId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(f.slideId) ? f.slideId : undefined;
    const hash = typeof f.hash === "string" && /^[0-9a-f]{1,64}$/.test(f.hash) ? f.hash : undefined;
    files.push({
      format: f.format as DesignExportFormat,
      mediaUrl: f.mediaUrl,
      ...(slide === undefined ? {} : { slide }),
      ...(slideId === undefined ? {} : { slideId }),
      ...(hash === undefined ? {} : { hash }),
    });
  }
  // Older exports (before carousels) carry no format/slides: they were one single-image attachment.
  const format = v.format === "carousel" ? "carousel" : "single";
  const slides = typeof v.slides === "number" && Number.isSafeInteger(v.slides) && v.slides >= 1 ? v.slides : 1;
  const exportVersion = typeof v.exportVersion === "number" && Number.isSafeInteger(v.exportVersion) && v.exportVersion >= 0 ? v.exportVersion : undefined;
  return { instanceId: v.instanceId, version: v.version, format, slides, files, ...(exportVersion === undefined ? {} : { exportVersion }) };
}

/** The per-slide inputs that decide whether an attached preview is still valid. */
export interface PreviewSlide {
  slideId: string;
  hash: string;
}

/**
 * Which slides must be drawn again: the ones with no attached preview for that slide id, a different content hash, or a
 * legacy/non-PNG file. A reorder changes only the positions, so nothing is drawn; the caller renumbers `slide`.
 */
export function previewPlan(previous: DesignExport | null, slides: readonly PreviewSlide[]) {
  const reusable = new Map<string, DesignExportFile>();
  for (const file of previous?.files ?? []) if (file.slideId && file.hash) reusable.set(file.slideId, file);
  const render: number[] = [];
  slides.forEach((slide, i) => {
    const file = reusable.get(slide.slideId);
    if (!file || file.hash !== slide.hash || file.format !== "png") render.push(i);
  });
  return { reusable, render };
}

/**
 * The format a stored upload really has. The upload route may keep the bytes as produced (Path A asks it to with
 * `keep=1`), so this is what the attach payload must claim; never assume the format that was exported.
 */
export function formatFromMime(mimeType: unknown): DesignExportFormat | null {
  if (typeof mimeType !== "string") return null;
  const mime = mimeType.toLowerCase().split(";")[0].trim();
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg" || mime === "image/jpg") return "jpeg";
  if (mime === "application/pdf") return "pdf";
  return null;
}

/**
 * Stores one exported file through the existing upload route and returns the address AND the type the server stored.
 * `keep=1` asks the route not to re-encode a generated design, so a PNG stays `.png`/`image/png` (the old behaviour
 * could turn it into a `.jpg`, and the attach then refused the format it had asked for).
 */
export async function uploadDesignFile(blob: Blob, name: string): Promise<{ url: string; mimeType: string }> {
  const body = new FormData();
  body.append("file", blob, name);
  return apiFetch<{ url: string; mimeType: string }>("/upload?keep=1", { method: "POST", body });
}

/** Attaches the saved preview to the draft. `expectedExportVersion` is the CAS: a stale tab is refused, never overwritten. */
export function attachDesignExport(
  jobId: string,
  body: { instanceId: string; version: number; format: "single" | "carousel"; slides: number; files: Array<{ format: DesignExportFormat; mediaUrl: string; slide?: number; slideId?: string; hash?: string }>; expectedExportVersion: number },
) {
  return apiFetch<{ canvasExport: DesignExport }>(`/jobs/${encodeURIComponent(jobId)}/design-export`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/**
 * Detaches every preview from the draft in one call (the server drops `content.canvasExport` and releases its files).
 * The Canvas design and its slides are untouched. The expected version makes a Detach in another tab lose rather than
 * release files it did not see.
 */
export function clearDesignExport(jobId: string, expectedExportVersion: number) {
  const query = new URLSearchParams({ expectedExportVersion: String(expectedExportVersion) });
  return apiFetch<{ ok: true }>(`/jobs/${encodeURIComponent(jobId)}/design-export?${query}`, { method: "DELETE" });
}

/** Deletes a preview file this Save just uploaded but could not attach. Best-effort: an orphan beats a broken save. */
export function discardDesignFile(mediaUrl: string): Promise<unknown> {
  return apiFetch("/upload", { method: "DELETE", body: JSON.stringify({ url: mediaUrl }) }).catch(() => undefined);
}

/**
 * A deterministic, order-aware fingerprint of a composed slide. Any change to a node, its style, its position, its
 * asset or the text changes it; re-serialising the same document does not. 64-bit FNV-1a over a stable JSON.
 */
export function slideHash(document: unknown): string {
  const text = stableJson(document);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x811c9dc5);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`)
    .join(",")}}`;
}

/** The preview's images in slide order: what the Compose cards show (a legacy PDF has none). */
export function designExportImages(designExport: DesignExport | null): string[] {
  if (!designExport) return [];
  return [...designExport.files]
    .filter((f) => f.format !== "pdf")
    .sort((a, b) => (a.slide ?? 0) - (b.slide ?? 0))
    .map((f) => f.mediaUrl);
}

/**
 * The saved design of each template the draft has made one from, by template id (`content.canvasPreviews`, which the
 * server writes beside `canvasExport`). Path A's cards read it, so picking another template never hides this one's
 * design: the card shows the picture of the design that was saved for that same template.
 */
export function designPreviewsOf(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const image = designExportImages(designExportOf(entry))[0];
    if (image) out[key] = image;
  }
  return out;
}

/**
 * Tells the compose tab, if it is still open, that the Studio saved. It only refreshes the export, never the form,
 * so unsaved fields stay. A browser without BroadcastChannel still refreshes when the tab gets focus.
 */
export function notifyDesignExportSaved(jobId: string): void {
  try {
    const channel = new BroadcastChannel(DESIGN_EXPORT_CHANNEL);
    channel.postMessage({ jobId });
    channel.close();
  } catch {
    // no BroadcastChannel: the focus refresh is the fallback
  }
}
