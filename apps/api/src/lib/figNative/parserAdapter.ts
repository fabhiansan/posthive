import { createFigDocumentSession } from "@open-pencil/fig";
import { loadFigDataDecompressor } from "@open-pencil/kiwi/fig/container";
import { getAbsolutePositionFull } from "@open-pencil/scene-graph/coordinate";
import { imageHeader } from "@open-pencil/scene-graph/images";
import { vectorNetworkToSVGPaths } from "@open-pencil/scene-graph/vector-network";
import type { Effect, Fill, SceneNode, SceneGraph, Stroke } from "@open-pencil/scene-graph";
import { FIG_IMAGE_HASH, FigNativeError } from "./types.js";
import type {
  FigIrColor,
  FigIrEffect,
  FigIrFrame,
  FigIrImage,
  FigIrNode,
  FigIrPaint,
  FigIrStroke,
  FigIrText,
  FigIrTransform,
  FigIrVector,
  FrameSummary,
} from "./types.js";

type ParserSession = ReturnType<typeof createFigDocumentSession>;

const UNSUPPORTED_TYPES = new Set([
  "LINE",
  "STAR",
  "POLYGON",
  "BOOLEAN_OPERATION",
  "CONNECTOR",
  "SHAPE_WITH_TEXT",
  "STICKY",
]);

let decompressor: Promise<void> | null = null;

/** The zstd/deflate WASM decompressor must be ready before the first archive is read. */
export async function initFigParser(): Promise<void> {
  if (!decompressor) {
    decompressor = loadFigDataDecompressor()
      .then(() => undefined)
      .catch((error: unknown) => {
        decompressor = null;
        throw error;
      });
  }
  await decompressor;
}

export function openParserSession(bytes: Uint8Array): { session: ParserSession; pages: Array<{ id: string; name: string }> } {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  let session: ParserSession;
  try {
    session = createFigDocumentSession(buffer);
  } catch (error) {
    throw new FigNativeError("FIG_INVALID", 422, "This Figma file could not be read.", {
      reason: error instanceof Error ? error.name : "parse",
    });
  }
  const pages = session.pages.filter((page) => !page.internalOnly).map((page) => ({ id: page.id, name: page.name }));
  return { session, pages };
}

export function ensurePageLoaded(session: ParserSession, pageId: string): void {
  if (session.loadedPageIds.has(pageId)) return;
  if (!session.pages.some((page) => page.id === pageId && !page.internalOnly)) {
    throw new FigNativeError("FIG_NOT_FOUND", 404, "That page is not part of this file.");
  }
  try {
    session.loadPage(pageId);
  } catch (error) {
    throw new FigNativeError("FIG_INVALID", 422, "This page could not be read.", {
      reason: error instanceof Error ? error.name : "load",
    });
  }
}

function pageNode(graph: SceneGraph, pageId: string): SceneNode {
  const node = graph.getNode(pageId) ?? graph.getPages().find((page) => page.id === pageId);
  if (!node) throw new FigNativeError("FIG_INVALID", 422, "This page could not be read.");
  return node;
}

function childrenOf(graph: SceneGraph, id: string): SceneNode[] {
  const ids = graph.getNode(id)?.childIds ?? [];
  const out: SceneNode[] = [];
  for (const childId of ids) {
    const child = graph.getNode(childId);
    if (child) out.push(child);
  }
  return out;
}

const isContainer = (type: string) =>
  type === "FRAME" || type === "SECTION" || type === "GROUP" || type === "COMPONENT" || type === "COMPONENT_SET" || type === "INSTANCE";

// The hash names a file in the session folder and a route segment, so a hash of any other shape is a missing image.
const safeHash = (hash: unknown): hash is string => typeof hash === "string" && FIG_IMAGE_HASH.test(hash);
const isImageFill = (fill: Fill) => fill.visible !== false && fill.type === "IMAGE" && safeHash(fill.imageHash);

