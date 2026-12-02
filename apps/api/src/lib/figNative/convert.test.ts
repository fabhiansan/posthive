import { describe, expect, it } from "vitest";
import { convertFrameIr, finalizeImportDocument } from "./convert.js";
import type { FigIrFrame, FigIrNode, FigIrPaint } from "./types.js";

const solid = (r: number, g: number, b: number, a = 1): FigIrPaint => ({
  type: "SOLID",
  visible: true,
  opacity: 1,
  color: { r, g, b, a },
  blendMode: null,
  imageHash: null,
  imageScaleMode: null,
  stops: [],
});

const node = (id: string, type: string, overrides: Partial<FigIrNode> = {}): FigIrNode => ({
  id,
  sourceId: null,
  type,
  name: `${type} ${id}`,
  childIds: [],
  absolute: { x: 100, y: 50, rotation: 0 },
  width: 100,
  height: 100,
  visible: true,
  opacity: 1,
  fills: [],
  strokes: [],
  effects: [],
  blendMode: null,
  isMask: false,
  clipsContent: false,
  cornerRadius: null,
  cornerRadii: null,
  text: null,
  image: null,
  componentId: null,
  ...overrides,
});

const frame = (childIds: string[], overrides: Partial<FigIrNode> = {}): FigIrFrame => {
  const root = node("1:1", "FRAME", {
    name: "Artboard",
    absolute: { x: 100, y: 50, rotation: 0 },
    width: 800,
    height: 600,
    fills: [solid(1, 1, 1)],
    childIds,
    ...overrides,
  });
  return { root, nodes: [root], imageHashes: [] };
};

const add = (ir: FigIrFrame, ...nodes: FigIrNode[]) => {
  ir.nodes.push(...nodes);
  return ir;
};

