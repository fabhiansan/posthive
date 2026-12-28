// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CanvasDocument } from "posthive-canvas";

const h = vi.hoisted(() => ({
  autosave: null as null | { value: unknown; auto?: boolean; save: (id: string, v: number, s: { doc: unknown; name: string }) => Promise<unknown> },
  saveDesign: vi.fn(),
  heartbeat: vi.fn(),
  flush: vi.fn(async () => true),
  guard: vi.fn(),
  raster: vi.fn(),
  draw: vi.fn(),
  exported: undefined as Promise<Blob[]> | undefined,
  ai: null as null | import("./AiGeneratePanel").AiEditorBridge,
}));

vi.mock("@/components/Toast", () => ({ useToast: () => ({ warning: () => {}, error: () => {}, success: () => {} }) }));
vi.mock("@/lib/capabilities", () => ({ useCapabilities: () => ({}) }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), saveDesign: h.saveDesign, editorFonts: () => ({}), getDesign: vi.fn() }));
vi.mock("./useAutosave", () => ({
  useAutosave: (args: NonNullable<typeof h.autosave>) => {
    h.autosave = args;
    return { info: { state: "saved", dirty: false, savedAt: Date.now() }, retry: () => {}, reload: () => {}, flush: h.flush, version: 1, currentVersion: () => 1 };
  },
}));
// Everything around the stage is out of scope here; the shell only passes its children through.
vi.mock("./CanvasShell", () => ({
  CanvasShell: ({ children, footer, backHref, backLabel, onBeforeLeave, aiGenerate }: { children: React.ReactNode; footer?: React.ReactNode; backHref?: string; backLabel?: string; onBeforeLeave?: () => Promise<boolean>; aiGenerate?: import("./AiGeneratePanel").AiEditorBridge }) => (
    <>
      {void (h.ai = aiGenerate ?? null)}
      <button data-testid="back" data-href={backHref ?? ""} data-label={backLabel ?? ""} onClick={() => { void onBeforeLeave?.(); }} />
      {children}
      {footer}
    </>
  ),
}));
vi.mock("./useFigReviewHeartbeat", () => ({ useFigReviewHeartbeat: (...a: unknown[]) => h.heartbeat(...a) }));
vi.mock("@/components/templates/upload/FigWorkflowGuard", () => ({
  FigWorkflowGuard: (props: { active: boolean; designId: string | null; importId: string | null }) => {
    h.guard(props);
    return <div data-testid="fig-guard" data-active={String(props.active)} data-design={props.designId ?? ""} data-import={props.importId ?? ""} />;
  },
}));
vi.mock("./ExportMenu", () => ({ ExportMenu: () => null }));
vi.mock("./Inspector", () => ({ Inspector: () => null }));
vi.mock("./LayersPanel", () => ({ LayersPanel: () => null }));
vi.mock("./SlideRasterizer", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    SlideRasterizer: forwardRef((props: { docs: readonly unknown[] }, ref) => {
      h.raster(props);
      useImperativeHandle(ref, () => ({ draw: h.draw }));
      return null;
    }),
  };
});
vi.mock("./PublishAction", () => ({
  PublishAction: ({ label = "Publish", onBackTemplate, exportPreviews }: { label?: string; onBackTemplate?: (href: string) => void; exportPreviews?: () => Promise<Blob[]> }) => (
    <>
      <button data-testid="export-previews" onClick={() => { h.exported = exportPreviews?.(); }} />
      <button>{label}</button>
      <button onClick={() => onBackTemplate?.("/templates/t1")}>Stay</button>
    </>
  ),
}));
vi.mock("./SaveDraftAction", () => ({ SaveDraftAction: () => <button>Save as Draft</button> }));
vi.mock("./DraftSaveStatus", () => ({ DraftSaveStatus: () => <p>Saved just now</p> }));
vi.mock("./FigImportReport", () => ({ FigImportReport: () => null }));
vi.mock("./SaveStatus", () => ({ needsBanner: () => false, SaveBanner: () => null, SaveStatus: () => null }));
vi.mock("./Toolbar", () => ({ Toolbar: () => null }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: () => null }));

