import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { MARKETING_BINDINGS, PHOTO_BINDINGS } from "./copywriting.js";

/**
 * The strict schema of a saved Canvas design (CanvasDocument v1), and the rules for a design's name.
 *
 * MIRRORS apps/canvas/src/limits.ts and document.ts. KEEP IDENTICAL, the way contentTypes.ts mirrors the web's:
 * API code cannot import from apps/canvas (the Docker build copies only apps/api), so the numbers are repeated
 * here, and canvas.test.ts (which can import it) fails when the two drift.
 *
 * What is stored is exactly what the client sent: this file validates and never rewrites. In particular text
 * content is never trimmed or normalized. Every object is strict, so a stray key (a `url`, an `href`) is refused:
 * a document can name an image only by its asset id.
 */

const range = (min: number, max: number) => ({ min, max }) as const;

export const LIMITS = {
  nodes: 500,
  totalText: 80_000,
  side: range(1, 8192),
  designName: range(1, 100),
  nodeName: range(1, 80),
  id: /^[A-Za-z0-9_-]{1,64}$/,
  position: range(-100_000, 100_000),
  size: range(1, 20_000),
  rotation: range(-3600, 3600),
  opacity: range(0, 1),
  color: /^#[0-9A-Fa-f]{6}$/,
  strokeWidth: range(0, 500),
  cornerRadius: range(0, 20_000),
  shadow: { blur: range(0, 500), offset: range(-1000, 1000), opacity: range(0, 1) },
  text: {
    length: 5000,
    fontSize: range(1, 1000),
    lineHeight: range(0.5, 3),
    letterSpacing: range(-50, 200),
    fonts: [
      "Anton",
      "Archivo",
      "Barlow",
      "Bebas Neue",
      "Bitter",
      "Comfortaa",
      "Crimson Pro",
      "DM Sans",
      "Figtree",
      "Fira Code",
      "Fredoka",
      "IBM Plex Mono",
      "Inter",
      "JetBrains Mono",
      "KoHo",
      "Libre Baskerville",
      "Lora",
      "Manrope",
      "Merriweather",
      "Montserrat",
      "Outfit",
      "Playfair Display",
      "Plus Jakarta Sans",
      "Poppins",
      "Righteous",
      "Roboto",
      "Rubik",
      "Sora",
      "Source Serif 4",
      "Space Grotesk",
      "Space Mono",
      "Work Sans",
    ],
    weights: ["400", "500", "600", "700"],
    aligns: ["left", "center", "right"],
  },
  fits: ["cover", "contain"],
  path: { length: 20_000, rules: ["nonzero", "evenodd"] },
  /** Fills per layer, strokes per layer, and the stops of one gradient (at least 2). */
  paints: 8,
  strokes: 4,
  gradientStops: range(2, 16),
  /** A gradient point (a start, an end or a centre), normalized to the layer's box: x by width, y by height. May lie outside the box. */
  gradientPoint: range(-10, 10),
  focal: range(0, 1),
  /** A radial gradient's radius, normalized to the layer's longer side. */
  radialRadius: range(0.001, 10),
  /** Across the whole design (fills + strokes, and all stops). */
  totalPaints: 1024,
  totalGradientStops: 2048,
  /** Node blend modes; absence means normal. Canvas composite operation names, none of them destructive. */
  blendModes: [
    "multiply",
    "screen",
    "overlay",
    "darken",
    "lighten",
    "color-dodge",
    "color-burn",
    "hard-light",
    "soft-light",
    "difference",
    "exclusion",
    "hue",
    "saturation",
    "color",
    "luminosity",
  ],
  source: { kind: 40, ref: 200, importedAt: 40 },
} as const;

export const BLEND_MODES = LIMITS.blendModes;
export type BlendModeJson = (typeof BLEND_MODES)[number];

const POINT_EPSILON = 1e-6;

// What cannot be stored: NUL (PostgreSQL jsonb refuses it) and unpaired surrogates (not valid UTF-8). Without this
// check the database would fail the save with a 500.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
export const storable = (s: string) => !UNSTORABLE.test(s);

const number = ({ min, max }: { min: number; max: number }) => z.number().finite().min(min).max(max);
const identifier = z.string().regex(LIMITS.id, "Must be letters, digits, - or _ (1 to 64).");
const colour = z.string().regex(LIMITS.color, "Must be a #RRGGBB colour.");
const metadata = (max: number) => z.string().max(max).refine(storable, "Contains a character that cannot be stored.");

// A layer name: after trimming it is not empty, and it holds no control character. Checked, never changed.
const nodeName = z
  .string()
  .max(LIMITS.nodeName.max)
  .refine((s) => s.trim() !== "", "A layer needs a name.")
  .refine((s) => !CONTROL.test(s) && storable(s), "A layer name cannot contain control characters.");

const shadow = z
  .object({
    color: colour,
    blur: number(LIMITS.shadow.blur),
    offsetX: number(LIMITS.shadow.offset),
    offsetY: number(LIMITS.shadow.offset),
    opacity: number(LIMITS.shadow.opacity),
  })
  .strict();

// ── Paints (F4.3) ───────────────────────────────────────────────────────────
// Additive to v1: a layer keeps its singular `fill` / `stroke` + `strokeWidth` (what every older document has) OR has
// `fills` / `strokes`, never both (checked per node below). Gradient geometry is normalized to the layer's own box.
const gradientStop = z
  .object({ position: number(range(0, 1)), color: colour, opacity: number(LIMITS.opacity) })
  .strict();
const stops = z
  .array(gradientStop)
  .min(LIMITS.gradientStops.min)
  .max(LIMITS.gradientStops.max)
  .refine((list) => list.every((s, i) => i === 0 || s.position >= list[i - 1].position), "Gradient stops must be sorted by position.");
const point = z
  .object({ x: number(LIMITS.gradientPoint), y: number(LIMITS.gradientPoint) })
  .strict();
const paintOpacity = number(LIMITS.opacity).optional();
const solidPaint = z.object({ type: z.literal("solid"), color: colour, opacity: paintOpacity }).strict();
const linearPaint = z
  .object({ type: z.literal("linear-gradient"), stops, start: point, end: point, opacity: paintOpacity })
  .strict()
  .refine((p) => Math.abs(p.start.x - p.end.x) > POINT_EPSILON || Math.abs(p.start.y - p.end.y) > POINT_EPSILON, "A linear gradient needs two different points.");
const radialPaint = z
  .object({ type: z.literal("radial-gradient"), stops, center: point, radius: number(LIMITS.radialRadius), opacity: paintOpacity })
  .strict();
const paintSchema = z.union([solidPaint, linearPaint, radialPaint]);
const strokePaint = z.object({ paint: paintSchema, width: number(LIMITS.strokeWidth), align: z.literal("center").optional() }).strict();
export type PaintJson = z.infer<typeof paintSchema>;
export type StrokePaintJson = z.infer<typeof strokePaint>;

const stopCount = (p: PaintJson): number => (p.type === "solid" ? 0 : p.stops.length);

const shape = {
  id: identifier,
  name: nodeName,
  parentId: identifier.nullable(),
  x: number(LIMITS.position),
  y: number(LIMITS.position),
  width: number(LIMITS.size),
  height: number(LIMITS.size),
  rotation: number(LIMITS.rotation),
  opacity: number(LIMITS.opacity),
  visible: z.boolean(),
  fill: colour.optional(),
  stroke: colour.optional(),
  strokeWidth: number(LIMITS.strokeWidth).optional(),
  fills: z.array(paintSchema).max(LIMITS.paints).optional(),
  strokes: z.array(strokePaint).max(LIMITS.strokes).optional(),
  blendMode: z.enum(BLEND_MODES).optional(),
  cornerRadius: number(LIMITS.cornerRadius).optional(),
  shadow: shadow.optional(),
};

