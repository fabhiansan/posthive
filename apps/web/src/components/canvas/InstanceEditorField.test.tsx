// @vitest-environment jsdom
// Fix a field with AI (Studio Step 8) in Marketing's editor: the mini-toolbar over the selected field, the Field Assistant view of the Assistant tab
// and the photo picker. The engine is the real one; the stage, the shell and the Generate hook are stand-ins that expose what the editor hands them.
// The backend (`POST /ai/design-field`) is mocked at `requestDesignField`.
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanvasDocument, CanvasNode, ImageNode, TextNode } from "posthive-canvas";

const h = vi.hoisted(() => ({
  autosave: null as null | {
    value: { fields: Array<Array<Record<string, unknown>>> };
    save: (id: string, version: number, snapshot: { doc: unknown; name: string }, meta?: unknown) => Promise<unknown>;
  },
  req: vi.fn(),
  toAsset: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  noteUsage: vi.fn(),
  copyState: {} as Record<string, unknown>,
  shell: null as null | { panel?: string; openRightPanelSignal?: number },
  onPanelChange: null as null | ((v: string) => void),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams("post=p1") }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ warning: () => {}, error: () => {}, success: () => {} }) }));
vi.mock("@/lib/api", () => ({ assetUrl: (u: string) => u, apiFetch: vi.fn() }));
vi.mock("@/lib/canvas", async (orig) => ({
  ...(await orig<typeof import("@/lib/canvas")>()),
  editorFonts: () => ({}),
  ensureFonts: async () => {},
  loadAsset: h.load,
  supportingAssetToCanvasAsset: h.toAsset,
  saveInstance: h.save,
}));
vi.mock("@/lib/designField", async (orig) => ({ ...(await orig<typeof import("@/lib/designField")>()), requestDesignField: h.req }));
vi.mock("@/lib/jobActions", async (orig) => ({ ...(await orig<typeof import("@/lib/jobActions")>()), fetchJob: vi.fn(() => new Promise(() => {})) }));
vi.mock("@/lib/review", async (orig) => ({ ...(await orig<typeof import("@/lib/review")>()), fetchSubmissionReview: vi.fn() }));
vi.mock("@/lib/submissions", () => ({ packSubmission: vi.fn(), reviewPlatforms: () => [], submissionRender: () => "png", submitContent: vi.fn() }));
vi.mock("@/lib/designExport", () => ({
  attachDesignExport: vi.fn(), designExportOf: () => null, discardDesignFile: vi.fn(), formatFromMime: () => "png", notifyDesignExportSaved: vi.fn(),
  previewPlan: () => ({ reusable: new Map(), render: [] }), slideHash: () => "hash", uploadDesignFile: vi.fn(),
}));
vi.mock("./useAutosave", () => ({
  useAutosave: (args: {
    value: { fields: Array<Array<Record<string, unknown>>> };
    save: (id: string, version: number, snapshot: { doc: unknown; name: string }, meta?: unknown) => Promise<unknown>;
  }) => {
    h.autosave = args;
    return { info: { state: "saved", dirty: false, savedAt: 1 }, retry: () => {}, reload: () => {}, flush: async () => true, saveNow: vi.fn(), version: 1, currentVersion: () => 1 };
  },
}));
vi.mock("./StudioComments", () => ({ hasDesignComments: () => false, StudioComments: () => null, useStudioFeedback: () => ({ feedback: { state: "idle" }, retry: () => {} }) }));
vi.mock("./CanvasShell", () => ({
  CanvasShell: ({ children, toolbar, assistant, panel, onPanelChange, openRightPanelSignal }: { children: React.ReactNode; toolbar?: React.ReactNode; assistant?: React.ReactNode; panel?: string; onPanelChange?(v: string): void; openRightPanelSignal?: number }) => (
    <>
      {void (h.shell = { panel, openRightPanelSignal })}
      {void (h.onPanelChange = onPanelChange ?? null)}
      {toolbar}
      <div data-testid="assistant-slot">{assistant}</div>
      {children}
    </>
  ),
}));
vi.mock("./AiChatPanel", () => ({ AiChatPanel: () => null }));
vi.mock("./GenerateDesignPanel", () => ({ GenerateDesignPanel: () => <div data-testid="generate-panel">Generate panel</div> }));
vi.mock("./useGenerateDesign", () => ({ useGenerateDesign: () => h.copyState }));
vi.mock("./CanvasEditor", () => ({ download: vi.fn(), isTyping: () => false, slugOf: (s: string) => s }));
vi.mock("./SlideRasterizer", () => ({ SlideRasterizer: () => null }));
vi.mock("./SlideNavigator", () => ({ SlideNavigator: () => null }));
vi.mock("./Toolbar", () => ({
  Toolbar: ({ canUndo, onUndo }: { canUndo: boolean; onUndo(): void }) => <button disabled={!canUndo} onClick={onUndo}>Undo</button>,
}));
vi.mock("./Inspector", () => ({ Inspector: () => null }));
vi.mock("./FieldsPanel", () => ({ FieldsPanel: () => null }));
vi.mock("./ReviewAction", () => ({ ReviewAction: () => null }));
vi.mock("./SaveDraftAction", () => ({ SaveDraftAction: () => null }));
vi.mock("./ExportMenu", () => ({ ExportMenu: () => null }));
vi.mock("./ExportDialog", () => ({ ExportDialog: () => null }));
vi.mock("./SaveStatus", () => ({ needsBanner: () => false, SaveBanner: () => null, SaveStatus: () => null }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: () => null }));

