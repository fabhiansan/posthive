// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanvasDocument } from "posthive-canvas";
import type { CanvasDeck } from "@/lib/canvas";

const h = vi.hoisted(() => ({
  engine: null as unknown,
  engineReady: Promise.resolve<unknown>(null),
  loadImportAsset: vi.fn(),
  ensureFonts: vi.fn(async () => {}),
  loadEditorFonts: vi.fn(async () => {}),
  renders: new Map<number, number>(), // Stage renders by slide width (the tests give every slide its own)
}));

vi.mock("@/components/canvas/useCanvasBootstrap", async () => {
  const actual = await vi.importActual<typeof import("@/components/canvas/useCanvasBootstrap")>("@/components/canvas/useCanvasBootstrap");
  return { ...actual, loadEngine: () => h.engineReady };
});
vi.mock("@/lib/canvas", async () => {
  const actual = await vi.importActual<typeof import("@/lib/canvas")>("@/lib/canvas");
  return { ...actual, loadImportAsset: h.loadImportAsset, ensureFonts: h.ensureFonts, loadEditorFonts: h.loadEditorFonts, editorFonts: () => ({ Inter: "Inter" }) };
});

import { FigImportPreview } from "./FigImportPreview";

// A plain element stands in for Konva in jsdom; it records what the real stage would be given.
const Stage = ({ doc, mode, images, className, onSelect }: { doc: CanvasDocument; mode?: string; images: ReadonlyMap<string, unknown>; className?: string; onSelect: unknown }) => {
  h.renders.set(doc.width, (h.renders.get(doc.width) ?? 0) + 1);
  return <span data-testid="stage" data-mode={mode} data-width={doc.width} data-images={[...images.keys()].sort().join(",")} data-class={className} data-noop={String(typeof onSelect === "function")} />;
};

// Animation frames and the observer are driven by hand: one `frame()` is one requestAnimationFrame tick.
let frames: Array<[number, FrameRequestCallback]> = [];
let observers: FakeObserver[] = [];
class FakeObserver {
  els = new Set<Element>();
  constructor(readonly cb: IntersectionObserverCallback, readonly init?: IntersectionObserverInit) { observers.push(this); }
  observe(el: Element) { this.els.add(el); }
  unobserve(el: Element) { this.els.delete(el); }
  disconnect() { this.els.clear(); }
  /** Reports these slides as intersecting (only the ones still observed, like the real thing). */
  see(...indices: number[]) {
    const entries = [...this.els].filter((el) => indices.includes(Number((el as HTMLElement).dataset.index))).map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry);
    act(() => this.cb(entries, this as unknown as IntersectionObserver));
  }
}
const frame = () => act(() => { const next = frames.shift(); next?.[1](0); });
const drain = async () => {
  await act(async () => {}); // let the passive effects that schedule the first frame run
  act(() => { for (let n = 0; frames.length && n < 100; n++) frames.shift()![1](0); });
};
const useObserver = () => vi.stubGlobal("IntersectionObserver", FakeObserver);
const thumbStages = () => within(screen.getByRole("list", { name: "Frames to import" })).queryAllByTestId("stage");

const text = (fontFamily: string) => ({ type: "text", id: "t", fontFamily }) as unknown as CanvasDocument["nodes"][number];
const image = (assetId: string) => ({ type: "image", id: `i-${assetId}`, assetId }) as unknown as CanvasDocument["nodes"][number];
const doc = (width: number, nodes: CanvasDocument["nodes"] = []): CanvasDocument => ({ schemaVersion: 1, width, height: 100, background: { color: "#fff" }, nodes });
const deck = (...slides: CanvasDocument[]): CanvasDeck => ({ schemaVersion: 2, format: "carousel", slides, slideIds: slides.map((_, i) => `s${i}`) });

const root = () => document.querySelector("[data-state]")!;
const stages = () => screen.getAllByTestId("stage");

