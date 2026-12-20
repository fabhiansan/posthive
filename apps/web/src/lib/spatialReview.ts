// Shared spatial review math (docs/comments/03 §7): normalized [0,1] anchors relative to the rendered image content,
// never the viewer panel or viewport. Pure, so the shared viewer and its tests can use it without DOM state.

export interface SpatialSize {
  width: number;
  height: number;
}

export interface SpatialRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SpatialPoint {
  x: number;
  y: number;
}

export interface SpatialAnchor {
  anchorX: number;
  anchorY: number;
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): value is number => finite(value) && value > 0;

export const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

export const isFiniteSize = (size: SpatialSize | null | undefined): size is SpatialSize =>
  Boolean(size && positive(size.width) && positive(size.height));

/** Both coordinates are finite numbers: the comment/draft has a pin (range is validated separately). */
export const hasFiniteAnchor = (anchorX: unknown, anchorY: unknown): boolean => finite(anchorX) && finite(anchorY);

/** Both coordinates are finite and inside [0,1]: the stored spatial contract. */
export const isValidAnchor = (anchorX: unknown, anchorY: unknown): boolean =>
  finite(anchorX) && finite(anchorY) && anchorX >= 0 && anchorX <= 1 && anchorY >= 0 && anchorY <= 1;

/**
 * Object-fit: contain: the centered box the intrinsic image occupies inside the stage container.
 * No usable intrinsic size yet -> the whole container (nothing to letterbox against).
 */
export function containFit(container: SpatialSize, intrinsic: SpatialSize | null | undefined): SpatialRect {
  if (!isFiniteSize(container)) return { left: 0, top: 0, width: 0, height: 0 };
  if (!isFiniteSize(intrinsic)) return { left: 0, top: 0, width: container.width, height: container.height };
  const scale = Math.min(container.width / intrinsic.width, container.height / intrinsic.height);
  const width = intrinsic.width * scale;
  const height = intrinsic.height * scale;
  return { left: (container.width - width) / 2, top: (container.height - height) / 2, width, height };
}

/** `containFit` as percentages of the stage container, so CSS placement survives scaling/zoom unchanged. */
export function containFitPercent(container: SpatialSize, intrinsic: SpatialSize | null | undefined): SpatialRect {
  if (!isFiniteSize(container)) return { left: 0, top: 0, width: 0, height: 0 };
  const fit = containFit(container, intrinsic);
  return {
    left: (fit.left / container.width) * 100,
    top: (fit.top / container.height) * 100,
    width: (fit.width / container.width) * 100,
    height: (fit.height / container.height) * 100,
  };
}

/**
 * A client point (event.clientX/Y or a scaled/transformed rect) -> normalized anchor inside the content rect.
 * Clicks outside the content rect (letterbox padding, just past an edge) are rejected with null.
 */
export function clientPointToAnchor(point: SpatialPoint, contentRect: SpatialRect): SpatialAnchor | null {
  if (!finite(point.x) || !finite(point.y)) return null;
  if (!isFiniteSize(contentRect) || !finite(contentRect.left) || !finite(contentRect.top)) return null;
  const rawX = (point.x - contentRect.left) / contentRect.width;
  const rawY = (point.y - contentRect.top) / contentRect.height;
  if (!finite(rawX) || !finite(rawY)) return null;
  if (rawX < 0 || rawX > 1 || rawY < 0 || rawY > 1) return null;
  return { anchorX: clamp01(rawX), anchorY: clamp01(rawY) };
}

/** Normalized anchor -> client point inside the content rect (the inverse of `clientPointToAnchor`). */
export function anchorToPoint(anchor: SpatialAnchor, contentRect: SpatialRect): SpatialPoint | null {
  if (!isFiniteSize(contentRect) || !finite(contentRect.left) || !finite(contentRect.top)) return null;
  if (!finite(anchor.anchorX) || !finite(anchor.anchorY)) return null;
  return {
    x: contentRect.left + clamp01(anchor.anchorX) * contentRect.width,
    y: contentRect.top + clamp01(anchor.anchorY) * contentRect.height,
  };
}

/** The position wording the shared viewer exposes (image/video/PDF page). */
export function spatialPositionLabel(slide: { kind: string; position: number }, total: number): string {
  if (slide.kind === "pdf_page") return `Page ${slide.position} of ${total}`;
  if (slide.kind === "video") return `Video ${slide.position} of ${total}`;
  return `Image ${slide.position} of ${total}`;
}

export interface PinSource {
  id: string;
  targetId: string;
  anchorX?: number | null;
  anchorY?: number | null;
}

/**
 * Pins of one exact target in the order the unified comment list carries them, numbered 1..N per target.
 * Non-spatial comments (null/absent anchors) get no number; identical/overlapping anchors stay separate pins.
 */
export function numberedPins<T extends PinSource>(comments: readonly T[], targetId: string): Array<{ comment: T; pin: number }> {
  const out: Array<{ comment: T; pin: number }> = [];
  for (const comment of comments) {
    if (comment.targetId !== targetId || !hasFiniteAnchor(comment.anchorX, comment.anchorY)) continue;
    out.push({ comment, pin: out.length + 1 });
  }
  return out;
}