import { CanvasEditor } from "./CanvasEditor";
import type { CanvasEngine, LoadedDesign } from "./useCanvasBootstrap";

beforeEach(() => {
  h.autosave = null;
  h.saveDesign.mockReset().mockResolvedValue({ version: 2 });
  h.heartbeat.mockReset();
  h.flush.mockReset().mockResolvedValue(true);
  h.guard.mockClear();
  h.raster.mockClear();
  h.draw.mockReset();
  h.exported = undefined;
  sessionStorage.clear();
});
afterEach(cleanup);

const doc = (width: number): CanvasDocument => ({ schemaVersion: 1, width, height: 100, background: { color: "#fff" }, nodes: [] });
const engine = {
  CanvasStage: ({ doc: d }: { doc: CanvasDocument }) => <span data-testid="stage" data-width={d.width} />,
  createDocument: () => doc(100),
  createHistory: (present: unknown) => ({ present }),
  canUndo: () => false,
  canRedo: () => false,
  nodeById: () => undefined,
  LIMITS: { designName: { max: 80 }, nodeName: { max: 80 } },
} as unknown as CanvasEngine;

const loaded = (document: LoadedDesign["document"], template: LoadedDesign["template"] = null): LoadedDesign => ({
  id: "d1",
  version: 1,
  name: "Imported",
  document,
  template,
  latestRevision: null,
  images: new Map(),
  missing: [],
  badApiBase: false,
});

describe("CanvasEditor footer", () => {
  it("has Save as Draft and Next Step, and no Publish, Back or Reviews action", () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} />);
    expect(screen.getByRole("button", { name: "Save as Draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next Step" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(screen.queryByText(/Reviews/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Back/ })).toBeNull();
    const bar = screen.getByRole("button", { name: "Save as Draft" }).closest(".card");
    expect(bar).toBeTruthy();
    expect(bar!.classList.contains("border-t")).toBe(false);
  });

  it("Publish draws its previews from the editor's own rasterizer, one PNG per slide in order", async () => {
    const a = new Blob(["a"]);
    h.draw.mockResolvedValue(new Map([[0, a]]));
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} />);
    const docs = h.raster.mock.calls.at(-1)![0].docs as unknown[];
    expect(docs).toHaveLength(1);
    fireEvent.click(screen.getByTestId("export-previews"));
    await expect(h.exported).resolves.toEqual([a]);
    expect(h.draw).toHaveBeenCalledWith([0], "png");
  });

  it("a slide the rasterizer did not draw fails the export", async () => {
    h.draw.mockResolvedValue(new Map());
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} />);
    fireEvent.click(screen.getByTestId("export-previews"));
    await expect(h.exported).rejects.toThrow("The design preview could not be drawn.");
  });

  it("has no footer without a saved design", () => {
    render(<CanvasEditor engine={engine} />);
    expect(screen.queryByRole("button", { name: "Next Step" })).toBeNull();
  });
});

