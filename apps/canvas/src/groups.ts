/**
 * Pure group transforms: subtree queries and whole-subtree move/rotate/scale/reorder.
 * No relative coordinates: a node's x/y stays the absolute top-left of its box, rotation clockwise
 * about that corner, and a clip's rotation clockwise about its box centre (document.ts). Every
 * operation is pure and holds results to LIMITS, but a group gesture that would breach a limit is
 * refused whole (GROUP_LIMIT), never clamped — clamping would tear the group apart.
 */

import { LIMITS } from "./limits";
import { clamp, nodeById, round2, type CanvasDocument, type CanvasNode, type ClipShape } from "./document";

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** id plus every descendant (by parentId), in document order. An unknown id gives []. */
export function subtreeIds(doc: CanvasDocument, id: string): string[] {
  const inTree = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const n of doc.nodes) {
      if (n.parentId !== null && inTree.has(n.parentId) && !inTree.has(n.id)) {
        inTree.add(n.id);
        grew = true;
      }
    }
  }
  return doc.nodes.filter((n) => inTree.has(n.id)).map((n) => n.id);
}

/** The box enclosing every non-group descendant's rotated AABB; a group with none falls back to its stored box. Null when id is not a group. */
export function groupBounds(doc: CanvasDocument, id: string): Bounds | null {
  const group = nodeById(doc, id);
  if (!group || group.type !== "group") return null;
  const inTree = new Set(subtreeIds(doc, id));
  let box: Bounds | null = null;
  for (const n of doc.nodes) {
    if (!inTree.has(n.id) || n.type === "group") continue;
    box = box ? union(box, rotatedAABB(n)) : rotatedAABB(n);
  }
  return box ?? { x: group.x, y: group.y, width: group.width, height: group.height };
}

function rotatedAABB(n: CanvasNode): Bounds {
  const r = (n.rotation * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [dx, dy] of [[0, 0], [n.width, 0], [n.width, n.height], [0, n.height]] as const) {
    const px = c * dx - s * dy;
    const py = s * dx + c * dy;
    minX = Math.min(minX, px);
    minY = Math.min(minY, py);
    maxX = Math.max(maxX, px);
    maxY = Math.max(maxY, py);
  }
  return { x: round2(n.x + minX), y: round2(n.y + minY), width: round2(maxX - minX), height: round2(maxY - minY) };
}

const union = (a: Bounds, b: Bounds): Bounds => {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: round2(Math.max(a.x + a.width, b.x + b.width) - x), height: round2(Math.max(a.y + a.height, b.y + b.height) - y) };
};

/** True when any node of the subtree (the group included) or any of its clips is turned: rotation outside whole turns of 360°. */
export function subtreeHasRotation(doc: CanvasDocument, id: string): boolean {
  const turns = (r: number) => ((r % 360) + 360) % 360;
  const inTree = new Set(subtreeIds(doc, id));
  for (const n of doc.nodes) {
    if (!inTree.has(n.id)) continue;
    if (turns(n.rotation) !== 0) return true;
    if (n.type === "group" && n.clip?.rotation !== undefined && turns(n.clip.rotation) !== 0) return true;
  }
  return false;
}

export interface GroupTransform {
  /** Original pivot, e.g. the old group-bounds centre. */
  pivot: { x: number; y: number };
  /** Applied after scale and rotate. */
  translateX?: number;
  translateY?: number;
  /** Degrees, clockwise. */
  rotate?: number;
  scaleX?: number;
  scaleY?: number;
}

export type GroupOpError = { error: "GROUP_NOT_FOUND" | "GROUP_EMPTY" | "GROUP_SHEAR" | "GROUP_LIMIT" };

interface Frame {
  pivot: { x: number; y: number };
  tx: number;
  ty: number;
  rot: number;
  sx: number;
  sy: number;
  /** min(sx, sy), for corner radii. */
  mn: number;
  /** sqrt(sx·sy), for stroke widths. */
  sw: number;
  c: number;
  s: number;
}

/** p' = pivot + t + R(rotate)·S(sx,sy)·(p − pivot), clockwise about the pivot (y-down coordinates). */
const affinePoint = (x: number, y: number, f: Frame) => {
  const dx = f.sx * (x - f.pivot.x);
  const dy = f.sy * (y - f.pivot.y);
  return { x: round2(f.pivot.x + f.tx + f.c * dx - f.s * dy), y: round2(f.pivot.y + f.ty + f.s * dx + f.c * dy) };
};

const inRange = (v: number, r: { min: number; max: number }) => Number.isFinite(v) && v >= r.min && v <= r.max;

function scaledClip(clip: ClipShape, f: Frame): ClipShape {
  const centre = affinePoint(clip.x + clip.width / 2, clip.y + clip.height / 2, f);
  const width = round2(clip.width * f.sx);
  const height = round2(clip.height * f.sy);
  const turned = round2((clip.rotation ?? 0) + f.rot);
  return {
    ...clip,
    x: round2(centre.x - width / 2),
    y: round2(centre.y - height / 2),
    width,
    height,
    ...(turned !== 0 && { rotation: turned }),
    ...(clip.radius !== undefined && { radius: clamp(round2(clip.radius * f.mn), 0, LIMITS.size.max) }),
  };
}

