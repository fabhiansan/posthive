// @vitest-environment jsdom
// The shared spatial review viewer: read-only pin display, selection, authoring placement coordinates against the actual
// rendered image content (not the panel), letterboxing rejection, resize, multi-image navigation and non-image fallback.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

vi.mock("@/lib/api", () => ({ assetUrl: (u: string) => u }));

import { SpatialReviewViewer, type SpatialViewerComment } from "./SpatialReviewViewer";
import { containFit } from "@/lib/spatialReview";
import type { ReviewSlide, ReviewTarget } from "@/lib/review";

const target = (n: number, patch: Partial<ReviewTarget> = {}): ReviewTarget => ({
  id: `t${n}`, position: n, kind: "image", mediaUrl: `/u/${n}.png`, posterUrl: null, width: 1000, height: 500, ...patch,
});
const slide = (n: number, patch: Partial<ReviewTarget> = {}): ReviewSlide => {
  const t = target(n, patch);
  return { targetId: t.id, slideId: t.slideId ?? null, position: t.position, kind: t.kind, mediaUrl: t.mediaUrl, posterUrl: t.posterUrl, width: t.width, height: t.height };
};
const comment = (id: string, t: string, patch: Partial<SpatialViewerComment> = {}): SpatialViewerComment => ({
  id, targetId: t, anchorX: 0.5, anchorY: 0.5, body: `Comment ${id}`, authorName: "Rina", ...patch,
});

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

let stageRect = rect(0, 0, 400, 400);
let overlayRect = rect(0, 0, 400, 400);

function placeStage(left: number, top: number, width: number, height: number, intrinsic: { width: number; height: number } | null) {
  stageRect = rect(left, top, width, height);
  const fit = containFit({ width, height }, intrinsic);
  overlayRect = rect(left + fit.left, top + fit.top, fit.width, fit.height);
}

