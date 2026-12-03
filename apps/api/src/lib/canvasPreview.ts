import sharp from "sharp";
import type { CanvasDocumentJson, PaintJson, StrokePaintJson } from "./canvas.js";

// Renders a published Canvas slide to a small PNG for the Template Library. It is deliberately a plain SVG drawing, not
// the Konva editor: the server has no browser, and a thumbnail only has to show the layout. Images are embedded as data
// URLs; one that cannot be read is left out instead of failing the publish.

const THUMB_WIDTH = 540;

const xml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

const num = (n: number) => Math.round(n * 100) / 100;

const transform = (n: { x: number; y: number; width: number; height: number; rotation: number }) =>
  n.rotation ? ` transform="rotate(${num(n.rotation)} ${num(n.x + n.width / 2)} ${num(n.y + n.height / 2)})"` : "";

/** Every layer under a hidden group is hidden too: SVG has no inherited `visible`. */
function hiddenIds(doc: CanvasDocumentJson): Set<string> {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const hidden = new Set<string>();
  const isHidden = (n: (typeof doc.nodes)[number]): boolean => {
    const seen = new Set<string>();
    let cur: (typeof doc.nodes)[number] | undefined = n;
    while (cur) {
      if (!cur.visible) return true;
      if (!cur.parentId || seen.has(cur.parentId)) break;
      seen.add(cur.parentId);
      cur = byId.get(cur.parentId);
    }
    return false;
  };
  for (const n of doc.nodes) if (isHidden(n)) hidden.add(n.id);
  return hidden;
}

type AssetImage = { data: Buffer };
type ImageNode = Extract<CanvasDocumentJson["nodes"][number], { type: "image" }>;

function imageHref(asset: AssetImage | undefined): string | null {
  return asset ? `data:image/png;base64,${asset.data.toString("base64")}` : null;
}

function imageBox(n: ImageNode, img: AssetImage | undefined) {
  // Without the pixels the true aspect ratio is unknown; the layer's own box is the honest placeholder.
  if (!img) return { x: n.x, y: n.y, width: n.width, height: n.height, fit: "xMidYMid slice" };
  return { x: n.x, y: n.y, width: n.width, height: n.height, fit: n.fit === "contain" ? "xMidYMid meet" : "xMidYMid slice" };
}

type Clip = NonNullable<CanvasDocumentJson["clip"]>;

/** The clipPath body for one clip: a rotated (rounded) rectangle, or its 0..1000 path stretched to the box. Coordinates are absolute. */
function clipShapeSvg(c: Clip): string {
  const k = (v: number) => Math.round(v * 1e6) / 1e6;
  const turn = c.rotation ? `rotate(${num(c.rotation)} ${num(c.x + c.width / 2)} ${num(c.y + c.height / 2)}) ` : "";
  if (c.path) {
    const rule = c.fillRule ?? "nonzero";
    return `<path d="${c.path}" fill-rule="${rule}" clip-rule="${rule}" transform="${turn}translate(${num(c.x)} ${num(c.y)}) scale(${k(c.width / 1000)} ${k(c.height / 1000)})"/>`;
  }
  return `<rect x="${num(c.x)}" y="${num(c.y)}" width="${num(c.width)}" height="${num(c.height)}" rx="${num(c.radius ?? 0)}"${turn ? ` transform="${turn.trim()}"` : ""}/>`;
}

const k = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * Scales path data by (sx, sy): every command's numbers are positions or lengths along x or y, so a pure scale is right
 * for absolute and relative commands alike (H/V take one axis, the rest alternate x, y). Null when the data is not
 * M/L/H/V/C/S/Q/T/Z (the schema allows nothing else). The editor draws a path as `scalePath(d, w/1000, h/1000)`.
 */