function scaledNode(n: CanvasNode, f: Frame): CanvasNode {
  const at = affinePoint(n.x, n.y, f);
  const next = { ...n, x: at.x, y: at.y, rotation: round2(n.rotation + f.rot), width: round2(n.width * f.sx), height: round2(n.height * f.sy) } as CanvasNode;
  if (next.type === "text") next.fontSize = clamp(round2(next.fontSize * f.sy), LIMITS.text.fontSize.min, LIMITS.text.fontSize.max);
  if (next.strokeWidth !== undefined) next.strokeWidth = clamp(round2(next.strokeWidth * f.sw), LIMITS.strokeWidth.min, LIMITS.strokeWidth.max);
  if (next.strokes) next.strokes = next.strokes.map((st) => ({ ...st, width: clamp(round2(st.width * f.sw), LIMITS.strokeWidth.min, LIMITS.strokeWidth.max) }));
  if (next.cornerRadius !== undefined) next.cornerRadius = clamp(round2(next.cornerRadius * f.mn), LIMITS.cornerRadius.min, LIMITS.cornerRadius.max);
  if (next.type === "group" && next.clip) next.clip = scaledClip(next.clip, f);
  return next;
}

// shortcut: shadow offsets are not scaled or rotated (they would need the same affine), nor are
// gradient points re-fitted — gradients are normalized to the box, which scales with it.
/**
 * Applies one affine gesture to a whole subtree (the group, every descendant and every clip), computed exactly and
 * checked against LIMITS. Any result outside the position, size or rotation limits refuses the WHOLE gesture
 * (GROUP_LIMIT): never clamped. A non-uniform scale of turned content is a shear (GROUP_SHEAR). An empty group
 * still moves: its own stored box is transformed, so Inspector-created groups stay movable; GROUP_EMPTY is
 * therefore never returned, and an unknown or non-group id is GROUP_NOT_FOUND.
 */
export function transformSubtree(doc: CanvasDocument, id: string, op: GroupTransform): CanvasDocument | GroupOpError {
  const group = nodeById(doc, id);
  if (!group || group.type !== "group") return { error: "GROUP_NOT_FOUND" };
  const tx = op.translateX ?? 0;
  const ty = op.translateY ?? 0;
  const rot = op.rotate ?? 0;
  const sx = op.scaleX ?? 1;
  const sy = op.scaleY ?? 1;
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx <= 0 || sy <= 0) return { error: "GROUP_LIMIT" };
  if (Math.abs(sx - sy) > 1e-9 && subtreeHasRotation(doc, id)) return { error: "GROUP_SHEAR" };
  if (tx === 0 && ty === 0 && rot === 0 && sx === 1 && sy === 1) return doc;

  const r = (rot * Math.PI) / 180;
  const f: Frame = { pivot: op.pivot, tx, ty, rot, sx, sy, mn: Math.min(sx, sy), sw: Math.sqrt(sx * sy), c: Math.cos(r), s: Math.sin(r) };
  const inTree = new Set(subtreeIds(doc, id));
  const nodes: CanvasNode[] = [];
  for (const n of doc.nodes) {
    if (!inTree.has(n.id)) {
      nodes.push(n);
      continue;
    }
    const next = scaledNode(n, f);
    if (!inRange(next.x, LIMITS.position) || !inRange(next.y, LIMITS.position) || !inRange(next.width, LIMITS.size) || !inRange(next.height, LIMITS.size) || !inRange(next.rotation, LIMITS.rotation))
      return { error: "GROUP_LIMIT" };
    nodes.push(next);
  }
  return { ...doc, nodes };
}

/** Translates a whole subtree; a thin transformSubtree with no scale or rotate. */
export function moveSubtree(doc: CanvasDocument, id: string, dx: number, dy: number): CanvasDocument | GroupOpError {
  return transformSubtree(doc, id, { pivot: { x: 0, y: 0 }, translateX: dx, translateY: dy });
}

/**
 * Moves a group's whole subtree one sibling block toward the front ("up", the array's end) or the back ("down"),
 * over the nearest sibling in document order, keeping the order inside both blocks. A leaf moves over the next
 * sibling's whole block, so it never lands inside a group's span; at either end it is a no-op.
 */
export function reorderSubtree(doc: CanvasDocument, id: string, dir: "up" | "down"): CanvasDocument {
  const inTree = new Set(subtreeIds(doc, id));
  const group = nodeById(doc, id);
  if (!group || inTree.size === 0) return doc;
  const positions = doc.nodes.flatMap((n, i) => (inTree.has(n.id) ? [i] : []));
  const blockStart = positions[0];
  const blockEnd = positions[positions.length - 1];
  const siblings = doc.nodes.filter((n) => n.parentId === group.parentId && !inTree.has(n.id)); // first-occurrence order
  const first = (sibId: string) => doc.nodes.findIndex((n) => n.id === sibId);
  let anchor: string | undefined;
  for (const sib of siblings) {
    const at = first(sib.id);
    if (dir === "up" ? at > blockEnd : at < blockStart) {
      anchor = sib.id;
      if (dir === "up") break; // nearest toward the front is the first such sibling
    }
  }
  if (!anchor) return doc;

  const anchorTree = new Set(subtreeIds(doc, anchor));
  const moved = doc.nodes.filter((n) => inTree.has(n.id));
  const rest = doc.nodes.filter((n) => !inTree.has(n.id));
  let at: number;
  if (dir === "up") {
    at = rest.length;
    for (let i = rest.length - 1; i >= 0; i--)
      if (anchorTree.has(rest[i].id)) {
        at = i + 1;
        break;
      }
  } else {
    at = rest.findIndex((n) => anchorTree.has(n.id));
    if (at < 0) at = rest.length;
  }
  const nodes = [...rest.slice(0, at), ...moved, ...rest.slice(at)];
  // Only rewrite the document when the order really changed, so a no-op stays out of the undo stack.
  const same = nodes.length === doc.nodes.length && nodes.every((n, i) => n.id === doc.nodes[i].id);
  return same ? doc : { ...doc, nodes };
}