describe("convertFrameIr", () => {
  it("maps the frame to a document and children to absolute native nodes", () => {
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "RECTANGLE", { absolute: { x: 130, y: 90, rotation: 0 }, width: 120, height: 60, fills: [solid(1, 0, 0)], cornerRadius: 8 }));
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.width).toBe(800);
    expect(plan.document.height).toBe(600);
    expect(plan.document.background.color).toBe("#FFFFFF");
    expect(plan.document.nodes).toHaveLength(1);
    expect(plan.document.nodes[0]).toMatchObject({ type: "rect", x: 30, y: 40, width: 120, height: 60, fill: "#FF0000", cornerRadius: 8, permission: "protected" });
    expect(plan.document.source.kind).toBe("fig");
    expect(plan.counts.convertedNodes).toBe(1);
  });

  it("keeps the CanvasStage top-left rotation convention (world center survives)", () => {
    const degrees = 35;
    const radians = (degrees * Math.PI) / 180;
    const center = { x: 400, y: 260 };
    const width = 80;
    const height = 40;
    // ax/ay is the world image of local (0,0), i.e. the unrotated top-left after rotating about the centre.
    const ax = center.x + Math.cos(radians) * (-width / 2) - Math.sin(radians) * (-height / 2);
    const ay = center.y + Math.sin(radians) * (-width / 2) + Math.cos(radians) * (-height / 2);
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "RECTANGLE", { absolute: { x: ax, y: ay, rotation: degrees }, width, height, fills: [solid(0, 0, 1)] }));
    const plan = convertFrameIr(ir, "sha");
    const out = plan.document.nodes[0];
    // Konva rotates about (x, y), so the rendered centre is (x,y) + R(w/2,h/2).
    const renderedX = out.x + 100 + Math.cos(radians) * (width / 2) - Math.sin(radians) * (height / 2);
    const renderedY = out.y + 50 + Math.sin(radians) * (width / 2) + Math.cos(radians) * (height / 2);
    expect(renderedX).toBeCloseTo(center.x, 1);
    expect(renderedY).toBeCloseTo(center.y, 1);
    expect(out.rotation).toBe(degrees);
  });

  it("maps containers to groups and keeps hierarchy and paint order", () => {
    const ir = frame(["1:3"]);
    add(
      ir,
      node("1:3", "GROUP", { absolute: { x: 200, y: 100 }, width: 300, height: 300, childIds: ["1:4"] }),
      node("1:4", "ELLIPSE", { absolute: { x: 210, y: 110 }, width: 50, height: 50, fills: [solid(0, 1, 0)] }),
    );
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes.map((item) => item.type)).toEqual(["group", "ellipse"]);
    expect(plan.document.nodes[0].parentId).toBeNull();
    expect(plan.document.nodes[1].parentId).toBe(plan.document.nodes[0].id);
    expect(plan.document.nodes[1].x).toBe(110);
    expect(plan.counts.groupNodes).toBe(1);
  });

  it("cumulates visibility and opacity down the tree", () => {
    const ir = frame(["1:3"]);
    add(
      ir,
      node("1:3", "GROUP", { opacity: 0.5, childIds: ["1:4"] }),
      node("1:4", "RECTANGLE", { visible: false, opacity: 0.5, fills: [solid(0, 0, 0, 0.5)] }),
    );
    const plan = convertFrameIr(ir, "sha");
    const child = plan.document.nodes[1];
    expect(child.visible).toBe(false);
    expect(child.opacity).toBe(0.125);
  });

  it("maps text typography, falls back to Inter and reports substitutions", () => {
    const ir = frame(["1:2"]);
    add(
      ir,
      node("1:2", "TEXT", {
        width: 300,
        height: 80,
        fills: [solid(0, 0, 0)],
        text: {
          characters: "Hello",
          fontFamily: "Comic Sans MS",
          fontWeight: 800,
          italic: true,
          fontStyle: "Extra Bold",
          fontSize: 20,
          align: "JUSTIFIED",
          lineHeight: { value: 40, unit: "PIXELS" },
          letterSpacing: { value: 10, unit: "PERCENT" },
          runsMixed: true,
          textCase: null,
          textDecoration: null,
          hasList: false,
          hasTextPicture: false,
        },
      }),
    );
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes[0]).toMatchObject({
      type: "text",
      text: "Hello",
      fontFamily: "Inter",
      fontSize: 20,
      fontStyle: "700",
      align: "left",
      lineHeight: 2,
      letterSpacing: 2,
    });
    const codes = plan.warnings.map((warning) => warning.code);
    expect(codes).toContain("font-fallback");
    expect(codes).toContain("font-weight-mapped");
    expect(codes).toContain("italic-not-supported");
    expect(codes).toContain("mixed-text-style");
    expect(codes).toContain("text-justified");
  });

  it("maps one shadow and reports unsupported effects", () => {
    const ir = frame(["1:2"]);
    add(
      ir,
      node("1:2", "RECTANGLE", {
        fills: [solid(1, 1, 1)],
        effects: [
          { type: "DROP_SHADOW", visible: true, color: { r: 0, g: 0, b: 0, a: 0.5 }, offsetX: 4, offsetY: 6, radius: 12, spread: 3 },
          { type: "LAYER_BLUR", visible: true, color: null, offsetX: 0, offsetY: 0, radius: 8, spread: 0 },
        ],
        strokes: [
          { ...solid(0, 0, 0), weight: 2, align: "INSIDE", dash: [4] },
          { ...solid(1, 0, 0), weight: 1, align: "CENTER", dash: [] },
        ],
      }),
    );
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes[0].shadow).toMatchObject({ color: "#000000", blur: 12, offsetX: 4, offsetY: 6, opacity: 0.5 });
    expect(plan.document.nodes[0].stroke).toBe("#000000");
    expect(plan.document.nodes[0].strokeWidth).toBe(2);
    const codes = plan.warnings.map((warning) => warning.code);
    expect(codes).toContain("multiple-strokes");
    expect(codes).toContain("effect-unsupported");
    expect(codes).toContain("shadow-spread");
    expect(codes).toContain("stroke-align");
    expect(codes).toContain("stroke-dash");
  });

  it("skips unsupported node types and counts their descendants", () => {
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "BOOLEAN_OPERATION", { childIds: ["1:3"] }), node("1:3", "RECTANGLE"));
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes).toHaveLength(0);
    expect(plan.unsupported).toHaveLength(1);
    expect(plan.unsupported[0].count).toBe(2);
    expect(plan.counts.unsupportedNodes).toBe(2);
    expect(plan.warnings.map((warning) => warning.code)).toContain("unsupported-type");
  });

  it("refuses over-cap frames with the largest child subtrees", () => {
    const children = Array.from({ length: 500 }, (_, i) => `1:${i + 2}`);
    const ir = frame(children);
    add(ir, ...children.map((id) => node(id, "RECTANGLE")));
    expect(ir.nodes).toHaveLength(501);
    expect(() => convertFrameIr(ir, "sha")).toThrowError(/501 layers/);
    try {
      convertFrameIr(ir, "sha");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("FIG_FRAME_LIMIT");
      expect((error as { details?: { largest?: unknown[] } }).details?.largest?.length).toBeGreaterThan(0);
    }
  });

  it("refuses more than 80,000 characters and a single text over 5,000", () => {
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "TEXT", { text: { ...textBase("x".repeat(5001)) } }));
    expect(() => convertFrameIr(ir, "sha")).toThrowError(/5001 characters/);
    const large = frame(Array.from({ length: 17 }, (_, i) => `1:${i + 2}`));
    add(large, ...large.root.childIds.map((id) => node(id, "TEXT", { text: textBase("x".repeat(4900)) })));
    expect(() => convertFrameIr(large, "sha")).toThrowError(/characters of text/);
  });

  it("clamps numeric properties and reports the clamp", () => {
    const ir = frame(["1:2"]);
    add(
      ir,
      node("1:2", "RECTANGLE", {
        absolute: { x: 200_000, y: -200_000, rotation: 0 },
        width: 0,
        height: 30_000,
        cornerRadius: 30_000,
        fills: [solid(1, 0, 0)],
      }),
    );
    const plan = convertFrameIr(ir, "sha");
    const out = plan.document.nodes[0];
    expect(out.x).toBe(100_000);
    expect(out.y).toBe(-100_000);
    expect(out.width).toBe(1);
    expect(out.height).toBe(20_000);
    expect(out.cornerRadius).toBe(20_000);
    const codes = plan.warnings.map((warning) => warning.code);
    expect(codes).toContain("zero-size");
    expect(codes).toContain("size-clamped");
    expect(codes).toContain("corner-radius-clamped");
  });
});