// "text" is a permission only a text layer may have, "image" only an image layer.
const protectedOnly = z.literal("protected");
const rect = z.object({ ...shape, type: z.literal("rect"), permission: protectedOnly }).strict();
const ellipse = z.object({ ...shape, type: z.literal("ellipse"), permission: protectedOnly }).strict();
// A clip region in absolute artboard coordinates (mirrors ClipShape in apps/canvas): protected metadata, never a layer.
const clipShape = z
  .object({
    x: number(LIMITS.position),
    y: number(LIMITS.position),
    width: number(LIMITS.size),
    height: number(LIMITS.size),
    rotation: number(LIMITS.rotation).optional(),
    radius: number(LIMITS.cornerRadius).optional(),
    path: z.string().min(1).max(LIMITS.path.length).regex(/^M[MmLlHhVvCcSsQqTtZz0-9 ,.\-+eE]*$/, "Must be SVG path data starting with M.").optional(),
    fillRule: z.enum(LIMITS.path.rules).optional(),
  })
  .strict();
const group = z.object({ ...shape, type: z.literal("group"), permission: protectedOnly, clip: clipShape.optional() }).strict();
const textNode = z
  .object({
    ...shape,
    type: z.literal("text"),
    permission: z.enum(["protected", "text"]),
    // Validated, never rewritten: spaces, tabs, line breaks and empty text are all accepted as they are.
    text: z.string().max(LIMITS.text.length).refine(storable, "Text contains a character that cannot be stored."),
    fontFamily: z.enum(LIMITS.text.fonts),
    fontSize: number(LIMITS.text.fontSize),
    fontStyle: z.enum(LIMITS.text.weights),
    align: z.enum(LIMITS.text.aligns),
    lineHeight: number(LIMITS.text.lineHeight),
    letterSpacing: number(LIMITS.text.letterSpacing),
    // Generate Design metadata (the designer's): which Copywriting field fills this layer, and its character limit. null = none.
    marketingBinding: z.enum(MARKETING_BINDINGS).nullable().optional(),
    maxChars: z.number().int().min(1).max(LIMITS.text.length).nullable().optional(),
  })
  .strict();
const imageNode = z
  .object({
    ...shape,
    type: z.literal("image"),
    permission: z.enum(["protected", "image"]),
    assetId: identifier,
    fit: z.enum(LIMITS.fits),
    // Smart Crop: the subject's place in the image (a "cover" crop is centred on it, kept inside the image). null/absent = centred.
    focalPoint: z.object({ x: number(LIMITS.focal), y: number(LIMITS.focal) }).strict().nullable().optional(),
    // Generate Design metadata (the designer's): `field_photo` marks the one photo AI may replace. null/absent = none.
    marketingBinding: z.enum(PHOTO_BINDINGS).nullable().optional(),
  })
  .strict();

// SVG path data in a 0..1000 box: starts with M, no arcs, nothing that could break out of an attribute (mirrors PATH_DATA in apps/canvas).
const pathNode = z
  .object({
    ...shape,
    type: z.literal("path"),
    permission: protectedOnly,
    path: z.string().min(1).max(LIMITS.path.length).regex(/^M[MmLlHhVvCcSsQqTtZz0-9 ,.\-+eE]*$/, "Must be SVG path data starting with M."),
    fillRule: z.enum(LIMITS.path.rules).optional(),
  })
  .strict();

const node = z.discriminatedUnion("type", [rect, ellipse, group, textNode, imageNode, pathNode]).superRefine((n, ctx) => {
  const issue = (key: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message });
  if (n.fill !== undefined && n.fills !== undefined) issue("fills", "A layer has either fill or fills, not both.");
  if ((n.stroke !== undefined || n.strokeWidth !== undefined) && n.strokes !== undefined) issue("strokes", "A layer has either stroke and strokeWidth or strokes, not both.");
  if ((n.type === "image" || n.type === "group") && (n.fills !== undefined || n.strokes !== undefined)) {
    issue("fills", "An image or group layer has no fill or stroke lists.");
  }
});
export type CanvasNodeJson = z.infer<typeof node>;

/** F4.3: paints and blend modes are the design team's. Marketing's layers and overrides may not carry or change them. */
const hasPaintStyle = (n: { fills?: unknown; strokes?: unknown; blendMode?: unknown }): boolean => n.fills !== undefined || n.strokes !== undefined || n.blendMode !== undefined;

/** Fills + strokes and gradient stops a layer holds, counting an older singular paint as one. */
const paintTotals = (n: { fills?: PaintJson[]; strokes?: StrokePaintJson[]; fill?: string; stroke?: string }) => {
  const paints =
    (n.fills !== undefined ? n.fills.length : n.fill !== undefined ? 1 : 0) +
    (n.strokes !== undefined ? n.strokes.length : n.stroke !== undefined ? 1 : 0);
  const stops = [...(n.fills ?? []), ...(n.strokes ?? []).map((s) => s.paint)].reduce((sum, p) => sum + stopCount(p), 0);
  return { paints, stops };
};

export const canvasDocument = z
  .object({
    schemaVersion: z.literal(1),
    width: z.number().int().min(LIMITS.side.min).max(LIMITS.side.max),
    height: z.number().int().min(LIMITS.side.min).max(LIMITS.side.max),
    background: z.object({ color: colour }).strict(),
    nodes: z.array(node).max(LIMITS.nodes),
    clip: clipShape.optional(),
    source: z
      .object({ kind: metadata(LIMITS.source.kind), ref: metadata(LIMITS.source.ref).optional(), importedAt: metadata(LIMITS.source.importedAt).optional() })
      .strict()
      .optional(),
  })
  .strict()
  .superRefine((doc, ctx) => {
    const byId = new Map<string, (typeof doc.nodes)[number]>();
    let text = 0;
    let paints = 0;
    let gradientStops = 0;
    let photos = 0;
    doc.nodes.forEach((n, i) => {
      if (byId.has(n.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nodes", i, "id"], message: "Layer ids must be unique." });
      byId.set(n.id, n);
      if (n.type === "image" && n.marketingBinding === "field_photo" && ++photos > 1) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nodes", i, "marketingBinding"], message: "A page can have only one image layer bound to Photo." });
      }
      if (n.type === "text") text += n.text.length;
      const totals = paintTotals(n);
      paints += totals.paints;
      gradientStops += totals.stops;
    });
    if (paints > LIMITS.totalPaints) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nodes"], message: `A design can hold up to ${LIMITS.totalPaints} fills and strokes in all.` });
    if (gradientStops > LIMITS.totalGradientStops) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nodes"], message: `A design can hold up to ${LIMITS.totalGradientStops} gradient stops in all.` });
    if (text > LIMITS.totalText) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nodes"], message: `A design can hold up to ${LIMITS.totalText} characters of text in all.` });

    doc.nodes.forEach((n, i) => {
      if (n.parentId === null) return;
      const parent = byId.get(n.parentId);
      if (!parent || parent.type !== "group") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nodes", i, "parentId"], message: "A layer's parent must be a group in this design." });
        return;
      }
      // Walk up: a chain that returns to this layer (or never ends) is a cycle.
      let at: typeof n | undefined = parent;
      for (let steps = 0; at && at.parentId !== null; steps++) {
        at = byId.get(at.parentId);
        if (at === n || steps > doc.nodes.length) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["nodes", i, "parentId"], message: "Groups cannot contain themselves." });
          return;
        }
      }
    });
  });

export type CanvasDocumentJson = z.infer<typeof canvasDocument>;

