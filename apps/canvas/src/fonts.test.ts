import { describe, expect, it } from "vitest";
import { CANVAS_FONTS, CANVAS_FONT_NAMES, CANVAS_FONT_WEIGHTS, fontWeights } from "./fonts";

describe("the font catalogue", () => {
  it("lists every family once, alphabetically, with the built-ins", () => {
    expect(new Set(CANVAS_FONT_NAMES).size).toBe(CANVAS_FONTS.length);
    expect([...CANVAS_FONT_NAMES]).toEqual([...CANVAS_FONT_NAMES].sort((a, b) => a.localeCompare(b)));
    expect(CANVAS_FONT_NAMES).toContain("Inter");
    expect(CANVAS_FONT_NAMES).toContain("Barlow");
    // KoHo was the old brand face: a saved design that uses it stays valid, and it loads like any Google family
    expect(CANVAS_FONT_NAMES).toContain("KoHo");
    expect(CANVAS_FONTS.find((f) => f.name === "KoHo")?.google).toBe(true);
    expect(CANVAS_FONTS.find((f) => f.name === "Barlow")?.google).toBe(false);
  });

  it("has a curated collection of Google families", () => {
    const google = CANVAS_FONTS.filter((font) => font.google);
    expect(google.length).toBeGreaterThanOrEqual(20);
    expect(google.length).toBeLessThanOrEqual(30);
  });

  it("offers only real, supported weights, always including Regular", () => {
    for (const font of CANVAS_FONTS) {
      expect(font.weights.length).toBeGreaterThan(0);
      expect(font.weights).toEqual([...new Set(font.weights)]);
      for (const weight of font.weights) expect(CANVAS_FONT_WEIGHTS).toContain(weight);
      if (font.google) expect(font.weights).toContain("400");
    }
  });

  it("falls back to Regular for a name it does not know", () => {
    expect(fontWeights("Nope")).toEqual(["400"]);
  });
});
