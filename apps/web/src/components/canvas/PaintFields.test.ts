import { describe, expect, it } from "vitest";
import { isStandardLinear, linearAngle, paintCss, paintSummary, standardLinear, stopInWidestGap, switchPaintType } from "./PaintFields";

const gradient = {
  type: "linear-gradient" as const,
  stops: [
    { position: 0, color: "#FF0000", opacity: 1 },
    { position: 1, color: "#0000FF", opacity: 1 },
  ],
  start: { x: 0, y: 0.5 },
  end: { x: 1, y: 0.5 },
};

describe("paint geometry helpers", () => {
  it("builds the standard box-spanning line and reads its angle back", () => {
    const a = standardLinear(0, 200, 100);
    expect(a).toEqual({ start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } });
    expect(linearAngle({ ...gradient, ...a }, 200, 100)).toBe(0);
    expect(isStandardLinear({ ...gradient, ...a }, 200, 100)).toBe(true);

    const b = standardLinear(90, 200, 100);
    expect(linearAngle({ ...gradient, ...b }, 200, 100)).toBe(90);
    expect(isStandardLinear({ ...gradient, ...b }, 200, 100)).toBe(true);
  });

  it("keeps an imported custom handle and reports it as custom", () => {
    const imported = { ...gradient, start: { x: 0.737548, y: 0 }, end: { x: 0.324517, y: 0 } };
    expect(isStandardLinear(imported, 1140, 1140)).toBe(false);
    expect(linearAngle(imported, 1140, 1140)).toBeCloseTo(180);
  });

  it("switches paint types without losing a colour or the stops", () => {
    const solid = { type: "solid" as const, color: "#123456" };
    const linear = switchPaintType(solid, "linear-gradient");
    expect(linear).toMatchObject({ type: "linear-gradient", stops: [{ color: "#123456", opacity: 1 }, { color: "#123456", opacity: 0 }] });
    expect(switchPaintType(linear, "solid")).toEqual({ type: "solid", color: "#123456" });
    const radial = switchPaintType(linear, "radial-gradient");
    expect(radial).toMatchObject({
      type: "radial-gradient",
      center: { x: 0.5, y: 0.5 },
      stops: [
        { position: 0, color: "#123456", opacity: 1 },
        { position: 1, color: "#123456", opacity: 0 },
      ],
    });
  });

  it("adds a stop at the widest gap and previews/summarizes the paint", () => {
    const added = stopInWidestGap(gradient.stops);
    expect(added.stop).toMatchObject({ position: 0.5 });
    expect(paintSummary(gradient)).toBe("Linear gradient, 2 stops");
    expect(paintCss({ ...gradient, opacity: 0.5 })).toContain("rgba(255,0,0,0.5)");
    expect(paintSummary({ type: "solid", color: "#FF0000", opacity: 0.5 })).toBe("Solid #FF0000 · 50%");
  });
});
