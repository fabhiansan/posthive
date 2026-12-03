/**
 * What a layer's paints become on the Konva stage. Pure (no Konva at runtime, no DOM unless a radial stroke is drawn), so
 * it is tested without a canvas; CanvasStage reads every decision from here.
 *
 * Points of a gradient are stored normalized to the layer's box (x by width, y by height; a radius by the longer side). A
 * rect, text and path draw from their top-left corner, so pixel = normalized * size. An ellipse draws from its centre
 * (Konva), so (width / 2, height / 2) is subtracted. Rotation is the node's, applied after the paint, so it turns with the layer.
 */

import type Konva from "konva";
import type { CanvasNode, Paint, StrokePaint } from "./document";

/** A layer's fills, bottom first. The legacy `fill` is one solid paint; `fills` (possibly empty) takes over when present. */
export const nodeFills = (n: CanvasNode): Paint[] => n.fills ?? (n.fill ? [{ type: "solid", color: n.fill }] : []);

/** A layer's strokes, bottom first. The legacy `stroke` + `strokeWidth` (default 1) is one solid stroke. */
export const nodeStrokes = (n: CanvasNode): StrokePaint[] =>
  n.strokes ?? (n.stroke ? [{ paint: { type: "solid", color: n.stroke }, width: n.strokeWidth ?? 1 }] : []);

export interface PaintPlan {
  fills: Paint[];
  /** Only strokes that draw something (width > 0). */
  strokes: StrokePaint[];
  /** More than one fill or stroke: one Konva Group holds a shape per paint. Otherwise the layer is one shape. */
  grouped: boolean;
  /** The group is composited as one image: the node blends or is see-through, so its paints must not show through each other. */
  isolated: boolean;
}

export function paintPlan(n: CanvasNode): PaintPlan {
  const fills = nodeFills(n);
  const strokes = nodeStrokes(n).filter((s) => s.width > 0);
  const grouped = fills.length > 1 || strokes.length > 1;
  return { fills, strokes, grouped, isolated: grouped && (n.blendMode !== undefined || n.opacity < 1) };
}

/** A group layer needs a real Konva container (no id) when it clips or blends; otherwise it draws nothing and its children are top-level. */
export const isContainer = (n: CanvasNode): boolean => n.type === "group" && (n.clip !== undefined || n.blendMode !== undefined);

const hex = (c: string): [number, number, number] => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

/** A CSS colour: the hex itself when opaque, else rgba(). Paint opacity and stop opacity are folded in here, never into the shape's opacity. */
export function cssColor(color: string, opacity: number): string {
  const a = Math.min(1, Math.max(0, opacity));
  if (a >= 1) return color;
  const [r, g, b] = hex(color);
  return `rgba(${r},${g},${b},${Math.round(a * 1e4) / 1e4})`;
}

const stopList = (paint: Exclude<Paint, { type: "solid" }>): Array<number | string> =>
  paint.stops.flatMap((s) => [s.position, cssColor(s.color, s.opacity * (paint.opacity ?? 1))]);

/** The geometry every gradient needs: the box in pixels and the origin of the shape's local space inside it. */
export interface PaintBox {
  width: number;
  height: number;
  /** An ellipse is drawn from its centre: (width / 2, height / 2). Everything else from its top-left: (0, 0). */
  offsetX?: number;
  offsetY?: number;
}

const pt = (p: { x: number; y: number }, b: PaintBox) => ({ x: p.x * b.width - (b.offsetX ?? 0), y: p.y * b.height - (b.offsetY ?? 0) });

