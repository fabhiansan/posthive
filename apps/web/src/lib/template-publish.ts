import type { CanvasDocument } from "posthive-canvas";
import { isCanvasDeck, type Design } from "./canvas";

// The rules of the Publish Template page (/templates/[id]/publish). No React, no requests.

/** What Marketing may change in a design, counted from the layers' own permission (all slides of a deck). */
export interface PermissionCounts {
  text: number;
  image: number;
  /** Every other layer: protected, so Marketing sees it and cannot change it. */
  locked: number;
  layers: number;
  slides: number;
  width: number;
  height: number;
}

export function permissionCounts(document: Design["document"]): PermissionCounts {
  const docs: CanvasDocument[] = isCanvasDeck(document) ? document.slides : [document];
  const nodes = docs.flatMap((d) => d.nodes);
  const text = nodes.filter((n) => n.permission === "text").length;
  const image = nodes.filter((n) => n.permission === "image").length;
  return { text, image, locked: nodes.length - text - image, layers: nodes.length, slides: docs.length, width: docs[0].width, height: docs[0].height };
}

/** True when the design has saved changes (or no revision yet): publishing the template then makes a new revision first. */
export const needsRevision = (d: Pick<Design, "version" | "latestRevision">): boolean => d.latestRevision === null || d.latestRevision.designVersion !== d.version;

/** The revision Marketing will get: the latest one, or the next when the design has saved changes. null: no Canvas design. */
export function revisionToPublish(d: Pick<Design, "version" | "latestRevision"> | null): number | null {
  if (!d) return null;
  if (!d.latestRevision) return 1;
  return d.latestRevision.number + (needsRevision(d) ? 1 : 0);
}

export const releaseType = (revision: number | null): "First publication" | "Update" => (revision !== null && revision > 1 ? "Update" : "First publication");

/** The three real calls of a publish, in order; the dialog shows one line each and the bar counts the finished ones. */
export const PUBLISH_STEPS = ["Checking the design", "Publishing the revision", "Making it visible to Marketing"] as const;
