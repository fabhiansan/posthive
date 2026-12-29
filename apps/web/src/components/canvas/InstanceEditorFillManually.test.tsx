// @vitest-environment jsdom
// "Fill manually" with the REAL shell and Inspector (real DOM focus): on a narrow screen the Properties sheet opens, and the visible
// Inspector in it, not the hidden desktop copy, ends up focused with the selected field's text selected. The engine is the real one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { CanvasDocument, CanvasNode } from "posthive-canvas";

const h = vi.hoisted(() => ({ copyState: {} as Record<string, unknown>, generate: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ warning: () => {}, error: () => {}, success: () => {} }) }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), editorFonts: () => ({}), ensureFonts: async () => {} }));
vi.mock("@/lib/aiGenerate", async (orig) => ({ ...(await orig<typeof import("@/lib/aiGenerate")>()), generateText: h.generate, generateImage: h.generate }));
vi.mock("@/lib/jobActions", async (orig) => ({ ...(await orig<typeof import("@/lib/jobActions")>()), fetchJob: vi.fn() }));
vi.mock("@/lib/review", async (orig) => ({ ...(await orig<typeof import("@/lib/review")>()), fetchSubmissionReview: vi.fn() }));
vi.mock("@/lib/submissions", () => ({ packSubmission: vi.fn(), reviewPlatforms: () => [], submissionRender: () => "png", submitContent: vi.fn() }));
vi.mock("@/lib/designExport", () => ({
  attachDesignExport: vi.fn(), designExportOf: () => null, discardDesignFile: vi.fn(), formatFromMime: () => "png", notifyDesignExportSaved: vi.fn(),
  previewPlan: () => ({ reusable: new Map(), render: [] }), slideHash: () => "hash", uploadDesignFile: vi.fn(),
}));
vi.mock("./useAutosave", () => ({
  useAutosave: () => ({ info: { state: "saved", dirty: false, savedAt: 1 }, retry: () => {}, reload: () => {}, flush: async () => true, saveNow: vi.fn(), version: 1, currentVersion: () => 1 }),
}));
vi.mock("./AiChatPanel", () => ({ AiChatPanel: () => null }));
vi.mock("./GenerateDesignPanel", () => ({ GenerateDesignPanel: () => <div>generate-panel</div> }));
vi.mock("./useGenerateDesign", () => ({ useGenerateDesign: () => h.copyState }));
vi.mock("./CanvasEditor", () => ({ download: vi.fn(), isTyping: () => false, slugOf: (s: string) => s }));
vi.mock("./SlideRasterizer", () => ({ SlideRasterizer: () => null }));
vi.mock("./SlideNavigator", () => ({ SlideNavigator: () => null }));
vi.mock("./Toolbar", () => ({ Toolbar: () => null }));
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

const mq = (matches: boolean) => ({ matches, media: "(max-width: 1023px)", onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }) as MediaQueryList;

beforeEach(async () => {
  real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
  engine = { ...real, CanvasStage: () => <div data-testid="stage" /> } as unknown as CanvasEngine;
  h.generate.mockReset();
  const layer = (nodeId: string) => ({ nodeId, name: nodeId, maxChars: null });
  const field = (name: string, id: string) => ({ field: name, value: "", length: 0, limit: null, over: false, layers: [layer(id)] });
  h.copyState = { readiness: { problems: [], slides: [{ slide: 1, fields: [field("headline", "c")] }, { slide: 2, fields: [field("headline", "a"), field("body", "b")] }] }, activeSlide: 1 };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const textNode = (id: string, text: string): CanvasNode => ({ ...real.createText(real.createDocument()), id, name: id, text, x: 10, y: 20, permission: "text" });

function open() {
  const doc: CanvasDocument = { ...real.createDocument(), width: 400, height: 500, nodes: [textNode("a", ""), textNode("b", ""), textNode("c", "Set")] };
  const instance = {
    id: "i1", name: "Spring", version: 1, createdAt: "", updatedAt: "",
    overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []] },
    review: { latestReviewStatus: null, hasChangesSinceSubmitted: false, submissionNumber: null, submittedVersion: null, workingVersion: 1, submittedAt: null, latestReviewId: null, comment: null, decidedAt: null },
    submitted: null, baseRevision: { number: 3, createdAt: "" }, document: doc,
    manifest: { schemaVersion: 1, fields: [{ nodeId: "a", kind: "text" }, { nodeId: "b", kind: "text" }, { nodeId: "c", kind: "text" }] },
    images: new Map(), missing: [], badApiBase: false, noStorage: false,
  } as unknown as React.ComponentProps<typeof InstanceEditor>["instance"];
  return render(<InstanceEditor engine={engine} instance={instance} />);
}

const fill = () => fireEvent.click(screen.getByRole("button", { name: "Fill manually" }));
const SHEET = "Properties, assistant and AI Generate";

describe("Fill manually", () => {
  it("narrow screen: opens the Properties sheet and focuses + selects the first empty field in the sheet's Inspector", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(() => mq(true));
    open();
    expect(screen.queryByRole("dialog")).toBeNull();
    fill();
    const dialog = await screen.findByRole("dialog", { name: SHEET });
    const box = within(dialog).getByLabelText("Text") as HTMLTextAreaElement;
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(within(dialog).getByRole("tab", { name: "Properties" }).getAttribute("aria-selected")).toBe("true");
    expect(h.generate).not.toHaveBeenCalled();
  });

  it("narrow screen with the sheet already open: focuses the field again for a new request", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(() => mq(true));
    open();
    fill();
    const dialog = await screen.findByRole("dialog", { name: SHEET });
    const box = within(dialog).getByLabelText("Text") as HTMLTextAreaElement;
    await waitFor(() => expect(document.activeElement).toBe(box));
    box.blur();
    // The open sheet is modal, so the banner behind it is hidden from the accessibility tree; click it anyway to prove a second request while open.
    fireEvent.click(screen.getByRole("button", { name: "Fill manually", hidden: true }));
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it("narrow screen: Generate with AI opens the Assistant tab and does not focus a text box", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(() => mq(true));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Generate with AI" }));
    const dialog = await screen.findByRole("dialog", { name: SHEET });
    expect(within(dialog).getByRole("tab", { name: "Assistant" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement?.tagName).not.toBe("TEXTAREA");
  });

  it("desktop: focuses the visible Inspector's text box at once and opens no sheet", () => {
    vi.spyOn(window, "matchMedia").mockImplementation(() => mq(false));
    open();
    fill();
    expect(screen.queryByRole("dialog")).toBeNull();
    const box = screen.getByLabelText("Text") as HTMLTextAreaElement;
    expect(document.activeElement).toBe(box);
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, 0]); // the field is empty, so nothing to highlight
  });
});