const GRADIENT_CLEAR: Partial<Konva.ShapeConfig> = {
  fillLinearGradientStartPoint: undefined,
  fillLinearGradientEndPoint: undefined,
  fillLinearGradientColorStops: undefined,
  fillRadialGradientStartPoint: undefined,
  fillRadialGradientEndPoint: undefined,
  fillRadialGradientStartRadius: undefined,
  fillRadialGradientEndRadius: undefined,
  fillRadialGradientColorStops: undefined,
};
const STROKE_LINEAR_CLEAR: Partial<Konva.ShapeConfig> = {
  strokeLinearGradientStartPoint: undefined,
  strokeLinearGradientEndPoint: undefined,
  strokeLinearGradientColorStops: undefined,
};
const STROKE_RADIAL_CLEAR: Partial<Konva.ShapeConfig> = {
  strokeRadialGradientStartPoint: undefined,
  strokeRadialGradientEndPoint: undefined,
  strokeRadialGradientStartRadius: undefined,
  strokeRadialGradientEndRadius: undefined,
  strokeRadialGradientColorStops: undefined,
};

/** Konva props that fill with this paint (nothing for undefined). */
export function konvaFill(paint: Paint | undefined, box: PaintBox): Konva.ShapeConfig {
  if (!paint) return { fill: undefined, fillPriority: "color", ...GRADIENT_CLEAR };
  const o = paint.opacity ?? 1;
  if (paint.type === "solid") return { fill: cssColor(paint.color, o), fillPriority: "color", ...GRADIENT_CLEAR };
  if (paint.type === "linear-gradient") {
    return {
      fill: undefined,
      fillPriority: "linear-gradient",
      fillLinearGradientStartPoint: pt(paint.start, box),
      fillLinearGradientEndPoint: pt(paint.end, box),
      fillLinearGradientColorStops: stopList(paint),
      fillRadialGradientColorStops: undefined,
      fillRadialGradientStartPoint: undefined,
      fillRadialGradientEndPoint: undefined,
      fillRadialGradientStartRadius: undefined,
      fillRadialGradientEndRadius: undefined,
    };
  }
  const c = pt(paint.center, box);
  return {
    fill: undefined,
    fillPriority: "radial-gradient",
    fillRadialGradientStartPoint: c,
    fillRadialGradientEndPoint: c,
    fillRadialGradientStartRadius: 0,
    fillRadialGradientEndRadius: paint.radius * Math.max(box.width, box.height),
    fillRadialGradientColorStops: stopList(paint),
    fillLinearGradientColorStops: undefined,
    fillLinearGradientStartPoint: undefined,
    fillLinearGradientEndPoint: undefined,
  };
}

let scratch: CanvasRenderingContext2D | null = null;
/** Konva has no radial stroke gradient, so it is made as a CanvasGradient (not tied to a context) and set as the stroke. */
const browserRadial = (x: number, y: number, r: number, stops: Array<number | string>): CanvasGradient => {
  scratch ??= document.createElement("canvas").getContext("2d");
  const g = scratch!.createRadialGradient(x, y, 0, x, y, r);
  for (let i = 0; i < stops.length; i += 2) g.addColorStop(stops[i] as number, stops[i + 1] as string);
  return g;
};
export type RadialStroke = (x: number, y: number, r: number, stops: Array<number | string>) => CanvasGradient;

/** Konva props that stroke with this paint; no stroke at all for undefined (width 0). */
export function konvaStroke(s: StrokePaint | undefined, box: PaintBox, radial: RadialStroke = browserRadial): Konva.ShapeConfig {
  if (!s) return { stroke: undefined, strokeWidth: 0, ...STROKE_LINEAR_CLEAR, ...STROKE_RADIAL_CLEAR };
  const { paint, width } = s;
  const o = paint.opacity ?? 1;
  if (paint.type === "solid") return { stroke: cssColor(paint.color, o), strokeWidth: width, ...STROKE_LINEAR_CLEAR, ...STROKE_RADIAL_CLEAR };
  if (paint.type === "linear-gradient") {
    return {
      stroke: undefined,
      strokeWidth: width,
      strokeLinearGradientStartPoint: pt(paint.start, box),
      strokeLinearGradientEndPoint: pt(paint.end, box),
      strokeLinearGradientColorStops: stopList(paint),
      ...STROKE_RADIAL_CLEAR,
    };
  }
  const c = pt(paint.center, box);
  return {
    strokeWidth: width,
    stroke: radial(c.x, c.y, paint.radius * Math.max(box.width, box.height), stopList(paint)),
    ...STROKE_LINEAR_CLEAR,
  };
}
