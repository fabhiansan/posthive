import { BLEND_MODES, LIMITS } from "../canvas.js";
import { FigNativeError } from "./types.js";
import type {
  CanvasBlendMode,
  CanvasGradientStop,
  CanvasPaint,
  CanvasStrokePaint,
  ClipShape,
  ConversionPlan,
  FigCanvasDraft,
  FigDraftNode,
  FigIrColor,
  FigIrEffect,
  FigIrFrame,
  FigIrNode,
  FigIrPaint,
  FigIrStroke,
  FigIrTransform,
  FrameSummary,
  ImportWarning,
  UnsupportedRecord,
  WarningSummary,
} from "./types.js";

const NODE_LIMIT = 500;
const TEXT_TOTAL_LIMIT = 80_000;
const TEXT_NODE_LIMIT = LIMITS.text.length;
const FONTS = LIMITS.text.fonts as readonly string[];
const WEIGHTS = LIMITS.text.weights as readonly string[];
const ALIGNS = LIMITS.text.aligns as readonly string[];

const PATH_LIMIT = LIMITS.path.length;

const UNSUPPORTED_TYPES = new Set([
  "LINE",
  "STAR",
  "POLYGON",
  "BOOLEAN_OPERATION",
  "CONNECTOR",
  "SHAPE_WITH_TEXT",
  "STICKY",
]);

const CONTAINER_TYPES = new Set(["FRAME", "SECTION", "GROUP", "COMPONENT", "COMPONENT_SET", "INSTANCE"]);
const RECT_TYPES = new Set(["RECTANGLE", "ROUNDED_RECTANGLE"]);
// A circle in the 0..1000 box: four cubic arcs with the 0.5523 handle.
const ELLIPSE_PATH = "M500 0C776.15 0 1000 223.85 1000 500C1000 776.15 776.15 1000 500 1000C223.85 1000 0 776.15 0 500C0 223.85 223.85 0 500 0Z";

type Weight = "400" | "500" | "600" | "700";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

function channel(value: number): string {
  return Math.round(clamp(value, 0, 1) * 255)
    .toString(16)
    .padStart(2, "0");
}

