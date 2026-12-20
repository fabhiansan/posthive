// The shared spatial coordinate contract (docs/comments/03 §7): normalized [0,1] anchors against the actual rendered
// image content, letterboxing, boundaries, resizing and scaled/zoomed rendered rects.
import { describe, expect, it } from "vitest";
import {
  anchorToPoint, clientPointToAnchor, containFit, containFitPercent, hasFiniteAnchor, isValidAnchor, numberedPins, spatialPositionLabel,
} from "./spatialReview";

describe("containFit: the centered object-fit: contain content rect", () => {
  it("letterboxes a landscape image vertically and a portrait image horizontally", () => {
    expect(containFit({ width: 400, height: 400 }, { width: 1000, height: 500 })).toEqual({ left: 0, top: 100, width: 400, height: 200 });
    expect(containFit({ width: 400, height: 400 }, { width: 500, height: 1000 })).toEqual({ left: 100, top: 0, width: 200, height: 400 });
    expect(containFit({ width: 1000, height: 300 }, { width: 100, height: 200 })).toEqual({ left: 425, top: 0, width: 150, height: 300 });
  });

  it("pillarboxes a square image in a wide stage, and fills a matching aspect ratio exactly", () => {
    expect(containFit({ width: 800, height: 400 }, { width: 500, height: 500 })).toEqual({ left: 200, top: 0, width: 400, height: 400 });
    expect(containFit({ width: 800, height: 400 }, { width: 1200, height: 600 })).toEqual({ left: 0, top: 0, width: 800, height: 400 });
    expect(containFit({ width: 320, height: 240 }, { width: 640, height: 480 })).toEqual({ left: 0, top: 0, width: 320, height: 240 });
  });

  it("recalculates after a resize, keeping the source ratio", () => {
    const intrinsic = { width: 1600, height: 900 };
    expect(containFit({ width: 800, height: 800 }, intrinsic)).toEqual({ left: 0, top: 175, width: 800, height: 450 });
    expect(containFit({ width: 400, height: 800 }, intrinsic)).toEqual({ left: 0, top: 287.5, width: 400, height: 225 });
    expect(containFit({ width: 1200, height: 400 }, intrinsic)).toEqual({ left: 244.44444444444446, top: 0, width: 711.1111111111111, height: 400 });
  });

  it("falls back to the whole stage when no usable intrinsic size is known", () => {
    expect(containFit({ width: 400, height: 300 }, null)).toEqual({ left: 0, top: 0, width: 400, height: 300 });
    expect(containFit({ width: 400, height: 300 }, undefined)).toEqual({ left: 0, top: 0, width: 400, height: 300 });
    expect(containFit({ width: 400, height: 300 }, { width: 0, height: 100 })).toEqual({ left: 0, top: 0, width: 400, height: 300 });
    expect(containFit({ width: 400, height: 300 }, { width: NaN, height: 100 })).toEqual({ left: 0, top: 0, width: 400, height: 300 });
  });

  it("returns an empty rect for zero or invalid stage sizes", () => {
    const zero = { left: 0, top: 0, width: 0, height: 0 };
    expect(containFit({ width: 0, height: 400 }, { width: 100, height: 100 })).toEqual(zero);
    expect(containFit({ width: 400, height: 0 }, { width: 100, height: 100 })).toEqual(zero);
    expect(containFit({ width: -1, height: 400 }, { width: 100, height: 100 })).toEqual(zero);
    expect(containFit({ width: NaN, height: 400 }, { width: 100, height: 100 })).toEqual(zero);
    expect(containFit({ width: Infinity, height: 400 }, { width: 100, height: 100 })).toEqual(zero);
  });

  it("as percentages it is independent of a uniform scale/zoom of the stage", () => {
    const base = containFitPercent({ width: 400, height: 400 }, { width: 1000, height: 500 });
    expect(base).toEqual({ left: 0, top: 25, width: 100, height: 50 });
    expect(containFitPercent({ width: 800, height: 800 }, { width: 1000, height: 500 })).toEqual(base);
    expect(containFitPercent({ width: 200, height: 200 }, { width: 1000, height: 500 })).toEqual(base);
    expect(containFitPercent({ width: 0, height: 200 }, { width: 1000, height: 500 })).toEqual({ left: 0, top: 0, width: 0, height: 0 });
  });
});

