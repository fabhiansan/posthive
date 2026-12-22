// Where an AI-generated image goes as a design's background, decided by plain data rules. No React, no Konva (types only), no I/O:
// the editors call these and then do the saving. Nothing here mutates its input.
import type { CanvasDocument, CanvasNode, ImageNode, OverrideEntry } from "posthive-canvas";

/** Marketing's changeable layers, as the revision's manifest lists them. */
export interface BackgroundManifest {
  fields: ReadonlyArray<{ nodeId: string; kind: "text" | "image" }>;
}

export type DesignerBackgroundTarget = { mode: "replace"; index: number; nodeId: string } | { mode: "insert"; index: number };

const coversArtboard = (n: CanvasNode, doc: CanvasDocument) =>
  n.x === 0 && n.y === 0 && n.width === doc.width && n.height === doc.height && n.rotation === 0;

/**
 * The designer's background: skip the leading root-level full-artboard rect/ellipse/path layers (a colour wash drawn as a shape), then
 * the next root layer is the background if it is a full-artboard image (replace its asset), else a new image goes in right there.
 */
export function resolveDesignerBackgroundTarget(doc: CanvasDocument): DesignerBackgroundTarget {
  let i = 0;
  while (i < doc.nodes.length) {
    const n = doc.nodes[i];
    if (n.parentId === null && (n.type === "rect" || n.type === "ellipse" || n.type === "path") && coversArtboard(n, doc)) i++;
    else break;
  }
  const n = doc.nodes[i];
  // A hidden or fully transparent image would show nothing after a replace, so it stays as an unrelated layer and a new one goes in.
  if (n && n.parentId === null && n.type === "image" && n.visible === true && n.opacity > 0 && coversArtboard(n, doc)) return { mode: "replace", index: i, nodeId: n.id };
  return { mode: "insert", index: i };
}

/** Replace builder: the same layer with another asset. Every other property (fit, name, permission, order) stays. */
export function replaceBackgroundAsset(doc: CanvasDocument, nodeId: string, assetId: string): CanvasDocument {
  return { ...doc, nodes: doc.nodes.map((n) => (n.id === nodeId && n.type === "image" ? ({ ...n, assetId } as ImageNode) : n)) };
}

/** Insert builder: a protected, full-artboard, cover-fit image at `index`. `nodeId` comes from the caller (the engine's newNodeId). */
export function insertBackgroundImage(doc: CanvasDocument, index: number, nodeId: string, assetId: string): CanvasDocument {
  const node: ImageNode = {
    id: nodeId,
    type: "image",
    name: "AI image",
    parentId: null,
    x: 0,
    y: 0,
    width: doc.width,
    height: doc.height,
    rotation: 0,
    opacity: 1,
    visible: true,
    permission: "protected",
    assetId,
    fit: "cover",
  };
  const nodes = [...doc.nodes];
  nodes.splice(Math.max(0, Math.min(index, nodes.length)), 0, node);
  return { ...doc, nodes };
}

/**
 * Marketing's background: the bottom-most layer of the revision that is a visible, root, full-artboard image Marketing may replace
 * (permission "image" and listed as an image field in the manifest). Layers Marketing added and its own changes are ignored: only the
 * revision's own document says what the background is.
 */
export function findEligibleMarketingBackground(baseDoc: CanvasDocument, manifest: BackgroundManifest): string | null {
  const imageFields = new Set(manifest.fields.filter((f) => f.kind === "image").map((f) => f.nodeId));
  const hit = baseDoc.nodes.find(
    (n) => imageFields.has(n.id) && n.type === "image" && n.visible === true && n.parentId === null && n.permission === "image" && coversArtboard(n, baseDoc),
  );
  return hit?.id ?? null;
}

/**
 * The next list of changes with `nodeId` showing `assetId`, or null when the layer is not an image change target (a text entry on it).
 * An entry that carries a whole layer keeps its other properties; the order of entries is kept; a new entry is the compact form.
 */
export function withBackgroundOverride(overrides: readonly OverrideEntry[], nodeId: string, assetId: string): OverrideEntry[] | null {
  const at = overrides.findIndex((o) => o.nodeId === nodeId);
  if (at < 0) return [...overrides, { nodeId, assetId }];
  const entry = overrides[at];
  let next: OverrideEntry;
  if ("assetId" in entry) next = { nodeId, assetId };
  else if ("node" in entry) {
    if (entry.node.type !== "image") return null;
    next = { nodeId, node: { ...entry.node, assetId } };
  } else return null; // a text entry
  return overrides.map((o, i) => (i === at ? next : o));
}
