// @vitest-environment jsdom
// AI Generate > Image > "Use as background" in the designer's editor (spec §7.2, §8.2): where the layer goes, that it is one undo step,
// that the editor holds still while the save is out, and that a save that did not happen puts back the exact pre-apply History.
// The engine is the real one; the stage, the toolbar and the panels are stand-ins that expose what the editor hands them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CanvasDocument, ImageNode, CanvasNode } from "posthive-canvas";
import type { SaveNowOutcome } from "@/lib/autosave";

const h = vi.hoisted(() => ({
  autosave: null as null | { value: { slides: unknown[] } },
  saveNow: vi.fn(),
  upload: vi.fn(),
  load: vi.fn(),
  ai: null as null | import("./AiGeneratePanel").AiEditorBridge,
}));

vi.mock("@/components/Toast", () => ({ useToast: () => ({ warning: () => {}, error: () => {}, success: () => {} }) }));
vi.mock("@/lib/capabilities", () => ({ useCapabilities: () => ({}) }));
vi.mock("@/lib/canvas", async (orig) => ({
  ...(await orig<typeof import("@/lib/canvas")>()),
  saveDesign: vi.fn(),
  getDesign: vi.fn(),
  editorFonts: () => ({}),
  ensureFonts: async () => {},
  uploadCanvasAsset: h.upload,
  loadAsset: h.load,
}));
vi.mock("./useAutosave", () => ({
  useAutosave: (args: { value: { slides: unknown[] } }) => {
    h.autosave = args;
    return { info: { state: "saved", dirty: false }, retry: () => {}, reload: () => {}, flush: async () => true, saveNow: h.saveNow, version: 1, currentVersion: () => 1 };
  },
}));
vi.mock("./CanvasShell", () => ({
  CanvasShell: ({ children, toolbar, actions, footer, layers, aiGenerate }: { children: React.ReactNode; toolbar?: React.ReactNode; actions?: React.ReactNode; footer?: React.ReactNode; layers?: React.ReactNode; aiGenerate?: import("./AiGeneratePanel").AiEditorBridge }) => (
    <>
      {void (h.ai = aiGenerate ?? null)}
      {toolbar}
      {actions}
      {layers}
      {children}
      {footer}
    </>
  ),
}));
vi.mock("./Toolbar", () => ({
  Toolbar: ({ canUndo, canRedo, onUndo, onRedo, uploading }: { canUndo: boolean; canRedo: boolean; onUndo(): void; onRedo(): void; uploading?: boolean }) => (
    <>
      <button disabled={!canUndo} onClick={onUndo}>Undo</button>
      <button disabled={!canRedo} onClick={onRedo}>Redo</button>
      <span data-testid="upload-busy">{String(!!uploading)}</span>
    </>
  ),
}));
vi.mock("./LayersPanel", () => ({
  LayersPanel: ({ onSelect }: { onSelect(id: string | null): void }) => <button onClick={() => onSelect("t1")}>layer-t1</button>,
}));
vi.mock("./Inspector", () => ({ Inspector: () => null }));
vi.mock("./ExportMenu", () => ({ ExportMenu: ({ busy }: { busy: boolean }) => <span data-testid="export-busy">{String(busy)}</span> }));
vi.mock("./SlideRasterizer", () => ({ SlideRasterizer: () => null }));
vi.mock("./useFigReviewHeartbeat", () => ({ useFigReviewHeartbeat: () => {} }));
vi.mock("@/components/templates/upload/FigWorkflowGuard", () => ({ FigWorkflowGuard: () => null }));
vi.mock("./FigImportReport", () => ({ FigImportReport: () => null }));
vi.mock("./SaveStatus", () => ({ needsBanner: () => false, SaveBanner: () => null, SaveStatus: () => null }));
vi.mock("./DraftSaveStatus", () => ({ DraftSaveStatus: () => null }));
vi.mock("./SaveDraftAction", () => ({ SaveDraftAction: ({ disabled }: { disabled?: boolean }) => <button disabled={disabled}>Save as Draft</button> }));
vi.mock("./PublishAction", () => ({ PublishAction: ({ disabled }: { disabled?: boolean }) => <button disabled={disabled}>Next Step</button> }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: () => null }));