/** What a new design starts as. Same as the editor's createDocument() (canvas.test.ts checks). */
export const BLANK_DOCUMENT: CanvasDocumentJson = { schemaVersion: 1, width: 1080, height: 1080, background: { color: "#FFFFFF" }, nodes: [] };

// ── Carousel deck (Path A, designer authored) ───────────────────────────────
// A Carousel design is N independent documents, each with its own nodes and geometry. The slide ids are stored next to
// the documents so that reordering does not change a slide's identity; the number a person sees is always its position.
// v1 (one document) is read as a one-slide design, and a legacy carousel repeats that document N times on read.

export const MIN_SLIDES = 2;
export const MAX_SLIDES = 20;

export interface CanvasDeckJson {
  schemaVersion: 2;
  format: "carousel";
  slides: CanvasDocumentJson[];
  slideIds: string[];
}

export const canvasDeck = z
  .object({
    schemaVersion: z.literal(2),
    format: z.literal("carousel"),
    slides: z.array(canvasDocument).min(MIN_SLIDES).max(MAX_SLIDES),
    slideIds: z.array(identifier).min(MIN_SLIDES).max(MAX_SLIDES),
  })
  .strict()
  .superRefine((deck, ctx) => {
    if (deck.slideIds.length !== deck.slides.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slideIds"], message: "A deck needs one id per slide." });
    if (new Set(deck.slideIds).size !== deck.slideIds.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slideIds"], message: "Slide ids must be unique." });
    const first = deck.slides[0];
    if (first) {
      deck.slides.forEach((doc, i) => {
        if (doc.width !== first.width || doc.height !== first.height) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slides", i], message: "Every slide must have the same size." });
      });
    }
  });

/** A single design (v1) or a carousel deck (v2), on the wire and in the database. */
export const canvasArt = z.union([canvasDocument, canvasDeck]);
export type CanvasArtJson = z.infer<typeof canvasArt>;

export const isCanvasDeck = (raw: unknown): raw is CanvasDeckJson => canvasDeck.safeParse(raw).success;

/** Deterministic ids for the slides of a legacy carousel: the same stored document always reads as the same deck. */
export const legacySlideIds = (count: number): string[] => Array.from({ length: count }, (_, i) => `legacy-slide-${i + 1}`);

/**
 * A stored design as a deck. v2 is returned as it is; a v1 document becomes `count` copies of itself (a legacy carousel),
 * or one slide. Null when the stored value is neither. Nothing is written here: the caller decides whether to keep v1.
 */
export function readCanvasDeck(raw: unknown, count = 1): CanvasDeckJson | null {
  const deck = canvasDeck.safeParse(raw);
  if (deck.success) return deck.data;
  const single = canvasDocument.safeParse(raw);
  if (!single.success) return null;
  const n = Math.min(MAX_SLIDES, Math.max(1, Math.trunc(count) || 1));
  return { schemaVersion: 2, format: "carousel", slides: Array.from({ length: n }, () => single.data), slideIds: n === 1 ? ["slide-1"] : legacySlideIds(n) };
}

/** Every image an authored design draws, once: a v1 document or a deck. */
export function canvasAssetIds(raw: CanvasArtJson): string[] {
  if (raw.schemaVersion === 1) return documentAssetIds(raw);
  return [...new Set(raw.slides.flatMap((doc) => documentAssetIds(doc)))];
}

/** One manifest per slide, in the same order as the deck. */
export interface DeckManifest {
  schemaVersion: 2;
  slideIds: string[];
  slides: FieldManifest[];
  /** One thumbnail per slide, in order, written when the revision is published. Older revisions have none. */
  previews?: string[];
}

/** The manifests of a whole deck, plus every editable layer hidden anywhere in it, named with its slide. */
export function buildDeckManifest(deck: CanvasDeckJson): { manifest: DeckManifest; hidden: HiddenEditable[] } {
  const slides: FieldManifest[] = [];
  const hidden: HiddenEditable[] = [];
  deck.slides.forEach((doc, i) => {
    const built = buildManifest(doc);
    slides.push(built.manifest);
    hidden.push(...built.hidden.map((h) => ({ ...h, name: `Slide ${i + 1}: ${h.name}` })));
  });
  return { manifest: { schemaVersion: 2, slideIds: deck.slideIds, slides }, hidden };
}

// ── Field manifest (phase 4) ────────────────────────────────────────────────

export interface ManifestField {
  nodeId: string;
  kind: "text" | "image";
}

/** The layers Marketing may change in one published revision. Default deny: a layer that is not listed is protected. */
export interface FieldManifest {
  schemaVersion: 1;
  fields: ManifestField[];
  /** The published thumbnail of this slide (one for a single image). Older revisions have none. */
  previews?: string[];
}

/** An editable layer that is not shown. `group` names the hidden group that hides it (null: the layer itself is hidden). */
export interface HiddenEditable {
  nodeId: string;
  name: string;
  group: string | null;
}

/**
 * Derives the manifest from the STORED document, and lists the editable layers that are hidden (the publish is refused
 * while there are any, so every listed field is shown). A layer is shown only if it and every group above it is visible.
 * A broken or endless parent chain fails closed (hidden). Deterministic: paint order. The client never supplies one.
 *
 * MIRRORS editableLayers in apps/canvas/src/document.ts. KEEP IDENTICAL; canvas.test.ts compares the two.
 */
export function buildManifest(doc: Pick<CanvasDocumentJson, "nodes">): { manifest: FieldManifest; hidden: HiddenEditable[] } {
  const byId = new Map(doc.nodes.map((n) => [n.id, n]));
  const fields: ManifestField[] = [];
  const hidden: HiddenEditable[] = [];
  for (const n of doc.nodes) {
    const kind = n.type === "text" && n.permission === "text" ? "text" : n.type === "image" && n.permission === "image" ? "image" : null;
    if (!kind) continue;
    let by: string | null = null; // null = shown; the hiding group's name; "" = the layer itself (or a chain that cannot be followed)
    if (!n.visible) by = "";
    else {
      let at: (typeof doc.nodes)[number] = n;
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
  return { manifest: { schemaVersion: 1, fields }, hidden };
}

/** The message for a publish that is refused because editable layers are hidden: the first five by name, then a count. */
export function hiddenMessage(hidden: HiddenEditable[]): string {
  const shown = hidden.slice(0, 5).map((h) => (h.group === null ? `"${h.name}" is editable but hidden` : `"${h.name}" is editable but hidden because its group "${h.group}" is hidden`));
  const more = hidden.length > 5 ? `; and ${hidden.length - 5} more` : "";
  return `${shown.join("; ")}${more}. Show ${hidden.length === 1 ? "it" : "them"}, or set ${hidden.length === 1 ? "it" : "them"} to Protected, before publishing.`;
}

/** POST /canvas/designs/:id/publish. Only the version the editor last saved: the document, manifest, number and author are never sent. */
// `previews` are Studio-exported PNG URLs (one per slide) uploaded through POST /canvas/designs/:id/previews; the route checks them.
export const publishBody = z.object({ version: z.number().int().min(1).max(2_000_000_000), previews: z.array(z.string().trim().min(1).max(2048)).max(20).optional() }).strict();

/** PUT /canvas/templates/:templateId/design. */
export const attachBody = z.object({ designId: identifier }).strict();

/** POST /canvas/templates/:templateId/design: no fields. The design is blank and named after the template's category, both decided by the server. */
export const createForTemplateBody = z.object({}).strict();

/** The assets a document draws, once each. */
export const documentAssetIds = (doc: CanvasDocumentJson): string[] => [...new Set(doc.nodes.flatMap((n) => (n.type === "image" ? [n.assetId] : [])))];

// ── Instance overrides (phase 5) ────────────────────────────────────────────
// A Marketing design stores no document: it pins one published revision and keeps only what Marketing changed, as a list
// of overrides. Every write is checked against the PINNED REVISION'S stored manifest and document, never against anything
// the client sends. An entry is a text layer's `text`, an image layer's `assetId`, or the whole layer as Marketing left it
// (the Inspector's properties). A whole layer is held to the revision: it must be a layer the manifest opens up, and it
// keeps its id, name, place and the design team's Marketing access.

/** One changed field: new text for a text layer, the asset that replaces an image layer's image, or the layer itself. */
export type OverrideEntry = { nodeId: string; text: string } | { nodeId: string; assetId: string } | { nodeId: string; node: CanvasNodeJson };


/** What `Design.overrides` holds. The versioned wrapper leaves room to change the format without a migration. */
export interface StoredOverrides {
  schemaVersion: 1;
  fields: OverrideEntry[];
}

export const EMPTY_OVERRIDES: StoredOverrides = { schemaVersion: 1, fields: [] };

// One entry: a node id and EXACTLY one of `text` / `assetId` / `node`, nothing else. Text is validated and never
// rewritten, like a designer's text (spaces, line breaks and empty text are all kept); only what PostgreSQL cannot store
// is refused. `node` is a whole layer, checked against the revision in validateOverrides, not here.
const overrideEntry = z
  .object({
    nodeId: identifier,
    text: z.string().max(LIMITS.text.length).refine(storable, "Text contains a character that cannot be stored.").optional(),
    assetId: identifier.optional(),
    node: node.optional(),
  })
  .strict()
  .superRefine((e, ctx) => {
    if ([e.text, e.assetId, e.node].filter((v) => v !== undefined).length !== 1) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Give text, assetId or node: one of them, not two and not none." });
  })
  .transform(
    (e): OverrideEntry =>
      e.text !== undefined ? { nodeId: e.nodeId, text: e.text } : e.assetId !== undefined ? { nodeId: e.nodeId, assetId: e.assetId } : { nodeId: e.nodeId, node: e.node as CanvasNodeJson },
  );


const overrideList = z.array(overrideEntry).max(LIMITS.nodes);

/**
 * A layer Marketing added to its own design. It is a plain top-level layer whose permission is `protected`, so the
 * revision's manifest can never list it, and it can never be nested inside one of the revision's groups.
 */
const addedNode = node
  .refine((n) => n.permission === "protected" && n.parentId === null, "A layer added to a design is a plain top-level layer, never an editable field.")
  .refine((n) => !hasPaintStyle(n), "A layer added to a design cannot carry fills, strokes or a blend mode.")
  .refine((n) => n.type === "text" ? n.marketingBinding == null && n.maxChars == null : n.type !== "image" || n.marketingBinding == null, "A layer added to a design cannot carry a copy binding or a character limit.");
export type AddedLayer = z.infer<typeof addedNode>;
const addedLayers = z.array(addedNode).max(LIMITS.nodes);

/** POST /canvas/instances. Only the template: the revision, kind, workspace and author are chosen by the server. */
export const createInstanceBody = z.object({ templateId: identifier }).strict();

/** What a stored `overrides` column holds, or null when it is not valid (the caller fails closed). */
export function readOverrides(raw: unknown): OverrideEntry[] | null {
  const parsed = z.object({ schemaVersion: z.literal(1), fields: overrideList }).strict().safeParse(raw);
  return parsed.success ? parsed.data.fields : null;
}

const sameEntry = (a: OverrideEntry, b: OverrideEntry): boolean =>
  a.nodeId === b.nodeId &&
  ("text" in a ? "text" in b && a.text === b.text : "assetId" in a ? "assetId" in b && a.assetId === b.assetId : "node" in b && isDeepStrictEqual(a.node, b.node));

/** The image assets an override list names: a replaced image, or the image of a whole-layer entry. */
export const overrideAssetIds = (fields: readonly SlideOverrides[]): string[] => [
  ...new Set(fields.flat().flatMap((e) => ("assetId" in e ? [e.assetId] : "node" in e && e.node.type === "image" ? [e.node.assetId] : []))),
];

/** Two normalized sets are the same: the same entries in the same (manifest) order. */
export const sameOverrides = (a: readonly OverrideEntry[], b: readonly OverrideEntry[]): boolean => a.length === b.length && a.every((x, i) => sameEntry(x, b[i]));

// ── Instance deck (Path A carousel) ─────────────────────────────────────────
// A Carousel instance is N independent slides, each a CLONE of the pinned revision with its own changes. The revision
// stays one document and one manifest; the deck lives only in the instance's JSON. v1 (one slide) is read as v2.

/** One slide's changes. The slide index is the array position, which is what keeps cloned node ids apart. */
export type SlideOverrides = OverrideEntry[];

export interface InstanceOverrides {
  schemaVersion: 2;
  format: "single" | "carousel";
  slides: number;
  fields: SlideOverrides[];
  /** The cloned base each slide starts from. Parallel to `fields`; absent on v1/older decks (base by index). */
  baseSlideIds?: string[];
  /** One stable identity per slide, parallel to `fields`. Independent of `baseSlideIds`: two slides may clone the same base. */
  slideIds?: string[];
  /**
   * The layers the person added to each slide, parallel to `fields` (absent: none). Drawn over the revision's layers and
   * stored only here: the pinned revision, its template and its published slides are never touched. Each one's permission
   * is `protected`, so it can never become a field of the revision's manifest.
   */
  added?: AddedLayer[][];
}

export const EMPTY_INSTANCE_OVERRIDES: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[]] };

/** A fresh deck: one empty change list per slide. A single image is one slide. */
export function instanceOverrides(format: "single" | "carousel", slides: number, baseSlideIds?: string[]): InstanceOverrides {
  const n = format === "single" ? 1 : Math.min(MAX_SLIDES, Math.max(2, Math.trunc(slides) || 2));
  return {
    schemaVersion: 2,
    format,
    slides: n,
    fields: Array.from({ length: n }, () => []),
    ...(baseSlideIds?.length === n ? { baseSlideIds } : {}),
    slideIds: Array.from({ length: n }, (_, i) => `slide-${i + 1}`),
  };
}

/** Stable per-slide ids for a deck stored before `slideIds` existed. Unique even when two slides clone the same base. */
export function deriveSlideIds(overrides: InstanceOverrides, deckSlideIds?: readonly string[]): string[] {
  const bases = overrides.baseSlideIds ?? deckSlideIds?.slice(0, overrides.slides) ?? [];
  const used = new Set<string>();
  return Array.from({ length: overrides.slides }, (_, i) => {
    const root = bases[i] && LIMITS.id.test(bases[i]) ? bases[i].slice(0, 50) : `slide-${i + 1}`;
    let id = root;
    let n = 2;
    while (used.has(id)) id = `${root}-${n++}`.slice(0, 64);
    used.add(id);
    return id;
  });
}

const instanceOverridesSchema = z
  .object({
    schemaVersion: z.literal(2),
    format: z.enum(["single", "carousel"]),
    slides: z.number().int().min(1).max(MAX_SLIDES),
    fields: z.array(overrideList).max(MAX_SLIDES),
    baseSlideIds: z.array(identifier).min(1).max(MAX_SLIDES).optional(),
    slideIds: z.array(identifier).min(1).max(MAX_SLIDES).optional(),
    added: z.array(addedLayers).max(MAX_SLIDES).optional(),
  })
  .strict()
  .superRefine((o, ctx) => {
    if (o.fields.length !== o.slides) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["fields"], message: "A slide deck needs one change list per slide." });
    if (o.baseSlideIds && o.baseSlideIds.length !== o.slides) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["baseSlideIds"], message: "A slide deck needs one base per slide." });
    if (o.slideIds && o.slideIds.length !== o.slides) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slideIds"], message: "A slide deck needs one id per slide." });
    if (o.added && o.added.length !== o.slides) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["added"], message: "A slide deck needs one list of added layers per slide." });
    if (o.slideIds && new Set(o.slideIds).size !== o.slideIds.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slideIds"], message: "Each slide needs its own id." });
    if (o.format === "single" && o.slides !== 1) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slides"], message: "A single image has one slide." });
    if (o.format === "carousel" && (o.slides < 2 || o.slides > MAX_SLIDES)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slides"], message: `A carousel has 2 to ${MAX_SLIDES} slides.` });
  });