beforeEach(() => {
  h.engine = { CanvasStage: Stage, MIN_ZOOM: 0.05 };
  h.engineReady = Promise.resolve(h.engine);
  h.loadImportAsset.mockReset().mockImplementation(async (_imp: string, hash: string) => ({ hash }) as unknown as HTMLImageElement);
  h.ensureFonts.mockClear();
  h.loadEditorFonts.mockClear();
  h.renders.clear();
  frames = [];
  observers = [];
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.push([++id, cb]); return id; });
  vi.stubGlobal("cancelAnimationFrame", (n: number) => { frames = frames.filter(([i]) => i !== n); });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("FigImportPreview", () => {
  it("is loading until the engine and the answer are there, then ready", async () => {
    let release!: (e: unknown) => void;
    h.engineReady = new Promise((resolve) => { release = resolve; });
    const { rerender } = render(<FigImportPreview importId="imp" art={null} />);
    expect(root().getAttribute("data-state")).toBe("loading");
    expect(screen.queryAllByTestId("stage")).toHaveLength(0);
    rerender(<FigImportPreview importId="imp" art={doc(100)} />);
    expect(screen.queryAllByTestId("stage")).toHaveLength(0); // the engine is not here yet
    release(h.engine);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    expect(stages()).toHaveLength(1);
  });

  it("one frame is one read-only stage and no thumbnail strip", async () => {
    render(<FigImportPreview importId="imp" art={doc(1080)} frameIds={["1:2"]} nameOf={() => "Cover"} />);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    expect(stages()).toHaveLength(1);
    expect(stages()[0].getAttribute("data-mode")).toBe("readonly");
    expect(stages()[0].getAttribute("data-class")).toContain("pointer-events-none");
    expect(screen.getByRole("img", { name: "Preview of Cover" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Frames to import" })).toBeNull();
  });

  it("a deck shows one thumbnail per slide in order and selecting one changes the main stage", async () => {
    const user = userEvent.setup();
    render(<FigImportPreview importId="imp" art={deck(doc(100), doc(200), doc(300))} frameIds={["a", "b", "c"]} nameOf={(id) => `Frame ${id}`} />);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    await drain(); // no observer in jsdom: every thumbnail mounts, one per frame
    const list = screen.getByRole("list", { name: "Frames to import" });
    expect(within(list).getAllByTestId("stage").map((s) => s.getAttribute("data-width"))).toEqual(["100", "200", "300"]);
    const buttons = within(list).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Slide 1", "Slide 2", "Slide 3"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    const main = () => screen.getByRole("img", { name: /^Preview of/ }).querySelector("[data-testid=stage]")!;
    expect(main().getAttribute("data-width")).toBe("100");

    await user.click(screen.getByRole("button", { name: "Slide 2" }));
    expect(main().getAttribute("data-width")).toBe("200");
    expect(screen.getByRole("img", { name: "Preview of Frame b" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Slide 2" }).getAttribute("aria-pressed")).toBe("true");

    screen.getByRole("button", { name: "Slide 3" }).focus();
    await user.keyboard("{Enter}");
    expect(main().getAttribute("data-width")).toBe("300");
    await user.keyboard(" ");
    expect(main().getAttribute("data-width")).toBe("300");
  });

  it("caps only the main preview host to the viewport from lg up, so the strip stays above the fold", async () => {
    render(<FigImportPreview importId="imp" art={deck(doc(100), doc(200))} />);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    await drain();
    expect(screen.getByRole("img", { name: /^Preview of/ }).className).toContain("lg:max-h-[calc(100dvh-44rem)]");
    const thumbs = within(screen.getByRole("list", { name: "Frames to import" })).getAllByTestId("stage").map((s) => s.parentElement!);
    for (const host of thumbs) expect(host.className).not.toContain("max-h");
  });

  it("each thumbnail host is its own slide at minimum zoom, so any aspect shows whole", async () => {
    const tall = { ...doc(1080), height: 1350 };
    render(<FigImportPreview importId="imp" art={deck(tall, doc(1920))} />);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    await drain();
    const hosts = within(screen.getByRole("list", { name: "Frames to import" })).getAllByTestId("stage").map((s) => s.parentElement!);
    expect(hosts.map((e) => [e.style.getPropertyValue("--tw"), e.style.getPropertyValue("--th")])).toEqual([["54px", "67.5px"], ["96px", "5px"]]);
  });

  it("has no editing controls: every stage is read-only and the only buttons are the thumbnails", async () => {
    render(<FigImportPreview importId="imp" art={deck(doc(100), doc(200))} />);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    await drain();
    for (const s of stages()) expect(s.getAttribute("data-mode")).toBe("readonly");
    expect(screen.getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("mounts no stage until fonts and every image of the answer have loaded", async () => {
    let finish!: (img: HTMLImageElement) => void;
    h.loadImportAsset.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(<FigImportPreview importId="imp" art={deck(doc(100, [text("Lobster"), image("h1")]), doc(200, [text("Inter")]))} />);
    await waitFor(() => expect(h.loadImportAsset).toHaveBeenCalledTimes(1));
    expect(root().getAttribute("data-state")).toBe("loading");
    expect(screen.queryAllByTestId("stage")).toHaveLength(0);
    expect(h.ensureFonts).toHaveBeenCalledWith(["Lobster", "Inter"]); // the fonts of every slide, not just the shown one
    expect(h.loadEditorFonts).toHaveBeenCalled();
    finish({ hash: "h1" } as unknown as HTMLImageElement);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    await drain();
    expect(stages().every((s) => s.getAttribute("data-images") === "h1")).toBe(true);
    expect(stages()).toHaveLength(3);
  });

  it("a missing image and a failing font load still reach ready, the layer is just absent from the images", async () => {
    h.loadImportAsset.mockImplementation(async (_i: string, hash: string) => {
      if (hash === "gone") throw new Error("404");
      return { hash } as unknown as HTMLImageElement;
    });
    h.ensureFonts.mockRejectedValueOnce(new Error("offline"));
    render(<FigImportPreview importId="imp" art={doc(100, [image("gone"), image("ok")])} />);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    expect(stages()[0].getAttribute("data-images")).toBe("ok");
  });

  it("loads each image once per import: a new selection and a re-render reuse it; a new import or a remount fetch again", async () => {
    const a = deck(doc(100, [image("h1")]), doc(100, [image("h2")]));
    const b = doc(100, [image("h2"), image("h3")]);
    const { rerender, unmount } = render(<FigImportPreview importId="imp" art={a} />);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    expect(h.loadImportAsset.mock.calls.map((c) => c[1]).sort()).toEqual(["h1", "h2"]); // one request per unique hash, not per slide

    rerender(<FigImportPreview importId="imp" art={b} />);
    await waitFor(() => expect(stages().every((s) => s.getAttribute("data-images")?.includes("h3"))).toBe(true));
    expect(h.loadImportAsset.mock.calls.map((c) => c[1]).sort()).toEqual(["h1", "h2", "h3"]); // h2 came from the cache

    rerender(<FigImportPreview importId="other" art={{ ...b }} />);
    await waitFor(() => expect(h.loadImportAsset).toHaveBeenCalledTimes(5)); // a different import: h2 and h3 asked again
    expect(h.loadImportAsset).toHaveBeenLastCalledWith("other", expect.any(String));
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));

    unmount();
    render(<FigImportPreview importId="other" art={b} />);
    await waitFor(() => expect(h.loadImportAsset).toHaveBeenCalledTimes(7)); // the cache did not survive the unmount
  });

  it("a stale answer never shows: changing the art while images load keeps loading until the new one is ready", async () => {
    const resolvers: Record<string, (img: HTMLImageElement) => void> = {};
    h.loadImportAsset.mockImplementation((_i: string, hash: string) => new Promise((resolve) => { resolvers[hash] = resolve; }));
    const { rerender } = render(<FigImportPreview importId="imp" art={doc(100, [image("old")])} />);
    await waitFor(() => expect(resolvers.old).toBeDefined());
    rerender(<FigImportPreview importId="imp" art={doc(200, [image("new")])} />);
    await waitFor(() => expect(resolvers.new).toBeDefined());
    resolvers.old({} as HTMLImageElement);
    await Promise.resolve();
    expect(root().getAttribute("data-state")).toBe("loading");
    resolvers.new({} as HTMLImageElement);
    await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
    expect(stages()[0].getAttribute("data-width")).toBe("200");
  });

  describe("lazy thumbnails", () => {
    const four = () => deck(doc(100), doc(200), doc(300), doc(400));
    const mountFour = async () => {
      useObserver();
      const view = render(<FigImportPreview importId="imp" art={four()} />);
      await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
      return view;
    };
    const widths = () => thumbStages().map((s) => s.getAttribute("data-width"));

    it("mounts only what the observer reports; the rest are placeholders of the same size", async () => {
      await mountFour();
      expect(observers).toHaveLength(1);
      expect(observers[0].init).toMatchObject({ rootMargin: "100px" });
      expect(observers[0].init?.root).toBe(screen.getByRole("list", { name: "Frames to import" }));
      expect(thumbStages()).toHaveLength(0);
      observers[0].see(0);
      expect(thumbStages()).toHaveLength(0); // queued, not yet a frame
      frame();
      expect(widths()).toEqual(["100"]);
      expect(screen.getAllByRole("button")).toHaveLength(4);
      const hosts = screen.getAllByRole("button").map((b) => b.querySelector("span")!.style.getPropertyValue("--tw"));
      expect(hosts).toEqual(["5px", "10px", "15px", "20px"]); // 0.05 zoom: every host keeps its size, mounted or not
    });

    it("mounts one per frame, and a later index adds to the first instead of replacing it", async () => {
      await mountFour();
      observers[0].see(0);
      frame();
      observers[0].see(2, 3);
      expect(widths()).toEqual(["100"]);
      frame();
      expect(widths()).toEqual(["100", "300"]);
      frame();
      expect(widths()).toEqual(["100", "300", "400"]);
      expect(frames).toHaveLength(0); // the queue is empty: no frame stays scheduled
    });

    it("a mounted thumbnail stays mounted and is not mounted twice when it is reported again", async () => {
      await mountFour();
      observers[0].see(1);
      frame();
      const before = h.renders.get(200);
      observers[0].see(1); // already unobserved by the first report, so nothing happens
      await drain();
      expect(widths()).toEqual(["200"]);
      expect(h.renders.get(200)).toBe(before);
    });

    it("selecting a slide re-renders only the thumbnails that were and became selected", async () => {
      const user = userEvent.setup();
      await mountFour();
      observers[0].see(0, 1, 2, 3);
      await drain();
      expect(widths()).toEqual(["100", "200", "300", "400"]);
      const before = new Map(h.renders);
      await user.click(screen.getByRole("button", { name: "Slide 2" }));
      expect(screen.getByRole("button", { name: "Slide 2" }).getAttribute("aria-pressed")).toBe("true");
      expect(h.renders.get(300)).toBe(before.get(300));
      expect(h.renders.get(400)).toBe(before.get(400));
      expect(h.renders.get(200)!).toBeGreaterThan(before.get(200)!); // the newly selected one (and the main stage)
    });

    it("a new answer starts from placeholders and an empty queue", async () => {
      const { rerender } = await mountFour();
      observers[0].see(0, 1);
      frame(); // one of the two is still queued
      expect(frames).toHaveLength(1);
      rerender(<FigImportPreview importId="imp" art={four()} />);
      expect(frames).toHaveLength(0); // the queue went with the old strip
      await waitFor(() => expect(observers.length).toBeGreaterThan(1));
      await waitFor(() => expect(root().getAttribute("data-state")).toBe("ready"));
      expect(thumbStages()).toHaveLength(0);
      const fresh = observers[observers.length - 1];
      fresh.see(3);
      frame();
      expect(widths()).toEqual(["400"]);
    });

    it("a placeholder is still a labelled, pressable button", async () => {
      const user = userEvent.setup();
      await mountFour();
      const button = screen.getByRole("button", { name: "Slide 3" });
      expect(thumbStages()).toHaveLength(0);
      expect(button.getAttribute("aria-pressed")).toBe("false");
      await user.click(button);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("img", { name: /^Preview of/ }).querySelector("[data-testid=stage]")!.getAttribute("data-width")).toBe("300");
      expect(thumbStages()).toHaveLength(0);
    });
  });

  it("says so when the engine cannot be loaded", async () => {
    h.engineReady = Promise.reject(new Error("chunk"));
    render(<FigImportPreview importId="imp" art={doc(100)} />);
    expect((await screen.findByRole("alert")).textContent).toContain("could not be drawn");
  });
});
