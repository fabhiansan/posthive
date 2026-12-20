// @vitest-environment jsdom
// Canvas Studio comment pins: normalized anchors mapped through the live CanvasStage view to the artboard's bounds,
// verified slide identity, image/size guards, distinct overlapping pins and the hide seam.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanvasStageView } from "posthive-canvas";
import { StudioCommentPins } from "./StudioCommentPins";
import type { StudioComment } from "./StudioComments";
import { anchorPointInCanvasView, canvasContentRect, hasMappablePins, pinProblem, pinUnavailableLabel, slidePins, targetDimensionsMismatch } from "./studioSpatial";

const comment = (id: string, patch: Partial<StudioComment> = {}): StudioComment => ({
  id, targetId: "t1", position: 1, slideId: "sa", body: `Body ${id}`, categories: ["design"], authorName: "Admin Ana", createdAt: "",
  targetKind: "image", targetWidth: 1000, targetHeight: 500, anchorX: 0.25, anchorY: 0.6, ...patch,
});

const doc = { width: 1000, height: 500 };
const view: CanvasStageView = { scale: 0.5, x: 100, y: 50 };

afterEach(cleanup);

describe("Canvas view coordinate mapping", () => {
  it("maps normalized anchors to stage host CSS pixels through the artboard rect, not letterboxing", () => {
    expect(canvasContentRect(doc, view)).toEqual({ left: 100, top: 50, width: 500, height: 250 });
    expect(anchorPointInCanvasView({ anchorX: 0.25, anchorY: 0.6 }, doc, view)).toEqual({ x: 225, y: 200 });
    expect(anchorPointInCanvasView({ anchorX: 0, anchorY: 0 }, doc, view)).toEqual({ x: 100, y: 50 });
    expect(anchorPointInCanvasView({ anchorX: 1, anchorY: 1 }, doc, view)).toEqual({ x: 600, y: 300 });
  });

  it("tracks zoom and pan: scale changes the artboard rect, pan translates the point", () => {
    const zoomed: CanvasStageView = { scale: 1.2, x: -30, y: 75 };
    expect(canvasContentRect(doc, zoomed)).toEqual({ left: -30, top: 75, width: 1200, height: 600 });
    expect(anchorPointInCanvasView({ anchorX: 0.25, anchorY: 0.6 }, doc, zoomed)).toEqual({ x: 270, y: 435 });
    const panned: CanvasStageView = { ...view, x: 140, y: 20 };
    expect(anchorPointInCanvasView({ anchorX: 0.25, anchorY: 0.6 }, doc, panned)).toEqual({ x: 265, y: 170 });
  });

  it("tracks a resize (the fit view changes) and rejects invalid views/anchors", () => {
    const resized: CanvasStageView = { scale: 0.9, x: 48, y: 274 };
    expect(anchorPointInCanvasView({ anchorX: 0.5, anchorY: 0.5 }, { width: 1000, height: 1000 }, resized)).toEqual({ x: 498, y: 724 });
    expect(anchorPointInCanvasView({ anchorX: 0.5, anchorY: 0.5 }, doc, { scale: 1, x: NaN, y: 0 })).toBeNull();
    expect(anchorPointInCanvasView({ anchorX: 0.5, anchorY: 0.5 }, doc, { scale: 0, x: 0, y: 0 })).toBeNull();
    expect(anchorPointInCanvasView({ anchorX: NaN, anchorY: 0.5 }, doc, view)).toBeNull();
  });
});