function textBase(characters: string) {
  return {
    characters,
    fontFamily: "Inter",
    fontWeight: 400,
    italic: false,
    fontStyle: "Regular",
    fontSize: 16,
    align: "LEFT",
    lineHeight: null,
    letterSpacing: null,
    runsMixed: false,
    textCase: null,
    textDecoration: null,
    hasList: false,
    hasTextPicture: false,
  };
}

describe("F4.0 fidelity fixes", () => {
  it("keeps a gradient-only layer visible with its first colour and says so", () => {
    const ir = frame(["1:2"]);
    add(
      ir,
      node("1:2", "RECTANGLE", {
        fills: [{ ...solid(0, 0, 0), type: "GRADIENT_LINEAR", color: null, stops: [{ r: 1, g: 0.5, b: 0, a: 0.5 }, { r: 0, g: 0, b: 1, a: 1 }] }],
      }),
    );
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes[0]).toMatchObject({ type: "rect", fill: "#FF8000", opacity: 0.5 });
    expect(plan.warnings.map((warning) => warning.code)).toContain("unsupported-fill-fallback");
  });

  it("skips a transparent first stop and ignores the opaque base colour of a gradient", () => {
    const ir = frame(["1:2"]);
    add(
      ir,
      node("1:2", "RECTANGLE", {
        fills: [
          {
            ...solid(0, 0, 0),
            type: "GRADIENT_LINEAR",
            color: { r: 0, g: 0, b: 0, a: 1 },
            stops: [{ r: 0, g: 1, b: 1, a: 0 }, { r: 0, g: 0, b: 1, a: 1 }],
          },
        ],
      }),
    );
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes[0]).toMatchObject({ type: "rect", fill: "#0000FF" });
    expect(plan.document.nodes[0].opacity).toBe(1);
    const warning = plan.warnings.find((w) => w.code === "unsupported-fill-fallback");
    expect(warning?.message).toContain("#0000FF");
  });

  it("keeps gradient-only text visible with its first colour", () => {
    const ir = frame(["1:2"]);
    add(
      ir,
      node("1:2", "TEXT", {
        fills: [{ ...solid(0, 0, 0), type: "GRADIENT_RADIAL", color: null, stops: [{ r: 0, g: 0.5, b: 0, a: 0.5 }] }],
        text: {
          characters: "Gradient",
          fontFamily: "Inter",
          fontWeight: 400,
          italic: false,
          fontStyle: "Regular",
          fontSize: 16,
          align: "LEFT",
          lineHeight: null,
          letterSpacing: null,
          runsMixed: false,
          textCase: null,
          textDecoration: null,
          hasList: false,
          hasTextPicture: false,
        },
      }),
    );
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes[0]).toMatchObject({ type: "text", fill: "#008000", opacity: 0.5 });
    expect(plan.warnings.map((warning) => warning.code)).toContain("unsupported-fill-fallback");
  });
});

