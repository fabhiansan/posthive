import { describe, expect, it } from "vitest";
import { buildFrameIr, isUnsupportedNode, unsupportedEstimate } from "./parserAdapter.js";

type Spec = { type: string; isMask?: boolean; fills?: Array<{ type: string; imageHash?: string }>; vectorNetwork?: unknown; childIds?: string[] };

const net = { vertices: [], segments: [], regions: [] };

/** A fake scene graph: `1` is the frame, every other id is listed in `specs`. */
const graphOf = (specs: Record<string, Spec>) => {
  const nodes = new Map(Object.entries(specs).map(([id, s]) => [id, { id, isMask: false, fills: [], vectorNetwork: null, childIds: [], ...s }]));
  return { getNode: (id: string) => nodes.get(id) } as unknown as Parameters<typeof unsupportedEstimate>[0];
};

describe("image hash guard", () => {
  // A 1x1 PNG, so the header check passes and only the hash decides.
  const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  const frameWith = (imageHash: string) => {
    const nodes = new Map<string, unknown>([
      ["1", { id: "1", type: "FRAME", childIds: ["2"], fills: [] }],
      ["2", { id: "2", type: "RECTANGLE", childIds: [], fills: [{ type: "IMAGE", imageHash }] }],
    ]);
    return { graph: { getNode: (id: string) => nodes.get(id), images: new Map([[imageHash, png]]) } } as unknown as Parameters<typeof buildFrameIr>[0];
  };

  it("takes a well-formed hash as an image", () => {
    const ir = buildFrameIr(frameWith("ab12_-"), "1");
    expect(ir.imageHashes).toEqual(["ab12_-"]);
    expect(ir.nodes[1].image).toMatchObject({ hash: "ab12_-", available: true });
  });

  it("treats a hash that could leave the session folder as a missing image: no image, nothing to extract", () => {
    for (const bad of ["../x", "a/b", "a\\b", "x".repeat(65)]) {
      const ir = buildFrameIr(frameWith(bad), "1");
      expect(ir.imageHashes, bad).toEqual([]);
      expect(ir.nodes[1].image, bad).toBeNull();
      expect(ir.nodes[1].fills[0].imageHash, bad).toBeNull();
    }
  });
});

describe("unsupportedEstimate", () => {
  it("does not count a supported mask as unsupported (it becomes a clip)", () => {
    const node = { type: "VECTOR", isMask: true, fills: [], vectorNetwork: net };
    expect(isUnsupportedNode(node as Parameters<typeof isUnsupportedNode>[0])).toBe(false);
    const graph = graphOf({ "1": { type: "FRAME", childIds: ["2"] }, "2": { type: "VECTOR", isMask: true, vectorNetwork: net } });
    expect(unsupportedEstimate(graph, "1")).toBe(0);
  });

  it("counts unsupported types and ellipse image fills, and leaves supported nodes (incl. vectors with a network) out", () => {
    const graph = graphOf({
      "1": { type: "FRAME", childIds: ["2", "3", "4", "5", "6", "7"] },
      "2": { type: "VECTOR" },
      "3": { type: "VECTOR", vectorNetwork: net },
      "4": { type: "RECTANGLE" },
      "5": { type: "ELLIPSE", fills: [{ type: "IMAGE", imageHash: "abc" }] },
      "6": { type: "ELLIPSE", fills: [{ type: "SOLID" }] },
      "7": { type: "TEXT" },
    });
    expect(unsupportedEstimate(graph, "1")).toBe(2);
  });

  it("leaves a mask group and its shape out, but still counts an unsupported type with its subtree", () => {
    const graph = graphOf({
      "1": { type: "FRAME", childIds: ["2", "5"] },
      "2": { type: "GROUP", isMask: true, childIds: ["3"] },
      "3": { type: "VECTOR", vectorNetwork: net, childIds: [] },
      "5": { type: "BOOLEAN_OPERATION", childIds: ["6"] },
      "6": { type: "RECTANGLE", isMask: true },
    });
    expect(unsupportedEstimate(graph, "1")).toBe(2);
  });
});
