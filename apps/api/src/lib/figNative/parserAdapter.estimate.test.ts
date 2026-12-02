import { describe, expect, it } from "vitest";
import { isUnsupportedNode, unsupportedEstimate } from "./parserAdapter.js";

const node = (type: string, isMask = false, fills: Array<{ type: string; imageHash?: string }> = []) =>
  ({ type, isMask, fills }) as Parameters<typeof isUnsupportedNode>[0];

describe("unsupportedEstimate", () => {
  it("counts a mask once, even when its type is unsupported too", () => {
    expect(isUnsupportedNode(node("VECTOR", true))).toBe(true);
    expect(unsupportedEstimate([node("VECTOR", true)])).toBe(1);
  });

  it("counts unsupported types and ellipse image fills, and leaves supported nodes out", () => {
    const nodes = [
      node("VECTOR"),
      node("RECTANGLE"),
      node("ELLIPSE", false, [{ type: "IMAGE", imageHash: "abc" }]),
      node("ELLIPSE", false, [{ type: "SOLID" }]),
      node("TEXT"),
    ];
    expect(unsupportedEstimate(nodes)).toBe(2);
  });
});