function walk(graph: SceneGraph, rootId: string): SceneNode[] {
  const out: SceneNode[] = [];
  const seen = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = graph.getNode(id);
    if (!node) continue;
    out.push(node);
    const children = childrenOf(graph, id);
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i].id);
  }
  return out;
}

function textLength(node: SceneNode): number {
  return node.type === "TEXT" && typeof node.text === "string" ? node.text.length : 0;
}

/** A node the converter skips by type; a mask is a clip when supported and is not estimated. */
export function isUnsupportedNode(node: Pick<SceneNode, "type" | "fills"> & { vectorNetwork?: SceneNode["vectorNetwork"] }): boolean {
  if (UNSUPPORTED_TYPES.has(node.type)) return true;
  if (node.type === "VECTOR") return !node.vectorNetwork;
  return node.type === "ELLIPSE" && (node.fills ?? []).some(isImageFill);
}

/**
 * What the converter will skip below `rootId`: an unsupported node counts once with its
 * whole subtree and is not descended into (an ellipse with an image fill counts itself only).
 */
export function unsupportedEstimate(graph: SceneGraph, rootId: string): number {
  let total = 0;
  const seen = new Set<string>([rootId]);
  const stack = childrenOf(graph, rootId).map((child) => child.id).reverse();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = graph.getNode(id);
    if (!node) continue;
    if (isUnsupportedNode(node)) {
      total += node.type === "ELLIPSE" ? 1 : walk(graph, id).length;
      continue;
    }
    for (const child of childrenOf(graph, id)) stack.push(child.id);
  }
  return total;
}

/** Top-level artboards, plus the artboards directly inside a top-level section. */
export function listFrameCandidates(session: ParserSession, pageId: string): FrameSummary[] {
  const graph = session.graph;
  const page = pageNode(graph, pageId);
  const candidates: Array<{ node: SceneNode; depth: number }> = [];
  for (const child of childrenOf(graph, page.id)) {
    if (child.type === "FRAME" || child.type === "COMPONENT" || child.type === "COMPONENT_SET" || child.type === "SECTION") {
      candidates.push({ node: child, depth: 0 });
      if (child.type === "SECTION") {
        for (const nested of childrenOf(graph, child.id)) {
          if (nested.type === "FRAME" || nested.type === "SECTION") candidates.push({ node: nested, depth: 1 });
        }
      }
    }
  }

  const used = new Set<string>();
  return candidates
    .filter(({ node }) => (used.has(node.id) ? false : (used.add(node.id), true)))
    .map(({ node, depth }) => {
      const nodes = walk(graph, node.id);
      const textChars = nodes.reduce((total, item) => total + textLength(item), 0);
      return {
        id: node.id,
        name: node.name || node.type,
        kind: node.type,
        width: finite(node.width),
        height: finite(node.height),
        depth,
        nodeCount: nodes.length,
        textChars,
        overCap: nodes.length > 500,
        overTextCap: textChars > 80_000,
        unsupportedEstimate: unsupportedEstimate(graph, node.id),
      };
    });
}