describe("slide pin eligibility and numbering", () => {
  it("keeps only image targets with valid anchors and matching slide dimensions, by exact verified slideId", () => {
    const comments = [
      comment("good1"),
      comment("other-slide", { slideId: "sb", targetId: "t2" }),
      comment("video", { targetKind: "video" }),
      comment("video-undefined", { targetKind: undefined }),
      comment("invalid-range", { anchorX: 1.5, anchorY: 0.5 }),
      comment("nan", { anchorX: NaN, anchorY: 0.5 }),
      comment("plain", { anchorX: null, anchorY: null }),
      comment("mismatch", { targetWidth: 2000, targetHeight: 1000 }),
      comment("unknown-dims", { targetWidth: null, targetHeight: null }),
    ];
    const pins = slidePins(comments, "sa", doc);
    expect(pins.map((p) => [p.comment.id, p.pin])).toEqual([["good1", 1], ["unknown-dims", 2]]);
    expect(pinProblem(comments[0], doc)).toBeNull();
    expect(pinProblem(comments[2], doc)).toBe("not-image");
    expect(pinProblem(comments[4], doc)).toBe("invalid-anchor");
    expect(pinProblem(comments[7], doc)).toBe("dimension-mismatch");
    expect(pinUnavailableLabel(comments[7], doc)).toBe("Mapping unavailable: slide size changed");
    expect(pinUnavailableLabel(comments[2], doc)).toBe("Pin unavailable: target is not an image");
    expect(pinUnavailableLabel(comments[6], doc)).toBeNull(); // ordinary non-spatial comment has no warning
    expect(targetDimensionsMismatch(comments[7], doc)).toBe(true);
    expect(targetDimensionsMismatch(comments[0], doc)).toBe(false);
    expect(targetDimensionsMismatch(comments[0], null)).toBe(false);
  });

  it("numbers overlapping/identical anchors as separate pins and never merges them", () => {
    const comments = [
      comment("a", { anchorX: 0.5, anchorY: 0.5, body: "Overlap A" }),
      comment("b", { anchorX: 0.5, anchorY: 0.5, body: "Overlap B" }),
      comment("c", { anchorX: 0.25, anchorY: 0.6, body: "Other" }),
    ];
    expect(slidePins(comments, "sa", doc).map((p) => [p.comment.id, p.pin])).toEqual([["a", 1], ["b", 2], ["c", 3]]);
  });

  it("hasMappablePins requires at least one actually placeable pin on a current slide", () => {
    expect(hasMappablePins([comment("a")], ["sa"], [doc])).toBe(true);
    expect(hasMappablePins([comment("a", { slideId: "sb" })], ["sa"], [doc])).toBe(false); // other slide is not current
    // Studio-wide eligibility: a pin on any current slide counts, even a non-first slide.
    expect(hasMappablePins([comment("b", { slideId: "sb" })], ["sa", "sb"], [doc, doc])).toBe(true);
    // Per-slide dimensions are checked: a mismatching slide 1 does not hide a valid pin on slide 2.
    expect(hasMappablePins([comment("b", { slideId: "sb" })], ["sa", "sb"], [{ width: 2000, height: 1000 }, doc])).toBe(true);
    expect(hasMappablePins([comment("plain", { anchorX: null, anchorY: null })], ["sa"], [doc])).toBe(false);
    expect(hasMappablePins([comment("removed", { slideId: "gone" })], ["sa"], [doc])).toBe(false);
    expect(hasMappablePins([comment("legacy", { slideId: null })], ["sa"], [doc])).toBe(false);
    expect(hasMappablePins([comment("video", { targetKind: "video" })], ["sa"], [doc])).toBe(false);
    expect(hasMappablePins([comment("invalid", { anchorX: 2, anchorY: 0.5 })], ["sa"], [doc])).toBe(false);
    expect(hasMappablePins([comment("mismatch", { targetWidth: 2000, targetHeight: 1000 })], ["sa"], [doc])).toBe(false);
    expect(hasMappablePins([comment("mismatch", { targetWidth: 2000, targetHeight: 1000 })], ["sa"], [{ width: 1000, height: 500 }])).toBe(false);
    expect(hasMappablePins([comment("a")], [], [doc])).toBe(false);
  });
});