import { STORAGE_UNSUPPORTED_MESSAGE } from "@/lib/canvas";
import { CanvasEditor } from "./CanvasEditor";
import type { CanvasEngine, LoadedDesign } from "./useCanvasBootstrap";

type Slide = CanvasDocument;
let real!: typeof import("posthive-canvas");
let engine!: CanvasEngine;

function FakeStage(props: { doc: CanvasDocument; mode?: string; selectedId: string | null; onChange(id: string, p: Record<string, unknown>): void; onSelect(id: string | null): void }) {
  return (
    <div data-testid="stage" data-mode={props.mode ?? "designer"} data-selected={props.selectedId ?? ""}>
      <button onClick={() => props.onChange("t1", { x: 33 })}>drag-t1</button>
      <button onClick={() => props.onSelect("t1")}>select-t1</button>
    </div>
  );
}

beforeEach(async () => {
  real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
  engine = { ...real, CanvasStage: FakeStage } as unknown as CanvasEngine;
  h.autosave = null;
  h.ai = null;
  h.saveNow.mockReset().mockResolvedValue({ status: "saved", version: 2 } satisfies SaveNowOutcome);
  h.upload.mockReset().mockResolvedValue({ id: "asset-new", width: 1024, height: 1024 });
  h.load.mockReset().mockResolvedValue(document.createElement("img"));
});
afterEach(cleanup);

const W = 400;
const H = 500;
const shape = (id: string): CanvasNode => ({ ...real.createShape(real.createDocument(), "rect"), id, name: "Background", x: 0, y: 0, width: W, height: H, rotation: 0 });
const text = (): CanvasNode => ({ ...real.createText(real.createDocument()), id: "t1", name: "Title", text: "Hello", x: 10, y: 20 });
const image = (patch: Partial<ImageNode> = {}): ImageNode => ({
  ...real.createImage(real.createDocument(), { id: "old-asset", width: 10, height: 10 }),
  id: "img1", name: "Photo", x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 0.7, permission: "image", cornerRadius: 12, fit: "contain", ...patch,
});
const docOf = (nodes: CanvasNode[], color = "#abcdef"): CanvasDocument => ({ ...real.createDocument(), width: W, height: H, background: { color }, nodes });
const loaded = (document: LoadedDesign["document"]): LoadedDesign => ({ id: "d1", version: 1, name: "Design", document, template: null, latestRevision: null, images: new Map(), missing: [], badApiBase: false });
const slide = () => (h.autosave!.value.slides[0] as Slide);
const ids = () => slide().nodes.map((n) => n.id);
const png = () => new Blob(["png"], { type: "image/png" });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const stage = () => screen.getByTestId("stage");

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** Starts an apply and returns its (pending) result. */
const apply = () => {
  let p!: Promise<{ ok: boolean; message?: string }>;
  act(() => { p = h.ai!.onApplyImageBackground!(png()); });
  return p;
};
const settle = async (p: Promise<{ ok: boolean; message?: string }>) => {
  let out!: { ok: boolean; message?: string };
  await act(async () => { out = await p; });
  return out;
};