/** The stored deck, or null when it is not valid. A v1 row is read as a one-slide deck (the next save writes v2). */
export function readInstanceOverrides(raw: unknown): InstanceOverrides | null {
  const v2 = instanceOverridesSchema.safeParse(raw);
  if (v2.success) return v2.data;
  const v1 = z.object({ schemaVersion: z.literal(1), fields: overrideList }).strict().safeParse(raw);
  return v1.success ? { schemaVersion: 2, format: "single", slides: 1, fields: [v1.data.fields] } : null;
}

/** The two decks hold the same slides with the same changes, from the same bases, in the same order. */
export function sameInstanceOverrides(a: InstanceOverrides, b: InstanceOverrides): boolean {
  const sameBases = a.baseSlideIds === undefined ? b.baseSlideIds === undefined : b.baseSlideIds !== undefined && a.baseSlideIds.length === b.baseSlideIds.length && a.baseSlideIds.every((id, i) => id === b.baseSlideIds![i]);
  const sameIds = a.slideIds === undefined ? b.slideIds === undefined : b.slideIds !== undefined && a.slideIds.length === b.slideIds.length && a.slideIds.every((id, i) => id === b.slideIds![i]);
  return a.format === b.format && a.slides === b.slides && sameBases && sameIds && a.fields.length === b.fields.length && a.fields.every((f, i) => sameOverrides(f, b.fields[i])) && sameAdded(a, b);
}

