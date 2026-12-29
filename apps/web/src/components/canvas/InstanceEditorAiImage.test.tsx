// @vitest-environment jsdom
// AI Generate > Image > "Use as background" in Marketing's editor (spec §7.2, §8.3): only the PINNED revision's own full-artboard image
// layer is a target; one undo step; the save names the layer; a save that did not happen puts back the exact pre-apply History.
// The engine is the real one; the stage, the toolbar and the panels are stand-ins that expose what the editor hands them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CanvasDocument, CanvasNode, ImageNode } from "posthive-canvas";
import type { SaveNowOutcome } from "@/lib/autosave";

type Bridge = import("./AiGeneratePanel").AiEditorBridge;
type AutosaveArgs = { value: { fields: Array<Array<Record<string, unknown>>>; added?: unknown[][] }; save(id: string, version: number, snapshot: { doc: unknown; name: string }, meta?: { backgroundApply?: { slide: number; nodeId: string } }): Promise<unknown> };

const h = vi.hoisted(() => ({
  autosave: null as null | AutosaveArgs,
  saveNow: vi.fn(),
  flush: vi.fn(),
  info: { state: "saved", dirty: false, savedAt: 1 } as { state: string; dirty: boolean; savedAt?: number; message?: string },
  saveInstance: vi.fn(),
  upload: vi.fn(),
  load: vi.fn(),
  ai: null as null | Bridge,
  copyState: {} as Record<string, unknown>,
  shell: null as null | { panel?: string; propertiesSignal?: number; openRightPanelSignal?: number },
  copyHost: null as null | {
    activeSlide: number;
    design: { format: string; slides: number; pages: unknown[]; canonicalIds: string[] | null };
    applyCopy(i: { deck: unknown; apply: unknown; variant: number }): Promise<{ ok: boolean; message?: string; stale?: boolean }>;
  },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ warning: () => {}, error: () => {}, success: () => {} }) }));
vi.mock("@/lib/canvas", async (orig) => ({
  ...(await orig<typeof import("@/lib/canvas")>()),
  editorFonts: () => ({}),
  ensureFonts: async () => {},
  uploadCanvasAsset: h.upload,
  loadAsset: h.load,
  saveInstance: h.saveInstance,
}));
vi.mock("@/lib/jobActions", async (orig) => ({ ...(await orig<typeof import("@/lib/jobActions")>()), fetchJob: vi.fn() }));
vi.mock("@/lib/review", async (orig) => ({ ...(await orig<typeof import("@/lib/review")>()), fetchSubmissionReview: vi.fn() }));
vi.mock("@/lib/submissions", () => ({ packSubmission: vi.fn(), reviewPlatforms: () => [], submissionRender: () => "png", submitContent: vi.fn() }));
vi.mock("@/lib/designExport", () => ({
  attachDesignExport: vi.fn(), designExportOf: () => null, discardDesignFile: vi.fn(), formatFromMime: () => "png", notifyDesignExportSaved: vi.fn(),
  previewPlan: () => ({ reusable: new Map(), render: [] }), slideHash: () => "hash", uploadDesignFile: vi.fn(),
}));
vi.mock("./useAutosave", () => ({
  useAutosave: (args: AutosaveArgs) => {
    h.autosave = args;
    return { info: h.info, retry: () => {}, reload: () => {}, flush: h.flush, saveNow: h.saveNow, version: 1, currentVersion: () => 1 };
  },
}));
vi.mock("./CanvasShell", () => ({
  CanvasShell: ({ children, toolbar, actions, layers, aiGenerate, panel, propertiesSignal, openRightPanelSignal }: { children: React.ReactNode; toolbar?: React.ReactNode; actions?: React.ReactNode; layers?: React.ReactNode; aiGenerate?: Bridge; panel?: string; propertiesSignal?: number; openRightPanelSignal?: number }) => (
    <>
      {void (h.ai = aiGenerate ?? null)}
      {void (h.shell = { panel, propertiesSignal, openRightPanelSignal })}
      {toolbar}
      {actions}
      {layers}
      {children}
    </>
  ),
}));
vi.mock("./AiChatPanel", () => ({ AiChatPanel: () => null }));
// Generate Design's page logic has its own tests; here only the host the editor gives it is exercised.
vi.mock("./GenerateDesignPanel", () => ({ GenerateDesignPanel: () => null }));
vi.mock("./useGenerateDesign", () => ({ useGenerateDesign: (host: unknown) => ((h.copyHost = host as typeof h.copyHost), h.copyState) }));
vi.mock("./CanvasEditor", () => ({ download: vi.fn(), isTyping: () => false, slugOf: (s: string) => s }));
vi.mock("./SlideRasterizer", () => ({ SlideRasterizer: () => null }));
vi.mock("./SlideNavigator", () => ({ SlideNavigator: () => null }));
vi.mock("./Toolbar", () => ({
  Toolbar: ({ canUndo, canRedo, onUndo, onRedo, uploading }: { canUndo: boolean; canRedo: boolean; onUndo(): void; onRedo(): void; uploading?: boolean }) => (
    <>
      <button disabled={!canUndo} onClick={onUndo}>Undo</button>
      <button disabled={!canRedo} onClick={onRedo}>Redo</button>
      <span data-testid="upload-busy">{String(!!uploading)}</span>
    </>
  ),
}));
vi.mock("./Inspector", () => ({ Inspector: () => null }));
vi.mock("./FieldsPanel", () => ({ FieldsPanel: ({ onSelect }: { onSelect(id: string | null): void }) => <button onClick={() => onSelect("t1")}>field-t1</button> }));
vi.mock("./ReviewAction", () => ({ ReviewAction: ({ disabled }: { disabled?: boolean }) => <button disabled={disabled}>Review</button> }));
vi.mock("./SaveDraftAction", () => ({ SaveDraftAction: ({ disabled }: { disabled?: boolean }) => <button disabled={disabled}>Save as Draft</button> }));
vi.mock("./ExportMenu", () => ({ ExportMenu: ({ busy }: { busy: boolean }) => <span data-testid="export-busy">{String(busy)}</span> }));
vi.mock("./ExportDialog", () => ({ ExportDialog: () => null }));
vi.mock("./SaveStatus", () => ({ needsBanner: () => false, SaveBanner: () => null, SaveStatus: () => null }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: () => null }));