import { InstanceEditor } from "./InstanceEditor";
import type { CanvasEngine } from "./useCanvasBootstrap";

let real!: typeof import("posthive-canvas");
let engine!: CanvasEngine;

function FakeStage(props: { doc?: CanvasDocument; onSelect(id: string | null): void; onViewChange?(v: { x: number; y: number; scale: number }): void }) {
  const { onViewChange } = props;
  useEffect(() => onViewChange?.({ x: 0, y: 0, scale: 1 }), [onViewChange]);
  const text = props.doc?.nodes.find((n) => n.id === "t1");
  const photo = props.doc?.nodes.find((n) => n.id === "bg");
  return (
    <div data-testid="stage" data-title={text?.type === "text" ? text.text : ""} data-photo={photo?.type === "image" ? `${photo.assetId}|${photo.fit}|${photo.focalPoint ? `${photo.focalPoint.x},${photo.focalPoint.y}` : "none"}` : ""}>
      {["t1", "bg", "plain", "lock"].map((id) => (
        <button key={id} onClick={() => props.onSelect(id)}>{`select-${id}`}</button>
      ))}
      <button onClick={() => props.onSelect(null)}>select-none</button>
    </div>
  );
}

beforeEach(async () => {
  real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
  engine = { ...real, CanvasStage: FakeStage } as unknown as CanvasEngine;
  h.autosave = null;
  h.shell = null;
  h.onPanelChange = null;
  h.req.mockReset();
  h.save.mockReset().mockResolvedValue({ version: 2 });
  h.toAsset.mockReset().mockResolvedValue({ id: "a-1", width: 100, height: 100 });
  h.load.mockReset().mockResolvedValue(document.createElement("img"));
  h.noteUsage.mockReset();
  h.copyState = {
    post: {
      supportingAssets: [
        { url: "/uploads/a.png", name: "a.png", size: 10, type: "image/png" },
        { url: "/uploads/b.jpg", name: "b.jpg", size: 10, type: "image/jpeg" },
        { url: "/uploads/c.pdf", name: "c.pdf", size: 10, type: "application/pdf" },
      ],
    },
    postError: null,
    usage: null,
    noteUsage: h.noteUsage,
    readiness: {
      problems: [],
      slides: [{ slide: 1, fields: [{ field: "headline", binding: "field_headline", value: "Hello", length: 5, limit: 20, over: false, layers: [{ nodeId: "t1", name: "Title", maxChars: 20 }] }] }],
    },
  };
});
afterEach(cleanup);