function finite(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function colour(value: { r?: unknown; g?: unknown; b?: unknown; a?: unknown } | null | undefined): FigIrColor | null {
  if (!value) return null;
  const channel = (raw: unknown) => Math.min(1, Math.max(0, finite(raw)));
  return { r: channel(value.r), g: channel(value.g), b: channel(value.b), a: channel(value.a ?? 1) };
}

function transform(value: Fill["gradientTransform"]): FigIrTransform | null {
  if (!value) return null;
  const keys = ["m00", "m01", "m02", "m10", "m11", "m12"] as const;
  if (!keys.every((key) => typeof value[key] === "number" && Number.isFinite(value[key]))) return null;
  return { m00: value.m00, m01: value.m01, m02: value.m02, m10: value.m10, m11: value.m11, m12: value.m12 };
}

function paint(fill: Fill): FigIrPaint {
  return {
    type: String(fill.type),
    visible: fill.visible !== false,
    opacity: Math.min(1, Math.max(0, finite(fill.opacity ?? 1))),
    color: colour(fill.color),
    // Pair first, then drop: filtering colours alone would shift every later position.
    stops: Array.isArray(fill.gradientStops)
      ? fill.gradientStops.flatMap((stop) => {
          const color = colour(stop.color);
          return color ? [{ position: Math.min(1, Math.max(0, finite(stop.position))), color, opacity: color.a }] : [];
        })
      : [],
    gradientTransform: transform(fill.gradientTransform),
    blendMode: fill.blendMode ? String(fill.blendMode) : null,
    imageHash: safeHash(fill.imageHash) ? fill.imageHash : null,
    imageScaleMode: fill.imageScaleMode ? String(fill.imageScaleMode) : null,
  };
}

function stroke(value: Stroke): FigIrStroke {
  return {
    ...paint(value),
    weight: Math.max(0, finite(value.weight)),
    align: value.align ? String(value.align) : null,
    dash: Array.isArray(value.dashPattern) ? value.dashPattern.filter((n) => Number.isFinite(n)) : [],
  };
}

function effect(value: Effect): FigIrEffect {
  return {
    type: String(value.type),
    visible: value.visible !== false,
    color: colour(value.color),
    offsetX: finite(value.offset?.x),
    offsetY: finite(value.offset?.y),
    radius: Math.max(0, finite(value.radius)),
    spread: finite(value.spread),
  };
}

function text(value: SceneNode): FigIrText {
  const runs = (Array.isArray(value.styleRuns) ? value.styleRuns : []) as Array<{ start?: number; length?: number; style?: Record<string, unknown> }>;
  const meaningfulRuns = runs.filter((run) => {
    if (!Number.isFinite(run.length) || Number(run.length) <= 0) return false;
    if (Number(run.start) > 0) return true;
    return Object.keys(run.style ?? {}).length > 0;
  });
  const length = value.text?.length ?? 0;
  const runsMixed = meaningfulRuns.length > 1 || (meaningfulRuns.length === 1 && length > 0 && Number(meaningfulRuns[0].length) < length);
  const textCase = value.textCase && value.textCase !== "ORIGINAL" ? String(value.textCase) : null;
  const textDecoration = value.textDecoration && value.textDecoration !== "NONE" ? String(value.textDecoration) : null;
  return {
    characters: value.text ?? "",
    fontFamily: value.fontFamily ?? null,
    fontWeight: Number.isFinite(value.fontWeight) ? Number(value.fontWeight) : null,
    italic: value.italic === true,
    fontStyle: value.fontStyle ?? null,
    fontSize: Number.isFinite(value.fontSize) ? Number(value.fontSize) : null,
    align: value.textAlignHorizontal ? String(value.textAlignHorizontal) : "LEFT",
    lineHeight: value.lineHeight && Number.isFinite(value.lineHeight.value) ? { value: value.lineHeight.value, unit: String(value.lineHeight.unit) } : null,
    letterSpacing: value.letterSpacing && Number.isFinite(value.letterSpacing.value) ? { value: value.letterSpacing.value, unit: String(value.letterSpacing.unit) } : null,
    runsMixed,
    textCase,
    textDecoration,
    hasList: value.hangingList === true || finite(value.listSpacing) > 0,
    hasTextPicture: value.textPicture !== null && value.textPicture !== undefined,
  };
}

function image(value: SceneNode, graph: SceneGraph): FigIrImage | null {
  const fill = (value.fills ?? []).filter(isImageFill).at(-1);
  if (!safeHash(fill?.imageHash)) return null;
  const bytes = graph.images.get(fill.imageHash);
  let header: ReturnType<typeof imageHeader> = null;
  if (bytes) {
    try {
      header = imageHeader(bytes);
    } catch {
      header = null;
    }
  }
  return {
    hash: fill.imageHash,
    scaleMode: fill.imageScaleMode ? String(fill.imageScaleMode) : null,
    available: Boolean(bytes && header),
    format: header ? String(header.type).replace(/^image\//, "") : null,
    width: header ? finite(header.width) : null,
    height: header ? finite(header.height) : null,
  };
}

function cornerRadii(node: SceneNode): [number, number, number, number] | null {
  const values = [node.topLeftRadius, node.topRightRadius, node.bottomRightRadius, node.bottomLeftRadius].map(finite);
  if (values.every((value) => value === 0)) return null;
  if (values.every((value) => value === values[0])) return null;
  return values as [number, number, number, number];
}

function vector(node: SceneNode): FigIrVector | null {
  const network = node.type === "VECTOR" ? node.vectorNetwork : null;
  if (!network) return null;
  let path: string;
  try {
    path = vectorNetworkToSVGPaths(network, 2).join("");
  } catch {
    return null;
  }
  if (!path) return null;
  const rules = new Set(network.regions.map((region) => region.windingRule));
  return {
    path,
    evenOdd: rules.has("EVENODD"),
    mixedWinding: rules.has("EVENODD") && rules.has("NONZERO"),
    regionFills: network.regions.some((region) => region.fills !== undefined || region.fillStyleId !== undefined),
    // handleMirroring is editor state, not outline; cap/join only count when they differ from Figma's defaults (NONE, MITER).
    vertexProps: network.vertices.some((v) => (v.strokeCap !== undefined && v.strokeCap !== "NONE") || (v.strokeJoin !== undefined && v.strokeJoin !== "MITER")),
    arc: node.arcData !== null && node.arcData !== undefined,
    dash: Array.isArray(node.dashPattern) && node.dashPattern.length > 0,
  };
}

function irNode(node: SceneNode, graph: SceneGraph): FigIrNode {
  let absolute = { x: finite(node.x), y: finite(node.y), rotation: finite(node.rotation) };
  try {
    const full = getAbsolutePositionFull(node, graph);
    absolute = { x: finite(full.x), y: finite(full.y), rotation: finite(full.rotation) };
  } catch {
    // Keep the local values rather than fail the import; the converter reports nothing invented.
  }
  return {
    id: node.id,
    sourceId: node.source?.id ?? null,
    type: String(node.type),
    name: node.name ?? "",
    childIds: [...(node.childIds ?? [])],
    absolute,
    width: finite(node.width),
    height: finite(node.height),
    visible: node.visible !== false,
    opacity: Math.min(1, Math.max(0, finite(node.opacity ?? 1))),
    fills: (node.fills ?? []).map(paint),
    strokes: (node.strokes ?? []).map(stroke),
    effects: (node.effects ?? []).map(effect),
    blendMode: node.blendMode ? String(node.blendMode) : null,
    isMask: node.isMask === true,
    maskType: node.maskType ? String(node.maskType) : null,
    clipsContent: node.clipsContent === true,
    cornerRadius: node.cornerRadius === undefined || node.cornerRadius === null ? null : finite(node.cornerRadius),
    cornerRadii: cornerRadii(node),
    text: node.type === "TEXT" ? text(node) : null,
    image: image(node, graph),
    componentId: typeof node.componentId === "string" ? node.componentId : null,
    vector: vector(node),
  };
}

/** Every node of one selected frame, in source paint order (pre-order). */
export function buildFrameIr(session: ParserSession, frameId: string): FigIrFrame {
  const graph = session.graph;
  const rootNode = graph.getNode(frameId);
  if (!rootNode) throw new FigNativeError("FIG_NOT_FOUND", 404, "That frame is not part of this file.");
  const source = walk(graph, frameId);
  const ids = new Set(source.map((node) => node.id));
  const nodes = source.map((node) => {
    const item = irNode(node, graph);
    item.childIds = item.childIds.filter((id) => ids.has(id));
    return item;
  });
  const imageHashes = [...new Set(nodes.flatMap((node) => (node.image?.available ? [node.image.hash] : [])))];
  return { root: nodes[0], nodes, imageHashes };
}