import { STORAGE_UNSUPPORTED_MESSAGE } from "@/lib/canvas";
import { InstanceEditor } from "./InstanceEditor";
import type { CanvasEngine } from "./useCanvasBootstrap";

let real!: typeof import("posthive-canvas");
let engine!: CanvasEngine;

function FakeStage(props: { mode?: string; doc?: CanvasDocument; selectedId: string | null; onChange(id: string, p: Record<string, unknown>): void }) {
  const text = props.doc?.nodes.find((n) => n.id === "t1");
  const photo = props.doc?.nodes.find((n) => n.id === "bg");
  return (
    <div
      data-testid="stage"
      data-mode={props.mode}
      data-selected={props.selectedId ?? ""}
      data-title={text?.type === "text" ? text.text : ""}
      data-photo={photo?.type === "image" ? `${photo.assetId}|${photo.fit}|${photo.focalPoint ? `${photo.focalPoint.x},${photo.focalPoint.y}` : "none"}` : ""}
    >
      <button onClick={() => props.onChange("t1", { x: 33 })}>drag-t1</button>
    </div>
  );
}

beforeEach(async () => {
  real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
  engine = { ...real, CanvasStage: FakeStage } as unknown as CanvasEngine;
  h.autosave = null;
  h.ai = null;
  h.copyHost = null;
  h.copyState = {};
  h.shell = null;
  h.flush.mockReset().mockResolvedValue(true);
  h.info = { state: "saved", dirty: false, savedAt: 1 };
  h.saveNow.mockReset().mockResolvedValue({ status: "saved", version: 2 } satisfies SaveNowOutcome);
  h.saveInstance.mockReset().mockResolvedValue({});
  h.upload.mockReset().mockResolvedValue({ id: "asset-new", width: 1024, height: 1024 });
  h.load.mockReset().mockResolvedValue(document.createElement("img"));
});
afterEach(cleanup);

const W = 400;
const H = 500;
const bgNode = (patch: Partial<ImageNode> = {}): ImageNode => ({
  ...real.createImage(real.createDocument(), { id: "old-asset", width: 10, height: 10 }),
  id: "bg", name: "Photo", x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1, permission: "image", fit: "cover", ...patch,
});
const titleNode = (): CanvasNode => ({ ...real.createText(real.createDocument()), id: "t1", name: "Title", text: "Hello", x: 10, y: 20, permission: "text" });
const base = (nodes: CanvasNode[]): CanvasDocument => ({ ...real.createDocument(), width: W, height: H, background: { color: "#abcdef" }, nodes });
const BG_FIELD = { nodeId: "bg", kind: "image" };
const T_FIELD = { nodeId: "t1", kind: "text" };