/** The same layers added to each slide. Absent and empty lists are the same thing. */
const sameAdded = (a: InstanceOverrides, b: InstanceOverrides): boolean =>
  Array.from({ length: a.slides }, (_, i) => JSON.stringify(a.added?.[i] ?? [])).join("\n") === Array.from({ length: b.slides }, (_, i) => JSON.stringify(b.added?.[i] ?? [])).join("\n");

/** Whether a deck carries a layer its person added (the flat v1 shape cannot hold one, so it must keep the v2 deck). */
export const hasAdded = (o: InstanceOverrides): boolean => (o.added ?? []).some((layers) => layers.length > 0);

/** The stored spelling: the complete deck (v2). The route casts it to Prisma's JSON input. */
export const overridesJson = (o: InstanceOverrides): InstanceOverrides => o;

// What a revision must hold for an override to be checked against it. A revision that does not match is corrupt (it was
// valid when published, and is immutable), so the write is refused: it fails closed instead of guessing.
const previewUrls = z.array(z.string().max(2048)).max(MAX_SLIDES).optional();

export const manifestSchema = z
  .object({ schemaVersion: z.literal(1), fields: z.array(z.object({ nodeId: identifier, kind: z.enum(["text", "image"]) }).strict()).max(LIMITS.nodes), previews: previewUrls })
  .strict();

/** The stored manifest of a carousel revision: one v1 manifest per slide, in the deck's order. */
export const deckManifestSchema = z
  .object({
    schemaVersion: z.literal(2),
    slideIds: z.array(identifier).min(MIN_SLIDES).max(MAX_SLIDES),
    slides: z.array(manifestSchema).min(MIN_SLIDES).max(MAX_SLIDES),
    previews: previewUrls,
  })
  .strict()
  .superRefine((m, ctx) => {
    if (m.slideIds.length !== m.slides.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["slideIds"], message: "A deck manifest needs one manifest per slide." });
  });

/** A pinned revision whose stored manifest or document is not what publishing wrote. */
export class RevisionUnreadable extends Error {}

type BaseNode = { type: string; text: string; assetId: string; name: string; parentId: string | null; permission: string; node: Record<string, unknown> };

/** The facts about the base document an override is checked against: each layer's identity and its stored value. */
function indexDocument(document: unknown): Map<string, BaseNode> {
  const nodes = typeof document === "object" && document !== null ? (document as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes)) throw new RevisionUnreadable("The revision's document has no layers.");
  const out = new Map<string, BaseNode>();
  for (const n of nodes) {
    if (typeof n !== "object" || n === null || typeof (n as { id?: unknown }).id !== "string" || typeof (n as { type?: unknown }).type !== "string") throw new RevisionUnreadable("A layer of the revision's document is malformed.");
    const { id, type, text, assetId, name, parentId, permission } = n as { id: string; type: string; text?: unknown; assetId?: unknown; name?: unknown; parentId?: unknown; permission?: unknown };
    if ((type === "text" && typeof text !== "string") || (type === "image" && typeof assetId !== "string")) throw new RevisionUnreadable("A layer of the revision's document is malformed.");
    out.set(id, {
      type,
      text: typeof text === "string" ? text : "",
      assetId: typeof assetId === "string" ? assetId : "",
      name: typeof name === "string" ? name : id,
      parentId: typeof parentId === "string" ? parentId : null,
      permission: typeof permission === "string" ? permission : "",
      node: n as Record<string, unknown>,
    });
  }
  return out;
}

export type OverrideFailure = { code: "DUPLICATE_NODE" | "UNKNOWN_NODE" | "LOCKED_NODE" | "INVALID_LAYER" | "TEXT_TOO_LONG" | "TOO_MANY_LAYERS" | "INVALID_BASE"; error: string };

/**
 * Checks a complete override set against one pinned revision's STORED manifest and document, and returns what to store:
 * only entries that really change something, in the manifest's order. Throws RevisionUnreadable when the revision itself
 * is not what publishing wrote. A layer is writable only if it is in the manifest, the entry is of the manifest's kind
 * and the layer really is of that type. A `text` or `assetId` entry stays one field; a whole-layer entry is checked
 * property by property: the layer keeps its id, name, place in the tree and the design team's Marketing access, so a
 * locked layer, a shape or a group cannot be reached through it. Everything is held to the document's budgets.
 *
 * Does NOT check that an asset exists in the workspace: that is one query, made by the route.
 * MIRRORED by normalizeOverrides in apps/canvas/src/document.ts for what a valid set looks like (canvas.test.ts compares).
 */
