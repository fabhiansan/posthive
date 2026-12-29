/**
 * CanvasDocument v1: the engine-independent design document. Konva's stage JSON is never stored.
 * Paint order is array order (first = bottom). A node's x/y/rotation are those of its top-left corner.
 *
 * The API holds a strict zod schema for this shape (apps/api/src/lib/canvas.ts). KEEP THE TWO IDENTICAL, the
 * way the web's contentTypes.ts mirrors the API's: every number they share lives in limits.ts, and a test
 * on the API side fails when they drift.
 *
 * All operations are pure: they return a new document and never change the one they are given. Every
 * change to a layer goes through updateNode, which holds each field to LIMITS, so the editor cannot
 * produce a document the server would refuse.
 */

import { LIMITS } from "./limits";

// Render helpers live beside the schema so the web's SVG preview shares them through the package entry (index.ts exports this file).
export * from "./paint";
export * from "./pathData";

export const SCHEMA_VERSION = 1;
export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 8;

/** Who may change a layer when Marketing edits a published design. A new layer is "protected"; the designer sets the rest in the Inspector ("Marketing access"). */
export type Permission = "protected" | "text" | "image";

export interface Shadow {
  color: string;
  blur: number;
  offsetX: number;
  offsetY: number;
  opacity: number;
}

/** A node blend mode; absence means normal. */
export type BlendMode = (typeof LIMITS.blendModes)[number];

export interface GradientStop {
  /** 0..1, non-decreasing along the list (duplicates allowed). */
  position: number;
  color: string;
  /** 0..1, multiplied with the paint's opacity at render. */
  opacity: number;
}
/** A point in a layer's box: x by width, y by height. May lie outside 0..1. */
export interface PaintPoint {
  x: number;
  y: number;
}
export interface SolidPaint {
  type: "solid";
  color: string;
  opacity?: number;
}
export interface LinearGradientPaint {
  type: "linear-gradient";
  stops: GradientStop[];
  start: PaintPoint;
  end: PaintPoint;
  opacity?: number;
}
export interface RadialGradientPaint {
  type: "radial-gradient";
  stops: GradientStop[];
  center: PaintPoint;
  /** Normalized to the layer's longer side. */
  radius: number;
  opacity?: number;
}
export type Paint = SolidPaint | LinearGradientPaint | RadialGradientPaint;
export interface StrokePaint {
  paint: Paint;
  width: number;
  /** Only the centre is drawn; inside and outside are not supported. */
  align?: "center";
}

interface NodeBase {
  id: string;
  name: string;
  parentId: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  permission: Permission;
  /**
   * Legacy single solid paint. `fill` and `fills` are never both present (nor `stroke`/`strokeWidth` and `strokes`); limitPatch
   * keeps that, and stores one opaque solid as the legacy field. `fills: []` / `strokes: []` mean "explicitly nothing".
   * Image and group layers carry no fills or strokes arrays. Paint order is array order (first = bottom): fills, then strokes.
   */
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  fills?: Paint[];
  strokes?: StrokePaint[];
  blendMode?: BlendMode;
  cornerRadius?: number;
  shadow?: Shadow;
}

export interface RectNode extends NodeBase {
  type: "rect";
}
export interface EllipseNode extends NodeBase {
  type: "ellipse";
}
/**
 * A clip region in absolute artboard coordinates, protected metadata (the editor never edits it, so NodePatch has no clip).
 * With `path` (0..1000 box, stretched to width x height) the clip is that shape, else a rectangle with optional `radius`.
 * `rotation` turns it clockwise about the centre of its box. Mirrored by clipShape in apps/api/src/lib/canvas.ts.
 */
export interface ClipShape {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  radius?: number;
  path?: string;
  fillRule?: "nonzero" | "evenodd";
}
export interface GroupNode extends NodeBase {
  type: "group";
  /** Clips the group's descendants; nested clips compose. */
  clip?: ClipShape;
}

/** The Marketing copy fields a text layer may be bound to (Generate Design). Binding is the designer's: Marketing never changes it. */
export const MARKETING_BINDINGS = ["field_headline", "field_body", "field_desc"] as const;
export type MarketingBinding = (typeof MARKETING_BINDINGS)[number];

/** The one binding an image layer may carry (Generate Design): the photo AI may replace. Designer's too; at most one per page. */
export const PHOTO_BINDINGS = ["field_photo"] as const;
export type PhotoBinding = (typeof PHOTO_BINDINGS)[number];

export interface TextNode extends NodeBase {
  type: "text";
  text: string;
  /** Which Copywriting field fills this layer. Unset = none. Metadata only: never changes how the layer is drawn. */
  marketingBinding?: MarketingBinding | null;
  /** The designer's character limit for the text (UTF-16 `.length`, 1..LIMITS.text.length). Unset = no limit of its own. */
  maxChars?: number | null;
  fontFamily: string;
  fontSize: number;
  fontStyle: string; // a CSS font-weight
  align: "left" | "center" | "right";
  lineHeight: number;
  letterSpacing: number;
}