describe("finalizeImportDocument", () => {
  const imagePlan = () => {
    const ir = frame(["1:2"]);
    add(
      ir,
      node("1:2", "RECTANGLE", {
        image: { hash: "abc", scaleMode: "FILL", available: true, format: "png", width: 10, height: 10 },
        fills: [{ ...solid(1, 1, 1), type: "IMAGE", imageHash: "abc" }],
      }),
    );
    return convertFrameIr(ir, "sha");
  };

  it("replaces the image hash with the persisted asset id", () => {
    const plan = imagePlan();
    const result = finalizeImportDocument(plan, new Map([["abc", "asset_1"]]));
    expect(result.document.nodes[0]).toMatchObject({ type: "image", assetId: "asset_1", fit: "cover" });
    expect("imageHash" in result.document.nodes[0]).toBe(false);
  });

  it("drops an image whose asset could not be stored and says so", () => {
    const plan = imagePlan();
    const result = finalizeImportDocument(plan, new Map());
    expect(result.document.nodes).toHaveLength(0);
    expect(result.warnings.map((warning) => warning.code)).toContain("image-missing-asset");
  });
});

const vec = (overrides: Partial<NonNullable<FigIrNode["vector"]>> = {}): NonNullable<FigIrNode["vector"]> => ({
  path: "M0 0L10 0L10 10Z",
  evenOdd: false,
  mixedWinding: false,
  regionFills: false,
  vertexProps: false,
  arc: false,
  dash: false,
  ...overrides,
});