describe("clientPointToAnchor: clicks against the rendered image content, never letterbox padding", () => {
  const rect = { left: 100, top: 50, width: 400, height: 200 };

  it("maps corners, center and arbitrary points inside the content rect into [0,1]", () => {
    expect(clientPointToAnchor({ x: 100, y: 50 }, rect)).toEqual({ anchorX: 0, anchorY: 0 });
    expect(clientPointToAnchor({ x: 500, y: 250 }, rect)).toEqual({ anchorX: 1, anchorY: 1 });
    expect(clientPointToAnchor({ x: 300, y: 150 }, rect)).toEqual({ anchorX: 0.5, anchorY: 0.5 });
    expect(clientPointToAnchor({ x: 200, y: 100 }, rect)).toEqual({ anchorX: 0.25, anchorY: 0.25 });
    expect(clientPointToAnchor({ x: 450, y: 200 }, rect)).toEqual({ anchorX: 0.875, anchorY: 0.75 });
  });

  it("strictly rejects clicks just outside every edge and invalid coordinates", () => {
    expect(clientPointToAnchor({ x: 99.9, y: 150 }, rect)).toBeNull();
    expect(clientPointToAnchor({ x: 500.1, y: 150 }, rect)).toBeNull();
    expect(clientPointToAnchor({ x: 300, y: 49.9 }, rect)).toBeNull();
    expect(clientPointToAnchor({ x: 300, y: 250.1 }, rect)).toBeNull();
    expect(clientPointToAnchor({ x: NaN, y: 150 }, rect)).toBeNull();
    expect(clientPointToAnchor({ x: 300, y: Infinity }, rect)).toBeNull();
  });

  it("rejects clicks in the letterboxed/padded space above or below the content", () => {
    const content = containFit({ width: 400, height: 400 }, { width: 1000, height: 500 }); // top 100, height 200
    expect(clientPointToAnchor({ x: 200, y: 50 }, content)).toBeNull();
    expect(clientPointToAnchor({ x: 200, y: 99 }, content)).toBeNull();
    expect(clientPointToAnchor({ x: 200, y: 300 }, content)).toEqual({ anchorX: 0.5, anchorY: 1 }); // exactly the bottom edge
    expect(clientPointToAnchor({ x: 200, y: 300.1 }, content)).toBeNull();
    expect(clientPointToAnchor({ x: 200, y: 350 }, content)).toBeNull();
    expect(clientPointToAnchor({ x: 200, y: 200 }, content)).toEqual({ anchorX: 0.5, anchorY: 0.5 });
  });

  it("rejects zero/invalid content rects", () => {
    const zero = { left: 0, top: 0, width: 0, height: 0 };
    expect(clientPointToAnchor({ x: 0, y: 0 }, zero)).toBeNull();
    expect(clientPointToAnchor({ x: 10, y: 10 }, { left: 0, top: 0, width: 100, height: 0 })).toBeNull();
    expect(clientPointToAnchor({ x: 10, y: 10 }, { left: NaN, top: 0, width: 100, height: 100 })).toBeNull();
  });

  it("works on a scaled/transformed rendered rect: same normalized anchor as unscaled", () => {
    const base = { left: 100, top: 50, width: 400, height: 200 };
    const basePoint = anchorToPoint({ anchorX: 0.25, anchorY: 0.6 }, base)!;
    expect(basePoint).toEqual({ x: 200, y: 170 });
    expect(clientPointToAnchor(basePoint, base)).toEqual({ anchorX: 0.25, anchorY: 0.6 });

    // 2x CSS transform/zoom, translated on screen: getBoundingClientRect returns the transformed rect
    const zoomed = { left: 250, top: 140, width: 800, height: 400 };
    const zoomedPoint = { x: 250 + 0.25 * 800, y: 140 + 0.6 * 400 };
    expect(clientPointToAnchor(zoomedPoint, zoomed)).toEqual({ anchorX: 0.25, anchorY: 0.6 });
    expect(clientPointToAnchor({ x: 1050, y: 540 }, zoomed)).toEqual({ anchorX: 1, anchorY: 1 });
    expect(clientPointToAnchor({ x: 1050.01, y: 540 }, zoomed)).toBeNull();

    // 0.5x zoomed out
    const shrunk = { left: 50, top: 25, width: 200, height: 100 };
    expect(clientPointToAnchor({ x: 100, y: 85 }, shrunk)).toEqual({ anchorX: 0.25, anchorY: 0.6 });
  });
});