describe("StudioCommentPins overlay", () => {
  const comments = [
    comment("c1", { anchorX: 0.25, anchorY: 0.6, body: "Logo small" }),
    comment("c2", { anchorX: 0.75, anchorY: 0.3, body: "Title overlap A", targetWidth: 1000, targetHeight: 500 }),
    comment("c3", { anchorX: 0.75, anchorY: 0.3, body: "Title overlap B", targetWidth: 1000, targetHeight: 500 }),
    comment("plain", { anchorX: null, anchorY: null, body: "Plain feedback" }),
    comment("other", { slideId: "sb", targetId: "t2", body: "Other slide" }),
    comment("video", { targetKind: "video", body: "Video comment" }),
    comment("mismatch", { targetWidth: 1200, targetHeight: 500, body: "Wrong size" }),
  ];

  it("renders native numbered buttons only for mapped pins, at host-pixel CSS variables, with accessible context", () => {
    render(<StudioCommentPins comments={comments} slideId="sa" doc={doc} slideNumber={1} view={view} selectedCommentId={null} onSelect={() => {}} />);
    const overlay = document.querySelector("[data-studio-spatial-overlay]") as HTMLElement;
    expect(overlay.className).toContain("absolute");
    expect(overlay.className).toContain("inset-0");
    expect(overlay.className).toContain("overflow-hidden");
    const buttons = within(overlay).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("data-pin-number"))).toEqual(["1", "2", "3"]);
    const [p1, p2, p3] = buttons;
    expect(p1.tagName).toBe("BUTTON");
    expect(p1.getAttribute("aria-label")).toBe("Pin 1 of 3 on Slide 1, Admin Ana: Logo small");
    expect(p1.getAttribute("aria-pressed")).toBe("false");
    expect((p1 as HTMLElement).style.getPropertyValue("--pin-x")).toBe("225px");
    expect((p1 as HTMLElement).style.getPropertyValue("--pin-y")).toBe("200px");
    expect(p1.className).toContain("size-10"); // 40px touch target
    expect(p1.className).toContain("left-(--pin-x)");
    expect(p1.className).toContain("focus-visible:ring-neutral-950");
    expect(p2.className).toContain("z-10");
    expect(p2.className).toContain("hover:z-20");
    expect(p2.className).toContain("hover:scale-105");
    expect(p2.className).toContain("hover:bg-neutral-700");
    expect(p2.className).toContain("focus-visible:z-20");
    // Overlapping anchors keep their exact same coordinates and remain separate buttons.
    expect((p2 as HTMLElement).style.getPropertyValue("--pin-x")).toBe((p3 as HTMLElement).style.getPropertyValue("--pin-x"));
    expect((p2 as HTMLElement).style.getPropertyValue("--pin-y")).toBe((p3 as HTMLElement).style.getPropertyValue("--pin-y"));
    expect(within(overlay).queryByText("Other slide")).toBeNull();
    expect(buttons.some((b) => b.getAttribute("aria-label")?.includes("Plain"))).toBe(false);
    expect(buttons.some((b) => b.getAttribute("aria-label")?.includes("Video"))).toBe(false);
    expect(buttons.some((b) => b.getAttribute("aria-label")?.includes("Wrong size"))).toBe(false);
  });

  it("updates live with zoom/pan/resize view changes and raises the selected pin", () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <StudioCommentPins comments={comments} slideId="sa" doc={doc} slideNumber={1} view={view} selectedCommentId="c2" onSelect={onSelect} />,
    );
    const selected = screen.getByRole("button", { name: "Pin 2 of 3 on Slide 1, Admin Ana: Title overlap A" });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(selected.className).toContain("z-30");
    expect(selected.className.split(/\s+/)).not.toContain("z-10");
    const other = screen.getByRole("button", { name: "Pin 3 of 3 on Slide 1, Admin Ana: Title overlap B" });
    expect(other.getAttribute("aria-pressed")).toBe("false");
    expect(other.className).not.toContain("z-30");

    rerender(
      <StudioCommentPins comments={comments} slideId="sa" doc={doc} slideNumber={1} view={{ scale: 1, x: 40, y: 20 }} selectedCommentId="c3" onSelect={onSelect} />,
    );
    const pin1 = screen.getByRole("button", { name: "Pin 1 of 3 on Slide 1, Admin Ana: Logo small" });
    expect(pin1.style.getPropertyValue("--pin-x")).toBe("290px");
    expect(pin1.style.getPropertyValue("--pin-y")).toBe("320px");
    expect(screen.getByRole("button", { name: "Pin 3 of 3 on Slide 1, Admin Ana: Title overlap B" }).className).toContain("z-30");
  });

  it("each overlapping pin is individually focusable and selectable, and clicking reports its id only", async () => {
    const onSelect = vi.fn();
    render(<StudioCommentPins comments={comments} slideId="sa" doc={doc} slideNumber={1} view={view} selectedCommentId={null} onSelect={onSelect} />);
    const p2 = screen.getByRole("button", { name: "Pin 2 of 3 on Slide 1, Admin Ana: Title overlap A" });
    const p3 = screen.getByRole("button", { name: "Pin 3 of 3 on Slide 1, Admin Ana: Title overlap B" });
    p2.focus();
    expect(document.activeElement).toBe(p2);
    p3.focus();
    expect(document.activeElement).toBe(p3);
    await userEvent.click(p2);
    await userEvent.click(p3);
    expect(onSelect.mock.calls.map(([id]) => id)).toEqual(["c2", "c3"]);
  });

  it("truncates long pin label snippets with an ellipsis and omits the colon on empty bodies", () => {
    const longBody = "x".repeat(80);
    const edgeComments = [
      comment("long", { body: longBody }),
      comment("empty", { anchorX: 0.4, anchorY: 0.4, body: "   " }),
    ];
    render(<StudioCommentPins comments={edgeComments} slideId="sa" doc={doc} slideNumber={1} view={view} selectedCommentId={null} onSelect={() => {}} />);
    const longPin = screen.getByRole("button", { name: `Pin 1 of 2 on Slide 1, Admin Ana: ${"x".repeat(60)}…` });
    expect(longPin.getAttribute("aria-label")?.endsWith("…")).toBe(true);
    const emptyPin = screen.getByRole("button", { name: "Pin 2 of 2 on Slide 1, Admin Ana" });
    expect(emptyPin.getAttribute("aria-label")).toBe("Pin 2 of 2 on Slide 1, Admin Ana");
  });

  it("returns no overlay when hidden or when the verified slide id is unknown", () => {
    const { container, rerender } = render(
      <StudioCommentPins comments={comments} slideId="sa" doc={doc} slideNumber={1} view={view} selectedCommentId={null} onSelect={() => {}} hidden />,
    );
    expect(container.querySelector("[data-studio-spatial-overlay]")).toBeNull();
    expect(container.querySelector("[data-pin-number]")).toBeNull();
    rerender(<StudioCommentPins comments={comments} slideId={null} doc={doc} slideNumber={1} view={view} selectedCommentId={null} onSelect={() => {}} />);
    expect(container.querySelector("[data-pin-number]")).toBeNull();
    rerender(<StudioCommentPins comments={comments} slideId="sa" doc={doc} slideNumber={1} view={null} selectedCommentId={null} onSelect={() => {}} />);
    expect(container.querySelector("[data-pin-number]")).toBeNull();
    rerender(<StudioCommentPins comments={comments} slideId="sa" doc={doc} slideNumber={1} view={view} selectedCommentId={null} onSelect={() => {}} />);
    expect(container.querySelectorAll("[data-pin-number]")).toHaveLength(3);
  });
});