describe("VECTOR → path", () => {
  const convert = (vector: FigIrNode["vector"], overrides: Partial<FigIrNode> = {}, extra: FigIrNode[] = []) => {
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "VECTOR", { absolute: { x: 130, y: 90, rotation: 30 }, width: 20, height: 40, fills: [solid(1, 0, 0)], vector, ...overrides }), ...extra);
    return convertFrameIr(ir, "sha");
  };

  it("emits a protected path normalized to 0..1000 with the declared size and placement", () => {
    const plan = convert(vec());
    expect(plan.document.nodes).toHaveLength(1);
    expect(plan.document.nodes[0]).toMatchObject({
      type: "path",
      path: "M0 0L500 0L500 250Z",
      x: 30,
      y: 40,
      width: 20,
      height: 40,
      rotation: 30,
      fill: "#FF0000",
      permission: "protected",
    });
    expect(plan.document.nodes[0].fillRule).toBeUndefined();
    expect(plan.counts.convertedNodes).toBe(1);
    expect(plan.counts.unsupportedNodes).toBe(0);
  });

  it("scales curves and several subpaths, rounding to two decimals", () => {
    const plan = convert(vec({ path: "M0 0C1 2 3 4 5 6ZM-1.5 3L10 20Z" }), { width: 3, height: 7 });
    expect(plan.document.nodes[0].path).toBe("M0 0C333.33 285.71 1000 571.43 1666.67 857.14ZM-500 428.57L3333.33 2857.14Z");
  });

  it("scales relative commands and H/V on their own axis", () => {
    const plan = convert(vec({ path: "M0 0h10v10l5 5z" }), { width: 10, height: 20 });
    expect(plan.document.nodes[0].path).toBe("M0 0h1000v500l500 250z");
  });

  it("uses evenodd when any region is even-odd and warns on mixed rules", () => {
    const even = convert(vec({ evenOdd: true }));
    expect(even.document.nodes[0].fillRule).toBe("evenodd");
    expect(even.warnings.map((w) => w.code)).not.toContain("mixed-fill-rule");
    const mixed = convert(vec({ evenOdd: true, mixedWinding: true }));
    expect(mixed.document.nodes[0].fillRule).toBe("evenodd");
    expect(mixed.warnings.map((w) => w.code)).toContain("mixed-fill-rule");
  });

  it("warns for what one path cannot carry", () => {
    const plan = convert(vec({ regionFills: true, vertexProps: true, arc: true, dash: true }));
    const codes = plan.warnings.map((w) => w.code);
    expect(codes).toEqual(expect.arrayContaining(["region-fills-dropped", "vector-vertex-props", "vector-arc", "stroke-dash"]));
    expect(plan.document.nodes).toHaveLength(1);
  });

  it("warns stroke-dash exactly once: dashed stroke, node dash pattern, or both; never when solid", () => {
    const stroke = (dash: number[]) => ({ ...solid(0, 0, 0), weight: 2, align: "CENTER", dash });
    const count = (plan: ReturnType<typeof convert>) => plan.warnings.filter((w) => w.code === "stroke-dash").length;
    expect(count(convert(vec(), { strokes: [stroke([4, 2])] }))).toBe(1);
    expect(count(convert(vec({ dash: true }), { strokes: [stroke([])] }))).toBe(1);
    expect(count(convert(vec({ dash: true }), { strokes: [stroke([4, 2])] }))).toBe(1);
    expect(count(convert(vec({ dash: true })))).toBe(1);
    expect(count(convert(vec(), { strokes: [stroke([])] }))).toBe(0);
  });

  it("keeps a gradient fill's first colour with the existing fallback warning", () => {
    const gradient: FigIrPaint = { ...solid(0, 0, 0), type: "GRADIENT_LINEAR", color: null, stops: [{ r: 0, g: 0, b: 1, a: 1 }] };
    const plan = convert(vec(), { fills: [gradient] });
    expect(plan.document.nodes[0].fill).toBe("#0000FF");
    expect(plan.warnings.map((w) => w.code)).toContain("unsupported-fill-fallback");
  });

  it("skips a vector without a network and its subtree", () => {
    const plan = convert(null, { childIds: ["1:3"] }, [node("1:3", "RECTANGLE")]);
    expect(plan.document.nodes).toHaveLength(0);
    expect(plan.unsupported).toMatchObject([{ nodeId: "1:2", reason: "vector-no-network", count: 2 }]);
  });

  it("skips a vector with no usable size", () => {
    const plan = convert(vec(), { width: 0 });
    expect(plan.document.nodes).toHaveLength(0);
    expect(plan.unsupported[0].reason).toBe("vector-no-size");
  });

  it("skips (never truncates) a path over the limit and records its length", () => {
    const long = `M0 0${"L1 1".repeat(5000)}Z`;
    const plan = convert(vec({ path: long }), { width: 1000, height: 1000 });
    expect(plan.document.nodes).toHaveLength(0);
    expect(plan.unsupported[0]).toMatchObject({ nodeId: "1:2", reason: "path-too-large" });
    expect(plan.warnings.find((w) => w.code === "path-too-large")?.message).toMatch(/has \d+ characters/);
  });

  it("keeps a mask directly under the frame skipped, with its subtree", () => {
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "GROUP", { isMask: true, maskType: "VECTOR", childIds: ["1:3"] }), node("1:3", "VECTOR", { vector: vec(), fills: [solid(0, 0, 0)] }));
    const plan = convertFrameIr(ir, "sha");
    expect(plan.document.nodes).toHaveLength(0);
    expect(plan.unsupported).toMatchObject([{ nodeId: "1:2", reason: "mask", count: 2 }]);
  });

  it("counts vectors like any other source node", () => {
    const ir = frame(["1:2", "1:3"]);
    add(ir, node("1:2", "VECTOR", { vector: vec(), fills: [solid(0, 0, 0)] }), node("1:3", "VECTOR", { vector: null }));
    const plan = convertFrameIr(ir, "sha");
    expect(plan.counts).toMatchObject({ sourceNodes: 3, convertedNodes: 1, unsupportedNodes: 1 });
  });
});

