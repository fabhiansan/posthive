// @vitest-environment jsdom
// Ask the Assistant (Studio Step 9) in Marketing's editor: the design chat of the Assistant tab, its scope, its history and the Apply / Skip / Apply all
// of each suggestion. The engine is the real one; the stage, the shell, the autosave and the Generate hook are stand-ins that expose what the editor
// hands them. The backend (`POST /ai/design-chat`) is mocked at `requestDesignChat`.
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanvasDocument, CanvasNode, TextNode } from "posthive-canvas";

const h = vi.hoisted(() => ({
  autosave: null as null | { value: { fields: Array<Array<Record<string, unknown>>> } },
  saveNow: vi.fn(),
  req: vi.fn(),
  noteUsage: vi.fn(),
  copyState: {} as Record<string, unknown>,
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
  loadAsset: vi.fn(),
  saveInstance: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/designChat", async (orig) => ({ ...(await orig<typeof import("@/lib/designChat")>()), requestDesignChat: h.req }));
vi.mock("@/lib/jobActions", async (orig) => ({ ...(await orig<typeof import("@/lib/jobActions")>()), fetchJob: vi.fn(() => new Promise(() => {})) }));
vi.mock("@/lib/review", async (orig) => ({ ...(await orig<typeof import("@/lib/review")>()), fetchSubmissionReview: vi.fn() }));
vi.mock("@/lib/submissions", () => ({ packSubmission: vi.fn(), reviewPlatforms: () => [], submissionRender: () => "png", submitContent: vi.fn() }));
vi.mock("@/lib/designExport", () => ({
  attachDesignExport: vi.fn(), designExportOf: () => null, discardDesignFile: vi.fn(), formatFromMime: () => "png", notifyDesignExportSaved: vi.fn(),
  previewPlan: () => ({ reusable: new Map(), render: [] }), slideHash: () => "hash", uploadDesignFile: vi.fn(),
}));
vi.mock("./useAutosave", () => ({
  useAutosave: (args: { value: { fields: Array<Array<Record<string, unknown>>> } }) => {
    h.autosave = args;
    return { info: { state: "saved", dirty: false, savedAt: 1 }, retry: () => {}, reload: () => {}, flush: async () => true, saveNow: h.saveNow, version: 1, currentVersion: () => 1 };
  },
}));
vi.mock("./StudioComments", () => ({ hasDesignComments: () => false, StudioComments: () => null, useStudioFeedback: () => ({ feedback: { state: "idle" }, retry: () => {} }) }));
vi.mock("./CanvasShell", () => ({
  CanvasShell: ({ children, toolbar, assistant, onPanelChange }: { children: React.ReactNode; toolbar?: React.ReactNode; assistant?: React.ReactNode; onPanelChange?(v: string): void }) => (
    <>
      {void (h.onPanelChange = onPanelChange ?? null)}
      {toolbar}
      <div data-testid="assistant-slot">{assistant}</div>
      {children}
    </>
  ),
}));
vi.mock("./AiChatPanel", () => ({ AiChatPanel: () => null }));
vi.mock("./GenerateDesignPanel", () => ({
  GenerateDesignPanel: ({ onChat }: { onChat?(): void }) => (
    <div data-testid="generate-panel">
      Generate panel <button onClick={onChat}>Chat about this design</button>
    </div>
  ),
}));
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
  const text = (id: string) => {
    const n = props.doc?.nodes.find((x) => x.id === id);
    return n?.type === "text" ? n.text : "";
  };
  return (
    <div data-testid="stage" data-title={text("t1")} data-body={text("t2")} data-lock={text("lock")}>
      {["t1", "t2", "lock"].map((id) => (
        <button key={id} onClick={() => props.onSelect(id)}>{`select-${id}`}</button>
      ))}
      <button onClick={() => props.onSelect(null)}>select-none</button>
    </div>
  );
}

const usage = (used: number, limit = 200) => ({ used, limit, period: "2026-12", periodStart: "", periodEnd: "" });

beforeEach(async () => {
  real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
  engine = { ...real, CanvasStage: FakeStage } as unknown as CanvasEngine;
  h.autosave = null;
  h.onPanelChange = null;
  h.req.mockReset();
  h.saveNow.mockReset().mockResolvedValue({ status: "saved" });
  h.noteUsage.mockReset();
  h.copyState = { post: null, postError: null, usage: null, noteUsage: h.noteUsage, readiness: null };
});
afterEach(cleanup);

const textNode = (id: string, name: string, text: string, y: number, patch: Partial<TextNode> = {}): CanvasNode => ({
  ...real.createText(real.createDocument()), id, name, text, x: 10, y, permission: "text", maxChars: 20, ...patch,
});

function open() {
  const nodes: CanvasNode[] = [
    textNode("t1", "Title", "Hello", 100, { marketingBinding: "field_headline" }),
    textNode("t2", "Body", "World body", 200, { marketingBinding: "field_body", maxChars: 30 }),
    textNode("lock", "Locked", "Locked text", 300, { permission: "protected" }),
  ];
  const instance = {
    id: "i1", name: "Spring", version: 1, createdAt: "", updatedAt: "", overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[]] },
    review: { latestReviewStatus: null, hasChangesSinceSubmitted: false, submissionNumber: null, submittedVersion: null, workingVersion: 1, submittedAt: null, latestReviewId: null, comment: null, decidedAt: null },
    submitted: null, baseRevision: { number: 3, createdAt: "" },
    document: { ...real.createDocument(), width: 400, height: 500, background: { color: "#abcdef" }, nodes },
    manifest: { schemaVersion: 1, fields: [{ nodeId: "t1", kind: "text" }, { nodeId: "t2", kind: "text" }] },
    images: new Map(), missing: [], badApiBase: false, noStorage: false,
  } as unknown as React.ComponentProps<typeof InstanceEditor>["instance"];
  const view = render(<InstanceEditor engine={engine} instance={instance} />);
  act(() => h.onPanelChange!("assistant"));
  return view;
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const stage = () => screen.getByTestId("stage");
const slot = () => within(screen.getByTestId("assistant-slot"));
const suggestion = (id: string, nodeId: string, field: string, before: string, after: string, limit: number | null = 20, slide = 1) => ({ id, slide, nodeId, field, before, after, limit });
const answer = (suggestions: ReturnType<typeof suggestion>[], message = "Here you go.", used = 48) => ({ message, suggestions, usage: usage(used) });
const TWO = [suggestion("s1", "t1", "field_headline", "Hello", "Safer lifts"), suggestion("s2", "t2", "field_body", "World body", "Gust alerts first", 30)];
const ask = async (text: string) => {
  fireEvent.change(slot().getByPlaceholderText("Ask the assistant…"), { target: { value: text } });
  click("Send");
  await slot().findByTestId("chat-answer");
};
const savedFields = () => h.autosave!.value.fields[0].map((e) => e.nodeId);

describe("the design chat (Assistant tab)", () => {
  it("is the Assistant tab's first view: heading, text, the three prompts, the composer and the footnote — and no usage number the server did not give", () => {
    open();
    expect(slot().getByRole("heading", { name: "Ask about this design" })).toBeTruthy();
    expect(slot().getByText("Change the tone, focus or language. You review every change before it lands on the canvas.")).toBeTruthy();
    expect(["Focus on safety", "Make a Bahasa version", "Check against caption"].map((n) => slot().getByRole("button", { name: n }))).toHaveLength(3);
    expect((slot().getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(slot().getByText("Changes only unlocked fields")).toBeTruthy();
    expect(slot().getByText("Whole design")).toBeTruthy();
    expect(slot().getByText("· select a field to narrow it")).toBeTruthy();
    expect(slot().queryByTestId("ai-usage")).toBeNull();
    expect(slot().queryByTestId("generate-panel")).toBeNull();
  });

  it("shows the server's own count", () => {
    h.copyState.usage = usage(47);
    open();
    expect(slot().getByTestId("ai-usage").textContent).toBe("47 of 200 used");
  });

  it("a quick prompt is sent as the message, with the design, the post, the saved version and the Whole design scope", async () => {
    h.req.mockResolvedValue(answer(TWO));
    open();
    click("Focus on safety");
    await slot().findByTestId("chat-answer");
    expect(h.req).toHaveBeenCalledWith(
      { instanceId: "i1", postId: "p1", instanceVersion: 1, scope: { kind: "design" }, messages: [{ role: "user", content: "Focus on safety" }] },
      expect.any(AbortSignal),
    );
    expect(slot().getByText("Focus on safety", { selector: "div" })).toBeTruthy();
    expect(h.noteUsage).toHaveBeenCalledWith(usage(48)); // the server's count after the answer
  });

  it("a typed message is trimmed and the earlier turns go with it", async () => {
    h.req.mockResolvedValue(answer([], "First answer."));
    open();
    await ask("  make it shorter  ");
    expect(h.req.mock.calls[0][0].messages).toEqual([{ role: "user", content: "make it shorter" }]);
    h.req.mockResolvedValue(answer([], "Second answer."));
    fireEvent.change(slot().getByPlaceholderText("Ask the assistant…"), { target: { value: "and warmer" } });
    click("Send");
    await slot().findByText("Second answer.");
    expect(h.req.mock.calls[1][0].messages).toEqual([
      { role: "user", content: "make it shorter" },
      { role: "assistant", content: "First answer." },
      { role: "user", content: "and warmer" },
    ]);
  });

  it("shows each suggestion as before → after and changes nothing on the canvas", async () => {
    h.req.mockResolvedValue(answer(TWO));
    open();
    await ask("safety");
    const cards = slot().getAllByTestId("chat-suggestion");
    expect(cards).toHaveLength(2);
    expect(within(cards[0]).getByText("field_headline")).toBeTruthy();
    expect(cards[0].querySelector("del")?.textContent).toBe("Hello");
    expect(cards[0].querySelector("ins")?.textContent).toBe("Safer lifts");
    expect(within(cards[0]).getByRole("button", { name: "Apply" })).toBeTruthy();
    expect(within(cards[0]).getByRole("button", { name: "Skip" })).toBeTruthy();
    expect(slot().getByRole("button", { name: "Apply all" })).toBeTruthy();
    expect(stage().dataset.title).toBe("Hello");
    expect(stage().dataset.body).toBe("World body");
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(savedFields()).toEqual([]);
  });
});

describe("the scope", () => {
  it("narrows to the field picked on the canvas (the chat stays), and whole design goes back", async () => {
    h.req.mockResolvedValue(answer([suggestion("s1", "t1", "field_headline", "Hello", "Hi")]));
    open();
    click("select-t1");
    expect(slot().getByTestId("design-chat")).toBeTruthy();
    expect(slot().queryByTestId("field-assistant")).toBeNull();
    expect(slot().queryByText("Whole design")).toBeNull();
    expect(slot().getByText("field_headline")).toBeTruthy();
    await ask("shorter");
    expect(h.req.mock.calls[0][0].scope).toEqual({ kind: "field", slide: 1, nodeId: "t1" });
    click("whole design");
    expect(slot().getByText("Whole design")).toBeTruthy();
    expect(slot().getByText("· select a field to narrow it")).toBeTruthy();
  });

  it("another field replaces it; a layer the design team kept closed or no selection does not", () => {
    open();
    click("select-t1");
    click("select-t2");
    expect(slot().getAllByText("field_body").length).toBeGreaterThan(0);
    click("select-lock");
    expect(slot().getAllByText("field_body").length).toBeGreaterThan(0);
    click("select-none"); // deselecting keeps the scope; whole design is the way back
    expect(slot().getAllByText("field_body").length).toBeGreaterThan(0);
  });

  it("does not narrow while another tab is open", () => {
    open();
    act(() => h.onPanelChange!("properties"));
    click("select-t1");
    act(() => h.onPanelChange!("assistant"));
    expect(slot().getByText("Whole design")).toBeTruthy();
  });

  it("an answer for another field than the one asked about is refused", async () => {
    h.req.mockResolvedValue(answer([suggestion("s2", "t2", "field_body", "World body", "x", 30)]));
    open();
    click("select-t1");
    fireEvent.change(slot().getByPlaceholderText("Ask the assistant…"), { target: { value: "hi" } });
    click("Send");
    expect(await slot().findByText("The answer from the server was not what the page expected. Try again.")).toBeTruthy();
    expect(slot().queryByTestId("chat-answer")).toBeNull();
  });
});

describe("the conversation", () => {
  it("is kept when the Assistant switches view, when another tab is used, and after the answers are applied or skipped", async () => {
    h.req.mockResolvedValue(answer(TWO, "Two ideas."));
    open();
    await ask("safety");
    click("Generate variants");
    expect(slot().getByTestId("generate-panel")).toBeTruthy();
    click("Chat about this design");
    expect(slot().getByText("Two ideas.")).toBeTruthy();
    act(() => h.onPanelChange!("properties"));
    act(() => h.onPanelChange!("assistant"));
    expect(slot().getByText("Two ideas.")).toBeTruthy();
    fireEvent.click(within(slot().getAllByTestId("chat-suggestion")[0]).getByRole("button", { name: "Skip" }));
    expect(slot().getByText("Two ideas.")).toBeTruthy();
    expect(slot().getAllByText("safety", { selector: "div" })).toHaveLength(1);
  });

  it("a failed question is not added to it and says why; a refusal for the quota carries the server's count", async () => {
    h.req.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 409, data: { code: "VERSION_CONFLICT" } }));
    open();
    fireEvent.change(slot().getByPlaceholderText("Ask the assistant…"), { target: { value: "hi" } });
    click("Send");
    expect(await slot().findByText("This design was changed somewhere else. Reload the latest version, then try again.")).toBeTruthy();
    expect(slot().queryByTestId("chat-answer")).toBeNull();
    expect((slot().getByPlaceholderText("Ask the assistant…") as HTMLTextAreaElement).value).toBe("hi"); // kept to send again
    expect(h.noteUsage).toHaveBeenLastCalledWith(null);
    h.req.mockRejectedValueOnce(Object.assign(new Error("x"), { status: 429, data: { code: "AI_QUOTA_EXCEEDED", usage: usage(200) } }));
    click("Send");
    await waitFor(() => expect(h.noteUsage).toHaveBeenLastCalledWith(usage(200)));
  });
});