export function validateOverrides(
  revision: { document: unknown; manifest: unknown },
  entries: readonly OverrideEntry[],
): { ok: true; fields: OverrideEntry[] } | ({ ok: false } & OverrideFailure) {
  const manifest = manifestSchema.safeParse(revision.manifest);
  if (!manifest.success) throw new RevisionUnreadable("The revision's manifest is not valid.");
  const base = indexDocument(revision.document);
  const order = new Map(manifest.data.fields.map((f, i) => [f.nodeId, { i, kind: f.kind }] as const)); // a Map: "__proto__" finds nothing

  const seen = new Set<string>();
  const kept: Array<{ entry: OverrideEntry; i: number; was: BaseNode }> = [];
  for (const [at, entry] of entries.entries()) {
    if (seen.has(entry.nodeId)) return { ok: false, code: "DUPLICATE_NODE", error: `overrides.${at}: a layer can be changed once.` };
    seen.add(entry.nodeId);
    const was = base.get(entry.nodeId);
    if (!was) return { ok: false, code: "UNKNOWN_NODE", error: `overrides.${at}: this layer is not in the design.` };
    const field = order.get(entry.nodeId);
    const kind = "text" in entry ? "text" : "assetId" in entry ? "image" : was.type;
    if (!field || field.kind !== kind || was.type !== kind) return { ok: false, code: "LOCKED_NODE", error: `overrides.${at}: the design team has locked this layer.` };
    if ("node" in entry) {
      const next = entry.node;
      // The layer stays the layer it is: the design team's Marketing access, its name and its place are not Marketing's.
      if (next.id !== entry.nodeId || next.type !== was.type || next.name !== was.name || next.parentId !== was.parentId || next.permission !== was.permission) {
        return { ok: false, code: "INVALID_LAYER", error: `overrides.${at}: a layer's name, place and Marketing access cannot be changed.` };
      }
      for (const key of ["fills", "strokes", "blendMode"] as const) {
        if (!isDeepStrictEqual(next[key], was.node[key])) return { ok: false, code: "INVALID_LAYER", error: `overrides.${at}: fills, strokes and blend mode belong to the design team.` };
      }
      // The copy binding and the character limit are the design team's too; null and absent are the same.
      for (const key of ["marketingBinding", "maxChars"] as const) {
        if (((next as Record<string, unknown>)[key] ?? null) !== (was.node[key] ?? null)) return { ok: false, code: "INVALID_LAYER", error: `overrides.${at}: the copy binding and character limit belong to the design team.` };
      }
      if (!isDeepStrictEqual(next, was.node)) kept.push({ entry, i: field.i, was });
      continue;
    }
    const same = "text" in entry ? entry.text === was.text : entry.assetId === was.assetId;
    if (!same) kept.push({ entry, i: field.i, was });
  }
  kept.sort((a, b) => a.i - b.i);

  // The one rule of the document schema that spans layers: all the text together stays within the budget.
  let total = 0;
  for (const n of base.values()) if (n.type === "text") total += n.text.length;
  for (const { entry, was } of kept) {
    if ("text" in entry) total += entry.text.length - was.text.length;
    else if ("node" in entry && entry.node.type === "text") total += entry.node.text.length - was.text.length;
  }
  if (total > LIMITS.totalText) return { ok: false, code: "TEXT_TOO_LONG", error: `A design can hold up to ${LIMITS.totalText} characters of text in all.` };

  return { ok: true, fields: kept.map((k) => k.entry) };
}

/**
 * The layers Marketing added to one slide, checked against the slide's own document: every id is new (the revision's
 * layers cannot be replaced or renamed), and the whole slide stays within the layer and text budgets. The schema has
 * already checked each layer and that its permission is `protected`. Does not check that an image exists in the
 * workspace: that is one query, made by the route.
 */
export function validateAdded(
  revisionDocument: unknown,
  added: readonly AddedLayer[],
): { ok: true } | ({ ok: false } & OverrideFailure) {
  if (added.length === 0) return { ok: true };
  const base = indexDocument(revisionDocument);
  const seen = new Set(base.keys());
  let text = 0;
  for (const n of base.values()) if (n.type === "text") text += n.text.length;
  for (const [at, n] of added.entries()) {
    if (seen.has(n.id)) return { ok: false, code: "DUPLICATE_NODE", error: `added.${at}: this layer id is already used in the design.` };
    seen.add(n.id);
    if (hasPaintStyle(n)) return { ok: false, code: "INVALID_LAYER", error: `added.${at}: an added layer cannot carry fills, strokes or a blend mode.` };
    if (n.type === "text") text += n.text.length;
  }
  if (seen.size > LIMITS.nodes) return { ok: false, code: "TOO_MANY_LAYERS", error: `A design can hold up to ${LIMITS.nodes} layers.` };
  if (text > LIMITS.totalText) return { ok: false, code: "TEXT_TOO_LONG", error: `A design can hold up to ${LIMITS.totalText} characters of text in all.` };
  return { ok: true };
}

/**
 * The same check for a deck: every slide is checked against the SAME pinned revision and manifest (each slide is a clone),
 * and the slide index is the key that keeps cloned node ids apart. The text budget is per slide.
 */
export function validateInstanceOverrides(
  revision: { document: unknown; manifest: unknown },
  overrides: InstanceOverrides,
): { ok: true; overrides: InstanceOverrides } | ({ ok: false; slide: number } & OverrideFailure) {
  const fields: SlideOverrides[] = [];
  for (let i = 0; i < overrides.slides; i++) {
    const checked = validateOverrides(revision, overrides.fields[i] ?? []);
    if (!checked.ok) return { ...checked, slide: i + 1, error: `slide ${i + 1}: ${checked.error}` };
    const layers = validateAdded(revision.document, overrides.added?.[i] ?? []);
    if (!layers.ok) return { ...layers, slide: i + 1, error: `slide ${i + 1}: ${layers.error}` };
    fields.push(checked.fields);
  }
  return { ok: true, overrides: { ...overrides, fields } };
}

/**
 * A Marketing carousel's slides, each checked against the cloned slide named by `baseSlideIds` (not against one shared
 * document). The manifest is the one frozen with the same revision, so a cloned slide and its layers cannot drift apart.
 */
export function validateInstanceDeck(
  deck: CanvasDeckJson,
  deckManifest: unknown,
  overrides: InstanceOverrides,
): { ok: true; overrides: InstanceOverrides } | ({ ok: false; slide: number } & OverrideFailure) {
  const manifest = deckManifestSchema.safeParse(deckManifest);
  if (!manifest.success) throw new RevisionUnreadable("The revision's manifest is not valid.");
  if (manifest.data.slides.length !== deck.slides.length || manifest.data.slideIds.some((id, i) => id !== deck.slideIds[i])) {
    throw new RevisionUnreadable("The revision's deck and its manifest do not line up.");
  }
  const baseSlideIds = overrides.baseSlideIds ?? deck.slideIds.slice(0, overrides.slides);
  if (baseSlideIds.length !== overrides.slides) {
    return { ok: false, slide: 1, code: "INVALID_BASE", error: "A slide deck needs one base slide per slide." };
  }
  const fields: SlideOverrides[] = [];
  for (let i = 0; i < overrides.slides; i++) {
    const baseAt = deck.slideIds.indexOf(baseSlideIds[i]);
    if (baseAt < 0) return { ok: false, slide: i + 1, code: "INVALID_BASE", error: `slide ${i + 1}: its base slide is not in the published design.` };
    const checked = validateOverrides({ document: deck.slides[baseAt], manifest: manifest.data.slides[baseAt] }, overrides.fields[i] ?? []);
    if (!checked.ok) return { ...checked, slide: i + 1, error: `slide ${i + 1}: ${checked.error}` };
    const layers = validateAdded(deck.slides[baseAt], overrides.added?.[i] ?? []);
    if (!layers.ok) return { ...layers, slide: i + 1, error: `slide ${i + 1}: ${layers.error}` };
    fields.push(checked.fields);
  }
  return { ok: true, overrides: { ...overrides, baseSlideIds, fields } };
}

// ── Marketing background apply ──────────────────────────────────────────────
// A save may say it is a "use as background" apply (`backgroundApply`, request-only: never stored). The intent is checked
// against the PINNED revision only: the target must be the full-artboard image layer the design team opened up, and the
// save may change nothing of it but its `assetId`. Plain saves (no intent) are untouched by this.

/** What a save sends to say "this is a background apply": the 1-based slide and the layer. */
export type BackgroundApply = { slide: number; nodeId: string };

/** The pinned base of an instance: one revision (document + manifest), or a cloned deck with its deck manifest. */
export type BackgroundApplyBase = { revision: { document: unknown; manifest: unknown } } | { deck: CanvasDeckJson; manifest: unknown };