describe("CanvasEditor, Back", () => {
  const REVIEW = "/templates/upload?design=d1&step=review";
  const back = () => screen.getByTestId("back");

  it("a review return is Back to review and Stay in Studio does not move it", () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} backHref={REVIEW} />);
    expect(back().dataset.href).toBe(REVIEW);
    expect(back().dataset.label).toBe("Back to review");
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(back().dataset.href).toBe(REVIEW);
    expect(back().dataset.label).toBe("Back to review");
    expect(h.heartbeat).toHaveBeenLastCalledWith("d1", true);
  });

  it("without a review href, Stay in Studio still points Back at the template", () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} backHref="/templates/upload" />);
    expect(back().dataset.label).toBe("Back to template upload");
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(back().dataset.href).toBe("/templates/t1");
    expect(back().dataset.label).toBe("Back to template");
    expect(h.heartbeat).toHaveBeenLastCalledWith("d1", false);
  });

  it("does not heartbeat a linked design", () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100), { id: "t1" } as LoadedDesign["template"])} backHref={REVIEW} />);
    expect(h.heartbeat).toHaveBeenLastCalledWith("d1", false);
  });

  it("a review backHref passes auto:false to autosave and Back does not flush (edits are discarded)", async () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} backHref={REVIEW} />);
    expect(h.autosave!.auto).toBe(false);
    await act(async () => { fireEvent.click(back()); });
    expect(h.flush).not.toHaveBeenCalled();
  });

  it("a non-review backHref passes auto:true and Back flushes once", async () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} backHref="/templates/upload" />);
    expect(h.autosave!.auto).toBe(true);
    await act(async () => { fireEvent.click(back()); });
    expect(h.flush).toHaveBeenCalledTimes(1);
  });
});

describe("CanvasEditor, carousel by document", () => {
  it("a deck with no template (a .fig import) shows the slide navigator and saves the whole deck", async () => {
    const deck = { schemaVersion: 2 as const, format: "carousel" as const, slides: [doc(100), doc(200), doc(300)], slideIds: ["a", "b", "c"] };
    render(<CanvasEditor engine={engine} design={loaded(deck)} />);
    expect(screen.getByText((_, el) => el?.tagName === "P" && el.textContent === "Slide 1 / 3")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Slide \d$/ })).toHaveLength(3);

    await h.autosave!.save("d1", 1, { doc: h.autosave!.value, name: "Imported" });
    const sent = h.saveDesign.mock.calls[0][1].document;
    expect(sent.slideIds).toEqual(["a", "b", "c"]);
    expect(sent.slides).toHaveLength(3);
  });

  it("a single-slide design with no template stays single: no navigator, a v1 document is saved", async () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} />);
    expect(screen.queryByText(/^Slide \d+ \/ \d+$/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Add slide/ })).toBeNull();

    await h.autosave!.save("d1", 1, { doc: h.autosave!.value, name: "Imported" });
    expect(h.saveDesign.mock.calls[0][1].document).toEqual(doc(100));
  });
});