export interface ImageNode extends NodeBase {
  type: "image";
  assetId: string;
  /** `field_photo` = the layer AI may fill with one of the post's photos. Unset = none (every older image). Metadata only: never changes how the layer is drawn. */
  marketingBinding?: PhotoBinding | null;
  // "contain" shows the whole image inside the layer's box (containCrop); "cover" fills the box and crops (coverCrop). The designer picks it
  // in the Inspector ("Fit"); Marketing cannot change it, so a replacement image keeps the fit the designer chose.
  fit: "cover" | "contain";
  /** Smart Crop: where the subject is in the image, 0..1 each way. A "cover" crop centres on it (kept inside the image); unset = centred. "contain" ignores it. */
  focalPoint?: FocalPoint | null;
}

export interface FocalPoint {
  x: number;
  y: number;
}

/** A vector shape. `path` is SVG path data in a 0..1000 box, drawn stretched to width x height. */
export interface PathNode extends NodeBase {
  type: "path";
  path: string;
  fillRule?: "nonzero" | "evenodd";
}

/** Path data: absolute or relative commands but no arcs, starting with M; mirrored by apps/api/src/lib/canvas.ts. */
export const PATH_DATA = /^M[MmLlHhVvCcSsQqTtZz0-9 ,.\-+eE]*$/;

export type CanvasNode = RectNode | EllipseNode | TextNode | ImageNode | GroupNode | PathNode;
export type NodeType = CanvasNode["type"];

export interface CanvasDocument {
  schemaVersion: 1;
  width: number;
  height: number;
  background: { color: string };
  nodes: CanvasNode[];
  /** Clips every layer (not the background). */
  clip?: ClipShape;
  /** Generic metadata for future import adapters. */
  source?: { kind: string; ref?: string; importedAt?: string };
}

type Editable<T> = Omit<T, "id" | "type">;
// Omit first, then intersect: TextNode & ImageNode alone have clashing `type` literals and collapse to never.
/** Any field a node may carry; used to change one or several of them at once. */
// Text and image bindings are different unions: intersected they would collapse to null, so the key is widened here (limitPatch keeps each type to its own).
export type NodePatch = Partial<Omit<Editable<TextNode>, "marketingBinding"> & Omit<Editable<ImageNode>, "marketingBinding"> & Editable<PathNode>> & { marketingBinding?: MarketingBinding | PhotoBinding | null };

export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));

// Control characters (C0, DEL, C1) never belong in a name.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;
// What cannot be stored at all: NUL (PostgreSQL jsonb refuses it) and unpaired surrogates (not valid UTF-8).
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Cuts to `max` UTF-16 units without leaving half an emoji at the end. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s;
  const last = s.charCodeAt(max - 1);
  return s.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * A design or layer name: what cannot be stored is removed, control characters become spaces, the ends are
 * trimmed, and it is cut to `max`. Returns null when nothing is left. Names are the only strings the editor
 * trims; text content never is.
 */
export function cleanName(raw: string, max: number = LIMITS.nodeName.max): string | null {
  const name = cut(raw.replace(UNSTORABLE, "").replace(CONTROL, " ").trim(), max).trim();
  return name === "" ? null : name;
}

/**
 * Text content exactly as typed: spaces, tabs, blank lines and line endings all stay, and so does empty text.
 * Only what cannot be stored is removed, and the length cap is applied last.
 */
export function cleanText(raw: string, max: number = LIMITS.text.length): string {
  return cut(raw.replace(UNSTORABLE, ""), max);
}

/** Characters of text across the whole design. */
export const textTotal = (doc: CanvasDocument): number => doc.nodes.reduce((sum, n) => sum + (n.type === "text" ? n.text.length : 0), 0);

/**
 * How long this text layer's text may be: what it already holds plus what is left of the design's text
 * budget, never more than one layer may have, and never less than it holds now. So editing or shortening a
 * long text near the budget never cuts it, and the textarea's maxLength is this number.
 */
export function textRoom(doc: CanvasDocument, id: string): number {
  const node = nodeById(doc, id);
  if (node?.type !== "text") return 0;
  const current = node.text.length;
  const remaining = Math.max(0, LIMITS.totalText - textTotal(doc));
  return Math.max(current, Math.min(LIMITS.text.length, current + remaining));
}

/** A layer Marketing may change once the design is published, and what they may change in it. */
export interface EditableField {
  nodeId: string;
  kind: "text" | "image";
}

/** An editable layer that is not shown, so it cannot be published. `group` names the hidden group that hides it (null: the layer itself is hidden). */
export interface HiddenEditable {
  nodeId: string;
  name: string;
  group: string | null;
}

/**
 * The layers Marketing may change (a text layer set to "text", an image layer set to "image"), in paint order, and
 * the editable layers that are hidden. A layer is shown only if it and every group above it is visible, so an editable
 * child of a hidden group counts as hidden. Everything else, shapes and groups included, is protected by absence.
 *
 * MIRRORED by buildManifest in apps/api/src/lib/canvas.ts (the server derives the stored manifest from this same rule):
 * KEEP IDENTICAL; the API test compares the two.
 */