describe("CanvasEditor, Use as background: where it goes", () => {
  it("inserts a protected, full-artboard, cover AI image right above the leading background shape, below the rest", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([shape("bg"), text()]))} />);
    expect(h.ai!.checkImageBackground!()).toEqual({ valid: true });
    const result = await settle(apply());
    expect(result).toEqual({ ok: true, message: "Background updated" });

    const nodes = slide().nodes;
    expect(nodes.map((n) => n.name)).toEqual(["Background", "AI image", "Title"]);
    const added = nodes[1] as ImageNode;
    expect(added).toMatchObject({ type: "image", parentId: null, x: 0, y: 0, width: W, height: H, rotation: 0, permission: "protected", fit: "cover", assetId: "asset-new", visible: true });
    expect(slide().background).toEqual({ color: "#abcdef" });
    expect(nodes[0]).toEqual(shape("bg")); // unrelated layers are untouched
    expect(nodes[2]).toEqual(text());
    expect(stage().dataset.selected).toBe(added.id); // selected once the save is confirmed
  });

  it("shows the canvas toast only once the save is confirmed, and not when the save fails", async () => {
    const save = deferred<SaveNowOutcome>();
    h.saveNow.mockReturnValueOnce(save.promise);
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    const pending = apply();
    await tick();
    expect(screen.getByRole("status").textContent).toBe("");
    await act(async () => { save.resolve({ status: "saved", version: 2 }); await pending; });
    expect(screen.getByRole("status").textContent).toContain("Background updated");

    cleanup();
    h.saveNow.mockResolvedValueOnce({ status: "failed", state: "failed", message: "nope" } satisfies SaveNowOutcome);
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    await settle(apply());
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("inserts at the very bottom when there is no leading background shape", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    await settle(apply());
    expect(slide().nodes.map((n) => n.name)).toEqual(["AI image", "Title"]);
  });

  it("replaces only the assetId of an existing full-artboard background image", async () => {
    const original = image();
    render(<CanvasEditor engine={engine} design={loaded(docOf([shape("bg"), original, text()]))} />);
    const result = await settle(apply());
    expect(result.ok).toBe(true);
    expect(slide().nodes).toHaveLength(3);
    expect(slide().nodes[1]).toEqual({ ...original, assetId: "asset-new" }); // id, name, permission, fit, opacity, cornerRadius, geometry all kept
    expect(slide().background).toEqual({ color: "#abcdef" });
    expect(stage().dataset.selected).toBe("img1");
  });

  it("is invalid with the reason when a new layer would not fit the layer limit, and uploads nothing", async () => {
    const many = Array.from({ length: real.LIMITS.nodes }, (_, i) => ({ ...text(), id: `n${i}`, x: 5 + i }) as CanvasNode);
    render(<CanvasEditor engine={engine} design={loaded(docOf(many))} />);
    const check = h.ai!.checkImageBackground!();
    expect(check.valid).toBe(false);
    expect(check.reason).toMatch(/layers/);
    const result = await settle(apply());
    expect(result.ok).toBe(false);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.saveNow).not.toHaveBeenCalled();
  });

  it("keeps the other slides of a carousel as they are", async () => {
    const deck = { schemaVersion: 2 as const, format: "carousel" as const, slides: [docOf([text()]), docOf([text()], "#111111")], slideIds: ["a", "b"] };
    render(<CanvasEditor engine={engine} design={loaded(deck)} />);
    const second = h.autosave!.value.slides[1];
    await settle(apply());
    expect(slide().nodes.map((n) => n.name)).toEqual(["AI image", "Title"]);
    expect(h.autosave!.value.slides[1]).toBe(second);
  });
});

describe("CanvasEditor, Use as background: Figma Review mode", () => {
  const review = "/templates/upload?design=d1&step=review";
  it("applies locally only: no save, one undo step, target selected", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} backHref={review} />);
    const result = await settle(apply());
    expect(result).toEqual({ ok: true, message: "Background updated" });
    expect(h.saveNow).not.toHaveBeenCalled();
    const added = slide().nodes[0] as ImageNode;
    expect(added).toMatchObject({ type: "image", assetId: "asset-new" });
    expect(stage().dataset.selected).toBe(added.id);
    click("Undo");
    expect(ids()).toEqual(["t1"]);
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true); // exactly one step
  });
  it("reverts the asset of a replaced background with one undo", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([image()]))} backHref={review} />);
    await settle(apply());
    expect(h.saveNow).not.toHaveBeenCalled();
    expect((slide().nodes[0] as ImageNode).assetId).toBe("asset-new");
    expect(stage().dataset.selected).toBe("img1");
    click("Undo");
    expect((slide().nodes[0] as ImageNode).assetId).toBe("old-asset");
  });
  it("a normal backHref still saves", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} backHref="/canvas" />);
    await settle(apply());
    expect(h.saveNow).toHaveBeenCalledTimes(1);
  });
  it("a hidden full-artboard image is kept and a new layer inserted", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([image({ visible: false })]))} />);
    await settle(apply());
    expect(slide().nodes).toHaveLength(2);
    expect((slide().nodes[1] as ImageNode).assetId).toBe("old-asset");
  });
});

