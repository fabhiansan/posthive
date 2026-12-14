/**
 * Types for the native `.fig` import (F3). The parser never leaks its own types past
 * `parserAdapter.ts`: this file is the boundary the converter and the route work with.
 */

export type FigNativeErrorCode =
  | "FIG_INVALID"
  | "FIG_LIMIT"
  | "FIG_TOO_LARGE"
  | "FIG_BUSY"
  | "FIG_TIMEOUT"
  | "FIG_WORKER_FAILED"
  | "FIG_UNSUPPORTED"
  | "FIG_NOT_FOUND"
  | "FIG_ABORTED"
  | "FIG_NO_FRAMES"
  | "FIG_NO_PAGES"
  | "FIG_FRAME_LIMIT"
  | "FIG_TEXT_LIMIT"
  | "FIG_FRAME_TOO_LARGE"
  // The F4.3 paint gate, raised by the convert route: not a Figma failure, but it flows through the same refusal path.
  | "PAINT_WRITE_DISABLED"
  // Multi-frame (carousel) import, raised by the convert route and by persist: same refusal path.
  | "FRAME_NOT_IMPORTABLE"
  | "FRAME_SIZE_MISMATCH"
  | "DECK_TOO_LARGE"
  | "DECK_WRITE_DISABLED"
  | "IMPORT_TIMEOUT"
  | "FIG_CONVERT_FAILED"
  // Replacing the document of the design an earlier import made (the editable Review return).
  | "DESIGN_NOT_FOUND"
  | "DESIGN_LINKED"
  | "DESIGN_PUBLISHED"
  | "VERSION_CONFLICT"
  // Convert idempotency: the same Idempotency-Key was sent for a different request.
  | "IDEMPOTENCY_KEY_MISMATCH";

export class FigNativeError extends Error {
  constructor(
    readonly code: FigNativeErrorCode,
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "FigNativeError";
  }
}

export interface ImportScope {
  userId: string;
  workspaceId: string;
}

export interface ImportPage {
  id: string;
  name: string;
}

/** Stage timings of one open, in ms. `stagingMs` and `totalMs` are added by the route; the rest by the session and worker. */
export interface OpenTimings {
  /** Worker: parsing the archive into a session. */
  sessionMs: number;
  /** Worker: reading the staged file and hashing it. */
  readMs?: number;
  /** Worker: loading the WASM decompressor. */
  parserInitMs?: number;
  /** Session: staged-file checks before the worker starts. */
  validationMs?: number;
  /** Session: how long this open waited for its worker to be ready (0 when a pre-warmed worker was already ready). */
  workerBootMs?: number;
  /** Session: the worker was booted ahead of the request. */
  warmWorker?: boolean;
  /** Session: the whole `openFigImport` call. */
  openMs?: number;
  /** Route: multipart receive + write to staging. */
  stagingMs?: number;
  /** Route: the whole request handler. */
  totalMs?: number;
}

export interface OpenedImport {
  importId: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  pages: ImportPage[];
  /** Epoch ms when the idle lease ends (capped by `hardExpiresAt`); `POST …/heartbeat` renews it. */
  expiresAt: number;
  /** Epoch ms when the session ends whatever happens. */
  hardExpiresAt: number;
  timings: OpenTimings;
}

export interface FrameSummary {
  id: string;
  name: string;
  kind: string;
  width: number;
  height: number;
  depth: number;
  nodeCount: number;
  textChars: number;
  overCap: boolean;
  overTextCap: boolean;
  unsupportedEstimate: number;
}

export interface ImportWarning {
  code: string;
  message: string;
  nodeId?: string;
  nodeName?: string;
  nodeType?: string;
  count?: number;
}

export interface UnsupportedRecord {
  nodeId: string;
  nodeName: string;
  nodeType: string;
  reason: string;
  count: number;
}

/** An image hash becomes a file name in the session folder and a route segment: only this shape is ever accepted. */
export const FIG_IMAGE_HASH = /^[A-Za-z0-9_-]{1,64}$/;

export interface ExtractedAsset {
  hash: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  /** Server-only staging path. Never returned to the browser. */
  tempPath: string;
  nodeIds: string[];
}

export interface WarningSummary {
  countByCode: Record<string, number>;
  omittedWarnings: number;
}

export interface ConversionCounts {
  sourceNodes: number;
  convertedNodes: number;
  unsupportedNodes: number;
  textNodes: number;
  imageNodes: number;
  groupNodes: number;
  maskNodes: number;
  clippedContainers: number;
  /** Fills and strokes stored as real gradients (not solid fallbacks). */
  gradientPaints: number;
  warningCount: number;
}

export interface ConversionPlan {
  frame: { id: string; name: string; width: number; height: number; nodeCount: number; textChars: number };
  document: FigCanvasDraft;
  assets: ExtractedAsset[];
  warnings: ImportWarning[];
  warningSummary: WarningSummary;
  unsupported: UnsupportedRecord[];
  counts: ConversionCounts;
  timings: { loadPageMs: number; buildIrMs: number; convertMs: number };
  sha256: string;
  /** Set by the worker (not the converter): the frame's Figma type and its page, so a multi-frame import can refuse a SECTION or another page. */
  frameKind?: string;
  pageId?: string | null;
}

export interface FigIrColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** One gradient stop: its place on the gradient line (0..1), its colour and its alpha (`color.a`, clamped). */
export interface FigIrStop {
  position: number;
  color: FigIrColor;
  opacity: number;
}