describe("the usage limit", () => {
  it("turns Send and the prompts off with a clear message; the rest of the Assistant tab stays", () => {
    h.copyState.usage = usage(200);
    open();
    expect(slot().getByText(/You’ve used all 200 AI requests for this month/)).toBeTruthy();
    expect(slot().getByTestId("ai-usage").textContent).toBe("200 of 200 used");
    fireEvent.change(slot().getByPlaceholderText("Ask the assistant…"), { target: { value: "hi" } });
    expect((slot().getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect((slot().getByRole("button", { name: "Focus on safety" }) as HTMLButtonElement).disabled).toBe(true);
    click("Generate variants");
    expect(slot().getByTestId("generate-panel")).toBeTruthy();
    expect(h.req).not.toHaveBeenCalled();
  });
});

describe("Apply, Skip and Apply all", () => {
  it("Apply changes only that field, as one Undo step, and marks it Applied", async () => {
    h.req.mockResolvedValue(answer(TWO));
    open();
    await ask("safety");
    fireEvent.click(within(slot().getAllByTestId("chat-suggestion")[0]).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(stage().dataset.title).toBe("Safer lifts"));
    expect(stage().dataset.body).toBe("World body");
    expect(stage().dataset.lock).toBe("Locked text");
    expect(savedFields()).toEqual(["t1"]);
    expect(h.autosave!.value.fields[0][0]).toEqual({ nodeId: "t1", text: "Safer lifts" }); // text only: no style, position or binding
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    const cards = slot().getAllByTestId("chat-suggestion");
    expect(cards[0].dataset.status).toBe("applied");
    expect(within(cards[0]).getByText("Applied")).toBeTruthy();
    expect(cards[1].dataset.status).toBe("pending");
    expect(slot().queryByRole("button", { name: "Apply all" })).toBeNull(); // only one is left
    click("Undo");
    expect(stage().dataset.title).toBe("Hello");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true); // one step
  });

  it("Skip changes nothing, saves nothing and marks the suggestion skipped; the other one stays", async () => {
    h.req.mockResolvedValue(answer(TWO));
    open();
    await ask("safety");
    fireEvent.click(within(slot().getAllByTestId("chat-suggestion")[0]).getByRole("button", { name: "Skip" }));
    const cards = slot().getAllByTestId("chat-suggestion");
    expect(cards[0].dataset.status).toBe("skipped");
    expect(within(cards[0]).getByText("Skipped")).toBeTruthy();
    expect(cards[1].dataset.status).toBe("pending");
    expect(stage().dataset.title).toBe("Hello");
    expect(stage().dataset.body).toBe("World body");
    expect(h.saveNow).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Apply all changes every pending field in one step, one save and one Undo — and skips what was skipped", async () => {
    h.req.mockResolvedValue(answer([...TWO, suggestion("s3", "t1", "field_headline", "Hello", "Third")].slice(0, 2)));
    open();
    await ask("safety");
    click("Apply all");
    await waitFor(() => expect(stage().dataset.title).toBe("Safer lifts"));
    expect(stage().dataset.body).toBe("Gust alerts first");
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(savedFields().sort()).toEqual(["t1", "t2"]);
    expect(slot().getAllByTestId("chat-suggestion").map((c) => c.dataset.status)).toEqual(["applied", "applied"]);
    click("Undo");
    expect(stage().dataset.title).toBe("Hello");
    expect(stage().dataset.body).toBe("World body");
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Apply all leaves out a skipped suggestion", async () => {
    h.req.mockResolvedValue(answer([...TWO, suggestion("s3", "t1", "field_headline", "Hello", "Third")]));
    open();
    await ask("safety");
    fireEvent.click(within(slot().getAllByTestId("chat-suggestion")[2]).getByRole("button", { name: "Skip" }));
    click("Apply all");
    await waitFor(() => expect(stage().dataset.title).toBe("Safer lifts"));
    expect(slot().getAllByTestId("chat-suggestion").map((c) => c.dataset.status)).toEqual(["applied", "applied", "skipped"]);
  });

  it("Apply all is none when the save fails: the design is as it was, the suggestions stay pending and the reason shows", async () => {
    h.saveNow.mockResolvedValue({ status: "failed", message: "The save failed. Try again." });
    h.req.mockResolvedValue(answer(TWO));
    open();
    await ask("safety");
    click("Apply all");
    expect(await slot().findByText("The save failed. Try again.")).toBeTruthy();
    expect(stage().dataset.title).toBe("Hello");
    expect(stage().dataset.body).toBe("World body");
    expect(savedFields()).toEqual([]);
    expect(slot().getAllByTestId("chat-suggestion").map((c) => c.dataset.status)).toEqual(["pending", "pending"]);
    expect((screen.getByRole("button", { name: "Undo" }) as HTMLButtonElement).disabled).toBe(true);
    // and it can be tried again
    h.saveNow.mockResolvedValue({ status: "saved" });
    click("Apply all");
    await waitFor(() => expect(stage().dataset.title).toBe("Safer lifts"));
  });

  it("Apply all is none when one text is over its field's limit (the other is not applied either)", async () => {
    h.req.mockResolvedValue(answer([suggestion("s1", "t1", "field_headline", "Hello", "This headline is far too long", null), suggestion("s2", "t2", "field_body", "World body", "Gust alerts first", 30)]));
    open();
    await ask("safety");
    click("Apply all");
    expect(await slot().findByText(/over the limit of field_headline/)).toBeTruthy();
    expect(stage().dataset.body).toBe("World body");
    expect(h.saveNow).not.toHaveBeenCalled();
    expect(slot().getAllByTestId("chat-suggestion").map((c) => c.dataset.status)).toEqual(["pending", "pending"]);
  });

  it("refuses a suggestion whose field changed since it was made (nothing is applied)", async () => {
    h.req.mockResolvedValueOnce(answer([suggestion("s1", "t1", "field_headline", "Hello", "First")], "One."));
    h.req.mockResolvedValueOnce(answer([suggestion("s1", "t1", "field_headline", "Hello", "Second")], "Two."));
    open();
    await ask("one");
    fireEvent.change(slot().getByPlaceholderText("Ask the assistant…"), { target: { value: "two" } });
    click("Send");
    await slot().findByText("Two.");
    const [first, second] = slot().getAllByTestId("chat-suggestion");
    fireEvent.click(within(first).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(stage().dataset.title).toBe("First"));
    fireEvent.click(within(second).getByRole("button", { name: "Apply" }));
    expect(await slot().findByText(/field_headline changed after this suggestion was made/)).toBeTruthy();
    expect(stage().dataset.title).toBe("First");
    expect(h.saveNow).toHaveBeenCalledTimes(1);
    expect(slot().getAllByTestId("chat-suggestion")[1].dataset.status).toBe("pending");
  });

  it("never applies to a layer the design team kept closed", async () => {
    h.req.mockResolvedValue(answer([suggestion("s1", "lock", "lock", "Locked text", "Changed", null)]));
    open();
    await ask("safety");
    fireEvent.click(within(slot().getByTestId("chat-suggestion")).getByRole("button", { name: "Apply" }));
    expect(await slot().findByText(/can't be changed by the assistant/)).toBeTruthy();
    expect(stage().dataset.lock).toBe("Locked text");
    expect(h.saveNow).not.toHaveBeenCalled();
  });
});