export function editableLayers(doc: CanvasDocument): { fields: EditableField[]; hidden: HiddenEditable[] } {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const fields: EditableField[] = [];
  const hidden: HiddenEditable[] = [];
  for (const n of doc.nodes) {
    const kind = n.type === "text" && n.permission === "text" ? "text" : n.type === "image" && n.permission === "image" ? "image" : null;
    if (!kind) continue;
    // null = shown. Otherwise the hiding group's name, or "" for the layer itself. A parent chain that is broken or never ends fails closed (hidden).
    let by: string | null = null;
    if (!n.visible) by = "";
    else {
      let at: CanvasNode = n;
      for (let steps = 0; at.parentId !== null; steps++) {
        const parent = byId.get(at.parentId);
        if (!parent || steps >= byId.size) {
          by = "";
          break;
        }
        if (!parent.visible) {
          by = parent.name;
          break;
        }
        at = parent;
      }
    }
    if (by === null) fields.push({ nodeId: n.id, kind });
    else hidden.push({ nodeId: n.id, name: n.name, group: by === "" ? null : by });
  }
  return { fields, hidden };
}

// ── Marketing's overrides (phase 5) ─────────────────────────────────────────
// A Marketing design is a published revision plus a list of overrides: the new text of a text layer, the asset that
// replaces an image layer's image, or the whole layer as Marketing left it (its text, typography, colour, fit, position and
// size, set in the Inspector). The revision's manifest says which layers may be changed; the API checks a whole-layer
// override property by property, so a protected layer, a layer's structure and the design team's Marketing access stay out
// of reach. The effective document is composed here, in memory, each time it is drawn or exported, and never stored.

/** One changed field. */
export type OverrideEntry = { nodeId: string; text: string } | { nodeId: string; assetId: string } | { nodeId: string; node: CanvasNode };

/** The layers Marketing may change in one published revision (apps/api/src/lib/canvas.ts derives and stores it). */
export interface FieldManifest {
  schemaVersion: 1;
  fields: EditableField[];
}

/** The same value, key order aside: a stored layer and an edited one are the same layer. */
const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
};

/** Paints and blend mode are the design team's: a whole-layer override of Marketing must leave them exactly as published. */
const samePaints = (a: CanvasNode, b: CanvasNode): boolean => a.blendMode === b.blendMode && sameValue(a.fills, b.fills) && sameValue(a.strokes, b.strokes);

/** The binding and the character limit are the design team's too (null and absent are the same). Callers have checked both are the same type. */
const sameMeta = (a: CanvasNode, b: CanvasNode): boolean =>
  a.type === "text" && b.type === "text"
    ? (a.marketingBinding ?? null) === (b.marketingBinding ?? null) && (a.maxChars ?? null) === (b.maxChars ?? null)
    : a.type !== "image" || b.type !== "image" || (a.marketingBinding ?? null) === (b.marketingBinding ?? null);

const sameEntry = (a: OverrideEntry, b: OverrideEntry): boolean =>
  a.nodeId === b.nodeId &&
  ("text" in a ? "text" in b && a.text === b.text : "assetId" in a ? "assetId" in b && a.assetId === b.assetId : "node" in b && sameValue(a.node, b.node));


/** Two override lists hold the same entries in the same order. */
export const sameOverrides = (a: readonly OverrideEntry[], b: readonly OverrideEntry[]): boolean => a.length === b.length && a.every((x, i) => sameEntry(x, b[i]));

/**
 * The revision's document with the overrides applied: `text` on a text layer, `assetId` on an image layer, or the whole
 * layer as it was left (only a layer the manifest lists, of that kind, and never another layer's id). An entry for anything
 * else (a missing layer, a shape, a protected layer, the wrong kind) is ignored, so even a damaged stored list cannot move
 * or restyle a locked layer. Never changes `base`; returns it itself when nothing applies. A layer's height is left alone:
 * a text layer grows to its text when drawn (a whole-layer override carries the height the editor gave it).
 */
export function applyOverrides(base: CanvasDocument, manifest: FieldManifest, overrides: readonly OverrideEntry[]): CanvasDocument {
  if (overrides.length === 0) return base;
  const kinds = new Map(manifest.fields.map((f) => [f.nodeId, f.kind])); // Maps, not objects: "__proto__" must find nothing
  const entries = new Map(overrides.map((o) => [o.nodeId, o]));
  let changed = false;
  const nodes = base.nodes.map((n) => {
    const o = entries.get(n.id);
    const kind = kinds.get(n.id);
    if (!o || !kind || kind !== n.type) return n;
    if ("text" in o && n.type === "text" && o.text !== n.text) {
      changed = true;
      return { ...n, text: o.text };
    }
    if ("assetId" in o && n.type === "image" && o.assetId !== n.assetId) {
      changed = true;
      return { ...n, assetId: o.assetId };
    }
    if ("node" in o && o.node.id === n.id && o.node.type === n.type && samePaints(o.node, n) && sameMeta(o.node, n)) {
      changed = true;
      return o.node;
    }
    return n;
  });
  return changed ? { ...base, nodes } : base;
}