const W = 400;
const H = 500;
const bgNode = (patch: Partial<ImageNode> = {}): ImageNode => ({
  ...real.createImage(real.createDocument(), { id: "old-asset", width: 10, height: 10 }),
  id: "bg", name: "Photo", x: 0, y: 0, width: W, height: H, rotation: 0, opacity: 1, permission: "image", fit: "cover", marketingBinding: "field_photo", ...patch,
});
const plainImage = (): ImageNode => bgNode({ id: "plain", name: "Logo", marketingBinding: undefined });
const lockNode = (): ImageNode => bgNode({ id: "lock", name: "Locked", marketingBinding: undefined, permission: "protected" });
const titleNode = (patch: Partial<TextNode> = {}): CanvasNode => ({ ...real.createText(real.createDocument()), id: "t1", name: "Title", text: "Hello", x: 10, y: 120, permission: "text", marketingBinding: "field_headline", maxChars: 20, ...patch });

function open(opts: { title?: Partial<TextNode>; bg?: Partial<ImageNode>; sources?: Record<string, string>; deck?: unknown } = {}) {
  const nodes: CanvasNode[] = [bgNode(opts.bg), plainImage(), lockNode(), titleNode(opts.title)];
  const instance = {
    id: "i1", name: "Spring", version: 1, createdAt: "", updatedAt: "", overrides: opts.deck ?? { schemaVersion: 2, format: "single", slides: 1, fields: [[]] },
    review: { latestReviewStatus: null, hasChangesSinceSubmitted: false, submissionNumber: null, submittedVersion: null, workingVersion: 1, submittedAt: null, latestReviewId: null, comment: null, decidedAt: null },
    submitted: null, baseRevision: { number: 3, createdAt: "" },
    document: { ...real.createDocument(), width: W, height: H, background: { color: "#abcdef" }, nodes },
    manifest: { schemaVersion: 1, fields: [{ nodeId: "bg", kind: "image" }, { nodeId: "plain", kind: "image" }, { nodeId: "t1", kind: "text" }] },
    ...(opts.sources ? { assetSources: opts.sources } : {}),
    images: new Map(), missing: [], badApiBase: false, noStorage: false,
  } as unknown as React.ComponentProps<typeof InstanceEditor>["instance"];
  return render(<InstanceEditor engine={engine} instance={instance} />);
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const stage = () => screen.getByTestId("stage");
const toolbar = () => screen.queryByRole("toolbar");
const slot = () => within(screen.getByTestId("assistant-slot"));
const answer = (action: string, results: string[], extra: Record<string, unknown> = {}) => ({ action, slide: 1, nodeId: "t1", limit: 20, results, usage: { used: 3, limit: 100, period: "2026-12", periodStart: "", periodEnd: "" }, ...extra });
/** The saved override of a layer is its whole new shape: everything but `keys` must be what the layer was. */
const savedNode = (id: string, original: CanvasNode, keys: string[]) => {
  const entry = h.autosave!.value.fields[0].find((e) => e.nodeId === id) as { node: Record<string, unknown> } | undefined;
  expect(entry).toBeDefined();
  const omit = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k) && k !== "height"));
  expect(omit(entry!.node)).toEqual(omit(original as unknown as Record<string, unknown>));
  return entry!.node;
};
const quota = { used: 100, limit: 100, period: "2026-12", periodStart: "", periodEnd: "" };