describe("CanvasEditor, Figma import unload guard", () => {
  const REVIEW = "/templates/upload?design=d1&step=review";
  const seed = (designId: string, importId: string) =>
    sessionStorage.setItem(`posthive:fig-import-session:${designId}`, JSON.stringify({ designId, importId, opened: { importId, fileName: "deck.fig", pages: [] }, pageId: null, picked: [], version: 1 }));
  const guard = () => screen.getByTestId("fig-guard");

  it("armed with reviewBack and a live bundle: active, matching ids; Back to review shows no dialog", () => {
    seed("d1", "imp-1");
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} backHref={REVIEW} />);
    expect(guard().dataset.active).toBe("true");
    expect(guard().dataset.design).toBe("d1");
    expect(guard().dataset.import).toBe("imp-1");

    fireEvent.click(screen.getByTestId("back"));
    expect(h.guard).toHaveBeenLastCalledWith(expect.objectContaining({ active: true, designId: "d1", importId: "imp-1" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("reviewBack with no bundle: the guard is inactive", () => {
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} backHref={REVIEW} />);
    expect(guard().dataset.active).toBe("false");
    expect(guard().dataset.import).toBe("");
    expect(h.guard).toHaveBeenLastCalledWith(expect.objectContaining({ active: false, importId: null }));
  });

  it("a bundle outside reviewBack leaves the guard inactive", () => {
    seed("d1", "imp-1");
    render(<CanvasEditor engine={engine} design={loaded(doc(100))} backHref="/templates/upload" />);
    expect(guard().dataset.active).toBe("false");
  });
});

describe("CanvasEditor, AI Generate", () => {
  // The real engine, with only the stage faked: the text goes through the same updateNode / history the editor always uses.
  let real!: typeof import("posthive-canvas");
  let aiEngine!: CanvasEngine;
  beforeEach(async () => {
    real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
    aiEngine = { ...real, CanvasStage: (engine as unknown as { CanvasStage: never }).CanvasStage } as unknown as CanvasEngine;
  });
  const withTitle = () => {
    const d = real.createDocument();
    return real.addNode(d, { ...real.createText(d), id: "t1", name: "Title", text: "Old title" });
  };
  const nodes = () => (h.autosave!.value as { slides: CanvasDocument[] }).slides[0].nodes as Array<{ id: string; text?: string; height: number }>;
  const target = (patch: Record<string, unknown> = {}) => ({ ...h.ai!.capture().target, mode: "layer" as const, layerId: "t1", layerType: "text", layerName: "Title", ...patch });
  const undo = () => fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  const redo = () => fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, shiftKey: true });

  it("hands the AI tab the slide, the design name and the other text, and nothing else", () => {
    render(<CanvasEditor engine={aiEngine} design={loaded(withTitle())} />);
    const { target: t, context } = h.ai!.capture();
    expect(t).toEqual({ mode: "new", slideId: "slide-1" });
    expect(context).toEqual({ slide: { id: "slide-1", texts: ["Old title"] }, designTitle: "Imported" });
  });

  it("the designer's editor never carries Marketing's context or a text selection", () => {
    render(<CanvasEditor engine={aiEngine} design={loaded(withTitle())} />);
    expect(h.ai!.imageContext).toBeUndefined();
    const { context, target: t } = h.ai!.capture();
    expect("marketing" in context || "selection" in context || "selection" in t).toBe(false);
  });

  it("Apply to layer changes only the text, as one undo step", () => {
    render(<CanvasEditor engine={aiEngine} design={loaded(withTitle())} />);
    const before = nodes()[0];
    let result: unknown;
    act(() => { result = h.ai!.onApplyToLayer(target(), "A new headline"); });
    expect(result).toEqual({ ok: true });
    expect(nodes()).toHaveLength(1);
    expect(nodes()[0]).toEqual({ ...before, text: "A new headline" });
    act(() => undo());
    expect(nodes()[0].text).toBe("Old title"); // one step back, not two
    act(() => redo());
    expect(nodes()[0].text).toBe("A new headline");
  });

  it("Add as text layer puts one sized text layer on the active slide, as one undo step", () => {
    render(<CanvasEditor engine={aiEngine} design={loaded(withTitle())} />);
    let result: unknown;
    act(() => { result = h.ai!.onAddTextLayer({ mode: "new", slideId: "slide-1" }, "Line one\nLine two"); });
    expect(result).toEqual({ ok: true });
    expect(nodes()).toHaveLength(2);
    expect(nodes()[1].text).toBe("Line one\nLine two");
    expect(nodes()[1].height).toBeGreaterThan(nodes()[0].height); // two lines are taller than one
    act(() => undo());
    expect(nodes()).toHaveLength(1);
    act(() => redo());
    expect(nodes()).toHaveLength(2);
  });

  it("refuses a layer that was deleted, is not text, or is on another slide, and changes nothing", () => {
    render(<CanvasEditor engine={aiEngine} design={loaded(withTitle())} />);
    const before = h.autosave!.value;
    expect(h.ai!.checkTarget(target())).toEqual({ valid: true });
    expect(h.ai!.checkTarget(target({ layerId: "gone" })).valid).toBe(false);
    expect(h.ai!.checkTarget(target({ slideId: "slide-9" })).reason).toMatch(/another slide/);
    for (const bad of [target({ layerId: "gone" }), target({ slideId: "slide-9" })]) {
      let result: { ok: boolean } | undefined;
      act(() => { result = h.ai!.onApplyToLayer(bad, "Nope"); });
      expect(result!.ok).toBe(false);
    }
    expect(h.autosave!.value).toBe(before); // no history entry
  });
});
