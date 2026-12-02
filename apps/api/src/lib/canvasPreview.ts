import sharp from "sharp";
import type { CanvasDocumentJson } from "./canvas.js";

// Renders a published Canvas slide to a small PNG for the Template Library. It is deliberately a plain SVG drawing, not
// the Konva editor: the server has no browser, and a thumbnail only has to show the layout. Images are embedded as data
// URLs; one that cannot be read is left out instead of failing the publish.

const THUMB_WIDTH = 540;

const xml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

const num = (n: number) => Math.round(n * 100) / 100;

const transform = (n: { x: number; y: number; width: number; height: number; rotation: number }) =>
  n.rotation ? ` transform="rotate(${num(n.rotation)} ${num(n.x + n.width / 2)} ${num(n.y + n.height / 2)})"` : "";

const paint = (n: { fill?: string; stroke?: string; strokeWidth?: number }) =>
  `${n.fill ? ` fill="${n.fill}"` : ' fill="none"'}${n.stroke ? ` stroke="${n.stroke}" stroke-width="${num(n.strokeWidth ?? 1)}"` : ""}`;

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

function slideSvg(doc: CanvasDocumentJson, assets: ReadonlyMap<string, AssetImage>): string {
  const hidden = hiddenIds(doc);
  const parts: string[] = [`<rect width="${doc.width}" height="${doc.height}" fill="${doc.background.color}"/>`];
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
  /** Wraps one drawn layer in the clips of its ancestor groups (innermost next to it) and the document's (outermost). */
  const clipped = (n: (typeof doc.nodes)[number], svg: string): string => {
    const seen = new Set<string>([n.id]);
    let out = svg;
    for (let cur = n.parentId ? byId.get(n.parentId) : undefined; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
      seen.add(cur.id);
      if (cur.type === "group" && cur.clip) out = `<g clip-path="url(#${clipId(cur.id, cur.clip)})">${out}</g>`;
    }
    return doc.clip ? `<g clip-path="url(#${clipId("", doc.clip)})">${out}</g>` : out;
  };
  for (const n of doc.nodes) {
    if (hidden.has(n.id) || n.type === "group") continue;
    const before = parts.length;
    drawNode(n);
    if (parts.length > before) parts[before] = clipped(n, parts[before]);
  }
  if (defs.length) parts.splice(1, 0, `<defs>${defs.join("")}</defs>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}">${parts.join("")}</svg>`;

  function drawNode(n: Exclude<(typeof doc.nodes)[number], { type: "group" }>) {
    const common = `opacity="${num(n.opacity)}"${transform(n)}`;
    if (n.type === "rect") {
      parts.push(`<rect x="${num(n.x)}" y="${num(n.y)}" width="${num(n.width)}" height="${num(n.height)}" rx="${num(n.cornerRadius ?? 0)}"${paint(n)} ${common}/>`);
    } else if (n.type === "ellipse") {
      parts.push(`<ellipse cx="${num(n.x + n.width / 2)}" cy="${num(n.y + n.height / 2)}" rx="${num(n.width / 2)}" ry="${num(n.height / 2)}"${paint(n)} ${common}/>`);
    } else if (n.type === "text") {
      const anchor = n.align === "center" ? "middle" : n.align === "right" ? "end" : "start";
      const x = n.align === "center" ? n.x + n.width / 2 : n.align === "right" ? n.x + n.width : n.x;
      const lineHeight = n.fontSize * (n.lineHeight || 1.2);
      const lines = n.text.split("\n");
      const spans = lines
        .map((line, i) => `<tspan x="${num(x)}" dy="${i === 0 ? 0 : num(lineHeight)}">${xml(line)}</tspan>`)
        .join("");
      parts.push(
        `<text x="${num(x)}" y="${num(n.y)}" dominant-baseline="text-before-edge" text-anchor="${anchor}" fill="${n.fill ?? "#000000"}" font-family="sans-serif" font-size="${num(n.fontSize)}" font-weight="${n.fontStyle}" letter-spacing="${num(n.letterSpacing)}" ${common}>${spans}</text>`,
      );
    } else if (n.type === "path") {
      // The data lives in a 0..1000 box: move to (x, y), stretch by width/1000 x height/1000. The stroke is divided by the
      // x scale so it stays strokeWidth px (as the editor does). The group carries rotation about the box centre, like the others.
      const k = (v: number) => Math.round(v * 1e6) / 1e6;
      const stroke = n.stroke ? ` stroke="${n.stroke}" stroke-width="${k(((n.strokeWidth ?? 1) * 1000) / n.width)}"` : "";
      parts.push(
        `<g ${common}><path d="${n.path}" fill-rule="${n.fillRule ?? "nonzero"}" fill="${n.fill ?? "none"}"${stroke} transform="translate(${num(n.x)} ${num(n.y)}) scale(${k(n.width / 1000)} ${k(n.height / 1000)})"/></g>`,
      );
    } else if (n.type === "image") {
      const img = assets.get(n.assetId);
      const href = imageHref(img);
      if (!href) return;
      const box = imageBox(n, img);
      parts.push(`<image x="${num(box.x)}" y="${num(box.y)}" width="${num(box.width)}" height="${num(box.height)}" preserveAspectRatio="${box.fit}" href="${href}" ${common}/>`);
    }
  }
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