describe("anchorToPoint and anchor validation", () => {
  const rect = { left: 100, top: 50, width: 400, height: 200 };

  it("round-trips a normalized anchor through client pixels", () => {
    for (const anchor of [{ anchorX: 0, anchorY: 0 }, { anchorX: 1, anchorY: 1 }, { anchorX: 0.25, anchorY: 0.6 }, { anchorX: 0.123, anchorY: 0.987 }]) {
      const point = anchorToPoint(anchor, rect)!;
      expect(clientPointToAnchor(point, rect)!.anchorX).toBeCloseTo(anchor.anchorX, 10);
      expect(clientPointToAnchor(point, rect)!.anchorY).toBeCloseTo(anchor.anchorY, 10);
    }
  });

  it("returns null for an invalid rect or non-finite anchor", () => {
    expect(anchorToPoint({ anchorX: 0.5, anchorY: 0.5 }, { left: 0, top: 0, width: 0, height: 100 })).toBeNull();
    expect(anchorToPoint({ anchorX: NaN, anchorY: 0.5 }, rect)).toBeNull();
  });

  it("distinguishes a finite pin pair from a valid stored [0,1] anchor", () => {
    expect(hasFiniteAnchor(0, 1)).toBe(true);
    expect(hasFiniteAnchor(0.25, 0.6)).toBe(true);
    expect(hasFiniteAnchor(null, null)).toBe(false);
    expect(hasFiniteAnchor(undefined, 0.2)).toBe(false);
    expect(hasFiniteAnchor(0.2, null)).toBe(false);
    expect(hasFiniteAnchor(NaN, 0.2)).toBe(false);
    expect(hasFiniteAnchor(Infinity, 0)).toBe(false);

    expect(isValidAnchor(0, 0)).toBe(true);
    expect(isValidAnchor(1, 1)).toBe(true);
    expect(isValidAnchor(0.5, 0.5)).toBe(true);
    expect(isValidAnchor(-0.01, 0.5)).toBe(false);
    expect(isValidAnchor(0.5, 1.01)).toBe(false);
    expect(isValidAnchor(null, null)).toBe(false);
  });
});

describe("numberedPins and position labels", () => {
  const comments = [
    { id: "a", targetId: "t1", anchorX: 0.2, anchorY: 0.3 },
    { id: "b", targetId: "t1", anchorX: null, anchorY: null },
    { id: "c", targetId: "t2", anchorX: 0.5, anchorY: 0.5 },
    { id: "d", targetId: "t1", anchorX: 0.2, anchorY: 0.3 }, // identical/overlapping pin on the same target
    { id: "e", targetId: "t1", anchorX: 0.9, anchorY: null },
    { id: "f", targetId: "t1" },
  ];

  it("numbers only anchored comments of the exact target, per target, keeping overlaps and order", () => {
    expect(numberedPins(comments, "t1")).toEqual([
      { comment: comments[0], pin: 1 },
      { comment: comments[3], pin: 2 },
    ]);
    expect(numberedPins(comments, "t2")).toEqual([{ comment: comments[2], pin: 1 }]);
    expect(numberedPins(comments, "nope")).toEqual([]);
  });

  it("labels image, video and PDF page positions", () => {
    expect(spatialPositionLabel({ kind: "image", position: 1 }, 1)).toBe("Image 1 of 1");
    expect(spatialPositionLabel({ kind: "image", position: 2 }, 4)).toBe("Image 2 of 4");
    expect(spatialPositionLabel({ kind: "video", position: 2 }, 3)).toBe("Video 2 of 3");
    expect(spatialPositionLabel({ kind: "pdf_page", position: 3 }, 5)).toBe("Page 3 of 5");
  });
});