/**
 * The normal form of an override list, the one the server stores: only valid entries (the layer is in the manifest, of that
 * kind and really of that type), one per layer (the last wins), none equal to the base value, in the manifest's order.
 * The editor only ever makes valid entries, so for those this agrees with the server's validateOverrides (a test checks).
 */
export function normalizeOverrides(base: CanvasDocument, manifest: FieldManifest, overrides: readonly OverrideEntry[]): OverrideEntry[] {
  const nodes = new Map(base.nodes.map((n) => [n.id, n]));
  const latest = new Map(overrides.map((o) => [o.nodeId, o]));
  const out: OverrideEntry[] = [];
  for (const field of manifest.fields) {
    const o = latest.get(field.nodeId);
    const n = nodes.get(field.nodeId);
    if (!o || !n || field.kind !== n.type) continue;
    if ("text" in o) {
      if (n.type === "text" && o.text !== n.text) out.push({ nodeId: n.id, text: o.text });
    } else if ("assetId" in o) {
      if (n.type === "image" && o.assetId !== n.assetId) out.push({ nodeId: n.id, assetId: o.assetId });
    } else if (o.node.id === n.id && o.node.type === n.type && samePaints(o.node, n) && sameMeta(o.node, n) && !sameValue(o.node, n)) out.push(o);
  }
  return out;
}

/**
 * Sets one field and returns the new list, or the SAME list when nothing changes (so a no-op is never an undo step).
 * Text is kept exactly as typed, like a designer's, and cut to what the design's text budget leaves (textRoom), so the
 * server never refuses what the editor made. Setting a field back to its base value removes its override.
 */
export function setOverride(base: CanvasDocument, manifest: FieldManifest, overrides: readonly OverrideEntry[], entry: OverrideEntry): readonly OverrideEntry[] {
  const room = "text" in entry ? textRoom(applyOverrides(base, manifest, overrides), entry.nodeId) : 0;
  const next = "text" in entry ? { nodeId: entry.nodeId, text: cleanText(entry.text, room) } : entry;
  const list = normalizeOverrides(base, manifest, [...overrides.filter((o) => o.nodeId !== entry.nodeId), next]);
  return sameOverrides(list, overrides) ? overrides : list;
}

/** Puts one field back to the revision's value: the same list when it was not overridden. */
export const clearOverride = (overrides: readonly OverrideEntry[], nodeId: string): readonly OverrideEntry[] =>
  overrides.some((o) => o.nodeId === nodeId) ? overrides.filter((o) => o.nodeId !== nodeId) : overrides;

export function createDocument(): CanvasDocument {
  // A square social post.
  return { schemaVersion: SCHEMA_VERSION, width: 1080, height: 1080, background: { color: "#FFFFFF" }, nodes: [] };
}