export function scalePath(d: string, sx: number, sy: number): string | null {
  const out: string[] = [];
  let consumed = 0;
  for (const match of d.matchAll(/([A-Za-z])([^A-Za-z]*)/g)) {
    if (match.index !== consumed) return null;
    consumed += match[0].length;
    const upper = match[1].toUpperCase();
    if (!"MLHVCSQTZ".includes(upper)) return null;
    const numbers = (match[2].match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    if (numbers.some((v) => !Number.isFinite(v))) return null;
    out.push(match[1] + numbers.map((v, i) => k(v * (upper === "H" || (upper !== "V" && i % 2 === 0) ? sx : sy))).join(" "));
  }
  return consumed === d.length && out.length > 0 ? out.join("") : null;
}

type Node = CanvasDocumentJson["nodes"][number];
type Leaf = Exclude<Node, { type: "group" }>;

/** The paints a layer draws: its arrays, or the singular fill / stroke every older document has. */
function paintsOf(n: Leaf): { fills: PaintJson[]; strokes: StrokePaintJson[] } {
  if (n.type === "image") return { fills: [], strokes: [] };
  const fills: PaintJson[] = n.fills ?? (n.fill ? [{ type: "solid", color: n.fill }] : n.type === "text" ? [{ type: "solid", color: "#000000" }] : []);
  // shortcut: a text layer's singular stroke was never drawn by the preview and stays that way; only `strokes` is.
  const strokes: StrokePaintJson[] = n.strokes ?? (n.stroke && n.type !== "text" ? [{ paint: { type: "solid", color: n.stroke }, width: n.strokeWidth ?? 1 }] : []);
  return { fills, strokes };
}

function slideSvg(doc: CanvasDocumentJson, assets: ReadonlyMap<string, AssetImage>): string {
  const hidden = hiddenIds(doc);
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const defs: string[] = [];
  const clipIds = new Map<string, string>(); // group id -> clipPath id
  const clipId = (key: string, clip: Clip) => {
    let id = clipIds.get(key);
    if (!id) {
      id = `clip${clipIds.size}`;
      clipIds.set(key, id);
      defs.push(`<clipPath id="${id}">${clipShapeSvg(clip)}</clipPath>`);
    }
    return id;
  };
  let gradients = 0;

  /** The SVG attribute value of one paint; a gradient becomes a def in the layer's own coordinates (origin + box). */
  const paintValue = (p: PaintJson, box: { x: number; y: number; w: number; h: number }): string => {
    if (p.type === "solid") return p.color;
    const id = `grad${gradients++}`;
    const stops = p.stops.map((s) => `<stop offset="${k(s.position)}" stop-color="${s.color}" stop-opacity="${k(s.opacity)}"/>`).join("");
    defs.push(
      p.type === "linear-gradient"
        ? `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${k(box.x + p.start.x * box.w)}" y1="${k(box.y + p.start.y * box.h)}" x2="${k(box.x + p.end.x * box.w)}" y2="${k(box.y + p.end.y * box.h)}">${stops}</linearGradient>`
        : `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${k(box.x + p.center.x * box.w)}" cy="${k(box.y + p.center.y * box.h)}" r="${k(p.radius * Math.max(box.w, box.h))}">${stops}</radialGradient>`,
    );
    return `url(#${id})`;
  };
  const opacityAttr = (name: string, o: number | undefined) => (o !== undefined && o < 1 ? ` ${name}-opacity="${k(o)}"` : "");

  /**
   * A node's paints as shapes: fills bottom to top, then strokes. At most one of each is ONE shape carrying the layer's
   * opacity and rotation itself; more share a group (the paints keep their own opacity on each shape).
   */
  const paintedShapes = (
    n: Exclude<Leaf, { type: "image" }>,
    shape: (attrs: string, extra: string) => string,
    box: { x: number; y: number; w: number; h: number },
    common: string,
    alwaysGroup = false,
  ): string => {
    const { fills, strokes } = paintsOf(n);
    const fillAttr = (p?: PaintJson) => (p ? ` fill="${paintValue(p, box)}"${opacityAttr("fill", p.opacity)}` : ' fill="none"');
    const strokeAttr = (s?: StrokePaintJson) => (s ? ` stroke="${paintValue(s.paint, box)}" stroke-width="${num(s.width)}"${opacityAttr("stroke", s.paint.opacity)}` : "");
    if (fills.length <= 1 && strokes.length <= 1) {
      const attrs = fillAttr(fills[0]) + strokeAttr(strokes[0]);
      return alwaysGroup ? `<g ${common}>${shape(attrs, "")}</g>` : shape(attrs, ` ${common}`);
    }
    const shapes = [...fills.map((p) => shape(fillAttr(p), "")), ...strokes.map((s) => shape(' fill="none"' + strokeAttr(s), ""))];
    return `<g ${common}>${shapes.join("")}</g>`;
  };

  function drawNode(n: Leaf): string {
    const common = `opacity="${num(n.opacity)}"${transform(n)}`;
    if (n.type === "image") {
      const img = assets.get(n.assetId);
      const href = imageHref(img);
      if (!href) return "";
      const box = imageBox(n, img);
      return `<image x="${num(box.x)}" y="${num(box.y)}" width="${num(box.width)}" height="${num(box.height)}" preserveAspectRatio="${box.fit}" href="${href}" ${common}/>`;
    }
    const at = { x: n.x, y: n.y, w: n.width, h: n.height };
    if (n.type === "path") {
      // The data lives in a 0..1000 box; it is drawn scaled to the layer's pixels (stroke widths are plain pixels), moved to (x, y).
      const d = scalePath(n.path, n.width / 1000, n.height / 1000);
      if (!d) return "";
      return paintedShapes(n, (attrs) => `<path d="${d}" fill-rule="${n.fillRule ?? "nonzero"}" transform="translate(${num(n.x)} ${num(n.y)})"${attrs}/>`, { ...at, x: 0, y: 0 }, common, true);
    }
    if (n.type === "rect") {
      return paintedShapes(n, (attrs, extra) => `<rect x="${num(n.x)}" y="${num(n.y)}" width="${num(n.width)}" height="${num(n.height)}" rx="${num(n.cornerRadius ?? 0)}"${attrs}${extra}/>`, at, common);
    }
    if (n.type === "ellipse") {
      return paintedShapes(n, (attrs, extra) => `<ellipse cx="${num(n.x + n.width / 2)}" cy="${num(n.y + n.height / 2)}" rx="${num(n.width / 2)}" ry="${num(n.height / 2)}"${attrs}${extra}/>`, at, common);
    }
    const anchor = n.align === "center" ? "middle" : n.align === "right" ? "end" : "start";
    const x = n.align === "center" ? n.x + n.width / 2 : n.align === "right" ? n.x + n.width : n.x;
    const lineHeight = n.fontSize * (n.lineHeight || 1.2);
    const spans = n.text
      .split("\n")
      .map((line, i) => `<tspan x="${num(x)}" dy="${i === 0 ? 0 : num(lineHeight)}">${xml(line)}</tspan>`)
      .join("");
    return paintedShapes(
      n,
      (attrs, extra) =>
        `<text x="${num(x)}" y="${num(n.y)}" dominant-baseline="text-before-edge" text-anchor="${anchor}"${attrs} font-family="sans-serif" font-size="${num(n.fontSize)}" font-weight="${n.fontStyle}" letter-spacing="${num(n.letterSpacing)}"${extra}>${spans}</text>`,
      at,
      common,
    );
  }

  /** A layer's descendants (any depth) in paint order. */
  const descendants = (group: Node): Node[] =>
    doc.nodes.filter((d) => {
      const seen = new Set<string>([d.id]);
      for (let cur = d.parentId ? byId.get(d.parentId) : undefined; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
        if (cur === group) return true;
        seen.add(cur.id);
      }
      return false;
    });

  /** The blend goes on the OUTERMOST wrapper of what it blends, so it meets the backdrop and not an isolated copy of itself. */
  const blended = (svg: string, mode: string | undefined) => (mode ? `<g style="mix-blend-mode:${mode}">${svg}</g>` : svg);

  /**
   * Draws a list of layers in order. A group with a clip or a blend mode OWNS its descendants (a real <g>: clip, then an
   * isolated group, then the blend), the same ownership as the editor; any other group draws nothing itself.
   * `outer` wraps each top-level item (the document's clip) inside its blend.
   */
  function drawList(list: readonly Node[], outer: (svg: string) => string): string {
    const done = new Set<string>();
    let out = "";
    for (const n of list) {
      if (done.has(n.id) || hidden.has(n.id)) continue;
      if (n.type === "group") {
        if (!n.clip && !n.blendMode) continue;
        const inside = descendants(n);
        for (const d of inside) done.add(d.id);
        const body = drawList(inside, (svg) => svg);
        if (!body) continue;
        const clip = n.clip ? ` clip-path="url(#${clipId(n.id, n.clip)})"` : "";
        out += blended(outer(`<g${clip}${n.blendMode ? ' style="isolation:isolate"' : ""}>${body}</g>`), n.blendMode);
      } else {
        const svg = drawNode(n);
        if (svg) out += blended(outer(svg), n.blendMode);
      }
    }
    return out;
  }

  const content = drawList(doc.nodes, (svg) => (doc.clip ? `<g clip-path="url(#${clipId("", doc.clip)})">${svg}</g>` : svg));
  const parts = [`<rect width="${doc.width}" height="${doc.height}" fill="${doc.background.color}"/>`, ...(defs.length ? [`<defs>${defs.join("")}</defs>`] : []), content];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}">${parts.join("")}</svg>`;
}

/** One PNG per slide, in order. `assets` holds the bytes of the images the documents name, by asset id. */
export async function renderCanvasPreviews(
  docs: readonly CanvasDocumentJson[],
  assets: ReadonlyMap<string, AssetImage>,
): Promise<Buffer[]> {
  return Promise.all(
    docs.map(async (doc) => {
      const svg = Buffer.from(slideSvg(doc, assets));
      return sharp(svg).resize({ width: Math.min(THUMB_WIDTH, doc.width), withoutEnlargement: true }).png().toBuffer();
    }),
  );
}