function open(opts: { nodes?: CanvasNode[]; fields?: Array<{ nodeId: string; kind: string }>; fieldsOf?: Array<Record<string, unknown>>; added?: CanvasNode[]; deck?: Record<string, unknown> } = {}) {
  const nodes = opts.nodes ?? [bgNode(), titleNode()];
  const overrides = opts.deck ? { schemaVersion: 2, ...opts.deck } : { schemaVersion: 2, format: "single", slides: 1, fields: [opts.fieldsOf ?? []], ...(opts.added ? { added: [opts.added] } : {}) };
  const instance = {
    id: "i1", name: "Spring", version: 1, createdAt: "", updatedAt: "", overrides,
    review: { latestReviewStatus: null, hasChangesSinceSubmitted: false, submissionNumber: null, submittedVersion: null, workingVersion: 1, submittedAt: null, latestReviewId: null, comment: null, decidedAt: null },
    submitted: null, baseRevision: { number: 3, createdAt: "" },
    document: base(nodes), manifest: { schemaVersion: 1, fields: opts.fields ?? [BG_FIELD, T_FIELD] },
    images: new Map(), missing: [], badApiBase: false, noStorage: false,
  } as unknown as React.ComponentProps<typeof InstanceEditor>["instance"];
  return render(<InstanceEditor engine={engine} instance={instance} />);
}

const png = () => new Blob(["png"], { type: "image/png" });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const stage = () => screen.getByTestId("stage");
const fields = () => h.autosave!.value.fields[0];
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
type Result = { ok: boolean; message?: string };
const apply = () => {
  let p!: Promise<Result>;
  act(() => { p = h.ai!.onApplyImageBackground!(png()); });
  return p;
};
const settle = async (p: Promise<Result>) => {
  let out!: Result;
  await act(async () => { out = await p; });
  return out;
};
const disabled = (name: string) => (screen.getByRole("button", { name }) as HTMLButtonElement).disabled;