describe("CanvasEditor, Use as background: one undoable step", () => {
  it("one undo removes the inserted layer, one redo puts it back", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    await settle(apply());
    expect(ids()).toHaveLength(2);
    click("Undo");
    expect(ids()).toEqual(["t1"]);
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true); // exactly one step
    click("Redo");
    expect(slide().nodes.map((n) => n.name)).toEqual(["AI image", "Title"]);
  });

  it("one undo restores the previous assetId of a replaced background", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([image()]))} />);
    await settle(apply());
    expect((slide().nodes[0] as ImageNode).assetId).toBe("asset-new");
    click("Undo");
    expect((slide().nodes[0] as ImageNode).assetId).toBe("old-asset");
    click("Redo");
    expect((slide().nodes[0] as ImageNode).assetId).toBe("asset-new");
  });

  it("sends exactly the applied deck to saveNow, with no meta", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    await settle(apply());
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(h.saveNow.mock.calls[0][0]).toBe(h.autosave!.value);
    expect(h.saveNow.mock.calls[0][1]).toBe("Design");
    expect(h.saveNow.mock.calls[0]).toHaveLength(2);
  });
});

describe("CanvasEditor, Use as background: failures", () => {
  it("an upload failure changes nothing: no history step, no selection, no save, and the lock is released", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    click("select-t1");
    const before = h.autosave!.value;
    h.upload.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 501, data: { code: "CANVAS_STORAGE_UNSUPPORTED" } }));
    const result = await settle(apply());
    expect(result.ok).toBe(false);
    expect(result.message).toBe(STORAGE_UNSUPPORTED_MESSAGE);
    expect(h.autosave!.value).toBe(before);
    expect(stage().dataset.selected).toBe("t1");
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(stage().dataset.mode).toBe("designer");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    // released: a second try works
    expect((await settle(apply())).ok).toBe(true);
  });

  it("a decode failure behaves like an upload failure", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    const before = h.autosave!.value;
    h.load.mockRejectedValueOnce(new Error("bad image"));
    expect((await settle(apply())).ok).toBe(false);
    expect(h.autosave!.value).toBe(before);
    expect(h.saveNow).not.toHaveBeenCalled();
  });

  it("a save that did not happen restores the exact History (redo kept, no extra undo step) and the prior selection", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    click("drag-t1"); // D1
    const d1 = h.autosave!.value;
    click("Undo"); // present D0, redo holds D1
    const d0 = h.autosave!.value;
    click("select-t1");
    h.saveNow.mockResolvedValueOnce({ status: "failed", state: "conflict", message: "This design was changed somewhere else." } satisfies SaveNowOutcome);

    const result = await settle(apply());
    expect(result).toEqual({ ok: false, message: "This design was changed somewhere else." });
    expect(h.autosave!.value).toBe(d0); // the very same deck object
    expect(stage().dataset.selected).toBe("t1");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true); // no extra undo entry
    expect((screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement).disabled).toBe(false); // the redo future survived
    click("Redo");
    expect(h.autosave!.value).toBe(d1);
  });

  it("a failed save with a one-step history: the undo stack is exactly as before", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    click("drag-t1");
    const d1 = h.autosave!.value;
    h.saveNow.mockResolvedValueOnce({ status: "failed", state: "failed", message: "nope" } satisfies SaveNowOutcome);
    await settle(apply());
    expect(h.autosave!.value).toBe(d1);
    click("Undo");
    expect((slide().nodes[0] as { x: number }).x).toBe(10); // the drag undone: past was [D0], not [D0, D1]
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("an unknown outcome keeps the applied edit, claims no rollback and no success, and leaves the selection alone", async () => {
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    click("select-t1");
    h.saveNow.mockResolvedValueOnce({ status: "unknown", state: "retrying", message: "Couldn't reach the server." } satisfies SaveNowOutcome);
    const result = await settle(apply());
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/couldn't be confirmed/);
    expect(slide().nodes.map((n) => n.name)).toEqual(["AI image", "Title"]); // still applied here
    expect(stage().dataset.selected).toBe("t1");
    expect(stage().dataset.mode).toBe("designer"); // the lock is released
    click("Undo"); // and it is still one undo step
    expect(ids()).toEqual(["t1"]);
  });
});