function Host({ slides, comments, authoring = false, onPlace, onImageError, initialPlacing = false }: {
  slides: readonly ReviewSlide[];
  comments: readonly SpatialViewerComment[];
  authoring?: boolean;
  onPlace?: (targetId: string, anchorX: number, anchorY: number) => void;
  onImageError?: () => void;
  initialPlacing?: boolean;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(slides[0]?.targetId ?? null);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [placing, setPlacing] = useState(authoring && initialPlacing);
  return (
    <>
      {authoring && (
        <button type="button" onClick={() => setPlacing((p) => !p)}>{placing ? "stop placing" : "start placing"}</button>
      )}
      <button type="button" onClick={() => setSelectedCommentId(null)}>clear comment</button>
      <SpatialReviewViewer
        slides={slides}
        selectedId={selectedId}
        onSelect={(id) => { setSelectedId(id); setSelectedCommentId(null); }}
        comments={comments}
        selectedCommentId={selectedCommentId}
        onSelectComment={setSelectedCommentId}
        placing={authoring && placing}
        onPlace={authoring ? onPlace : undefined}
        onImageError={onImageError}
      />
    </>
  );
}

beforeEach(() => {
  placeStage(0, 0, 400, 400, { width: 1000, height: 500 });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-spatial-overlay")) return overlayRect;
    if (this.hasAttribute("data-spatial-stage")) return stageRect;
    return rect(0, 0, 0, 0);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SpatialReviewViewer: read-only display", () => {
  it("shows a single image with its position, no strip and no pins without comments", () => {
    render(<Host slides={[slide(1)]} comments={[]} />);
    expect(screen.getByAltText("Design").getAttribute("src")).toBe("/u/1.png");
    expect(screen.getByText("Image 1 of 1")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Slides" })).toBeNull();
    expect(screen.queryAllByRole("button", { name: /^Pin / })).toHaveLength(0);
    expect(document.querySelector("[data-spatial-overlay]")).toBeNull();
  });

  it("renders pins only for anchored comments on the selected image target, with their exact normalized position", async () => {
    const slides = [slide(1), slide(2)];
    const comments = [
      comment("c1", "t1", { anchorX: 0.25, anchorY: 0.6, body: "Logo small", authorName: "Rina" }),
      comment("c2", "t1", { anchorX: null, anchorY: null, body: "Plain feedback" }),
      comment("c4", "t2", { anchorX: 0.5, anchorY: 0.5, body: "On slide 2" }),
      comment("c5", "t1", { anchorX: 0.3, anchorY: null, body: "Half anchor" }),
      comment("c6", "t1", { anchorX: NaN, anchorY: 0.4, body: "Bad anchor" }),
    ];
    render(<Host slides={slides} comments={comments} />);
    expect(screen.queryByText("Plain feedback")).toBeNull();
    const pins = screen.getAllByRole("button", { name: /^Pin / });
    expect(pins).toHaveLength(1);
    expect(pins[0].getAttribute("aria-label")).toBe("Pin 1 of 1 on Image 1 of 2, Rina: Logo small");
    expect(pins[0].getAttribute("aria-pressed")).toBe("false");
    expect((pins[0] as HTMLElement).style.getPropertyValue("--pin-x")).toBe("25%");
    expect((pins[0] as HTMLElement).style.getPropertyValue("--pin-y")).toBe("60%");

    pins[0].focus();
    fireEvent.keyDown(pins[0], { key: "ArrowRight" });
    expect(screen.getByAltText("Slide 1 of 2")).toBeTruthy(); // pin focus keeps arrow keys from changing slides

    await userEvent.click(screen.getByRole("button", { name: "Slide 2" }));
    expect(screen.getByAltText("Slide 2 of 2")).toBeTruthy();
    expect(screen.getByText("Image 2 of 2")).toBeTruthy();
    const slide2Pins = screen.getAllByRole("button", { name: /^Pin / });
    expect(slide2Pins).toHaveLength(1);
    expect(slide2Pins[0].getAttribute("aria-label")).toBe("Pin 1 of 1 on Image 2 of 2, Rina: On slide 2");
    expect(slide2Pins[0].getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps multiple pins on the same target, including overlapping identical anchors, selectable and keyboard reachable", async () => {
    const comments = [
      comment("a", "t1", { anchorX: 0.5, anchorY: 0.5, body: "First" }),
      comment("b", "t1", { anchorX: 0.5, anchorY: 0.5, body: "Second" }),
      comment("c", "t1", { anchorX: 0.2, anchorY: 0.8, body: "Third" }),
      comment("plain", "t1", { anchorX: null, anchorY: null, body: "No pin" }),
    ];
    render(<Host slides={[slide(1)]} comments={comments} />);
    const pins = screen.getAllByRole("button", { name: /^Pin / });
    expect(pins.map((p) => p.getAttribute("aria-label"))).toEqual([
      "Pin 1 of 3 on Image 1 of 1, Rina: First",
      "Pin 2 of 3 on Image 1 of 1, Rina: Second",
      "Pin 3 of 3 on Image 1 of 1, Rina: Third",
    ]);
    expect(pins.every((p) => p.tagName === "BUTTON" && (p as HTMLButtonElement).disabled === false)).toBe(true);
    expect(pins.every((p) => p.className.includes("focus-visible:ring-neutral-950") && p.className.includes("focus-visible:ring-offset-2"))).toBe(true);
    expect(pins.map((p) => (p as HTMLElement).style.getPropertyValue("--pin-x"))).toEqual(["50%", "50%", "20%"]);

    await userEvent.click(pins[1]);
    expect(pins[1].getAttribute("aria-pressed")).toBe("true");
    expect(pins[0].getAttribute("aria-pressed")).toBe("false");
    expect(pins[1].className).toContain("z-20");
    expect(pins[0].className).toContain("z-10");

    // keyboard activation selects another pin
    pins[2].focus();
    await userEvent.keyboard("{Enter}");
    expect(pins[2].getAttribute("aria-pressed")).toBe("true");
    expect(pins[1].getAttribute("aria-pressed")).toBe("false");

    await userEvent.click(screen.getByRole("button", { name: "clear comment" }));
    expect(pins[2].getAttribute("aria-pressed")).toBe("false");
  });

  it("navigates multiple targets with the strip, position label and arrow keys; arrow keys do not hijack typing/focused controls", async () => {
    const slides = [slide(1), slide(2), slide(3)];
    render(
      <>
        <textarea aria-label="Host note" />
        <Host slides={slides} comments={[]} />
      </>,
    );
    const strip = screen.getByRole("group", { name: "Slides" });
    expect(within(strip).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Slide 1", "Slide 2", "Slide 3"]);
    const slide2 = within(strip).getByRole("button", { name: "Slide 2" });
    await userEvent.click(slide2);
    expect(screen.getByAltText("Slide 2 of 3")).toBeTruthy();
    const position = screen.getByText("Image 2 of 3");
    expect(position.getAttribute("aria-live")).toBe("polite");
    expect(within(screen.getByRole("group", { name: "Slides" })).getByRole("button", { name: "Slide 2" })).toBe(slide2); // strip stays mounted
    expect(document.activeElement).toBe(slide2); // focus is not dropped by a viewer remount
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByAltText("Slide 3 of 3")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByAltText("Slide 1 of 3")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByAltText("Slide 3 of 3")).toBeTruthy();

    const note = screen.getByRole("textbox", { name: "Host note" });
    note.focus();
    fireEvent.keyDown(note, { key: "ArrowRight" });
    expect(screen.getByAltText("Slide 3 of 3")).toBeTruthy();
  });

  it("read-only with an overlay and no placement ignores clicks on the image content", () => {
    const onPlace = vi.fn();
    render(<Host slides={[slide(1)]} comments={[comment("a", "t1")]} onPlace={onPlace} />);
    const overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(overlay).toBeTruthy();
    fireEvent.click(overlay, { clientX: 200, clientY: 200 });
    fireEvent.click(screen.getByAltText("Design"), { clientX: 200, clientY: 200 });
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("shows the failed-image placeholder if the image errors and notifies the caller", () => {
    const onImageError = vi.fn();
    render(<Host slides={[slide(1)]} comments={[comment("a", "t1")]} authoring initialPlacing onImageError={onImageError} />);
    fireEvent.error(screen.getByAltText("Design"));
    expect(onImageError).toHaveBeenCalledTimes(1);
    expect(screen.getByText("This image could not be loaded.")).toBeTruthy();
    expect(screen.getByRole("img", { name: "This image could not be loaded" })).toBeTruthy();
    expect(document.querySelector("[data-spatial-overlay]")).toBeNull();
  });
});

describe("SpatialReviewViewer: non-image targets", () => {
  it("shows the existing video stage without pins, overlay or placement", async () => {
    const onPlace = vi.fn();
    const s = slide(1, { kind: "video", mediaUrl: "/u/v.mp4", posterUrl: "/u/v.jpg" });
    render(<Host slides={[s]} comments={[comment("a", "t1", { body: "Pinned" })]} authoring onPlace={onPlace} />);
    const video = document.querySelector("video")!;
    expect(video.getAttribute("src")).toBe("/u/v.mp4");
    expect(video.getAttribute("poster")).toBe("/u/v.jpg");
    expect(document.querySelector("[data-spatial-overlay]")).toBeNull();
    expect(screen.queryAllByRole("button", { name: /^Pin / })).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "start placing" }));
    expect(document.querySelector("[data-spatial-overlay]")).toBeNull();
    fireEvent.click(video, { clientX: 10, clientY: 10 });
    expect(onPlace).not.toHaveBeenCalled();
  });

  it("shows the existing PDF page tile/link without pins or overlay", () => {
    const s = slide(1, { kind: "pdf_page", mediaUrl: "/u/deck.pdf", width: null, height: null });
    render(<Host slides={[s]} comments={[comment("a", "t1", { body: "Pinned" })]} />);
    expect(screen.getByText("Page 1 of 1")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the PDF" }).getAttribute("href")).toBe("/u/deck.pdf");
    expect(document.querySelector("[data-spatial-overlay]")).toBeNull();
    expect(screen.queryAllByRole("button", { name: /^Pin / })).toHaveLength(0);
    expect(document.querySelector("img")).toBeNull();
  });
});

describe("SpatialReviewViewer: authoring placement", () => {
  it("maps a click inside the actual letterboxed image content to normalized anchors and rejects outside/letterbox clicks", async () => {
    // stage 400x400, intrinsic 1000x500 -> content left 0, top 100, width 400, height 200
    const onPlace = vi.fn();
    render(<Host slides={[slide(1)]} comments={[]} authoring onPlace={onPlace} />);
    await userEvent.click(screen.getByRole("button", { name: "start placing" }));
    const overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(overlay.getAttribute("aria-label")).toBe("Place a pin on Image 1 of 1: click the image, or use arrow keys and Enter to place a pin; Escape cancels.");
    expect(overlay.getAttribute("tabindex")).toBe("0");
    expect(document.activeElement).toBe(overlay);
    expect(overlay.className).toContain("focus-visible:ring-neutral-950");
    expect(overlay.style.getPropertyValue("--content-left")).toBe("0%");
    expect(overlay.style.getPropertyValue("--content-top")).toBe("25%");
    expect(overlay.style.getPropertyValue("--content-width")).toBe("100%");
    expect(overlay.style.getPropertyValue("--content-height")).toBe("50%");

    fireEvent.click(overlay, { clientX: 200, clientY: 200 });
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.5, 0.5);
    fireEvent.click(overlay, { clientX: 100, clientY: 150 });
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.25, 0.25);
    expect(onPlace).toHaveBeenCalledTimes(2);

    // just outside the content rect, and in the letterbox padding on the <img>, never create anchors
    fireEvent.click(overlay, { clientX: 200, clientY: 99 });
    fireEvent.click(overlay, { clientX: 200, clientY: 301 });
    fireEvent.click(overlay, { clientX: -1, clientY: 200 });
    fireEvent.click(overlay, { clientX: 401, clientY: 200 });
    fireEvent.click(screen.getByAltText("Design"), { clientX: 200, clientY: 50 }); // letterbox
    fireEvent.click(screen.getByAltText("Design"), { clientX: 200, clientY: 200 }); // image itself, not the overlay
    expect(onPlace).toHaveBeenCalledTimes(2);
  });

  it("auto-focuses placement, moves a visible cursor with arrow keys (clamped) and commits with Enter/Space", async () => {
    const onPlace = vi.fn();
    render(<Host slides={[slide(1), slide(2)]} comments={[]} authoring onPlace={onPlace} />);
    await userEvent.click(screen.getByRole("button", { name: "start placing" }));
    const overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(document.activeElement).toBe(overlay);
    let cursor = document.querySelector("[data-placement-cursor]") as HTMLElement;
    expect(cursor.style.getPropertyValue("--cursor-x")).toBe("50%");
    expect(cursor.style.getPropertyValue("--cursor-y")).toBe("50%");

    fireEvent.keyDown(overlay, { key: "ArrowRight" });
    fireEvent.keyDown(overlay, { key: "ArrowDown" });
    cursor = document.querySelector("[data-placement-cursor]") as HTMLElement;
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-x"))).toBeCloseTo(55, 5);
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-y"))).toBeCloseTo(55, 5);
    expect(screen.getByAltText("Slide 1 of 2")).toBeTruthy(); // placement arrows do not switch slides

    fireEvent.keyDown(overlay, { key: "Enter" });
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.55, 0.55);
    fireEvent.keyDown(overlay, { key: " " });
    expect(onPlace).toHaveBeenCalledTimes(2);
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.55, 0.55);

    for (let i = 0; i < 11; i++) fireEvent.keyDown(overlay, { key: "ArrowLeft" });
    for (let i = 0; i < 11; i++) fireEvent.keyDown(overlay, { key: "ArrowUp" });
    cursor = document.querySelector("[data-placement-cursor]") as HTMLElement;
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-x"))).toBeCloseTo(0, 5);
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-y"))).toBeCloseTo(0, 5);
    for (let i = 0; i < 21; i++) fireEvent.keyDown(overlay, { key: "ArrowRight" });
    for (let i = 0; i < 21; i++) fireEvent.keyDown(overlay, { key: "ArrowDown" });
    cursor = document.querySelector("[data-placement-cursor]") as HTMLElement;
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-x"))).toBeCloseTo(100, 5);
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-y"))).toBeCloseTo(100, 5);
    expect(onPlace).toHaveBeenCalledTimes(2); // arrows never place a pin
    expect(screen.getByAltText("Slide 1 of 2")).toBeTruthy();
  });

  it("clicking an existing pin while armed selects it instead of creating another pin", async () => {
    const onPlace = vi.fn();
    render(<Host slides={[slide(1)]} comments={[comment("a", "t1", { body: "Existing" })]} authoring onPlace={onPlace} />);
    await userEvent.click(screen.getByRole("button", { name: "start placing" }));
    const pin = screen.getByRole("button", { name: /^Pin 1 of 1/ });
    await userEvent.click(pin);
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    expect(onPlace).not.toHaveBeenCalled();
    // the overlay is still armed and clicking content places at the point
    const overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    fireEvent.click(overlay, { clientX: 200, clientY: 200 });
    expect(onPlace).toHaveBeenCalledTimes(1);
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.5, 0.5);
  });

  it("uses target width/height as fallback, then the loaded natural size when dimensions are null", async () => {
    placeStage(0, 0, 400, 400, null);
    const onPlace = vi.fn();
    render(<Host slides={[slide(1, { width: null, height: null })]} comments={[]} authoring initialPlacing onPlace={onPlace} />);
    // before load, no intrinsic size: the overlay spans the stage
    let overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(overlay.style.getPropertyValue("--content-left")).toBe("0%");
    expect(overlay.style.getPropertyValue("--content-width")).toBe("100%");
    expect(overlay.style.getPropertyValue("--content-height")).toBe("100%");

    const img = screen.getByAltText("Design");
    Object.defineProperty(img, "naturalWidth", { configurable: true, value: 500 });
    Object.defineProperty(img, "naturalHeight", { configurable: true, value: 1000 });
    // portrait 500x1000 in 400x400 -> left 100, width 200, top 0, height 400
    overlayRect = rect(100, 0, 200, 400);
    fireEvent.load(img);
    overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(overlay.style.getPropertyValue("--content-left")).toBe("25%");
    expect(overlay.style.getPropertyValue("--content-top")).toBe("0%");
    expect(overlay.style.getPropertyValue("--content-width")).toBe("50%");
    expect(overlay.style.getPropertyValue("--content-height")).toBe("100%");
    fireEvent.click(overlay, { clientX: 200, clientY: 300 });
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.5, 0.75);
  });

  it("prefers the target width/height when no natural size is available yet", async () => {
    // stage 400x400, target 1000x500 -> content letterboxed (top 25%, height 50%)
    const onPlace = vi.fn();
    render(<Host slides={[slide(1, { width: 1000, height: 500 })]} comments={[]} authoring initialPlacing onPlace={onPlace} />);
    const overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(overlay.style.getPropertyValue("--content-top")).toBe("25%");
    expect(overlay.style.getPropertyValue("--content-height")).toBe("50%");
    fireEvent.click(overlay, { clientX: 200, clientY: 200 });
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.5, 0.5);
  });

  it("maps clicks on a scaled/transformed content rect to the same normalized anchors", async () => {
    const onPlace = vi.fn();
    render(<Host slides={[slide(1)]} comments={[]} authoring onPlace={onPlace} />);
    await userEvent.click(screen.getByRole("button", { name: "start placing" }));
    // simulated CSS transform scale(2) + translate: getBoundingClientRect returns the transformed client rect
    overlayRect = rect(50, 100, 800, 400);
    const layer = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    fireEvent.click(layer, { clientX: 450, clientY: 300 });
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.5, 0.5);
    fireEvent.click(layer, { clientX: 50 + 0.25 * 800, clientY: 100 + 0.6 * 400 });
    expect(onPlace).toHaveBeenLastCalledWith("t1", 0.25, 0.6);
    fireEvent.click(layer, { clientX: 50 + 800 + 0.01, clientY: 300 });
    expect(onPlace).toHaveBeenCalledTimes(2);
  });

  it("recomputes the content rect after a stage resize while pins keep their normalized anchor", async () => {
    render(<Host slides={[slide(1)]} comments={[comment("a", "t1", { anchorX: 0.25, anchorY: 0.6 })]} authoring initialPlacing />);
    let overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(overlay.style.getPropertyValue("--content-top")).toBe("25%");
    expect(overlay.style.getPropertyValue("--content-height")).toBe("50%");
    const pin = screen.getByRole("button", { name: /^Pin 1 of 1/ });
    expect((pin as HTMLElement).style.getPropertyValue("--pin-x")).toBe("25%");
    expect((pin as HTMLElement).style.getPropertyValue("--pin-y")).toBe("60%");

    placeStage(0, 0, 400, 800, { width: 1000, height: 500 }); // width 400, height 200, top 300
    fireEvent(window, new Event("resize"));
    overlay = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    expect(overlay.style.getPropertyValue("--content-top")).toBe("37.5%");
    expect(overlay.style.getPropertyValue("--content-width")).toBe("100%");
    expect(overlay.style.getPropertyValue("--content-height")).toBe("25%");
    expect((pin as HTMLElement).style.getPropertyValue("--pin-x")).toBe("25%");
    expect((pin as HTMLElement).style.getPropertyValue("--pin-y")).toBe("60%");
  });
});