describe("InstanceEditor, Use as background: the target", () => {
  it("is valid for the revision's full-artboard replaceable image, and writes the compact override naming that layer", async () => {
    open();
    expect(h.ai!.checkImageBackground!()).toEqual({ valid: true });
    const result = await settle(apply());
    expect(result).toEqual({ ok: true, message: "Background updated" });
    expect(fields()).toEqual([{ nodeId: "bg", assetId: "asset-new" }]);
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(h.saveNow).toHaveBeenCalledWith(h.autosave!.value, "Spring", { backgroundApply: { slide: 1, nodeId: "bg" } });
    expect(stage().dataset.selected).toBe("bg");
    expect(h.autosave!.value.added).toBeUndefined(); // the added layers, the base and the manifest are not touched
  });

  it("shows the canvas toast only once the save is confirmed, and not when the save fails", async () => {
    const save = deferred<SaveNowOutcome>();
    h.saveNow.mockReturnValueOnce(save.promise);
    open();
    const pending = apply();
    await tick();
    expect(screen.getByRole("status").textContent).toBe("");
    await act(async () => { save.resolve({ status: "saved", version: 2 }); await pending; });
    expect(screen.getByRole("status").textContent).toContain("Background updated");

    cleanup();
    h.saveNow.mockResolvedValueOnce({ status: "failed", state: "failed", message: "nope" } satisfies SaveNowOutcome);
    open();
    await settle(apply());
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("keeps a whole-layer override and changes only its assetId, and every other override as it was", async () => {
    const whole = { nodeId: "bg", node: bgNode({ opacity: 0.5, assetId: "mine" }) };
    const other = { nodeId: "t1", text: "Changed" };
    open({ fieldsOf: [other, whole] });
    await settle(apply());
    expect(fields()).toEqual([other, { nodeId: "bg", node: { ...whole.node, assetId: "asset-new" } }]);
  });

  it("replaces an existing compact image change in place", async () => {
    open({ fieldsOf: [{ nodeId: "bg", assetId: "mine" }, { nodeId: "t1", text: "x" }] });
    await settle(apply());
    expect(fields()).toEqual([{ nodeId: "bg", assetId: "asset-new" }, { nodeId: "t1", text: "x" }]);
  });

  const cases: Array<[string, () => Parameters<typeof open>[0]]> = [
    ["a layer that is not full-artboard", () => ({ nodes: [bgNode({ width: W - 1 }), titleNode()] })],
    ["a nested layer", () => ({ nodes: [bgNode({ parentId: "g" }), titleNode()] })],
    ["a hidden layer", () => ({ nodes: [bgNode({ visible: false }), titleNode()] })],
    ["a protected layer", () => ({ nodes: [bgNode({ permission: "protected" }), titleNode()] })],
    ["a rotated layer", () => ({ nodes: [bgNode({ rotation: 90 }), titleNode()] })],
    ["a text layer", () => ({ nodes: [titleNode()], fields: [T_FIELD] })],
    ["a layer the manifest does not list", () => ({ fields: [T_FIELD] })],
    ["a manifest with no fields", () => ({ fields: [] })],
    ["an image Marketing added", () => ({ nodes: [titleNode()], fields: [T_FIELD], added: [{ ...bgNode({ permission: "image" }), id: "mine" }] })],
  ];
  it.each(cases)("is invalid for %s: a reason, no upload, no save", async (_label, opts) => {
    open(opts());
    const check = h.ai!.checkImageBackground!();
    expect(check.valid).toBe(false);
    expect(check.reason).toBe("This template has no replaceable background image layer.");
    const before = h.autosave!.value;
    const result = await settle(apply());
    expect(result.ok).toBe(false);
    expect(result.message).toBe("This template has no replaceable background image layer.");
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.flush).not.toHaveBeenCalled(); // the target check comes first
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(h.autosave!.value).toBe(before);
    expect(stage().dataset.mode).toBe("marketing"); // the lock is released
  });
});

describe("InstanceEditor, Use as background: pending ordinary edits are saved first", () => {
  it("awaits the flush before the upload; then one undo removes only the background and the earlier edit stays", async () => {
    const flush = deferred<boolean>();
    h.flush.mockReturnValueOnce(flush.promise);
    open();
    click("drag-t1"); // a pending ordinary edit
    const edited = h.autosave!.value;
    const p = apply();
    await tick();
    expect(h.flush).toHaveBeenCalledTimes(1);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(stage().dataset.mode).toBe("readonly");
    await act(async () => { flush.resolve(true); });
    expect((await settle(p)).ok).toBe(true);
    expect(h.flush.mock.invocationCallOrder[0]).toBeLessThan(h.upload.mock.invocationCallOrder[0]);
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(h.saveNow.mock.calls[0][2]).toEqual({ backgroundApply: { slide: 1, nodeId: "bg" } });
    click("Undo");
    expect(h.autosave!.value).toBe(edited); // only the background step is gone
    expect(disabled("Undo")).toBe(false); // the earlier edit is still undoable
  });

  const stops: Array<[string, () => void, { state: string; message?: string }?]> = [
    ["failed", () => h.flush.mockResolvedValueOnce(false), { state: "failed", message: "Couldn't save." }],
    ["a conflict", () => h.flush.mockResolvedValueOnce(false), { state: "conflict", message: "This design was changed somewhere else." }],
    ["retrying (indeterminate)", () => h.flush.mockResolvedValueOnce(false), { state: "retrying", message: "Couldn't reach the server." }],
    ["a flush that rejects", () => h.flush.mockRejectedValueOnce(new Error("boom"))],
  ];
  it.each(stops)("%s stops before the upload: nothing changes, the save state is left, the lock is released", async (_label, arrange, info) => {
    open();
    click("drag-t1");
    click("field-t1");
    if (info) h.info = { dirty: true, ...info };
    const infoBefore = h.info;
    arrange();
    const before = h.autosave!.value;
    const result = await settle(apply());
    expect(result.ok).toBe(false);
    expect(result.message).toBe("Your pending changes couldn't be saved, so the background wasn't changed. Check the save message and try again.");
    expect(h.flush).toHaveBeenCalledTimes(1);
    expect(h.upload).not.toHaveBeenCalled();
    expect(h.load).not.toHaveBeenCalledWith("asset-new");
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(h.autosave!.value).toBe(before);
    expect(h.info).toBe(infoBefore);
    expect(stage().dataset.selected).toBe("t1");
    expect(stage().dataset.mode).toBe("marketing");
    expect(disabled("Undo")).toBe(false); // the pending edit's step is kept
    expect(disabled("Redo")).toBe(true);
    expect((await settle(apply())).ok).toBe(true); // released: a retry works once the flush succeeds
  });
});

describe("InstanceEditor, Use as background: one undoable step", () => {
  it("one undo goes back to the pre-apply state, one redo reapplies", async () => {
    open();
    await settle(apply());
    click("Undo");
    expect(fields()).toEqual([]);
    expect(disabled("Undo")).toBe(true); // exactly one step
    click("Redo");
    expect(fields()).toEqual([{ nodeId: "bg", assetId: "asset-new" }]);
  });
});

describe("InstanceEditor, Use as background: saves", () => {
  it("only the apply save carries backgroundApply; a normal autosave does not", async () => {
    open();
    const { save } = h.autosave!;
    await save("i1", 1, { doc: h.autosave!.value, name: "Spring" });
    await save("i1", 2, { doc: h.autosave!.value, name: "Spring" }, undefined);
    await save("i1", 3, { doc: h.autosave!.value, name: "Spring" }, { backgroundApply: { slide: 1, nodeId: "bg" } });
    const bodies = h.saveInstance.mock.calls.map((c) => c[1]);
    expect(bodies[0]).not.toHaveProperty("backgroundApply");
    expect(bodies[1]).not.toHaveProperty("backgroundApply");
    expect(bodies[2].backgroundApply).toEqual({ slide: 1, nodeId: "bg" });
    expect(bodies[0]).toMatchObject({ version: 1, name: "Spring" });
  });
});

describe("InstanceEditor, Generate Design: Keep", () => {
  const apply = (toText: string) => ({ postId: "p1", copywritingVersion: "v1", targets: [{ slide: 1, nodeId: "t1", fromText: "Hello", toText }] });
  const keep = async (toText: string, variant = 2) => {
    let out!: { ok: boolean; message?: string; stale?: boolean };
    await act(async () => { out = await h.copyHost!.applyCopy({ deck: h.autosave!.value, apply: apply(toText), variant }); });
    return out;
  };

  it("gives the hook the design's pages and the slide on the stage (1-based)", () => {
    open();
    expect(h.copyHost).toMatchObject({ activeSlide: 1, design: { format: "single", slides: 1, canonicalIds: null } });
    expect(h.copyHost!.design.pages).toHaveLength(1);
  });

  it("sets only the bound layer's text (an empty text too), as one save that carries copyApply, and reports success", async () => {
    open();
    expect(await keep("New title")).toEqual({ ok: true });
    expect(fields()).toEqual([{ nodeId: "t1", text: "New title" }]);
    expect(h.saveNow).toHaveBeenCalledWith(h.autosave!.value, "Spring", { copyApply: apply("New title") });
    expect(await keep("")).toEqual({ ok: true });
    expect(fields()).toEqual([{ nodeId: "t1", text: "" }]);
  });

  it("a save that did not happen puts the exact pre-apply History back; the server's stale code tells the hook to discard the variants", async () => {
    open();
    const before = h.autosave!.value;
    h.saveInstance.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 409, data: { code: "COPYWRITING_CHANGED" } }));
    h.saveNow.mockImplementationOnce(async (deck: unknown, name: string, meta: unknown) => {
      await h.autosave!.save("i1", 1, { doc: deck, name }, meta as never).catch(() => {});
      return { status: "failed", state: "saved", message: "Conflict" };
    });
    const out = await keep("New title");
    expect(out).toMatchObject({ ok: false, stale: true });
    expect(out.message).toContain("Generate again");
    expect(h.autosave!.value).toBe(before);

    h.saveNow.mockResolvedValueOnce({ status: "failed", state: "saved", message: "Could not save." });
    expect(await keep("Another")).toEqual({ ok: false, message: "Could not save." });
  });

  it("only a Keep save carries copyApply (the body is the post, its Copywriting version and every target); a normal autosave does not", async () => {
    open();
    const { save } = h.autosave!;
    await save("i1", 1, { doc: h.autosave!.value, name: "Spring" });
    await save("i1", 2, { doc: h.autosave!.value, name: "Spring" }, { copyApply: apply("New title") } as never);
    const bodies = h.saveInstance.mock.calls.map((c) => c[1]);
    expect(bodies[0]).not.toHaveProperty("copyApply");
    expect(bodies[1].copyApply).toEqual({ postId: "p1", copywritingVersion: "v1", targets: [{ slide: 1, nodeId: "t1", fromText: "Hello", toText: "New title" }] });
  });
});