describe("CanvasEditor, Use as background: selection waits for the save", () => {
  it("selects the layer only once the save answers saved", async () => {
    const save = deferred<SaveNowOutcome>();
    h.saveNow.mockReturnValueOnce(save.promise);
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    const p = apply();
    await tick();
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(slide().nodes).toHaveLength(2); // applied locally, waiting
    expect(stage().dataset.selected).toBe("");
    await act(async () => { save.resolve({ status: "saved", version: 2 }); });
    expect((await settle(p)).ok).toBe(true);
    expect(stage().dataset.selected).not.toBe("");
  });
});

describe("CanvasEditor, Use as background: holds still while applying", () => {
  it("ignores undo, redo, delete, drags, selection, a second apply and the toolbar while the upload and the save are out", async () => {
    const up = deferred<{ id: string; width: number; height: number }>();
    const save = deferred<SaveNowOutcome>();
    h.upload.mockReturnValueOnce(up.promise);
    h.saveNow.mockReturnValueOnce(save.promise);
    render(<CanvasEditor engine={engine} design={loaded(docOf([text()]))} />);
    click("drag-t1");
    click("Undo"); // something to redo
    click("select-t1");
    const idle = h.autosave!.value;

    const p = apply();
    // phase 1: upload pending
    expect(stage().dataset.mode).toBe("readonly");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Redo" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Save as Draft" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Next Step" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("upload-busy").textContent).toBe("true");
    expect(screen.getByTestId("export-busy").textContent).toBe("true");
    const attempts = () => {
      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(document.body, { key: "y", ctrlKey: true });
      fireEvent.keyDown(document.body, { key: "Delete" });
      fireEvent.keyDown(document.body, { key: "ArrowRight" });
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      fireEvent.click(screen.getByRole("button", { name: "Redo" }));
      fireEvent.click(screen.getByRole("button", { name: "drag-t1" }));
      fireEvent.click(screen.getByRole("button", { name: "layer-t1" }));
    };
    attempts();
    expect(h.autosave!.value).toBe(idle);
    const second = await settle(h.ai!.onApplyImageBackground!(png()));
    expect(second.ok).toBe(false);
    expect(h.upload).toHaveBeenCalledTimes(1);
    const text1 = h.ai!.onAddTextLayer({ mode: "new", slideId: "slide-1" }, "More");
    expect(text1).toMatchObject({ ok: false });

    // phase 2: the save is out
    await act(async () => { up.resolve({ id: "asset-new", width: 10, height: 10 }); });
    await tick();
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    const applied = h.autosave!.value;
    expect(applied).not.toBe(idle);
    attempts();
    expect(h.autosave!.value).toBe(applied);

    await act(async () => { save.resolve({ status: "saved", version: 2 }); });
    expect((await settle(p)).ok).toBe(true);
    expect(stage().dataset.mode).toBe("designer");
    click("Undo"); // free again
    expect(h.autosave!.value).not.toBe(applied);
  });
});
