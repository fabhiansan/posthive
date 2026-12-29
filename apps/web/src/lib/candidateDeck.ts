import type { CanvasDocument, CanvasNode, FieldManifest, ImageNode, OverrideEntry } from "posthive-canvas";
import { copyEntry, type CopyApply, type PhotoApply } from "@/lib/generateDesign";

// Generate Design (Step 7): the design a candidate would make, composed purely from the current deck and the candidate's text/photo choices.
// Keep uses the same function for the real change, so what a thumbnail shows is what Keep applies. Nothing here touches history, the autosave or a stored deck.

/** What a slide is made of: the revision's page and the layers Marketing may change on it. */
export interface CandidatePage {
  document: CanvasDocument;
  manifest: FieldManifest;
}
/** The two engine functions this needs (injected, like composeSlides does, so the engine stays lazily loaded). */
export interface CandidateOps {
  applyOverrides(base: CanvasDocument, manifest: FieldManifest, overrides: readonly OverrideEntry[]): CanvasDocument;
  setOverride(base: CanvasDocument, manifest: FieldManifest, overrides: readonly OverrideEntry[], entry: OverrideEntry): readonly OverrideEntry[];
}

/**
 * The whole-layer override of a photo: the layer as it shows now with ONLY its asset, fit and focal point changed (size, position,
 * paints and the design team's binding stay exactly as they are). Null when the layer is not an image.
 */
export function photoEntry(current: CanvasNode | undefined, p: Pick<PhotoApply, "nodeId" | "toAssetId" | "focalPoint" | "fit">): OverrideEntry | null {
  if (!current || current.type !== "image") return null;
  const node: ImageNode = { ...current, assetId: p.toAssetId, fit: p.fit };
  if (p.focalPoint) node.focalPoint = { x: p.focalPoint.x, y: p.focalPoint.y };
  else if ("focalPoint" in current) node.focalPoint = null; // no reliable focal point: never keep the previous photo's
  return { nodeId: p.nodeId, node };
}

/**
 * The override lists of every slide after the candidate's text and photos are applied, or null when a slide or layer cannot be found.
 * The input lists are never changed; a slide the candidate does not touch keeps its list (the same array).
 */
export function applyCopyToFields(
  pages: readonly CandidatePage[],
  fields: ReadonlyArray<readonly OverrideEntry[]>,
  apply: Pick<CopyApply, "targets" | "photos">,
  ops: CandidateOps,
): Array<readonly OverrideEntry[]> | null {
  let next = [...fields];
  const put = (slide: number, entry: (page: CandidatePage, list: readonly OverrideEntry[]) => OverrideEntry | null): boolean => {
    const page = pages[slide - 1] ?? pages[0];
    const list = next[slide - 1];
    if (!page || !list) return false;
    const made = entry(page, list);
    if (!made) return false;
    const changed = ops.setOverride(page.document, page.manifest, list, made);
    next = next.map((f, i) => (i === slide - 1 ? changed : f));
    return true;
  };
  for (const t of apply.targets) if (!put(t.slide, (_, list) => copyEntry(list.find((o) => o.nodeId === t.nodeId), t.nodeId, t.toText))) return null;
  for (const p of apply.photos ?? []) {
    if (!put(p.slide, (page, list) => photoEntry(ops.applyOverrides(page.document, page.manifest, list).nodes.find((n) => n.id === p.nodeId), p))) return null;
  }
  return next;
}