describe("the mini-toolbar", () => {
  it("shows Ask AI / Shorten / Rewrite on an editable text field only", async () => {
    open();
    expect(toolbar()).toBeNull();
    click("select-t1");
    const bar = await screen.findByRole("toolbar");
    expect(within(bar).getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(["Ask AI", "Shorten", "Rewrite"]);
  });

  it("shows Pick photo from post / Replace… on the Photo field only", async () => {
    open();
    click("select-bg");
    const bar = await screen.findByRole("toolbar");
    expect(within(bar).getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(["Pick photo from post", "Replace…"]);
  });

  it("is hidden for an image that is not the Photo field, a layer the design team kept closed and no selection", async () => {
    open();
    click("select-plain");
    expect(toolbar()).toBeNull();
    click("select-lock");
    expect(toolbar()).toBeNull();
    click("select-t1");
    await screen.findByRole("toolbar");
    click("select-none");
    expect(toolbar()).toBeNull();
  });

  it("Ask AI opens the Assistant tab in field mode and asks nothing", async () => {
    open();
    click("select-t1");
    click("Ask AI");
    expect(h.shell).toMatchObject({ panel: "assistant", openRightPanelSignal: 1 });
    expect(await slot().findByTestId("field-assistant")).toBeTruthy();
    expect(h.req).not.toHaveBeenCalled();
  });

  it("Shorten applies the one result at once, as ONE undo step, changing only the text", async () => {
    h.req.mockResolvedValue(answer("shorten_fit", ["Hi"]));
    open();
    click("select-t1");
    click("Shorten");
    await waitFor(() => expect(stage().dataset.title).toBe("Hi"));
    expect(h.req).toHaveBeenCalledWith({ instanceId: "i1", postId: "p1", instanceVersion: 1, slide: 1, nodeId: "t1", action: "shorten_fit", fromText: "Hello" }, expect.any(AbortSignal));
    expect(h.autosave!.value.fields[0]).toHaveLength(1);
    expect(savedNode("t1", titleNode(), ["text"]).text).toBe("Hi"); // nothing else of the layer moved
    expect(h.noteUsage).toHaveBeenCalledWith(expect.objectContaining({ used: 3, limit: 100 }));
    click("Undo");
    expect(stage().dataset.title).toBe("Hello");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true); // one step, no more
  });

  it("Shorten from the toolbar says why it failed and leaves the field as it is", async () => {
    h.req.mockRejectedValue(Object.assign(new Error("x"), { status: 422, data: { code: "TARGET_STALE" } }));
    open();
    click("select-t1");
    click("Shorten");
    expect((await screen.findByRole("alert")).textContent).toContain("changed");
    expect(stage().dataset.title).toBe("Hello");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("waits while a request runs: the buttons are off", async () => {
    h.req.mockReturnValue(new Promise(() => {}));
    open();
    click("select-t1");
    click("Shorten");
    await waitFor(() => expect((screen.getByRole("button", { name: "Shorten" }) as HTMLButtonElement).disabled).toBe(true));
    expect((screen.getByRole("button", { name: "Rewrite" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Rewrite opens field mode and asks for 3 alternatives that need a Use", async () => {
    h.req.mockResolvedValue(answer("alternatives", ["One", "Two", "Three"]));
    open();
    click("select-t1");
    click("Rewrite");
    expect(h.shell).toMatchObject({ panel: "assistant" });
    expect(await slot().findAllByRole("button", { name: "Use" })).toHaveLength(3);
    expect(h.req).toHaveBeenCalledWith(expect.objectContaining({ action: "alternatives" }), expect.any(AbortSignal));
    expect(stage().dataset.title).toBe("Hello"); // nothing before Use
  });
});

describe("the Field Assistant panel (text)", () => {
  const openPanel = () => {
    open();
    click("select-t1");
    click("Ask AI");
  };

  it("names the field, counts against its limit and says where the text came from", async () => {
    openPanel();
    const p = slot();
    expect(p.getByTestId("field-label").textContent).toBe("field_headline");
    expect(p.getByTestId("field-count").textContent).toBe("5 / 20");
    expect(p.getByText("From Copywriting · Slide 1, as written.")).toBeTruthy();
    expect(p.queryByText("Too long for this field. It will overflow the design.")).toBeNull();
    expect(p.getAllByRole("button").map((b) => b.textContent?.trim()).slice(0, 5)).toEqual(["Shorten to fit", "More formal", "More casual", "Translate to Bahasa", "3 alternatives"]);
    expect(p.getByPlaceholderText("Tell the AI how to change this field…")).toBeTruthy();
    expect(p.getByText("Asking about")).toBeTruthy();
  });

  it("warns when the text is over the limit, and drops the as-written note once it differs", () => {
    h.copyState = { ...h.copyState, readiness: { problems: [], slides: [{ slide: 1, fields: [{ field: "headline", binding: "field_headline", value: "Something else", length: 14, limit: 5, over: true, layers: [{ nodeId: "t1", name: "Title", maxChars: 5 }] }] }] } };
    open({ title: { text: "Hello world", maxChars: 5 } });
    click("select-t1");
    click("Ask AI");
    expect(slot().getByText("Too long for this field. It will overflow the design.")).toBeTruthy();
    expect(slot().getByTestId("field-count").textContent).toBe("11 / 5");
    expect(slot().queryByText(/as written/)).toBeNull();
  });

  it("shows Empty for an empty field and counts characters when it has no limit", () => {
    open({ title: { text: "", maxChars: undefined } });
    click("select-t1");
    click("Ask AI");
    expect(slot().getByText("Empty")).toBeTruthy();
    expect(slot().getByTestId("field-count").textContent).toBe("0 characters");
  });

  it("applies a quick change directly to the selected text only", async () => {
    h.req.mockResolvedValue(answer("formal", ["Good day"]));
    openPanel();
    fireEvent.click(slot().getByRole("button", { name: "More formal" }));
    await waitFor(() => expect(stage().dataset.title).toBe("Good day"));
    expect(savedNode("t1", titleNode(), ["text"]).text).toBe("Good day");
    expect(slot().queryByText(/as written/)).toBeNull();
  });

  it("an error leaves the field unchanged and is shown in the panel", async () => {
    h.req.mockRejectedValue(Object.assign(new Error("x"), { status: 422, data: { code: "EMPTY_FIELD" } }));
    openPanel();
    fireEvent.click(slot().getByRole("button", { name: "Translate to Bahasa" }));
    expect((await slot().findByText(/empty/i)).textContent).toContain("nothing to change");
    expect(stage().dataset.title).toBe("Hello");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a quota refusal gives the Studio its usage and applies nothing", async () => {
    h.req.mockRejectedValue(Object.assign(new Error("x"), { status: 429, data: { code: "AI_QUOTA_EXCEEDED", usage: quota } }));
    openPanel();
    fireEvent.click(slot().getByRole("button", { name: "More casual" }));
    await waitFor(() => expect(h.noteUsage).toHaveBeenCalledWith(quota));
    expect(stage().dataset.title).toBe("Hello");
  });

  it("an answer for another field is refused and nothing is applied", async () => {
    h.req.mockResolvedValue(answer("formal", ["Good day"], { nodeId: "other" }));
    openPanel();
    fireEvent.click(slot().getByRole("button", { name: "More formal" }));
    expect(await slot().findByText(/not what the page expected/)).toBeTruthy();
    expect(stage().dataset.title).toBe("Hello");
  });

  it("3 alternatives show their count and wait for Use; Use applies exactly one in one undo step", async () => {
    h.req.mockResolvedValue(answer("alternatives", ["One", "Second one", "Third"]));
    openPanel();
    fireEvent.click(slot().getByRole("button", { name: "3 alternatives" }));
    const uses = await slot().findAllByRole("button", { name: "Use" });
    expect(uses).toHaveLength(3);
    expect(slot().getByText("10 / 20")).toBeTruthy();
    expect(stage().dataset.title).toBe("Hello");
    fireEvent.click(uses[1]);
    expect(stage().dataset.title).toBe("Second one");
    expect(slot().queryByRole("button", { name: "Use" })).toBeNull();
    click("Undo");
    expect(stage().dataset.title).toBe("Hello");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a custom instruction is sent trimmed, its 1 to 3 results wait for Use", async () => {
    h.req.mockResolvedValue(answer("custom", ["Warm hello", "Hey"]));
    openPanel();
    const send = slot().getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(slot().getByPlaceholderText("Tell the AI how to change this field…"), { target: { value: "  warmer  " } });
    fireEvent.click(send);
    expect(await slot().findAllByRole("button", { name: "Use" })).toHaveLength(2);
    expect(h.req).toHaveBeenCalledWith(expect.objectContaining({ action: "custom", instruction: "warmer", fromText: "Hello" }), expect.any(AbortSignal));
    expect(stage().dataset.title).toBe("Hello");
    fireEvent.click(slot().getAllByRole("button", { name: "Use" })[0]);
    expect(stage().dataset.title).toBe("Warm hello");
  });

  it("drops the alternatives when the text changes underneath them", async () => {
    h.req.mockResolvedValue(answer("alternatives", ["One", "Two", "Three"]));
    openPanel();
    fireEvent.click(slot().getByRole("button", { name: "3 alternatives" }));
    await slot().findAllByRole("button", { name: "Use" });
    h.req.mockResolvedValue(answer("shorten_fit", ["Hi"]));
    click("Shorten");
    await waitFor(() => expect(stage().dataset.title).toBe("Hi"));
    expect(slot().queryByRole("button", { name: "Use" })).toBeNull();
  });

  it("whole design goes back to the design chat (Whole design scope); Generate stays one click away", async () => {
    openPanel();
    expect(slot().queryByTestId("design-chat")).toBeNull();
    fireEvent.click(slot().getByRole("button", { name: "whole design" }));
    expect(slot().getByTestId("design-chat")).toBeTruthy();
    expect(slot().getByText("Whole design")).toBeTruthy();
    expect(slot().queryByTestId("field-assistant")).toBeNull();
    fireEvent.click(slot().getByRole("button", { name: "Generate variants" }));
    expect(slot().getByTestId("generate-panel")).toBeTruthy();
  });

  it("selecting a field on the canvas while the Assistant tab is open: the chat narrows to it, the Generate view shows its assistant; with another tab nothing changes", async () => {
    open();
    click("select-t1");
    expect(slot().getByTestId("design-chat")).toBeTruthy(); // Properties tab: the stage selection alone changes nothing
    expect(slot().getByText("Whole design")).toBeTruthy();
    act(() => h.onPanelChange!("assistant"));
    click("select-none");
    click("select-t1");
    expect(slot().getByTestId("design-chat")).toBeTruthy(); // the chat stays; it is narrowed (Step 9 covers that in InstanceEditorChat.test.tsx)
    expect(slot().queryByTestId("field-assistant")).toBeNull();
    fireEvent.click(slot().getByRole("button", { name: "Generate variants" }));
    click("select-none");
    click("select-t1");
    expect(await slot().findByTestId("field-assistant")).toBeTruthy();
    click("select-none"); // no field: Generate again
    expect(slot().getByTestId("generate-panel")).toBeTruthy();
  });
});

describe("the Field Assistant panel (photo)", () => {
  const openPhotos = () => {
    open({ bg: { focalPoint: { x: 0.2, y: 0.3 } } });
    click("select-bg");
    click("Pick photo from post");
  };

  it("lists only the post's PNG/JPG photos and the crop note; no AI request", async () => {
    openPhotos();
    const p = slot();
    expect(p.getByTestId("field-label").textContent).toBe("field_photo");
    const list = await p.findByRole("list", { name: "Photos from this post" });
    expect(within(list).getAllByRole("img").map((i) => i.getAttribute("alt"))).toEqual(["a.png", "b.jpg"]);
    expect(p.getByText("The crop keeps the main subject in the frame.")).toBeTruthy();
    expect(p.getByText("Photos from this post")).toBeTruthy();
    expect(h.req).not.toHaveBeenCalled();
  });

  it("a click converts the photo through the post's bridge and changes only that layer's picture, in one undo step", async () => {
    openPhotos();
    fireEvent.click(await slot().findByRole("button", { name: "b.jpg" }));
    await waitFor(() => expect(stage().dataset.photo).toBe("a-1|contain|none"));
    expect(h.toAsset).toHaveBeenCalledWith("p1", "/uploads/b.jpg");
    expect(h.load).toHaveBeenCalledWith("a-1");
    // The whole layer is the override, but only its picture, fit and focal point differ from the revision's: frame, layout and binding are as they were.
    const node = savedNode("bg", bgNode({ focalPoint: { x: 0.2, y: 0.3 } }), ["assetId", "fit", "focalPoint"]);
    expect(node).toMatchObject({ assetId: "a-1", fit: "contain", marketingBinding: "field_photo" });
    expect(node.focalPoint ?? null).toBeNull();
    expect(h.req).not.toHaveBeenCalled();
    expect(stage().dataset.title).toBe("Hello");
    // the picked photo is marked as the current one
    expect(slot().getByRole("button", { name: "b.jpg" }).getAttribute("aria-pressed")).toBe("true");
    click("Undo");
    expect(stage().dataset.photo).toBe("old-asset|cover|0.2,0.3");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Replace… opens the same view; a failed conversion shows the error and keeps the photo", async () => {
    h.toAsset.mockRejectedValue(new Error("The photo could not be converted."));
    open();
    click("select-bg");
    click("Replace…");
    fireEvent.click(await slot().findByRole("button", { name: "a.png" }));
    expect(await slot().findByText("The photo could not be converted.")).toBeTruthy();
    expect(stage().dataset.photo).toBe("old-asset|cover|none");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a photo that cannot be drawn is not put on the layer", async () => {
    h.load.mockRejectedValue(new Error("The image could not be loaded."));
    openPhotos();
    fireEvent.click(await slot().findByRole("button", { name: "a.png" }));
    expect(await slot().findByText("The image could not be loaded.")).toBeTruthy();
    expect(stage().dataset.photo).toBe("old-asset|cover|0.2,0.3");
  });

  it("shows the current photo's filename and marks it when the server mapped the layer's photo", async () => {
    open({ bg: { focalPoint: { x: 0.2, y: 0.3 } }, sources: { "old-asset": "/uploads/a.png" } });
    click("select-bg");
    click("Pick photo from post");
    const p = slot();
    expect(await p.findByRole("list", { name: "Photos from this post" })).toBeTruthy();
    expect(p.getByText("a.png")).toBeTruthy();
    expect(p.getByRole("button", { name: "a.png" }).getAttribute("aria-pressed")).toBe("true");
    expect(p.getByRole("button", { name: "b.jpg" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("updates the filename and selected thumbnail, and Undo puts the previous photo back", async () => {
    open({ bg: { focalPoint: { x: 0.2, y: 0.3 } }, sources: { "old-asset": "/uploads/a.png" } });
    click("select-bg");
    click("Pick photo from post");
    const p = slot();
    fireEvent.click(await p.findByRole("button", { name: "b.jpg" }));
    await waitFor(() => expect(p.getByText("b.jpg")).toBeTruthy());
    expect(p.getByRole("button", { name: "b.jpg" }).getAttribute("aria-pressed")).toBe("true");
    expect(p.getByRole("button", { name: "a.png" }).getAttribute("aria-pressed")).toBe("false");
    click("Undo");
    expect(p.getByText("a.png")).toBeTruthy();
    expect(p.getByRole("button", { name: "a.png" }).getAttribute("aria-pressed")).toBe("true");
    expect(p.getByRole("button", { name: "b.jpg" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("saves the replaced photo through the existing autosave save callback, only for that layer", async () => {
    openPhotos();
    fireEvent.click(await slot().findByRole("button", { name: "b.jpg" }));
    await waitFor(() => expect(stage().dataset.photo).toBe("a-1|contain|none"));
    const deck = h.autosave!.value;
    expect(deck.fields[0].map((e) => e.nodeId)).toEqual(["bg"]);
    await h.autosave!.save("i1", 1, { doc: deck, name: "Spring" });
    expect(h.save).toHaveBeenCalledWith("i1", expect.objectContaining({ version: 1, name: "Spring", overrides: deck }));
  });

  it("changes only the selected slide's photo field in a multi-slide design", async () => {
    const otherSlide = { nodeId: "bg", node: { ...bgNode(), assetId: "other-asset" } };
    open({
      bg: { focalPoint: { x: 0.2, y: 0.3 } },
      sources: { "old-asset": "/uploads/a.png" },
      deck: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], [otherSlide]] },
    });
    click("select-bg");
    click("Pick photo from post");
    fireEvent.click(await slot().findByRole("button", { name: "b.jpg" }));
    await waitFor(() => expect(stage().dataset.photo).toBe("a-1|contain|none"));
    expect(h.autosave!.value.fields[0]).toHaveLength(1);
    expect(h.autosave!.value.fields[0][0].nodeId).toBe("bg");
    expect(h.autosave!.value.fields[1]).toEqual([otherSlide]);
  });
});