/** The eligible target of a background apply, resolved from the pinned base alone (never from what is stored). */
export type BackgroundTarget = { intent: BackgroundApply; node: Record<string, unknown> };

type BackgroundFailure = { ok: false; slide: number } & OverrideFailure;

/**
 * Phase 1: the target must be the full-artboard image layer the design team opened up. Depends only on the pinned base,
 * the intent and the shape of `next` (slide count, baseSlideIds), so it is safe to run before the version check.
 * Pure; throws RevisionUnreadable for a corrupt manifest or document, like the other validators.
 */
export function resolveBackgroundTarget(
  base: BackgroundApplyBase,
  intent: BackgroundApply,
  next: Pick<InstanceOverrides, "slides" | "baseSlideIds">,
): { ok: true; target: BackgroundTarget } | BackgroundFailure {
  const fail = (code: OverrideFailure["code"], error: string) => ({ ok: false as const, slide: intent.slide, code, error: `slide ${intent.slide}: ${error}` });
  const at = intent.slide - 1;
  if (!Number.isInteger(at) || at < 0 || at >= next.slides) return fail("INVALID_BASE", "this slide is not in the design.");

  let document: unknown;
  let manifestRaw: unknown;
  if ("deck" in base) {
    const deckManifest = deckManifestSchema.safeParse(base.manifest);
    if (!deckManifest.success) throw new RevisionUnreadable("The revision's manifest is not valid.");
    if (deckManifest.data.slides.length !== base.deck.slides.length || deckManifest.data.slideIds.some((id, i) => id !== base.deck.slideIds[i])) {
      throw new RevisionUnreadable("The revision's deck and its manifest do not line up.");
    }
    const baseAt = base.deck.slideIds.indexOf((next.baseSlideIds ?? base.deck.slideIds.slice(0, next.slides))[at]);
    if (baseAt < 0) return fail("INVALID_BASE", "its base slide is not in the published design.");
    document = base.deck.slides[baseAt];
    manifestRaw = deckManifest.data.slides[baseAt];
  } else {
    document = base.revision.document;
    manifestRaw = base.revision.manifest;
  }
  const manifest = manifestSchema.safeParse(manifestRaw);
  if (!manifest.success) throw new RevisionUnreadable("The revision's manifest is not valid.");
  const bases = indexDocument(document);
  const { width, height } = document as { width?: unknown; height?: unknown };
  if (typeof width !== "number" || typeof height !== "number" || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new RevisionUnreadable("The revision's document has no valid size.");
  }

  const was = bases.get(intent.nodeId);
  if (!was) return fail("UNKNOWN_NODE", "this layer is not in the design.");
  const n = was.node;
  if (!manifest.data.fields.some((f) => f.nodeId === intent.nodeId && f.kind === "image") || was.type !== "image" || was.permission !== "image") {
    return fail("LOCKED_NODE", "the design team has not opened this layer for a background image.");
  }
  if (n.visible !== true || was.parentId !== null || n.x !== 0 || n.y !== 0 || n.rotation !== 0 || n.width !== width || n.height !== height) {
    return fail("INVALID_LAYER", "only a visible, top-level image that fills the whole design can be replaced as the background.");
  }

  return { ok: true, target: { intent, node: n as Record<string, unknown> } };
}

/**
 * Phase 2: the layer as this slide has it now (`stored`) and as the save would leave it (`next`); only `assetId` may differ.
 * Depends on the stored deck, so a route runs it only after the version check: against a stale read it would mean nothing.
 */
export function validateBackgroundDelta(
  target: BackgroundTarget,
  stored: InstanceOverrides,
  next: InstanceOverrides,
): { ok: true } | BackgroundFailure {
  const { intent, node: n } = target;
  const fail = (code: OverrideFailure["code"], error: string) => ({ ok: false as const, slide: intent.slide, code, error: `slide ${intent.slide}: ${error}` });
  const at = intent.slide - 1;
  const effective = (fields: SlideOverrides | undefined): Record<string, unknown> | null => {
    const e = fields?.find((x) => x.nodeId === intent.nodeId);
    return !e ? n : "assetId" in e ? { ...n, assetId: e.assetId } : "node" in e ? (e.node as Record<string, unknown>) : null;
  };
  const before = effective(stored.fields[at]);
  const after = effective(next.fields[at]);
  const image = (x: Record<string, unknown> | null): x is Record<string, unknown> => x !== null && x.type === "image" && typeof x.assetId === "string";
  if (!image(before) || !image(after)) return fail("INVALID_LAYER", "this layer cannot be replaced as the background.");
  const rest = (x: Record<string, unknown>) => Object.entries(x).filter(([k]) => k !== "assetId");
  if (!isDeepStrictEqual(new Map(rest(before)), new Map(rest(after)))) return fail("INVALID_LAYER", "a background replacement changes only the image, nothing else of the layer.");
  return { ok: true };
}

/**
 * Both phases in one call. `stored` is the deck as it is now (normalized), `next` the checked deck this save would store
 * (validateInstance* output). Pure; throws RevisionUnreadable like the other validators.
 */
export function validateBackgroundApply(
  base: BackgroundApplyBase,
  intent: BackgroundApply,
  stored: InstanceOverrides,
  next: InstanceOverrides,
): { ok: true } | BackgroundFailure {
  const resolved = resolveBackgroundTarget(base, intent, next);
  return resolved.ok ? validateBackgroundDelta(resolved.target, stored, next) : resolved;
}

// ── Pagination of "my designs" ──────────────────────────────────────────────
// Keyset, in the order createdAt DESC, id DESC. createdAt is written once, by the database, so a save (which changes
// updatedAt) can never move a row. A page boundary is a VALUE taken from the last row returned, never a row, so deleting
// or changing that row between pages cannot end or repeat the walk (Prisma's own `cursor` returns nothing if its row is gone).

export const INSTANCE_PAGE = { default: 50, max: 100 } as const;

/** `limit` from the query string: absent = the default, a whole number from 1 is capped at the maximum, anything else is null (a 400). */
export function parseLimit(raw: unknown): number | null {
  if (raw === undefined) return INSTANCE_PAGE.default;
  if (typeof raw !== "string" || !/^[0-9]+$/.test(raw)) return null; // a repeated parameter arrives as an array; blank, signs, decimals and text fail here
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, INSTANCE_PAGE.max) : null;
}

/** 9999-12-31T23:59:59.999Z: the latest instant that serializes as a plain four-digit year. */
const LAST_CURSOR_MS = 253_402_300_799_999;

export interface PageBoundary {
  /** createdAt as epoch milliseconds: Design.createdAt is TIMESTAMP(3), so nothing finer exists to lose. */
  t: number;
  i: string;
}

export const encodeCursor = (row: { createdAt: Date; id: string }): string => Buffer.from(JSON.stringify({ t: row.createdAt.getTime(), i: row.id }), "utf8").toString("base64url");

/** The boundary a cursor names, or null when it is not exactly what encodeCursor writes. Not signed: the owner filter is always applied, so a forged one can only move within the caller's own rows. */
export function decodeCursor(raw: unknown): PageBoundary | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 200 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  const { t, i } = value as { t?: unknown; i?: unknown };
  if (keys.length !== 2 || keys[0] !== "i" || keys[1] !== "t") return null;
  // Up to the last millisecond of 9999: a later date serializes as "+010000-…", which the database layer would refuse (a 500 on a forged cursor).
  if (typeof t !== "number" || !Number.isSafeInteger(t) || t < 0 || t > LAST_CURSOR_MS || typeof i !== "string" || !LIMITS.id.test(i)) return null;
  const canonical = encodeCursor({ createdAt: new Date(t), id: i });
  return canonical === raw ? { t, i } : null; // a lenient base64 spelling of the same value is refused too
}

