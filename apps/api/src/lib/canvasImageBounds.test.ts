import { describe, expect, it } from "vitest";
import { MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE, withinImageBounds } from "./canvasImageBounds.js";

describe("withinImageBounds", () => {
  it("has the documented caps", () => {
    expect([MAX_IMAGE_SIDE, MAX_IMAGE_PIXELS]).toEqual([8192, 40_000_000]);
  });

  it.each([
    [1, 1],
    [8192, 1],
    [8000, 5000], // exactly 40,000,000: the pixel cap is inclusive
    [8192, 4882], // 39,993,344
  ])("accepts %i x %i", (w, h) => {
    expect(withinImageBounds(w, h)).toBe(true);
  });

  it.each([
    [8192, 4883], // 40,001,536: each side fits, the pixel cap does not
    [8001, 5000],
    [8193, 1],
    [1, 8193],
    [0, 10],
    [10, -1],
    [1.5, 10],
    [10, 2.5],
    [NaN, 10],
    [Infinity, 10],
  ])("rejects %s x %s", (w, h) => {
    expect(withinImageBounds(w, h)).toBe(false);
  });

  it("rejects missing and non-number dimensions", () => {
    expect(withinImageBounds(undefined, 10)).toBe(false);
    expect(withinImageBounds(10, undefined)).toBe(false);
    expect(withinImageBounds("10", 10)).toBe(false);
    expect(withinImageBounds(null, null)).toBe(false);
  });
});