export function newNodeId(): string {
  // randomUUID exists only in secure contexts (https, localhost); an http preview host falls back.
  return globalThis.crypto?.randomUUID?.() ?? `n${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

export function nodeById(doc: CanvasDocument, id: string | null): CanvasNode | undefined {
  return id === null ? undefined : doc.nodes.find((n) => n.id === id);
}

const LABEL: Record<NodeType, string> = { rect: "Rectangle", ellipse: "Ellipse", text: "Text", image: "Image", group: "Group", path: "Path" };

function nextName(doc: CanvasDocument, type: NodeType): string {
  const taken = new Set(doc.nodes.map((n) => n.name));
  for (let i = doc.nodes.filter((n) => n.type === type).length + 1; ; i++) {
    const name = `${LABEL[type]} ${i}`;
    if (!taken.has(name)) return name;
  }
}

const centered = (doc: CanvasDocument, width: number, height: number) => ({
  x: round2((doc.width - width) / 2),
  y: round2((doc.height - height) / 2),
});

const base = (doc: CanvasDocument, type: NodeType, width: number, height: number) => ({
  id: newNodeId(),
  name: nextName(doc, type),
  parentId: null,
  ...centered(doc, width, height),
  width,
  height,
  rotation: 0,
  opacity: 1,
  visible: true,
  permission: "protected" as const,
});

// At least 1px, so a tiny artboard still gets a layer the server accepts.
const side = (doc: CanvasDocument) => Math.max(LIMITS.size.min, Math.round(Math.min(doc.width, doc.height) * 0.3));

export function createShape(doc: CanvasDocument, type: "rect" | "ellipse"): RectNode | EllipseNode {
  const s = side(doc);
  return { ...base(doc, type, s, s), type, fill: "#FFD43B" };
}

export function estimateTextHeight(node: Pick<TextNode, "text" | "fontSize" | "lineHeight">): number {
  // shortcut: counts only the line breaks you type, not wrapping; Konva wraps by itself, and nothing reads this height yet.
  const height = round2(node.fontSize * node.lineHeight * Math.max(1, node.text.split("\n").length));
  return clamp(height, LIMITS.size.min, LIMITS.size.max); // 5,000 line breaks at 1000px would otherwise be 15 million
}

export function createText(doc: CanvasDocument): TextNode {
  const text = { text: "Your text here", fontSize: 72, lineHeight: 1.2 };
  const width = Math.max(LIMITS.size.min, Math.round(doc.width * 0.6));
  return {
    ...base(doc, "text", width, estimateTextHeight(text)),
    type: "text",
    ...text,
    fontFamily: "Inter",
    fontStyle: "600",
    align: "left",
    letterSpacing: 0,
    fill: "#282202",
  };
}

/** An image layer for an imported asset, shown as large as fits in 60% of the artboard, keeping its proportions. */
export function createImage(doc: CanvasDocument, asset: { id: string; width: number; height: number; name?: string }): ImageNode {
  const w = Math.max(1, asset.width);
  const h = Math.max(1, asset.height);
  const scale = Math.min((doc.width * 0.6) / w, (doc.height * 0.6) / h);
  const width = clamp(Math.round(w * scale), LIMITS.size.min, LIMITS.size.max);
  const height = clamp(Math.round(h * scale), LIMITS.size.min, LIMITS.size.max);
  const node: ImageNode = { ...base(doc, "image", width, height), type: "image", assetId: asset.id, fit: "cover" };
  const name = asset.name ? cleanName(asset.name) : null;
  if (name) node.name = name;
  return node;
}

/** Why this layer cannot be added, or null when it can. Ask before uploading or creating anything for it. */
export function canAdd(doc: CanvasDocument, node: CanvasNode): string | null {
  if (doc.nodes.length >= LIMITS.nodes) return `A design can have up to ${LIMITS.nodes} layers.`;
  if (node.type === "text" && textTotal(doc) + node.text.length > LIMITS.totalText) return "This design has reached its text limit.";
  const have = paintTotals(doc.nodes);
  const add = paintTotals([node]);
  if (have.paints + add.paints > LIMITS.totalPaints || have.stops + add.stops > LIMITS.totalGradientStops) return "This design has reached its paint limit.";
  return null;
}

/** Fills + strokes, and gradient stops, across layers: what the document budget (LIMITS.totalPaints, totalGradientStops) counts. A legacy fill/stroke is one paint. */
export function paintTotals(nodes: readonly CanvasNode[]): { paints: number; stops: number } {
  let paints = 0;
  let stops = 0;
  for (const n of nodes) {
    paints += (n.fills !== undefined ? n.fills.length : n.fill !== undefined ? 1 : 0) + (n.strokes !== undefined ? n.strokes.length : n.stroke !== undefined ? 1 : 0);
    const all = [...(n.fills ?? []), ...(n.strokes ?? []).map((s) => s.paint)];
    for (const p of all) if (p.type !== "solid") stops += p.stops.length;
  }
  return { paints, stops };
}

export function addNode(doc: CanvasDocument, node: CanvasNode): CanvasDocument {
  return canAdd(doc, node) === null ? { ...doc, nodes: [...doc.nodes, node] } : doc;
}

// ── What a patch may change ─────────────────────────────────────────────────

const SKIP = Symbol("skip");
type Rule = (value: unknown) => unknown;

const range =
  ({ min, max }: { min: number; max: number }): Rule =>
  (v) =>
    typeof v === "number" && Number.isFinite(v) ? clamp(v, min, max) : SKIP;
const oneOf =
  (list: readonly string[]): Rule =>
  (v) =>
    typeof v === "string" && list.includes(v) ? v : SKIP;
const optional =
  (rule: Rule): Rule =>
  (v) =>
    v === undefined ? undefined : rule(v); // undefined clears an optional field
const colour: Rule = (v) => (typeof v === "string" && LIMITS.color.test(v) ? v : SKIP);
const identifier: Rule = (v) => (typeof v === "string" && LIMITS.id.test(v) ? v : SKIP);
const shadow: Rule = (v) => {
  if (typeof v !== "object" || v === null) return SKIP;
  const s = v as Record<string, unknown>;
  const parts = [colour(s.color), range(LIMITS.shadow.blur)(s.blur), range(LIMITS.shadow.offset)(s.offsetX), range(LIMITS.shadow.offset)(s.offsetY), range(LIMITS.shadow.opacity)(s.opacity)];
  if (parts.includes(SKIP)) return SKIP;
  const [color, blur, offsetX, offsetY, opacity] = parts;
  return { color, blur, offsetX, offsetY, opacity };
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const point: Rule = (v) => {
  if (!isRecord(v)) return SKIP;
  const x = range(LIMITS.gradientPoint)(v.x);
  const y = range(LIMITS.gradientPoint)(v.y);
  return x === SKIP || y === SKIP ? SKIP : { x, y };
};
const focal: Rule = (v) => {
  if (!isRecord(v)) return SKIP;
  const x = range(LIMITS.focal)(v.x);
  const y = range(LIMITS.focal)(v.y);
  return x === SKIP || y === SKIP ? SKIP : { x, y };
};
// Stops are sorted by position (stable), never resampled; a missing stop opacity is 1.
const stops: Rule = (v) => {
  if (!Array.isArray(v) || v.length < LIMITS.gradientStops.min || v.length > LIMITS.gradientStops.max) return SKIP;
  const out: GradientStop[] = [];
  for (const s of v) {
    if (!isRecord(s)) return SKIP;
    const position = range({ min: 0, max: 1 })(s.position);
    const color = colour(s.color);
    const opacity = s.opacity === undefined ? 1 : range(LIMITS.opacity)(s.opacity);
    if (position === SKIP || color === SKIP || opacity === SKIP) return SKIP;
    out.push({ position, color, opacity } as GradientStop);
  }
  return out.sort((a, b) => a.position - b.position);
};
// A paint as given, held to LIMITS; anything invalid (a degenerate linear gradient too) refuses the paint, and so the whole list.
const paint: Rule = (v) => {
  if (!isRecord(v)) return SKIP;
  const opacity = v.opacity === undefined ? undefined : range(LIMITS.opacity)(v.opacity);
  if (opacity === SKIP) return SKIP;
  const o = opacity === undefined ? {} : { opacity };
  if (v.type === "solid") {
    const color = colour(v.color);
    return color === SKIP ? SKIP : { type: "solid", color, ...o };
  }
  const list = stops(v.stops);
  if (list === SKIP) return SKIP;
  if (v.type === "linear-gradient") {
    const start = point(v.start) as PaintPoint | typeof SKIP;
    const end = point(v.end) as PaintPoint | typeof SKIP;
    if (start === SKIP || end === SKIP || Math.hypot(start.x - end.x, start.y - end.y) < 1e-6) return SKIP;
    return { type: "linear-gradient", stops: list, start, end, ...o };
  }
  if (v.type === "radial-gradient") {
    const center = point(v.center);
    const radius = range(LIMITS.radialRadius)(v.radius);
    return center === SKIP || radius === SKIP ? SKIP : { type: "radial-gradient", stops: list, center, radius, ...o };
  }
  return SKIP;
};
const list =
  (max: number, item: Rule): Rule =>
  (v) => {
    if (!Array.isArray(v) || v.length > max) return SKIP;
    const out = v.map(item);
    return out.includes(SKIP) ? SKIP : out;
  };
const strokePaint: Rule = (v) => {
  if (!isRecord(v)) return SKIP;
  const p = paint(v.paint);
  const width = range(LIMITS.strokeWidth)(v.width);
  if (p === SKIP || width === SKIP || (v.align !== undefined && v.align !== "center")) return SKIP;
  return { paint: p, width, ...(v.align === "center" && { align: "center" }) };
};

// Maps, not objects: a key like "__proto__" must find no rule rather than a prototype.
const COMMON = new Map<string, Rule>(
  Object.entries({
    name: (v: unknown) => (typeof v === "string" ? (cleanName(v) ?? SKIP) : SKIP),
    // shortcut: only the shape is checked, not that the parent exists and is a group. Nothing in the editor sets it
    // (v1 has no grouping); check it when grouping is built.
    parentId: (v: unknown) => (v === null ? null : identifier(v)),
    x: range(LIMITS.position),
    y: range(LIMITS.position),
    width: range(LIMITS.size),
    height: range(LIMITS.size),
    rotation: range(LIMITS.rotation),
    opacity: range(LIMITS.opacity),
    visible: (v: unknown) => (typeof v === "boolean" ? v : SKIP),
    fill: optional(colour),
    stroke: optional(colour),
    strokeWidth: optional(range(LIMITS.strokeWidth)),
    fills: optional(list(LIMITS.paints, paint)),
    strokes: optional(list(LIMITS.strokes, strokePaint)),
    blendMode: optional(oneOf(LIMITS.blendModes)),
    cornerRadius: optional(range(LIMITS.cornerRadius)),
    shadow: optional(shadow),
  }),
);
// null or undefined clears; anything else must pass the rule (an invalid value is dropped, never clamped).
const clearable =
  (rule: Rule): Rule =>
  (v) =>
    v === undefined || v === null ? undefined : rule(v);
const wholeNumber =
  ({ min, max }: { min: number; max: number }): Rule =>
  (v) =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : SKIP;
const TEXT_ONLY = new Map<string, Rule>(
  Object.entries({
    marketingBinding: clearable(oneOf(MARKETING_BINDINGS)),
    maxChars: clearable(wholeNumber({ min: 1, max: LIMITS.text.length })),
    fontFamily: oneOf(LIMITS.text.fonts),
    fontSize: range(LIMITS.text.fontSize),
    fontStyle: oneOf(LIMITS.text.weights),
    align: oneOf(LIMITS.text.aligns),
    lineHeight: range(LIMITS.text.lineHeight),
    letterSpacing: range(LIMITS.text.letterSpacing),
  }),
);
const IMAGE_ONLY = new Map<string, Rule>(Object.entries({ assetId: identifier, fit: oneOf(LIMITS.fits), marketingBinding: clearable(oneOf(PHOTO_BINDINGS)), focalPoint: clearable(focal) }));
const pathData: Rule = (v) => (typeof v === "string" && v.length <= LIMITS.path.length && PATH_DATA.test(v) ? v : SKIP);
const PATH_ONLY = new Map<string, Rule>(Object.entries({ path: pathData, fillRule: optional(oneOf(LIMITS.path.rules)) }));

/**
 * Holds a patch to LIMITS and to what the layer's type has: a number must be finite and is clamped to its range;
 * a name is cleaned; text content is kept exactly (see cleanText) and cut to `textMax`; an unknown font, colour,
 * enum value, key or wrong type is dropped. Returns only what may be applied.
 */
export function limitPatch(node: CanvasNode, patch: NodePatch, textMax: number = LIMITS.text.length): NodePatch {
  const own = node.type === "text" ? TEXT_ONLY : node.type === "image" ? IMAGE_ONLY : node.type === "path" ? PATH_ONLY : null;
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(patch)) {
    let value: unknown = SKIP;
    if ((key === "fills" || key === "strokes") && (node.type === "image" || node.type === "group")) {
      // an image or a group has no paint arrays
    } else if (key === "text") {
      if (node.type === "text" && typeof raw === "string") value = cleanText(raw, textMax);
    } else if (key === "permission") {
      // "text" only on a text layer and "image" only on an image layer (the Inspector's "Marketing access" sets it, and offers only what fits).
      if (raw === "protected" || (raw === "text" && node.type === "text") || (raw === "image" && node.type === "image")) value = raw;
    } else {
      const rule = COMMON.get(key) ?? own?.get(key);
      if (rule) value = rule(raw);
    }
    if (value !== SKIP) out[key] = value;
  }
  keepPaintsExclusive(node, out);
  return out as NodePatch;
}

const isOpaqueSolid = (p: Paint): p is SolidPaint => p.type === "solid" && (p.opacity ?? 1) === 1;

/**
 * Keeps a layer's paints in their canonical, exclusive form (`fill` XOR `fills`, `stroke`/`strokeWidth` XOR `strokes`) after
 * a patch: a patched array that is one opaque solid (a centred one, for strokes) is stored as the legacy field; any other
 * array clears the legacy fields; writing a legacy field clears the arrays; an array patch wins over a legacy one in the same patch.
 * A bare `strokeWidth` cannot be applied to a layer that has `strokes` (it would drop them) and is refused.
 */
function keepPaintsExclusive(node: CanvasNode, out: Record<string, unknown>): void {
  const fills = out.fills as Paint[] | undefined;
  if (fills !== undefined) {
    const one = fills.length === 1 && isOpaqueSolid(fills[0]);
    if (one) {
      out.fill = (fills[0] as SolidPaint).color;
      out.fills = undefined;
    } else if (node.fill !== undefined || "fill" in out) out.fill = undefined;
  } else if ("fill" in out && node.fills !== undefined) out.fills = undefined; // a legacy write (a colour or a clear) replaces the array

  const strokes = out.strokes as StrokePaint[] | undefined;
  if (strokes !== undefined) {
    const one = strokes.length === 1 && isOpaqueSolid(strokes[0].paint);
    if (one) {
      out.stroke = (strokes[0].paint as SolidPaint).color;
      out.strokeWidth = strokes[0].width;
      out.strokes = undefined;
    } else {
      if (node.stroke !== undefined || "stroke" in out) out.stroke = undefined;
      if (node.strokeWidth !== undefined || "strokeWidth" in out) out.strokeWidth = undefined;
    }
  } else if (!("strokes" in out) && node.strokes !== undefined) {
    if ("stroke" in out) out.strokes = undefined;
    else delete out.strokeWidth;
  }
}

/** Returns the same document when the patch changes nothing, so a no-op never becomes an undo step. */
export function updateNode(doc: CanvasDocument, id: string, patch: NodePatch): CanvasDocument {
  const current = nodeById(doc, id);
  if (!current) return doc;
  const clean = limitPatch(current, patch, textRoom(doc, id));
  // At most one Photo per page: a second one is refused whole (nothing in the patch applies).
  if (clean.marketingBinding === "field_photo" && doc.nodes.some((n) => n.id !== id && n.type === "image" && n.marketingBinding === "field_photo")) return doc;
  const stored = current as unknown as Record<string, unknown>;
  const keys = Object.keys(clean) as Array<keyof NodePatch>;
  // Deep, so a paint list sent back unchanged is no edit (and no undo step).
  if (!keys.some((k) => !sameValue(stored[k], clean[k]))) return doc;

  const next = { ...current, ...clean } as CanvasNode;
  for (const k of keys) if (clean[k] === undefined) delete (next as unknown as Record<string, unknown>)[k];
  if (next.type === "text" && ("text" in clean || "fontSize" in clean || "lineHeight" in clean)) next.height = estimateTextHeight(next);
  if ("fills" in clean || "strokes" in clean) {
    // A paint edit that would grow the design past its paint budget is refused whole.
    const before = paintTotals(doc.nodes);
    const after = paintTotals(doc.nodes.map((n) => (n.id === id ? next : n)));
    const over = after.paints > LIMITS.totalPaints || after.stops > LIMITS.totalGradientStops;
    if (over && (after.paints > before.paints || after.stops > before.stops)) return doc;
  }
  return { ...doc, nodes: doc.nodes.map((n) => (n.id === id ? next : n)) };
}

/** Removes a layer and anything grouped under it. */
export function removeNode(doc: CanvasDocument, id: string): CanvasDocument {
  const gone = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const n of doc.nodes) {
      if (n.parentId !== null && gone.has(n.parentId) && !gone.has(n.id)) {
        gone.add(n.id);
        grew = true;
      }
    }
  }
  return doc.nodes.some((n) => gone.has(n.id)) ? { ...doc, nodes: doc.nodes.filter((n) => !gone.has(n.id)) } : doc;
}

export type MoveTo = "up" | "down" | "top" | "bottom";

/** Reorders a layer among its siblings. "up" moves it toward the front (the end of the array). */
export function moveNode(doc: CanvasDocument, id: string, to: MoveTo): CanvasDocument {
  const from = doc.nodes.findIndex((n) => n.id === id);
  if (from < 0) return doc;
  const parentId = doc.nodes[from].parentId;
  const siblings = doc.nodes.flatMap((n, i) => (n.parentId === parentId ? [i] : []));
  const at = siblings.indexOf(from);
  const target = to === "top" ? siblings.length - 1 : to === "bottom" ? 0 : clamp(at + (to === "up" ? 1 : -1), 0, siblings.length - 1);
  if (target === at) return doc;

  // Reorder the siblings, then put them back into the slots the siblings occupied: layers of other parents stay put.
  const order = siblings.map((i) => doc.nodes[i]);
  const [moved] = order.splice(at, 1);
  order.splice(target, 0, moved);
  const nodes = doc.nodes.slice();
  siblings.forEach((slot, i) => (nodes[slot] = order[i]));
  return { ...doc, nodes };
}

const finiteOr1 = (scale: number): number => (Number.isFinite(scale) ? scale : 1);

/**
 * Turns the scale Konva leaves on a node after a resize into real size, so a node is never stored scaled.
 * Text keeps its box width and grows or shrinks its font with the vertical scale; the editor only offers
 * text the side handles (scale x only) and proportional corners (equal scales). Sizes stay inside LIMITS.
 */
export function foldScale(node: CanvasNode, scaleX: number, scaleY: number): NodePatch {
  const sx = finiteOr1(scaleX);
  const sy = finiteOr1(scaleY);
  const width = clamp(round2(node.width * sx), LIMITS.size.min, LIMITS.size.max);
  if (node.type === "text") {
    return { width, fontSize: clamp(round2(node.fontSize * sy), LIMITS.text.fontSize.min, LIMITS.text.fontSize.max) };
  }
  return { width, height: clamp(round2(node.height * sy), LIMITS.size.min, LIMITS.size.max) };
}

/**
 * The part of an image to draw so it fills a box of the given size without distortion. Centered, or centred on the focal point
 * (0..1 each way, clamped; a non-finite one counts as centered) and kept inside the image: the box never changes, only what shows.
 */
export function coverCrop(imageWidth: number, imageHeight: number, boxWidth: number, boxHeight: number, focalPoint?: FocalPoint | null) {
  const scale = Math.max(boxWidth / imageWidth, boxHeight / imageHeight);
  const width = boxWidth / scale;
  const height = boxHeight / scale;
  const at = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? clamp(v, LIMITS.focal.min, LIMITS.focal.max) : 0.5);
  const place = (size: number, crop: number, f: number) => (f === 0.5 ? (size - crop) / 2 : clamp(f * size - crop / 2, 0, Math.max(0, size - crop)));
  return { x: place(imageWidth, width, at(focalPoint?.x)), y: place(imageHeight, height, at(focalPoint?.y)), width, height };
}

/**
 * The same, for `fit: "contain"`: the whole image, centered in the box, with empty bars on the sides it does not fill.
 * It is a crop rectangle that reaches BEYOND the image on those sides (a negative x or y, a width or height past the
 * image's): the canvas draws only the part that overlaps the image and shrinks the destination to match, so the layer's
 * own box (its hit area and selection) stays exactly the box.
 */
export function containCrop(imageWidth: number, imageHeight: number, boxWidth: number, boxHeight: number) {
  const scale = Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  const width = boxWidth / scale;
  const height = boxHeight / scale;
  return { x: (imageWidth - width) / 2, y: (imageHeight - height) / 2, width, height };
}

/** What an image layer draws: its crop, box and (since Konva supports it) its rounded corners. */
export function imageShapeProps<T extends { naturalWidth: number; naturalHeight: number }>(
  node: { width: number; height: number; cornerRadius?: number; fit: "cover" | "contain"; focalPoint?: FocalPoint | null },
  image: T,
) {
  return {
    image,
    width: node.width,
    height: node.height,
    cornerRadius: node.cornerRadius ?? 0,
    crop: node.fit === "contain" ? containCrop(image.naturalWidth, image.naturalHeight, node.width, node.height) : coverCrop(image.naturalWidth, image.naturalHeight, node.width, node.height, node.focalPoint),
  };
}