describe("masks and clipping → clip metadata", () => {
  // Root is 800×600 at (100, 50); a group "1:2" holds an optional mask first, then a rectangle "1:9".
  const grouped = (children: FigIrNode[], group: Partial<FigIrNode> = {}) => {
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "GROUP", { childIds: children.map((child) => child.id), ...group }), ...children);
    return convertFrameIr(ir, "sha");
  };
  const content = () => node("1:9", "RECTANGLE", { fills: [solid(1, 0, 0)] });
  const codes = (plan: ReturnType<typeof convertFrameIr>) => plan.warnings.map((warning) => warning.code);

  it("turns an ALPHA rounded-rectangle mask into a rect clip on its group and renders the siblings", () => {
    const mask = node("1:3", "ROUNDED_RECTANGLE", { isMask: true, maskType: "ALPHA", absolute: { x: 150, y: 90, rotation: 0 }, width: 200, height: 100, cornerRadius: 12 });
    const plan = grouped([mask, content()]);
    expect(plan.document.nodes.map((item) => item.id)).toEqual(["1_2", "1_9"]);
    expect(plan.document.nodes[0].clip).toEqual({ x: 50, y: 40, width: 200, height: 100, radius: 12 });
    expect(plan.counts).toMatchObject({ maskNodes: 1, clippedContainers: 1, unsupportedNodes: 0, sourceNodes: 4, convertedNodes: 2 });
    expect(codes(plan)).not.toContain("mask");
  });

  it("puts a rotated mask's box centre where Figma has it (clockwise about the centre)", () => {
    // 180°: Figma's origin is the opposite corner, so the unrotated box ends up at the same place.
    const mask = node("1:3", "RECTANGLE", { isMask: true, maskType: "ALPHA", absolute: { x: 300, y: 150, rotation: 180 }, width: 200, height: 100 });
    const clip = grouped([mask, content()]).document.nodes[0].clip!;
    expect(clip).toMatchObject({ x: 0, y: 0, width: 200, height: 100, rotation: 180 });
  });

  it("turns an ALPHA ellipse mask into a path clip", () => {
    const mask = node("1:3", "ELLIPSE", { isMask: true, maskType: "ALPHA", width: 80, height: 40 });
    const clip = grouped([mask, content()]).document.nodes[0].clip!;
    expect(clip).toMatchObject({ x: 0, y: 0, width: 80, height: 40 });
    expect(clip.path).toMatch(/^M500 0C.*Z$/);
  });

  it("consumes a VECTOR mask group and its only shape, using the shape's path and winding", () => {
    const shape = node("1:4", "VECTOR", { absolute: { x: 120, y: 60, rotation: 0 }, width: 20, height: 10, vector: vec({ path: "M0 0L20 0L20 10Z", evenOdd: true }) });
    const mask = node("1:3", "GROUP", { isMask: true, maskType: "VECTOR", width: 500, height: 500, childIds: ["1:4"] });
    const ir = frame(["1:2"]);
    add(ir, node("1:2", "GROUP", { childIds: ["1:3", "1:9"] }), mask, shape, content());
    const done = convertFrameIr(ir, "sha");
    expect(done.document.nodes.map((item) => item.id)).toEqual(["1_2", "1_9"]);
    expect(done.document.nodes[0].clip).toEqual({ x: 20, y: 10, width: 20, height: 10, path: "M0 0L1000 0L1000 1000Z", fillRule: "evenodd" });
    expect(done.counts).toMatchObject({ maskNodes: 2, clippedContainers: 1, unsupportedNodes: 0, sourceNodes: 5, convertedNodes: 2 });
  });

  it("applies a container's clipsContent as a group clip and counts it", () => {
    const plan = grouped([content()], { clipsContent: true, absolute: { x: 110, y: 60, rotation: 0 }, width: 300, height: 200, cornerRadius: 8 });
    expect(plan.document.nodes[0].clip).toEqual({ x: 10, y: 10, width: 300, height: 200, radius: 8 });
    expect(plan.counts.clippedContainers).toBe(1);
    expect(codes(plan)).not.toContain("clipping-not-supported");
  });

  it("clips the document to the artboard when the selected frame clips", () => {
    const plan = convertFrameIr(frame([], { clipsContent: true }), "sha");
    expect(plan.document.clip).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    expect(plan.counts.clippedContainers).toBe(1);
    expect(codes(plan)).not.toContain("frame-clipping-not-supported");
    expect(convertFrameIr(frame([]), "sha").document.clip).toBeUndefined();
    expect(finalizeImportDocument(plan, new Map()).document.clip).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });

  it("applies the mask when a container also clips, and says the two were not combined", () => {
    const mask = node("1:3", "RECTANGLE", { isMask: true, maskType: "ALPHA", width: 50, height: 50 });
    const plan = grouped([mask, content()], { clipsContent: true });
    expect(plan.document.nodes[0].clip).toMatchObject({ width: 50, height: 50 });
    expect(plan.counts.clippedContainers).toBe(1);
    expect(codes(plan)).toContain("clip-not-combined");
  });

  it("reports an unsupported mask form instead of dropping it, and renders the content unclipped", () => {
    const cases: Array<[string, FigIrNode[]]> = [
      ["LUMINANCE", [node("1:3", "RECTANGLE", { isMask: true, maskType: "LUMINANCE" }), content()]],
      ["not first", [content(), node("1:3", "RECTANGLE", { isMask: true, maskType: "ALPHA" })]],
      ["two masks", [node("1:3", "RECTANGLE", { isMask: true, maskType: "ALPHA" }), node("1:4", "RECTANGLE", { isMask: true, maskType: "ALPHA" }), content()]],
      ["unsupported shape", [node("1:3", "TEXT", { isMask: true, maskType: "ALPHA" }), content()]],
    ];
    for (const [label, children] of cases) {
      const plan = grouped(children);
      expect(plan.document.nodes[0].clip, label).toBeUndefined();
      expect(plan.document.nodes.some((item) => item.id === "1_9"), label).toBe(true);
      expect(plan.unsupported.length, label).toBeGreaterThan(0);
      expect(plan.unsupported.every((record) => record.reason === "mask"), label).toBe(true);
      expect(codes(plan), label).toContain("mask");
      expect(plan.counts.maskNodes, label).toBe(0);
      expect(plan.counts.unsupportedNodes, label).toBe(plan.unsupported.reduce((sum, record) => sum + record.count, 0));
    }
  });
});