/** Figma's paint transform: maps the node's unit box to gradient space (a linear gradient runs (0,.5) to (1,.5)). */
export interface FigIrTransform {
  m00: number;
  m01: number;
  m02: number;
  m10: number;
  m11: number;
  m12: number;
}

export interface FigIrPaint {
  type: string;
  visible: boolean;
  opacity: number;
  color: FigIrColor | null;
  /** Gradient stops in source order, positions and alpha kept. */
  stops: FigIrStop[];
  /** Null when the file has none (read as the identity, left to right). */
  gradientTransform?: FigIrTransform | null;
  blendMode: string | null;
  imageHash: string | null;
  imageScaleMode: string | null;
}

export interface FigIrStroke extends FigIrPaint {
  weight: number;
  align: string | null;
  dash: number[];
}

export interface FigIrEffect {
  type: string;
  visible: boolean;
  color: FigIrColor | null;
  offsetX: number;
  offsetY: number;
  radius: number;
  spread: number;
}

export interface FigIrText {
  characters: string;
  fontFamily: string | null;
  fontWeight: number | null;
  italic: boolean;
  fontStyle: string | null;
  fontSize: number | null;
  align: string;
  lineHeight: { value: number; unit: string } | null;
  letterSpacing: { value: number; unit: string } | null;
  runsMixed: boolean;
  textCase: string | null;
  textDecoration: string | null;
  hasList: boolean;
  hasTextPicture: boolean;
}

export interface FigIrImage {
  hash: string;
  scaleMode: string | null;
  available: boolean;
  format: string | null;
  width: number | null;
  height: number | null;
}

/** A VECTOR's geometry as SVG path data in node-local pixels, plus what a single path cannot carry. */
export interface FigIrVector {
  /** Joined `vectorNetworkToSVGPaths(network, 2)`, absolute commands, node-local pixels. */
  path: string;
  evenOdd: boolean;
  mixedWinding: boolean;
  regionFills: boolean;
  vertexProps: boolean;
  arc: boolean;
  dash: boolean;
}

export interface FigIrNode {
  id: string;
  sourceId: string | null;
  type: string;
  name: string;
  childIds: string[];
  absolute: { x: number; y: number; rotation: number };
  width: number;
  height: number;
  visible: boolean;
  opacity: number;
  fills: FigIrPaint[];
  strokes: FigIrStroke[];
  effects: FigIrEffect[];
  blendMode: string | null;
  isMask: boolean;
  /** Figma's mask kind (ALPHA, VECTOR, LUMINANCE); only meaningful with `isMask`. */
  maskType?: string | null;
  clipsContent: boolean;
  cornerRadius: number | null;
  cornerRadii: [number, number, number, number] | null;
  text: FigIrText | null;
  image: FigIrImage | null;
  componentId: string | null;
  /** Set only for a VECTOR with a usable network; a VECTOR without it stays unsupported. */
  vector?: FigIrVector | null;
}

export interface FigIrFrame {
  root: FigIrNode;
  nodes: FigIrNode[];
  imageHashes: string[];
}

export type CanvasBlendMode =
  | "multiply"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "color-dodge"
  | "color-burn"
  | "hard-light"
  | "soft-light"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

export interface CanvasGradientStop {
  position: number;
  color: string;
  opacity: number;
}

export type CanvasPaint =
  | { type: "solid"; color: string; opacity?: number }
  | { type: "linear-gradient"; stops: CanvasGradientStop[]; start: { x: number; y: number }; end: { x: number; y: number }; opacity?: number }
  | { type: "radial-gradient"; stops: CanvasGradientStop[]; center: { x: number; y: number }; radius: number; opacity?: number };

export interface CanvasStrokePaint {
  paint: CanvasPaint;
  width: number;
  align?: "center";
}

export interface FigDraftNode {
  id: string;
  name: string;
  parentId: string | null;
  type: "rect" | "ellipse" | "group" | "text" | "image" | "path";
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  permission: "protected";
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  /** Canvas paints (F4.3). Never together with `fill`; never together with `stroke`/`strokeWidth` for `strokes`. */
  fills?: CanvasPaint[];
  strokes?: CanvasStrokePaint[];
  blendMode?: CanvasBlendMode;
  cornerRadius?: number;
  shadow?: { color: string; blur: number; offsetX: number; offsetY: number; opacity: number };
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  fontStyle?: "400" | "500" | "600" | "700";
  align?: "left" | "center" | "right";
  lineHeight?: number;
  letterSpacing?: number;
  imageHash?: string;
  assetId?: string;
  fit?: "cover" | "contain";
  path?: string;
  fillRule?: "nonzero" | "evenodd";
  /** A group's clip: it trims the group's descendants (a Figma mask or a frame that clips). */
  clip?: ClipShape;
}

/** Canvas clip metadata: absolute artboard coordinates; rotation is clockwise about the box centre. */
export interface ClipShape {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  radius?: number;
  /** Normalized 0..1000 path, drawn in a 0..1000 box scaled to width × height. */
  path?: string;
  fillRule?: "nonzero" | "evenodd";
}

export interface FigCanvasDraft {
  schemaVersion: 1;
  width: number;
  height: number;
  background: { color: string };
  nodes: FigDraftNode[];
  clip?: ClipShape;
  source: { kind: string; ref?: string; importedAt?: string };
}