// ── Paint compatibility ────────────────────────────────────────────────────

/**
 * A save from an editor that predates F4.3 does not know `fills`, `strokes` or `blendMode`: it can read them and
 * write the document back without them. The columns cannot prevent that, so a save that does not claim paint support
 * is compared with the stored document first. Legacy `fill`/`stroke` are not part of this: those editors already
 * understand them.
 */
const PAINT_KEYS = ["fills", "strokes", "blendMode"] as const;

function paintRecords(document: unknown): Map<string, string> {
  const records = new Map<string, string>();
  if (typeof document !== "object" || document === null) return records;
  const collect = (nodes: unknown, prefix: string) => {
    if (!Array.isArray(nodes)) return;
    for (const value of nodes) {
      if (typeof value !== "object" || value === null) continue;
      const node = value as Record<string, unknown>;
      if (typeof node.id !== "string") continue;
      const paint: Record<string, unknown> = {};
      for (const key of PAINT_KEYS) if (Object.prototype.hasOwnProperty.call(node, key)) paint[key] = node[key];
      if (Object.keys(paint).length > 0) records.set(prefix + node.id, JSON.stringify(paint));
    }
  };
  const doc = document as { nodes?: unknown; slides?: unknown };
  if (Array.isArray(doc.slides)) {
    doc.slides.forEach((slide, index) => {
      if (typeof slide === "object" && slide !== null) collect((slide as { nodes?: unknown }).nodes, `${index}:`);
    });
  } else {
    collect(doc.nodes, "");
  }
  return records;
}

/** True when an incoming document would lose or change a paint setting that the stored one has. */
export function paintStateWouldChange(stored: unknown, incoming: unknown): boolean {
  const before = paintRecords(stored);
  if (before.size === 0) return false;
  const after = paintRecords(incoming);
  for (const [key, value] of before) if (after.get(key) !== value) return true;
  return false;
}

/** True when a document carries any paint-array or blend-mode setting (`fills`, `strokes`, `blendMode`) — what the F4.3 paint gate refuses to write while CANVAS_PAINT_WRITE is off. Legacy `fill`/`stroke` are not part of this. */
export function hasPaintArrays(document: unknown): boolean {
  return paintRecords(document).size > 0;
}

// Feature flags are read per call, not once at startup: tests set and unset them, and a rollout flip needs no restart.
/** CANVAS_PAINT_WRITE: exactly "1" turns the F4.3 paint writes on; unset or anything else keeps them off. */
export const paintWriteEnabled = () => process.env.CANVAS_PAINT_WRITE === "1";
/** CANVAS_DECK_WRITE: everything but "0" keeps carousel deck writes on. */
export const deckWriteEnabled = () => process.env.CANVAS_DECK_WRITE !== "0";

// ── Design name ─────────────────────────────────────────────────────────────

export const DEFAULT_DESIGN_NAME = "Untitled design";

/** A designer's template-kind design that is NOT the hidden base of a Revision Studio link (add to every by-id / import base query). */
export const NOT_REVISION_BASE = { revisionStudioAsBase: { none: {} } } as const;

/**
 * The one rule for a design's name, on create and on save: trimmed, then 1 to 100 characters, with no control
 * character (so no line break or tab inside it). Any other Unicode is fine and the length counts UTF-16 units,
 * the same as a browser's maxLength. Names are the only strings the server trims.
 */
export const designName = z
  .string()
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(LIMITS.designName.min, "Give the design a name.")
      .max(LIMITS.designName.max, `A design name can have up to ${LIMITS.designName.max} characters.`)
      .refine((s) => !CONTROL.test(s) && storable(s), "A design name cannot contain control characters."),
  );

/** POST /canvas/designs. No name = "Untitled design". */
export const createBody = z.object({ name: designName.optional() }).strict();

/** PUT /canvas/designs/:id. No name = keep the stored one. A carousel saves the whole deck; a single image a v1 document. */
export const saveBody = z
  .object({ version: z.number().int().min(1).max(2_000_000_000), document: canvasArt, name: designName.optional() })
  .strict();

/**
 * PUT /canvas/instances/:id. `overrides` is the COMPLETE set, not a patch (and is required): a field left out goes back to
 * the base revision's value, and [] resets everything. No name = keep the stored one. Nothing else can be sent: no
 * document, manifest, revision or kind. (After designName, which it uses.) `backgroundApply` is the optional, request-only
 * intent of a Marketing background replacement (validateBackgroundApply); it is never stored.
 */
/**
 * `copyApply` is the optional, request-only intent of applying a Generate Design candidate (never stored): the post whose saved
 * copywriting it was made from, that copywriting's version, and the text change of every bound layer (slide is 1-based).
 * The route re-derives every target from the pinned revision and the post, and refuses anything that does not match.
 */
export const COPY_APPLY_MAX_TARGETS = 1000;
/**
 * `photos` (optional; with it `supportingAssetsVersion` is required) is the candidate's photo of every Photo layer, applied in the same
 * save as the text: the asset the layer shows now, the asset it gets, and the crop. `cover` needs a focal point, `contain` has none.
 */
export const COPY_APPLY_MAX_PHOTOS = MAX_SLIDES;
const copyApply = z
  .object({
    postId: z.string().min(1).max(64),
    copywritingVersion: z.string().min(1).max(128),
    targets: z
      .array(z.object({ slide: z.number().int().min(1).max(MAX_SLIDES), nodeId: identifier, fromText: z.string().max(LIMITS.text.length), toText: z.string().max(LIMITS.text.length) }).strict())
      .max(COPY_APPLY_MAX_TARGETS),
    supportingAssetsVersion: z.string().min(1).max(128).optional(),
    photos: z
      .array(
        z
          .object({
            slide: z.number().int().min(1).max(MAX_SLIDES),
            nodeId: identifier,
            fromAssetId: identifier,
            toAssetId: identifier,
            focalPoint: z.object({ x: number(LIMITS.focal), y: number(LIMITS.focal) }).strict().nullable(),
            fit: z.enum(LIMITS.fits),
          })
          .strict(),
      )
      .min(1)
      .max(COPY_APPLY_MAX_PHOTOS)
      .optional(),
  })
  .strict()
  .superRefine((a, ctx) => {
    // A design whose only bound layer is its Photo has no text to change: photos alone are then a valid Keep.
    if (a.targets.length === 0 && !a.photos) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["targets"], message: "Give at least one target." });
    if (a.photos && a.supportingAssetsVersion === undefined) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["supportingAssetsVersion"], message: "Give the supportingAssetsVersion the photos were chosen from." });
    if (a.supportingAssetsVersion !== undefined && !a.photos) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["photos"], message: "supportingAssetsVersion goes with photos." });
  });
export type CopyApply = z.infer<typeof copyApply>;

export const saveInstanceBody = z
  .object({
    version: z.number().int().min(1).max(2_000_000_000),
    overrides: z.union([overrideList, instanceOverridesSchema]),
    name: designName.optional(),
    backgroundApply: z.object({ slide: z.number().int().min(1).max(MAX_SLIDES), nodeId: identifier }).strict().optional(),
    copyApply: copyApply.optional(),
  })
  .strict();

/** The first thing wrong with a body, as a short message (at most 200 characters) and the field it is about. Nothing of the client's data is echoed except the name of an unknown key. */
export function firstIssue(error: z.ZodError): { field: string; path: string; message: string } {
  const issue = error.issues[0];
  const path = issue.path.join(".");
  return { field: String(issue.path[0] ?? ""), path, message: `${path ? `${path}: ` : ""}${issue.message}`.slice(0, 200) };
}