describe("InstanceEditor, Generate Design: Keep with a photo (Step 7)", () => {
  const VERSION = "a".repeat(64);
  const photoApply = (over: Record<string, unknown> = {}) => ({
    postId: "p1",
    copywritingVersion: "v1",
    targets: [{ slide: 1, nodeId: "t1", fromText: "Hello", toText: "New title" }],
    photos: [{ slide: 1, nodeId: "bg", fromAssetId: "old-asset", toAssetId: "asset-2", focalPoint: { x: 0.3, y: 0.6 }, fit: "cover", ...over }],
    supportingAssetsVersion: VERSION,
  });
  const keep = async (a: unknown = photoApply()) => {
    let out!: { ok: boolean; message?: string; stale?: boolean };
    await act(async () => { out = await h.copyHost!.applyCopy({ deck: h.autosave!.value, apply: a, variant: 1 }); });
    return out;
  };
  const photoEntry = () => fields().find((o) => o.nodeId === "bg") as { node: Record<string, unknown> };

  it("text and photo are ONE history step and ONE save carrying both and the photos' version; the photo is decoded first; the layer keeps all but asset, fit and focal point", async () => {
    open();
    expect(await keep()).toEqual({ ok: true });
    expect(h.load).toHaveBeenCalledWith("asset-2");
    expect(fields().find((o) => o.nodeId === "t1")).toEqual({ nodeId: "t1", text: "New title" });
    expect(photoEntry().node).toMatchObject({ id: "bg", type: "image", assetId: "asset-2", fit: "cover", focalPoint: { x: 0.3, y: 0.6 }, x: 0, y: 0, width: W, height: H });
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(h.saveNow).toHaveBeenCalledWith(h.autosave!.value, "Spring", { copyApply: photoApply() });
    expect(h.saveNow.mock.calls[0][2].copyApply.supportingAssetsVersion).toBe(VERSION);
    click("Undo"); // one Undo takes back the text AND the photo
    expect(fields()).toEqual([]);
    expect(disabled("Undo")).toBe(true);
    click("Redo");
    expect(photoEntry().node.assetId).toBe("asset-2");
    expect(fields().find((o) => o.nodeId === "t1")).toBeTruthy();
  });

  it("contain keeps no focal point from the old photo", async () => {
    open({ nodes: [bgNode({ focalPoint: { x: 0.9, y: 0.9 } }), titleNode()] });
    expect(await keep(photoApply({ focalPoint: null, fit: "contain" }))).toEqual({ ok: true });
    expect(photoEntry().node).toMatchObject({ assetId: "asset-2", fit: "contain", focalPoint: null });
  });

  it("a photo that cannot be decoded stops the whole Keep: nothing committed, nothing saved", async () => {
    open();
    const before = h.autosave!.value;
    h.load.mockRejectedValueOnce(new Error("bad image"));
    const out = await keep();
    expect(out.ok).toBe(false);
    expect(h.autosave!.value).toBe(before);
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(disabled("Undo")).toBe(true);
  });

  it("a layer that is not a photo layer refuses the whole Keep (no partial text)", async () => {
    open();
    const before = h.autosave!.value;
    const out = await keep(photoApply({ nodeId: "t1" }));
    expect(out.ok).toBe(false);
    expect(h.autosave!.value).toBe(before);
    expect(h.saveNow).not.toHaveBeenCalled();
  });

  it("a failed save puts the exact pre-Keep history back, and the server's changed-photos refusal (422, in the body or in its problems) marks the candidates stale", async () => {
    for (const data of [{ code: "SUPPORTING_ASSETS_CHANGED" }, { problems: [{ code: "SUPPORTING_ASSETS_CHANGED" }] }]) {
      cleanup();
      h.saveNow.mockReset();
      open();
      const before = h.autosave!.value;
      h.saveInstance.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 422, data }));
      h.saveNow.mockImplementationOnce(async (deck: unknown, name: string, meta: unknown) => {
        await h.autosave!.save("i1", 1, { doc: deck, name }, meta as never).catch(() => {});
        return { status: "failed", state: "saved", message: "Could not save." };
      });
      const out = await keep();
      expect(out).toMatchObject({ ok: false, stale: true });
      expect(out.message).toContain("photos");
      expect(h.autosave!.value).toBe(before);
      expect(disabled("Undo")).toBe(true);
    }
  });
});

