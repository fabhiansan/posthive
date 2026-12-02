import { describe, expect, it } from "vitest";
import { isUnsupportedNode, unsupportedEstimate } from "./parserAdapter.js";

type Spec = { type: string; isMask?: boolean; fills?: Array<{ type: string; imageHash?: string }>; vectorNetwork?: unknown; childIds?: string[] };

const net = { vertices: [], segments: [], regions: [] };

/** A fake scene graph: `1` is the frame, every other id is listed in `specs`. */
const graphOf = (specs: Record<string, Spec>) => {
  const nodes = new Map(Object.entries(specs).map(([id, s]) => [id, { id, isMask: false, fills: [], vectorNetwork: null, childIds: [], ...s }]));
  return { getNode: (id: string) => nodes.get(id) } as unknown as Parameters<typeof unsupportedEstimate>[0];
};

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