function hex(color: FigIrColor | null, fallback = "#000000"): string {
  if (!color) return fallback;
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`.toUpperCase();
}

function safeText(value: string): { text: string; changed: boolean } {
  const clean = value.replace(/\u0000/g, " ").replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "?");
  return { text: clean, changed: clean !== value };
}

function safeLabel(value: string, fallback: string, max = 80): string {
  const clean = safeText(value).text.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").replace(/\s+/g, " ").trim();
  const label = clean || fallback;
  return Array.from(label).slice(0, max).join("");
}

function refLabel(value: string, fallback: string): string {
  const clean = safeText(value).text.replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").trim();
  return Array.from(clean || fallback)
    .slice(0, LIMITS.source.ref)
    .join("");
}

function makeId(raw: string, used: Set<string>): string {
  let base = raw.replace(/[^A-Za-z0-9_-]/g, "_");
  if (!base) base = "node";
  base = base.slice(0, 60);
  let id = base;
  let suffix = 2;
  while (used.has(id)) id = `${base}-${suffix++}`;
  used.add(id);
  return id;
}

type Warn = (code: string, message: string) => void;

function visibleFills(node: FigIrNode): FigIrPaint[] {
  return node.fills.filter((fill) => fill.visible);
}

function visibleStrokes(node: FigIrNode): FigIrStroke[] {
  return node.strokes.filter((stroke) => stroke.visible);
}

/** An image layer keeps one plain solid stroke (it has no paint arrays). */
function solidStroke(node: FigIrNode): FigIrStroke | null {
  return visibleStrokes(node).find((stroke) => stroke.type === "SOLID" && stroke.color) ?? null;
}

function colourAlpha(fill: FigIrPaint | FigIrStroke): number {
  return clamp((fill.color?.a ?? 1) * fill.opacity, 0, 1);
}

const APPROXIMATED_BLEND: Record<string, CanvasBlendMode> = { LINEAR_BURN: "multiply", LINEAR_DODGE: "screen" };

/** Figma's blend mode as a Canvas one: same name, a close one (warned), or none (warned). Normal and pass-through store nothing. */
export function blendOf(mode: string | null, warn: Warn): CanvasBlendMode | undefined {
  if (!mode || mode === "NORMAL" || mode === "PASS_THROUGH") return undefined;
  const same = mode.toLowerCase().replaceAll("_", "-");
  if ((BLEND_MODES as readonly string[]).includes(same)) return same as CanvasBlendMode;
  const near = APPROXIMATED_BLEND[mode];
  if (near) {
    warn("blend-mode-approximated", `Blend mode ${mode} was approximated by ${near}.`);
    return near;
  }
  warn("blend-mode", `Blend mode ${mode} is not supported.`);
  return undefined;
}

// `+ 0` turns -0 into 0.
const unit6 = (value: number) => Math.round(value * 1e6) / 1e6 + 0;
const IDENTITY: FigIrTransform = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 };
const pointOk = (value: number) => Number.isFinite(value) && value >= LIMITS.gradientPoint.min && value <= LIMITS.gradientPoint.max;

/**
 * Figma's paint transform maps the layer's unit box to gradient space, where a linear gradient's parameter is the first
 * coordinate: t = m00·u + m01·v + m02 with (u, v) = (x/w, y/h). Its t=0 and t=1 points, in the layer's pixels and then
 * normalized to the box, are the stored start and end (any skew only changes the perpendicular, which a linear gradient ignores).
 */
export function linearGeometry(t: FigIrTransform, w: number, h: number): { start: { x: number; y: number }; end: { x: number; y: number } } | null {
  const gx = t.m00 / w;
  const gy = t.m01 / h;
  const n = gx * gx + gy * gy;
  if (!(n > 0)) return null;
  const ax = (-t.m02 * gx) / n;
  const ay = (-t.m02 * gy) / n;
  const [sx, sy, ex, ey] = [ax / w, ay / h, (ax + gx / n) / w, (ay + gy / n) / h].map(unit6);
  if (![sx, sy, ex, ey].every(pointOk) || (Math.abs(sx - ex) <= 1e-6 && Math.abs(sy - ey) <= 1e-6)) return null;
  return { start: { x: sx, y: sy }, end: { x: ex, y: ey } };
}

/** A radial gradient is a circle in the layer's pixels only when the transform keeps both axes perpendicular and equal (1%). */
export function radialGeometry(t: FigIrTransform, w: number, h: number): { center: { x: number; y: number }; radius: number } | null {
  const c1x = t.m00 / w;
  const c1y = t.m10 / w;
  const c2x = t.m01 / h;
  const c2y = t.m11 / h;
  const l1 = Math.hypot(c1x, c1y);
  const l2 = Math.hypot(c2x, c2y);
  if (!(l1 > 0) || !(l2 > 0)) return null;
  if (Math.abs(l1 - l2) > 0.01 * Math.max(l1, l2) || Math.abs(c1x * c2x + c1y * c2y) > 0.01 * l1 * l2) return null;
  const det = c1x * c2y - c2x * c1y;
  const bx = 0.5 - t.m02;
  const by = 0.5 - t.m12;
  const px = (bx * c2y - c2x * by) / det;
  const py = (c1x * by - c1y * bx) / det;
  const x = unit6(px / w);
  const y = unit6(py / h);
  const radius = unit6(0.5 / ((l1 + l2) / 2) / Math.max(w, h));
  if (!pointOk(x) || !pointOk(y) || !(radius >= LIMITS.radialRadius.min && radius <= LIMITS.radialRadius.max)) return null;
  return { center: { x, y }, radius };
}

function solidPaint(color: FigIrColor, alpha: number): CanvasPaint {
  const opacity = round(clamp(alpha, 0, 1), 4);
  return { type: "solid", color: hex(color), ...(opacity < 1 ? { opacity } : {}) };
}

/**
 * One visible Figma paint as a Canvas paint. Solid and linear gradients are exact; a radial one only when it is a circle;
 * any other gradient (or one whose geometry does not fit) becomes a solid of its first visible stop with a warning. An
 * image paint is never a paint here, and a paint with no stop to borrow a colour from is dropped (warned). Never black, never silent.
 */
function convertPaint(p: FigIrPaint, w: number, h: number, what: string, node: FigIrNode, warn: Warn): CanvasPaint | null {
  const opacity = round(clamp(p.opacity, 0, 1), 4);
  if (p.blendMode && p.blendMode !== "NORMAL" && p.blendMode !== "PASS_THROUGH") {
    warn("paint-blend-mode", `A ${what} blend mode (${p.blendMode}) was ignored; the paint was drawn normally.`);
  }
  if (p.type === "SOLID") return p.color ? solidPaint(p.color, p.color.a * opacity) : null;
  if (p.type === "IMAGE") {
    warn("unsupported-fill", `Not imported: an image ${what} on this layer.`);
    return null;
  }
  if (p.stops.length > LIMITS.gradientStops.max) {
    throw new FigNativeError("FIG_LIMIT", 422, `The layer “${node.name || node.id}” has a gradient with ${p.stops.length} stops; the limit is ${LIMITS.gradientStops.max}.`, {
      nodeId: node.id,
      nodeName: node.name,
      kind: "gradientStops",
      count: p.stops.length,
      limit: LIMITS.gradientStops.max,
    });
  }
  const linear = p.type === "GRADIENT_LINEAR";
  if ((linear || p.type === "GRADIENT_RADIAL") && p.stops.length >= LIMITS.gradientStops.min) {
    const stops: CanvasGradientStop[] = p.stops
      .map((s) => ({ position: unit6(clamp(s.position, 0, 1)), color: hex(s.color), opacity: round(clamp(s.opacity, 0, 1), 4) }))
      .sort((a, b) => a.position - b.position);
    const t = p.gradientTransform ?? IDENTITY;
    const extra = opacity < 1 ? { opacity } : {};
    if (linear) {
      const g = linearGeometry(t, w, h);
      if (g) return { type: "linear-gradient", stops, ...g, ...extra };
    } else {
      const g = radialGeometry(t, w, h);
      if (g) return { type: "radial-gradient", stops, ...g, ...extra };
    }
  }
  const stop = p.stops.find((s) => s.opacity > 0) ?? p.stops[0];
  if (!stop) {
    warn("unsupported-fill", `Not imported: ${p.type} ${what}.`);
    return null;
  }
  warn("unsupported-fill-fallback", `A ${p.type} ${what} was approximated by its first visible stop ${hex(stop.color)}.`);
  return solidPaint(stop.color, stop.opacity * opacity);
}

/** The canonical stored form: exactly one opaque solid fill is `fill`, exactly one opaque centred solid stroke is `stroke` + `strokeWidth`; all else is the arrays. */
function storePaints(fills: CanvasPaint[], strokes: CanvasStrokePaint[]): Pick<FigDraftNode, "fill" | "fills" | "stroke" | "strokeWidth" | "strokes"> {
  const out: Pick<FigDraftNode, "fill" | "fills" | "stroke" | "strokeWidth" | "strokes"> = {};
  const [first] = fills;
  if (fills.length === 1 && first.type === "solid" && (first.opacity ?? 1) === 1) out.fill = first.color;
  else if (fills.length > 0) out.fills = fills;
  const [only] = strokes;
  if (strokes.length === 1 && only.paint.type === "solid" && (only.paint.opacity ?? 1) === 1) {
    out.stroke = only.paint.color;
    out.strokeWidth = only.width;
  } else if (strokes.length > 0) out.strokes = strokes;
  return out;
}

/**
 * Scales path data from node-local pixels into the 0..1000 box. Every command's numbers are
 * lengths or positions along x or y, so a pure scale is right for absolute and relative
 * commands alike (H/V take one axis, the rest alternate x, y). Arcs never reach here (the
 * serializer emits M/L/C/Z); anything else makes the whole path unusable (null).
 */
export function normalizePathData(d: string, width: number, height: number): string | null {
  const sx = 1000 / width;
  const sy = 1000 / height;
  const out: string[] = [];
  const re = /([A-Za-z])([^A-Za-z]*)/g;
  let consumed = 0;
  for (const match of d.matchAll(re)) {
    if (match.index !== consumed) return null;
    consumed += match[0].length;
    const command = match[1];
    const upper = command.toUpperCase();
    if (!"MLHVCSQTZ".includes(upper)) return null;
    const numbers = (match[2].match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    if (numbers.some((n) => !Number.isFinite(n))) return null;
    const scaled = numbers.map((n, i) => round(n * (upper === "H" || (upper !== "V" && i % 2 === 0) ? sx : sy)));
    out.push(command + scaled.join(" "));
  }
  return consumed === d.length && out.length > 0 && out[0].startsWith("M") ? out.join("") : null;
}

function shadowOf(node: FigIrNode, warn: (code: string, message: string) => void): FigDraftNode["shadow"] {
  const effects = node.effects.filter((effect) => effect.visible);
  if (effects.length === 0) return undefined;
  const shadows = effects.filter((effect) => effect.type === "DROP_SHADOW");
  const others = effects.filter((effect) => effect.type !== "DROP_SHADOW");
  if (others.length > 0) warn("effect-unsupported", `Not imported: ${[...new Set(others.map((effect) => effect.type))].join(", ")}.`);
  if (shadows.length === 0) return undefined;
  if (shadows.length > 1) warn("multiple-shadows", "Only one shadow was imported.");
  const effect = shadows[0];
  if (effect.spread !== 0) warn("shadow-spread", "Shadow spread is not supported and was dropped.");
  return {
    color: hex(effect.color),
    blur: round(clamp(effect.radius, LIMITS.shadow.blur.min, LIMITS.shadow.blur.max)),
    offsetX: round(clamp(effect.offsetX, LIMITS.shadow.offset.min, LIMITS.shadow.offset.max)),
    offsetY: round(clamp(effect.offsetY, LIMITS.shadow.offset.min, LIMITS.shadow.offset.max)),
    opacity: round(clamp(effect.color?.a ?? 1, LIMITS.shadow.opacity.min, LIMITS.shadow.opacity.max), 3),
  };
}

function weightOf(node: FigIrNode): { weight: Weight; mapped: boolean } {
  const raw = node.text?.fontWeight ?? (node.text?.fontStyle && /bold/i.test(node.text.fontStyle) ? (node.text.fontStyle.toLowerCase().includes("semi") ? 600 : 700) : 400);
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return { weight: "400", mapped: true };
  let best: Weight = "400";
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const value of WEIGHTS) {
    const distance = Math.abs(Number(value) - numeric);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = value as Weight;
    }
  }
  return { weight: best, mapped: String(numeric) !== best };
}

function lineHeightOf(node: FigIrNode, fontSize: number, warn: (code: string, message: string) => void): number {
  const value = node.text?.lineHeight;
  if (!value) return 1.2;
  const multiplier = value.unit === "PIXELS" ? value.value / fontSize : value.value / 100;
  if (!Number.isFinite(multiplier)) return 1.2;
  const clamped = clamp(multiplier, LIMITS.text.lineHeight.min, LIMITS.text.lineHeight.max);
  if (clamped !== multiplier) warn("text-line-height", `Line height ${round(multiplier, 3)} was clamped to ${clamped}.`);
  return round(clamped, 4);
}

function letterSpacingOf(node: FigIrNode, fontSize: number, warn: (code: string, message: string) => void): number {
  const value = node.text?.letterSpacing;
  if (!value) return 0;
  const px = value.unit === "PIXELS" ? value.value : (fontSize * value.value) / 100;
  if (!Number.isFinite(px)) return 0;
  const clamped = clamp(px, LIMITS.text.letterSpacing.min, LIMITS.text.letterSpacing.max);
  if (clamped !== px) warn("text-letter-spacing", `Letter spacing ${round(px, 2)} was clamped to ${clamped}.`);
  return round(clamped, 2);
}

function frameBackground(root: FigIrNode, warn: (code: string, message: string) => void): string {
  const fills = visibleFills(root);
  const solids = fills.filter((fill) => fill.type === "SOLID" && fill.color);
  if (fills.length === 0) return "#FFFFFF";
  if (solids.length === 1 && fills.length === 1 && colourAlpha(solids[0]) >= 0.999) return hex(solids[0].color, "#FFFFFF");
  warn("frame-background", "The frame background was not a single opaque colour; white was used.");
  return "#FFFFFF";
}

function capError(ir: FigIrFrame): void {
  if (ir.nodes.length > NODE_LIMIT) {
    const sizes = new Map(ir.nodes.map((node) => [node.id, 0]));
    for (const node of ir.nodes) {
      // Each node contributes to every ancestor's size; the frame's children are the useful breakdown.
      let at = node.id;
      const seen = new Set<string>();
      while (at && !seen.has(at)) {
        seen.add(at);
        sizes.set(at, (sizes.get(at) ?? 0) + 1);
        const parent = ir.nodes.find((item) => item.childIds.includes(at));
        at = parent?.id ?? "";
      }
    }
    const largest = ir.root.childIds
      .map((id) => {
        const node = ir.nodes.find((item) => item.id === id);
        return { id, name: node?.name ?? id, type: node?.type ?? "UNKNOWN", count: sizes.get(id) ?? 0 };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);
    throw new FigNativeError("FIG_FRAME_LIMIT", 422, `This frame has ${ir.nodes.length} layers; the limit is ${NODE_LIMIT}.`, {
      nodeCount: ir.nodes.length,
      limit: NODE_LIMIT,
      largest,
    });
  }
  const total = ir.nodes.reduce((sum, node) => sum + (node.text?.characters.length ?? 0), 0);
  if (total > TEXT_TOTAL_LIMIT) {
    throw new FigNativeError("FIG_TEXT_LIMIT", 422, `This frame holds ${total} characters of text; the limit is ${TEXT_TOTAL_LIMIT}.`, {
      totalText: total,
      limit: TEXT_TOTAL_LIMIT,
    });
  }
  for (const node of ir.nodes) {
    const length = node.text?.characters.length ?? 0;
    if (length > TEXT_NODE_LIMIT) {
      throw new FigNativeError("FIG_TEXT_LIMIT", 422, `The text layer “${node.name || node.id}” holds ${length} characters; the limit is ${TEXT_NODE_LIMIT}.`, {
        nodeId: node.id,
        nodeName: node.name,
        length,
        limit: TEXT_NODE_LIMIT,
      });
    }
  }
}

export function convertFrameIr(ir: FigIrFrame, sha256: string): ConversionPlan {
  const started = performance.now();
  capError(ir);
  const root = ir.root;
  const width = Math.round(root.width);
  const height = Math.round(root.height);
  if (!Number.isFinite(width) || width < 1 || width > LIMITS.side.max || height < 1 || height > LIMITS.side.max) {
    throw new FigNativeError("FIG_FRAME_TOO_LARGE", 422, `This frame is ${root.width}×${root.height}; it must be between 1 and ${LIMITS.side.max} on each side.`, {
      width: root.width,
      height: root.height,
      limit: LIMITS.side.max,
    });
  }

  const warnings: ImportWarning[] = [];
  const countByCode: Record<string, number> = {};
  let omittedWarnings = 0;
  let warningCount = 0;
  const warn = (code: string, message: string, node?: FigIrNode, count = 1) => {
    warningCount += count;
    countByCode[code] = (countByCode[code] ?? 0) + count;
    if (warnings.length >= 200) {
      omittedWarnings += count;
      return;
    }
    warnings.push({ code, message, count, ...(node ? { nodeId: node.id, nodeName: node.name || node.type, nodeType: node.type } : {}) });
  };

  const unsupported: UnsupportedRecord[] = [];
  let unsupportedNodes = 0;
  const recordUnsupported = (node: FigIrNode, reason: string, count: number, detail = "") => {
    unsupportedNodes += count;
    unsupported.push({ nodeId: node.id, nodeName: node.name || node.type, nodeType: node.type, reason, count });
    warn(reason, `Not imported: ${node.name || node.type} (${reason.replaceAll("-", " ")}).${detail ? ` ${detail}` : ""}`, node, count);
  };

  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const subtreeSizes = new Map<string, number>();
  const sizeOf = (id: string): number => {
    const found = subtreeSizes.get(id);
    if (found !== undefined) return found;
    const node = byId.get(id);
    if (!node) return 0;
    let total = 1;
    for (const child of node.childIds) total += sizeOf(child);
    subtreeSizes.set(id, total);
    return total;
  };

  const originX = root.absolute.x;
  const originY = root.absolute.y;
  const usedIds = new Set<string>();
  const draft: FigDraftNode[] = [];
  let textNodes = 0;
  let imageNodes = 0;
  let groupNodes = 0;
  let maskNodes = 0;
  let clippedContainers = 0;

  const place = (node: FigIrNode) => {
    const x = round(clamp(node.absolute.x - originX, LIMITS.position.min, LIMITS.position.max));
    const y = round(clamp(node.absolute.y - originY, LIMITS.position.min, LIMITS.position.max));
    let w = round(node.width);
    let h = round(node.height);
    if (w < LIMITS.size.min || h < LIMITS.size.min) {
      warn("zero-size", "A layer with no size was kept at 1×1.", node);
      w = Math.max(LIMITS.size.min, w);
      h = Math.max(LIMITS.size.min, h);
    }
    if (w > LIMITS.size.max || h > LIMITS.size.max) {
      warn("size-clamped", "A layer larger than 20,000px was clamped.", node);
      w = clamp(w, LIMITS.size.min, LIMITS.size.max);
      h = clamp(h, LIMITS.size.min, LIMITS.size.max);
    }
    return {
      x,
      y,
      width: w,
      height: h,
      rotation: round(clamp(node.absolute.rotation, LIMITS.rotation.min, LIMITS.rotation.max), 3),
    };
  };

  const opacityOf = (node: FigIrNode, inherited: number): number => {
    const own = clamp(node.opacity, LIMITS.opacity.min, LIMITS.opacity.max);
    return round(clamp(inherited * own, 0, 1), 4);
  };

  const radiusOf = (node: FigIrNode): number | undefined => {
    if (node.cornerRadii) {
      warn("mixed-corner-radius", "Different corner radii were reduced to one value.", node);
      const value = Math.max(...node.cornerRadii, 0);
      return round(clamp(value, LIMITS.cornerRadius.min, LIMITS.cornerRadius.max));
    }
    if (node.cornerRadius === null) return undefined;
    const value = round(clamp(node.cornerRadius, LIMITS.cornerRadius.min, LIMITS.cornerRadius.max));
    if (value !== round(node.cornerRadius)) warn("corner-radius-clamped", `Corner radius ${node.cornerRadius} was clamped to ${value}.`, node);
    return value || undefined;
  };

  let totalPaints = 0;
  let totalStops = 0;
  let gradientPaints = 0;
  const tooMany = (node: FigIrNode, kind: string, count: number, limit: number): never => {
    throw new FigNativeError("FIG_LIMIT", 422, `The layer “${node.name || node.id}” has ${count} ${kind}; the limit is ${limit}.`, {
      nodeId: node.id,
      nodeName: node.name,
      kind,
      count,
      limit,
    });
  };

  /**
   * Every visible fill and stroke in source order (first = bottom), in the stored form. Over a cap or the document budget the
   * import is refused with the counts, never cut. Alpha stays on the paint: nothing is folded into the layer's opacity.
   */
  const paintsOf = (node: FigIrNode, box: { width: number; height: number }, opts: { text?: boolean; skipImage?: boolean } = {}) => {
    const nodeWarn = (code: string, message: string) => warn(code, message, node);
    const fills: CanvasPaint[] = [];
    for (const fill of visibleFills(node)) {
      if (fill.type === "IMAGE" && opts.skipImage) continue;
      const converted = convertPaint(fill, box.width, box.height, opts.text ? "text fill" : "fill", node, nodeWarn);
      if (converted) {
        fills.push(converted);
        if (converted.type !== "solid") gradientPaints++;
      }
    }
    const strokes: CanvasStrokePaint[] = [];
    for (const stroke of visibleStrokes(node)) {
      const converted = convertPaint(stroke, box.width, box.height, "stroke", node, nodeWarn);
      if (!converted) continue;
      if (converted.type !== "solid") gradientPaints++;
      if (stroke.align && stroke.align !== "CENTER") warn("unsupported-stroke", "Inside and outside strokes are not supported; the stroke was drawn centred.", node);
      if (stroke.dash.length > 0) warn("stroke-dash", "A dashed stroke was imported as solid.", node);
      const width = round(clamp(stroke.weight, LIMITS.strokeWidth.min, LIMITS.strokeWidth.max));
      if (width !== round(stroke.weight)) warn("stroke-width-clamped", `Stroke width ${stroke.weight} was clamped to ${width}.`, node);
      strokes.push({ paint: converted, width });
    }
    if (fills.length > LIMITS.paints) tooMany(node, "fills", fills.length, LIMITS.paints);
    if (strokes.length > LIMITS.strokes) tooMany(node, "strokes", strokes.length, LIMITS.strokes);
    const stored = storePaints(fills, strokes);
    totalPaints += (stored.fills?.length ?? 0) + (stored.strokes?.length ?? 0) + (stored.fill !== undefined ? 1 : 0) + (stored.stroke !== undefined ? 1 : 0);
    const listed = [...(stored.fills ?? []), ...(stored.strokes ?? []).map((s) => s.paint)];
    for (const p of listed) if (p.type !== "solid") totalStops += p.stops.length;
    if (totalPaints > LIMITS.totalPaints) {
      throw new FigNativeError("FIG_LIMIT", 422, `This frame has ${totalPaints} fills and strokes; the limit is ${LIMITS.totalPaints}.`, { kind: "totalPaints", count: totalPaints, limit: LIMITS.totalPaints });
    }
    if (totalStops > LIMITS.totalGradientStops) {
      throw new FigNativeError("FIG_LIMIT", 422, `This frame has ${totalStops} gradient stops; the limit is ${LIMITS.totalGradientStops}.`, { kind: "totalGradientStops", count: totalStops, limit: LIMITS.totalGradientStops });
    }
    return stored;
  };

  /** The node's box as a clip: place() gives the rotated top-left, a clip wants the unrotated box rotating about its centre. */
  const boxClip = (node: FigIrNode, rounded: boolean): ClipShape => {
    const p = place(node);
    const rad = (p.rotation * Math.PI) / 180;
    const cx = p.x + (Math.cos(rad) * p.width) / 2 - (Math.sin(rad) * p.height) / 2;
    const cy = p.y + (Math.sin(rad) * p.width) / 2 + (Math.cos(rad) * p.height) / 2;
    const clip: ClipShape = {
      x: round(clamp(cx - p.width / 2, LIMITS.position.min, LIMITS.position.max)),
      y: round(clamp(cy - p.height / 2, LIMITS.position.min, LIMITS.position.max)),
      width: p.width,
      height: p.height,
    };
    if (p.rotation) clip.rotation = p.rotation;
    const radius = rounded ? radiusOf(node) : undefined;
    if (radius) clip.radius = radius;
    return clip;
  };

  const shapeClip = (shape: FigIrNode): ClipShape | null => {
    if (RECT_TYPES.has(shape.type)) return boxClip(shape, true);
    if (shape.type === "ELLIPSE") return { ...boxClip(shape, false), path: ELLIPSE_PATH };
    if (shape.type !== "VECTOR" || !shape.vector || !(shape.width > 0) || !(shape.height > 0)) return null;
    const d = normalizePathData(shape.vector.path, shape.width, shape.height);
    if (!d || d.length > PATH_LIMIT) return null;
    return { ...boxClip(shape, false), path: d, ...(shape.vector.evenOdd ? { fillRule: "evenodd" as const } : {}) };
  };

  /** One mask, first in its container: an ALPHA shape, or a VECTOR mask (a vector, or a group of exactly one shape). Else null. */
  const maskOf = (container: FigIrNode): { clip: ClipShape; consumed: FigIrNode[] } | null => {
    const children = container.childIds.map((childId) => byId.get(childId)).filter((child): child is FigIrNode => Boolean(child));
    const first = byId.get(container.childIds[0] ?? "");
    if (!first?.isMask || children.filter((child) => child.isMask).length !== 1) return null;
    let shape: FigIrNode | null = null;
    const consumed = [first];
    if (first.maskType === "ALPHA" && (RECT_TYPES.has(first.type) || first.type === "ELLIPSE")) shape = first;
    else if (first.maskType === "VECTOR" && first.type === "VECTOR") shape = first;
    else if (first.maskType === "VECTOR" && first.type === "GROUP" && first.childIds.length === 1) {
      const only = byId.get(first.childIds[0]);
      if (only && !only.isMask) {
        shape = only;
        consumed.push(only);
      }
    }
    const clip = shape ? shapeClip(shape) : null;
    return clip ? { clip, consumed } : null;
  };

  const emit = (node: FigIrNode, parentId: string | null, inheritedVisible: boolean, inheritedOpacity: number): void => {
    if (draft.length >= LIMITS.nodes) throw new FigNativeError("FIG_FRAME_LIMIT", 422, "This frame has too many layers to import.", { limit: LIMITS.nodes });
    const visible = inheritedVisible && node.visible;
    const opacity = opacityOf(node, inheritedOpacity);
    const geometry = place(node);
    const id = makeId(node.id, usedIds);
    const name = safeLabel(node.name, node.type);
    const base = { id, name, parentId, ...geometry, opacity, visible, permission: "protected" as const };

    // A supported mask is consumed by its container (`maskOf`); one that reaches here is not.
    if (node.isMask) {
      recordUnsupported(node, "mask", sizeOf(node.id), "A mask is imported only as the single first layer of a group, as a rectangle, ellipse or vector shape; the other layers were left unclipped.");
      return;
    }
    if (UNSUPPORTED_TYPES.has(node.type)) {
      recordUnsupported(node, "unsupported-type", sizeOf(node.id));
      return;
    }
    if (node.type === "VECTOR" && !node.vector) {
      recordUnsupported(node, "vector-no-network", sizeOf(node.id));
      return;
    }
    const blendMode = blendOf(node.blendMode, (code, message) => warn(code, message, node));
    const blend = blendMode ? { blendMode } : {};
    if (node.clipsContent && !CONTAINER_TYPES.has(node.type)) warn("clipping-not-supported", "Clipping is not supported.", node);

    if (node.type === "VECTOR" && node.vector) {
      const vector = node.vector;
      if (!(node.width > 0) || !(node.height > 0) || !Number.isFinite(node.width) || !Number.isFinite(node.height)) {
        recordUnsupported(node, "vector-no-size", sizeOf(node.id));
        return;
      }
      const d = normalizePathData(vector.path, node.width, node.height);
      if (!d) {
        recordUnsupported(node, "vector-bad-path", sizeOf(node.id));
        return;
      }
      if (d.length > PATH_LIMIT) {
        // Never truncated: a cut path is a different shape.
        recordUnsupported(node, "path-too-large", sizeOf(node.id), `The path has ${d.length} characters; the limit is ${PATH_LIMIT}.`);
        return;
      }
      if (vector.mixedWinding) warn("mixed-fill-rule", "Regions use different winding rules; even-odd was used for all.", node);
      if (vector.regionFills) warn("region-fills-dropped", "Per-region fills were replaced by the layer's fill.", node);
      if (vector.vertexProps) warn("vector-vertex-props", "Per-vertex stroke caps, joins or handle settings were not imported.", node);
      if (vector.arc) warn("vector-arc", "Arc data was not imported; the traced outline was.", node);
      const dashBefore = countByCode["stroke-dash"] ?? 0;
      const paint = paintsOf(node, geometry);
      // paintsOf already warns for each stroke it imports; add the node's own dash pattern when none did.
      if (vector.dash && (countByCode["stroke-dash"] ?? 0) === dashBefore) warn("stroke-dash", "A dashed stroke was imported as solid.", node);
      // shortcut: open sub-paths are drawn with the layer's fill too (Figma only strokes them), upgrade with a per-subpath fill flag if it shows.
      draft.push({
        ...base,
        type: "path",
        path: d,
        ...(vector.evenOdd ? { fillRule: "evenodd" as const } : {}),
        ...paint,
        ...blend,
        shadow: shadowOf(node, (code, message) => warn(code, message, node)),
      });
      return;
    }

    if (CONTAINER_TYPES.has(node.type)) {
      // A blended container is drawn isolated, so its children carry the inherited opacity and the container's own stays 1 (never twice).
      const group: FigDraftNode = { ...base, ...(blendMode ? { opacity: 1 } : {}), ...blend, type: "group" };
      draft.push(group);
      groupNodes++;
      const mask = maskOf(node);
      const skip = new Set<string>();
      if (mask) {
        group.clip = mask.clip;
        for (const used of mask.consumed) skip.add(used.id);
        maskNodes += mask.consumed.length;
        clippedContainers++;
        if (node.clipsContent) warn("clip-not-combined", "This container has a mask and also clips its content; only the mask was applied.", node);
      } else if (node.clipsContent) {
        group.clip = boxClip(node, true);
        clippedContainers++;
      }
      if (node.type === "INSTANCE" || node.type === "COMPONENT" || node.type === "COMPONENT_SET") {
        warn("component-link", "The link to the Figma component is not imported; its layers are.", node);
      }
      if (visibleFills(node).length > 0 || visibleStrokes(node).length > 0) {
        warn("container-paint-dropped", "This container's own fill or stroke was not imported.", node);
      }
      for (const childId of node.childIds) {
        if (skip.has(childId)) continue;
        const child = byId.get(childId);
        if (child) emit(child, id, visible, opacity);
        else warn("missing-node", "A layer listed by the file was missing and was skipped.", node);
      }
      return;
    }

    if (node.type === "TEXT" && node.text) {
      const text = node.text;
      const clean = safeText(text.characters);
      if (clean.changed) warn("text-normalized", "Characters that cannot be stored were replaced.", node);
      const fontSize = clamp(text.fontSize ?? 16, LIMITS.text.fontSize.min, LIMITS.text.fontSize.max);
      if (text.fontSize !== null && fontSize !== text.fontSize) warn("font-size-clamped", `Font size ${text.fontSize} was clamped to ${fontSize}.`, node);
      let fontFamily = text.fontFamily ?? "Inter";
      if (!FONTS.includes(fontFamily)) {
        warn("font-fallback", `Font “${fontFamily}” is not available; Inter was used.`, node);
        fontFamily = "Inter";
      }
      const { weight, mapped } = weightOf(node);
      if (mapped) warn("font-weight-mapped", `Font weight ${text.fontWeight ?? text.fontStyle ?? "unknown"} was mapped to ${weight}.`, node);
      if (text.italic) warn("italic-not-supported", "Italic text was imported upright.", node);
      if (text.runsMixed) warn("mixed-text-style", "Mixed character styles were imported with the layer's base style.", node);
      if (text.textCase) warn("text-case", `Text case ${text.textCase} was not applied.`, node);
      if (text.textDecoration) warn("text-decoration", `Text decoration ${text.textDecoration} was not imported.`, node);
      if (text.hasList) warn("text-list", "List formatting was imported as plain text.", node);
      if (text.hasTextPicture) warn("text-picture", "A text picture was not imported.", node);
      if (text.align === "JUSTIFIED") warn("text-justified", "Justified text was imported left-aligned.", node);
      const paint = paintsOf(node, geometry, { text: true });
      draft.push({
        ...base,
        type: "text",
        ...paint,
        ...blend,
        shadow: shadowOf(node, (code, message) => warn(code, message, node)),
        text: clean.text,
        fontFamily,
        fontSize: round(fontSize, 2),
        fontStyle: weight,
        align: ALIGNS.includes(text.align.toLowerCase()) ? (text.align.toLowerCase() as "left" | "center" | "right") : "left",
        lineHeight: lineHeightOf(node, fontSize, (code, message) => warn(code, message, node)),
        letterSpacing: letterSpacingOf(node, fontSize, (code, message) => warn(code, message, node)),
      });
      textNodes++;
      return;
    }

    const image = node.image;
    const isRect = RECT_TYPES.has(node.type);
    const isEllipse = node.type === "ELLIPSE";
    if (image && !image.available) {
      warn("image-missing", "An image could not be read and was skipped.", node);
      if (!isRect) {
        recordUnsupported(node, "image-missing", 1);
        return;
      }
      // A rectangle may still have a solid fill behind the missing image.
    }
    if (image && image.available && isRect) {
      if (image.scaleMode === "CROP" || image.scaleMode === "TILE") {
        warn("image-scale-mode", `Image scale mode ${image.scaleMode} was imported as cover.`, node);
      }
      if (visibleFills(node).some((fill) => fill.type !== "IMAGE")) warn("mixed-image-fill", "An image covers the other fills of this layer; only the image was imported.", node);
      draft.push({
        ...base,
        ...blend,
        type: "image",
        imageHash: image.hash,
        fit: image.scaleMode === "FIT" ? "contain" : "cover",
        cornerRadius: radiusOf(node),
        shadow: shadowOf(node, (code, message) => warn(code, message, node)),
        stroke: solidStroke(node) ? hex(solidStroke(node)!.color) : undefined,
        strokeWidth: solidStroke(node) ? round(clamp(solidStroke(node)!.weight, LIMITS.strokeWidth.min, LIMITS.strokeWidth.max)) : undefined,
      });
      imageNodes++;
      return;
    }
    if (image && image.available && isEllipse) {
      recordUnsupported(node, "image-fill-on-ellipse", 1);
      return;
    }
    if (image && image.available) {
      // A frame with children keeps its children; its image fill cannot become one image layer.
      warn("container-image-dropped", "A container's image fill was not imported.", node);
    }

    if (isRect || isEllipse) {
      const paint = paintsOf(node, geometry, { skipImage: true });
      draft.push({
        ...base,
        type: isRect ? "rect" : "ellipse",
        ...paint,
        ...blend,
        cornerRadius: isRect ? radiusOf(node) : undefined,
        shadow: shadowOf(node, (code, message) => warn(code, message, node)),
      });
      return;
    }

    recordUnsupported(node, "unsupported-type", sizeOf(node.id));
  };

  for (const childId of root.childIds) {
    const child = byId.get(childId);
    if (child) emit(child, null, root.visible, clamp(root.opacity, 0, 1));
    else warn("missing-node", "A layer listed by the file was missing and was skipped.");
  }

  let rootClip: ClipShape | undefined;
  if (root.clipsContent) {
    const radius = radiusOf(root);
    rootClip = { x: 0, y: 0, width, height, ...(radius ? { radius } : {}) };
    clippedContainers++;
  }

  const draftDocument: FigCanvasDraft = {
    schemaVersion: 1,
    width,
    height,
    background: { color: frameBackground(root, (code, message) => warn(code, message, root)) },
    nodes: draft,
    ...(rootClip ? { clip: rootClip } : {}),
    source: { kind: "fig", ref: refLabel(root.name, "Figma frame"), importedAt: new Date().toISOString() },
  };

  const warningSummary: WarningSummary = { countByCode, omittedWarnings };
  return {
    frame: {
      id: root.id,
      name: root.name || "Figma frame",
      width,
      height,
      nodeCount: ir.nodes.length,
      textChars: ir.nodes.reduce((sum, node) => sum + (node.text?.characters.length ?? 0), 0),
    },
    document: draftDocument,
    // Assets are filled by the worker, which has the bytes.
    assets: [],
    warnings,
    warningSummary,
    unsupported,
    counts: {
      sourceNodes: ir.nodes.length,
      convertedNodes: draft.length,
      unsupportedNodes,
      textNodes,
      imageNodes,
      groupNodes,
      maskNodes,
      clippedContainers,
      gradientPaints,
      warningCount,
    },
    timings: { loadPageMs: 0, buildIrMs: 0, convertMs: round(performance.now() - started, 1) },
    sha256,
  };
}

export function finalizeImportDocument(
  plan: ConversionPlan,
  assetIds: ReadonlyMap<string, string>,
): { document: FigCanvasDraft; warnings: ImportWarning[] } {
  const warnings = [...plan.warnings];
  const nodes: FigDraftNode[] = [];
  for (const node of plan.document.nodes) {
    if (!node.imageHash) {
      nodes.push(node);
      continue;
    }
    const assetId = assetIds.get(node.imageHash);
    if (!assetId) {
      warnings.push({
        code: "image-missing-asset",
        message: `Image “${node.name}” could not be stored and was left out.`,
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
      });
      continue;
    }
    const { imageHash: _hash, ...rest } = node;
    nodes.push({ ...rest, assetId });
  }
  return { document: { ...plan.document, nodes }, warnings };
}