describe("InstanceEditor, Generate Design: candidate strip (Step 7)", () => {
  const f = (value: string, layers: string[]) => ({ value, original: value, originalLength: value.length, length: value.length, limit: null, action: "kept", layers: layers.map((nodeId) => ({ nodeId, name: nodeId, maxChars: null })) });
  const photo = (assetId: string, focalPoint: { x: number; y: number } | null) => ({ slide: 1, nodeId: "bg", supportingUrl: "/u/a.jpg", assetId, name: "a.jpg", focalPoint, fit: "cover" });
  const variant = (index: number, title: string, p: unknown) => ({ index, slides: [{ slide: 1, fields: { headline: f(title, ["t1"]), body: f("", []), description: f("", []) }, photo: p }] });
  const result = () => ({
    postId: "p1", copywritingVersion: "v1", supportingAssetsVersion: "b".repeat(64),
    variants: [variant(1, "Variant one", photo("asset-2", { x: 0.1, y: 0.2 })), variant(2, "Variant two", photo("asset-3", null))],
  });
  const strip = () => screen.getByTestId("candidate-strip");
  const thumbs = () => Array.from(strip().querySelectorAll<HTMLElement>("[data-testid=stage]"));
  const mainStage = () => screen.getAllByTestId("stage").find((s) => s.dataset.mode !== "readonly")!;

  it("shows nothing without candidates; with them, real thumbnails of each candidate (text, photo, crop) while the saved canvas stays untouched", async () => {
    open();
    expect(screen.queryByTestId("candidate-strip")).toBeNull();
    cleanup();
    h.copyState = { result: result(), picked: 0, setPicked: vi.fn() };
    open();
    const before = h.autosave!.value;
    expect(screen.getByRole("button", { name: "Variant 1" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Variant 2" }).getAttribute("aria-pressed")).toBe("false");
    expect(thumbs().map((t) => t.dataset.title)).toEqual(["Variant one", "Variant two"]);
    expect(thumbs().map((t) => t.dataset.photo)).toEqual(["asset-2|cover|0.1,0.2", "asset-3|contain|none"]);
    expect(mainStage().dataset.title).toBe("Hello"); // the saved design is not the candidate
    expect(mainStage().dataset.photo).toContain("old-asset");
    expect(h.load).toHaveBeenCalledWith("asset-2");
    expect(h.load).toHaveBeenCalledWith("asset-3");
    expect(h.autosave!.value).toBe(before);
  });

  it("choosing a variant only tells the hook which one; it never saves, commits or touches the deck", async () => {
    const setPicked = vi.fn();
    h.copyState = { result: result(), picked: 0, setPicked };
    open();
    const before = h.autosave!.value;
    click("Variant 2");
    expect(setPicked).toHaveBeenCalledWith(1);
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(h.saveInstance).not.toHaveBeenCalled();
    expect(h.flush).not.toHaveBeenCalled();
    expect(h.autosave!.value).toBe(before);
    expect(disabled("Undo")).toBe(true);
  });
});

describe("InstanceEditor, Use as background: failures", () => {
  it("an upload failure (storage unsupported) changes nothing and releases the lock", async () => {
    open();
    click("field-t1");
    const before = h.autosave!.value;
    h.upload.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 501, data: { code: "CANVAS_STORAGE_UNSUPPORTED" } }));
    const result = await settle(apply());
    expect(result.ok).toBe(false);
    expect(result.message).toBe(STORAGE_UNSUPPORTED_MESSAGE);
    expect(h.autosave!.value).toBe(before);
    expect(stage().dataset.selected).toBe("t1");
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(stage().dataset.mode).toBe("marketing");
    expect(disabled("Undo")).toBe(true);
    expect((await settle(apply())).ok).toBe(true); // released: a second try works
  });

  it("a decode failure behaves like an upload failure", async () => {
    open();
    const before = h.autosave!.value;
    h.load.mockRejectedValueOnce(new Error("bad image"));
    expect((await settle(apply())).ok).toBe(false);
    expect(h.autosave!.value).toBe(before);
    expect(h.saveNow).not.toHaveBeenCalled();
  });

  it("a failed save (a conflict) restores the exact History (redo kept) and the prior selection", async () => {
    open();
    click("drag-t1"); // D1: moves the text layer
    const d1 = h.autosave!.value;
    click("Undo"); // present D0, redo holds D1
    const d0 = h.autosave!.value;
    click("field-t1");
    h.saveNow.mockResolvedValueOnce({ status: "failed", state: "conflict", message: "This design was changed somewhere else." } satisfies SaveNowOutcome);

    const result = await settle(apply());
    expect(result).toEqual({ ok: false, message: "This design was changed somewhere else." });
    expect(h.autosave!.value).toBe(d0);
    expect(stage().dataset.selected).toBe("t1");
    expect(disabled("Undo")).toBe(true);
    expect(disabled("Redo")).toBe(false);
    click("Redo");
    expect(h.autosave!.value).toBe(d1);
  });

  it("an unknown outcome keeps the applied edit, claims no rollback and no success, and leaves the selection alone", async () => {
    open();
    click("field-t1");
    h.saveNow.mockResolvedValueOnce({ status: "unknown", state: "retrying", message: "Couldn't reach the server." } satisfies SaveNowOutcome);
    const result = await settle(apply());
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/couldn't be confirmed/);
    expect(fields()).toEqual([{ nodeId: "bg", assetId: "asset-new" }]);
    expect(stage().dataset.selected).toBe("t1");
    expect(stage().dataset.mode).toBe("marketing");
  });

  it("selects the layer only once the save answers saved", async () => {
    const save = deferred<SaveNowOutcome>();
    h.saveNow.mockReturnValueOnce(save.promise);
    open();
    const p = apply();
    await tick();
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(fields()).toHaveLength(1); // applied locally, waiting
    expect(stage().dataset.selected).toBe("");
    await act(async () => { save.resolve({ status: "saved", version: 2 }); });
    expect((await settle(p)).ok).toBe(true);
    expect(stage().dataset.selected).toBe("bg");
  });
});

