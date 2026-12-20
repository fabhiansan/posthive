// Canvas Studio spatial overlay math (docs/comments/03 §6–§7): normalized review anchors map through the CanvasStage
// view to the artboard's rendered bounds, never through object-fit letterboxing or the browser viewport.
import type { CanvasStageView } from "posthive-canvas";
import { anchorToPoint, hasFiniteAnchor, isFiniteSize, isValidAnchor, numberedPins, type SpatialAnchor, type SpatialPoint, type SpatialRect, type SpatialSize } from "@/lib/spatialReview";
import type { StudioComment } from "./StudioComments";

export type PinProblem = "not-image" | "invalid-anchor" | "dimension-mismatch";

/** Review target pixels vs the current slide document: only a present positive mismatching pair blocks a pin. */
export function targetDimensionsMismatch(comment: Pick<StudioComment, "targetWidth" | "targetHeight">, size: SpatialSize | null | undefined): boolean {
  const width = comment.targetWidth;
  const height = comment.targetHeight;
  const hasTarget = typeof width === "number" && Number.isFinite(width) && width > 0 && typeof height === "number" && Number.isFinite(height) && height > 0;
  if (!hasTarget || !isFiniteSize(size)) return false;
  return width !== size.width || height !== size.height;
}

/** Why a spatial comment cannot be pinned here (null: ordinary comment, or a pin is mapped). */
export function pinProblem(comment: StudioComment, size?: SpatialSize | null): PinProblem | null {
  if (!hasFiniteAnchor(comment.anchorX, comment.anchorY)) return null;
  if (!isValidAnchor(comment.anchorX, comment.anchorY)) return "invalid-anchor";
  if (comment.targetKind !== "image") return "not-image";
  if (targetDimensionsMismatch(comment, size)) return "dimension-mismatch";
  return null;
}

/** The sidebar's explicit label for a spatial comment whose pin cannot be placed. */
export function pinUnavailableLabel(comment: StudioComment, size?: SpatialSize | null): string | null {
  switch (pinProblem(comment, size)) {
    case "dimension-mismatch":
      return "Mapping unavailable: slide size changed";
    case "not-image":
      return "Pin unavailable: target is not an image";
    case "invalid-anchor":
      return "Mapping unavailable: invalid position";
    default:
      return null;
  }
}

/**
 * Pins on one verified slide: only comments whose exact verified slideId is that slide, whose target is an image with
 * valid normalized anchors, and whose target size still matches the current slide. Numbered 1..N per review target by
 * the shared `numberedPins` helper (the same order as the comment list).
 */
export function slidePins(comments: readonly StudioComment[], slideId: string, size?: SpatialSize | null): Array<{ comment: StudioComment; pin: number }> {
  const onSlide = comments.filter((c) => c.slideId === slideId && hasFiniteAnchor(c.anchorX, c.anchorY) && pinProblem(c, size) === null);
  const targetIds = [...new Set(onSlide.map((c) => c.targetId))];
  if (targetIds.length <= 1) return numberedPins(onSlide, targetIds[0] ?? "");
  const pinOf = new Map<string, number>();
  for (const targetId of targetIds) for (const p of numberedPins(onSlide, targetId)) pinOf.set(p.comment.id, p.pin);
  return onSlide.map((comment) => ({ comment, pin: pinOf.get(comment.id)! }));
}

/** Whether any current slide has at least one pin that can actually be placed (Hide/Show control availability). */
export function hasMappablePins(comments: readonly StudioComment[], slideIds: readonly string[], slideSizes?: readonly SpatialSize[]): boolean {
  return slideIds.some((slideId, i) => slidePins(comments, slideId, slideSizes?.[i]).length > 0);
}

/** The artboard content rect in the stage host's CSS pixels. */
export function canvasContentRect(doc: SpatialSize, view: CanvasStageView): SpatialRect {
  return { left: view.x, top: view.y, width: doc.width * view.scale, height: doc.height * view.scale };
}

/** Normalized anchor -> point in stage host CSS pixels, through the live CanvasStage view. */
export function anchorPointInCanvasView(anchor: SpatialAnchor, doc: SpatialSize, view: CanvasStageView): SpatialPoint | null {
  if (!Number.isFinite(view.scale) || !Number.isFinite(view.x) || !Number.isFinite(view.y)) return null;
  return anchorToPoint(anchor, canvasContentRect(doc, view));
}