describe("InstanceEditor, Use as background: holds still while applying", () => {
  it("ignores undo, redo, edits, selection, adds and a second apply while the upload and the save are out", async () => {
    const up = deferred<{ id: string; width: number; height: number }>();
    const save = deferred<SaveNowOutcome>();
    h.upload.mockReturnValueOnce(up.promise);
    h.saveNow.mockReturnValueOnce(save.promise);
    open();
    click("drag-t1");
    click("Undo"); // something to redo
    click("field-t1");
    const idle = h.autosave!.value;

    const p = apply();
    expect(stage().dataset.mode).toBe("readonly");
    expect(disabled("Undo")).toBe(true);
    expect(disabled("Redo")).toBe(true);
    expect(disabled("Save as Draft")).toBe(true);
    expect(disabled("Review")).toBe(true);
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
    };
    attempts();
    fireEvent.click(screen.getByRole("button", { name: "field-t1" }));
    expect(h.autosave!.value).toBe(idle);
    expect(stage().dataset.selected).toBe("t1");
    expect((await settle(h.ai!.onApplyImageBackground!(png()))).ok).toBe(false);
    expect(h.upload).toHaveBeenCalledTimes(1);
    expect(h.ai!.onAddTextLayer({ mode: "new", slideId: "slide-1" }, "More")).toMatchObject({ ok: false });

    await act(async () => { up.resolve({ id: "asset-new", width: 10, height: 10 }); });
    await tick();
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    const applied = h.autosave!.value;
    expect(applied).not.toBe(idle);
    attempts();
    expect(h.autosave!.value).toBe(applied);

    await act(async () => { save.resolve({ status: "saved", version: 2 }); });
    expect((await settle(p)).ok).toBe(true);
    expect(stage().dataset.mode).toBe("marketing");
    click("Undo"); // free again
    expect(h.autosave!.value).not.toBe(applied);
  });
});

describe("InstanceEditor, the empty-fields banner (Step 5)", () => {
  const layer = (nodeId: string) => ({ nodeId, name: nodeId, maxChars: null });
  const field = (name: string, ids: string[]) => ({ field: name, value: "", length: 0, limit: null, over: false, layers: ids.map(layer) });
  const readiness = (slides: Array<Array<[string, string[]]>>, problems: string[] = []) => ({
    problems,
    slides: slides.map((fs, i) => ({ slide: i + 1, fields: fs.map(([n, ids]) => field(n, ids)) })),
  });
  const textNode = (id: string, text: string): CanvasNode => ({ ...real.createText(real.createDocument()), id, name: id, text, x: 10, y: 20, permission: "text" });
  const nodes = () => [textNode("a", ""), textNode("b", ""), textNode("c", "Set")];
  const manifest = [{ nodeId: "a", kind: "text" }, { nodeId: "b", kind: "text" }, { nodeId: "c", kind: "text" }];
  const banner = () => screen.queryByTestId("empty-fields-banner");

  it("says how many bound text fields are empty, in the singular and the plural, with both buttons", () => {
    h.copyState = { readiness: readiness([[["headline", ["a"]], ["body", ["b"]], ["description", ["c"]]]]) };
    open({ nodes: nodes(), fields: manifest });
    expect(banner()!.textContent).toContain("2 fields are empty. Fill them from this post’s copy and photos?");
    expect(screen.getByRole("button", { name: "Generate with AI" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fill manually" })).toBeTruthy();
    cleanup();
    h.copyState = { readiness: readiness([[["headline", ["a"]], ["description", ["c"]]]]) };
    open({ nodes: nodes(), fields: manifest });
    expect(banner()!.textContent).toContain("1 field is empty. Fill it from this post’s copy and photos?");
  });

  it("is hidden while the post loads, on a problem, with nothing empty, and when the hook gives no readiness at all", () => {
    for (const state of [{}, { readiness: null }, { readiness: readiness([[["headline", ["a"]]]], ["Slide 1 has no layer."]) }, { readiness: readiness([[["description", ["c"]]]]) }]) {
      h.copyState = state;
      open({ nodes: nodes(), fields: manifest });
      expect(banner()).toBeNull();
      cleanup();
    }
  });

  it("Generate with AI only opens the Assistant tab (and the narrow sheet): no request, no change to the design", async () => {
    h.copyState = { readiness: readiness([[["headline", ["a"]]]]) };
    open({ nodes: nodes(), fields: manifest });
    const before = h.shell!;
    fireEvent.click(screen.getByRole("button", { name: "Generate with AI" }));
    expect(h.shell!.panel).toBe("assistant");
    expect(h.shell!.openRightPanelSignal).toBe((before.openRightPanelSignal ?? 0) + 1);
    expect(h.shell!.propertiesSignal).toBe(before.propertiesSignal);
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(h.autosave!.value.fields[0]).toEqual([]);
    expect(banner()).not.toBeNull(); // nothing was filled
  });

  it("Fill manually selects the first empty field on its own slide and brings Properties forward with a focus signal; no AI, no save", () => {
    const onSecond = readiness([[["headline", ["c"]]], [["headline", ["a"]], ["body", ["b"]]]]);
    h.copyState = { readiness: onSecond, activeSlide: 1 };
    open({ nodes: nodes(), fields: manifest, deck: { format: "carousel", slides: 2, fields: [[], []] } });
    // slide 1 shows "c" with text, slide 2 shows the empty base text of a and b
    expect(h.copyHost!.activeSlide).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Fill manually" }));
    expect(h.copyHost!.activeSlide).toBe(2);
    expect(stage().dataset.selected).toBe("a");
    expect(h.shell!.panel).toBe("properties");
    expect(h.shell!.propertiesSignal).toBe(1);
    expect(h.shell!.openRightPanelSignal).toBe(1);
    expect(h.saveNow).not.toHaveBeenCalled();
  });

  it("reads what the design shows now: a field the person has filled leaves the count", () => {
    h.copyState = { readiness: readiness([[["headline", ["a"]], ["body", ["b"]]]]) };
    open({ nodes: nodes(), fields: manifest, fieldsOf: [{ nodeId: "a", text: "Typed" }] });
    expect(banner()!.textContent).toContain("1 field is empty");
  });
});