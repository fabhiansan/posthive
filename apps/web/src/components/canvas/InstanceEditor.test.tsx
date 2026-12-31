// @vitest-environment jsdom
// Reopen in Studio from the revision page: the Comments tab (the Admin's feedback, read only, per slide) and Finish Editing
// (save + attach, then back to the revision page; never a submit). The engine, the stage and the panels are stand-ins.
import { useEffect } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanvasDocument } from "posthive-canvas";

const h = vi.hoisted(() => ({
  search: new URLSearchParams(),
  push: vi.fn(),
  flush: vi.fn(async () => true),
  fetchJob: vi.fn(),
  review: vi.fn(),
  attach: vi.fn(),
  saveRevision: vi.fn(),
  upload: vi.fn(),
  submit: vi.fn(),
  draw: vi.fn(),
  generate: vi.fn(),
  genImage: vi.fn(),
  inspector: null as null | { onTextSelection?(r: { layerId: string; start: number; end: number; text: string } | null): void },
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }), useSearchParams: () => h.search }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), editorFonts: () => ({}), ensureFonts: async () => {}, saveRevisionStudio: h.saveRevision }));
vi.mock("@/lib/jobActions", async (orig) => ({ ...(await orig<typeof import("@/lib/jobActions")>()), fetchJob: h.fetchJob }));
vi.mock("@/lib/aiGenerate", async (orig) => ({ ...(await orig<typeof import("@/lib/aiGenerate")>()), generateText: h.generate, generateImage: h.genImage }));
vi.mock("@/lib/generateDesign", async (orig) => ({ ...(await orig<typeof import("@/lib/generateDesign")>()), getAiUsage: async () => { throw new Error("no usage in these tests"); } }));
vi.mock("@/lib/review", async (orig) => ({ ...(await orig<typeof import("@/lib/review")>()), fetchSubmissionReview: h.review }));
vi.mock("@/lib/submissions", () => ({ packSubmission: vi.fn(), reviewPlatforms: () => [], submissionRender: () => "png", submitContent: h.submit }));
vi.mock("@/lib/designExport", () => ({
  attachDesignExport: h.attach,
  designExportOf: () => null,
  discardDesignFile: vi.fn(),
  formatFromMime: () => "png",
  notifyDesignExportSaved: vi.fn(),
  previewPlan: (_prev: unknown, slides: unknown[]) => ({ reusable: new Map(), render: slides.map((_, i) => i) }),
  slideHash: (d: unknown) => JSON.stringify(d),
  uploadDesignFile: h.upload,
}));
vi.mock("./useAutosave", () => ({
  useAutosave: () => ({ info: { state: "saved", dirty: false, savedAt: 1 }, retry: () => {}, reload: () => {}, flush: h.flush, version: 1, currentVersion: () => 1 }),
}));
vi.mock("./AiChatPanel", () => ({ AiChatPanel: () => <div>assistant</div> }));
vi.mock("./CanvasEditor", () => ({ download: vi.fn(), isTyping: () => false, slugOf: (s: string) => s }));
vi.mock("./SlideRasterizer", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return { SlideRasterizer: forwardRef((_p: unknown, ref) => (useImperativeHandle(ref, () => ({ draw: h.draw })), null)) };
});
vi.mock("./SlideNavigator", () => ({
  SlideNavigator: ({ slides, onSelect }: { slides: unknown[]; onSelect(i: number): void }) => (
    <div>{slides.map((_, i) => <button key={i} onClick={() => onSelect(i)}>{`go ${i + 1}`}</button>)}</div>
  ),
}));
vi.mock("./Toolbar", () => ({ Toolbar: ({ onAdd }: { onAdd(type: string): void }) => <button onClick={() => onAdd("text")}>add text</button> }));
vi.mock("./Inspector", () => ({ Inspector: (p: unknown) => { h.inspector = p as typeof h.inspector; return null; } }));
vi.mock("./FieldsPanel", () => ({ FieldsPanel: () => null }));
vi.mock("./ReviewAction", () => ({ ReviewAction: () => null }));
vi.mock("./SaveDraftAction", () => ({ SaveDraftAction: () => null }));
vi.mock("./ExportMenu", () => ({ ExportMenu: () => null }));
vi.mock("./ExportDialog", () => ({ ExportDialog: () => null }));
vi.mock("./SaveStatus", () => ({ needsBanner: () => false, SaveBanner: () => null, SaveStatus: () => null }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: () => null }));

import { InstanceEditor } from "./InstanceEditor";
import type { CanvasEngine } from "./useCanvasBootstrap";

class ExportError extends Error {}
const STAGE_VIEW = { scale: 1, x: 10, y: 20 };
function FakeStage({ onViewChange }: { onViewChange?: (view: typeof STAGE_VIEW) => void }) {
  useEffect(() => {
    onViewChange?.(STAGE_VIEW);
  }, [onViewChange]);
  return <span data-testid="stage" />;
}
const doc: CanvasDocument = { schemaVersion: 1, width: 100, height: 100, background: { color: "#fff" }, nodes: [] };
const engine = {
  CanvasStage: FakeStage,
  applyOverrides: (d: CanvasDocument) => d,
  nodeById: () => undefined,
  sameOverrides: () => true,
  createHistory: (present: unknown) => ({ present }),
  commit: (_h: unknown, present: unknown) => ({ present }),
  createText: () => ({ id: "n9", type: "text", name: "Text", x: 1, y: 1, width: 10, height: 10, text: "new" }),
  canAdd: () => null,
  textRoom: () => 0,
  canUndo: () => false,
  canRedo: () => false,
  ExportError,
  LIMITS: { designName: { max: 80 }, nodeName: { max: 80 } },
} as unknown as CanvasEngine;

const review = { latestReviewStatus: null, hasChangesSinceSubmitted: false, submissionNumber: null, submittedVersion: null, workingVersion: 1, submittedAt: null, latestReviewId: null, comment: null, decidedAt: null };
const instance = {
  id: "i1",
  name: "Spring",
  version: 1,
  createdAt: "",
  updatedAt: "",
  overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []] },
  review,
  submitted: null,
  baseRevision: { number: 3, createdAt: "" },
  document: doc,
  manifest: { schemaVersion: 1, fields: [] },
  images: new Map(),
  missing: [],
  badApiBase: false,
  noStorage: false,
} as unknown as React.ComponentProps<typeof InstanceEditor>["instance"];

const REVISION = "/jobs/p1/revision";
const comment = (id: string, position: number, body: string, categories: string[], patch: Record<string, unknown> = {}) => ({
  id, targetId: `t${position}`, position, body, categories, authorName: "Admin Ana", createdAt: "", ...patch,
});
// The API's public targets: the verified Canvas slide of each position when the submission was made (slide 1 was `sa`, slide 2 `sb`).
const target = (id: string, position: number, slideId: string | null, patch: Record<string, unknown> = {}) => ({
  id, position, kind: "image", mediaUrl: `/u/${position}.png`, posterUrl: null, width: 100, height: 100, slideId, ...patch,
});
const targets = [target("t1", 1, "sa"), target("t2", 2, "sb")];
const pin = (id: string, position: number, body: string, anchorX: number | null, anchorY: number | null, patch: Record<string, unknown> = {}) =>
  comment(id, position, body, ["design"], { anchorX, anchorY, ...patch });
const spatialReview = () => ({
  submission: { note: null },
  targets: [
    target("t1", 1, "sa"),
    target("t2", 2, "sb"),
    target("t3", 2, "gone"),
    target("t4", 1, "sa", { width: 200, height: 100 }),
  ],
  comments: [
    pin("p1", 1, "Pin one", 0.25, 0.6),
    pin("p2", 1, "Pin two", 0.75, 0.3),
    pin("ovA", 1, "Overlap A", 0.5, 0.5),
    pin("ovB", 1, "Overlap B", 0.5, 0.5),
    pin("plain", 1, "Plain one", null, null),
    pin("pB", 2, "Slide two pin", 0.4, 0.5),
    pin("removed", 2, "Removed pin", 0.5, 0.5, { targetId: "t3" }),
    pin("mismatch", 1, "Mismatch pin", 0.5, 0.5, { targetId: "t4" }),
    pin("legacy", 3, "Legacy pin", 0.5, 0.5, { targetId: "missing" }),
  ],
});
const job = (extra: Record<string, unknown> = {}) => ({ id: "p1", status: "draft", approvalStatus: "rejected", content: "{}", targets: [], submissions: [{ id: "s2", status: "changes_requested" }, { id: "s1", status: "changes_requested" }], ...extra });

function open(search: string, backHref?: string, slideIds = ["sa", "sb"]) {
  h.search = new URLSearchParams(search);
  const deck = { ...instance.overrides, slideIds };
  return render(<InstanceEditor engine={engine} instance={{ ...instance, overrides: deck }} backHref={backHref} />);
}
const openRevision = () => open("post=p1", REVISION);
// The tab shows only once the feedback has loaded and holds at least one Admin design comment.
const commentsTab = () => screen.findByRole("tab", { name: "Comments" });
const expectNoCommentsTab = async () => {
  await waitFor(() => expect(h.fetchJob).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 50)); // let the feedback settle
  expect(screen.queryByRole("tab", { name: "Comments" })).toBeNull();
  expect(screen.getAllByRole("tab")).toHaveLength(3); // Properties, Assistant, AI Generate
  expect(screen.queryByRole("button", { name: /Hide Comments|Show Comments/ })).toBeNull();
};

beforeEach(() => {
  h.push.mockReset();
  h.flush.mockReset().mockResolvedValue(true);
  h.fetchJob.mockReset().mockResolvedValue(job());
  h.review.mockReset().mockResolvedValue({
    submission: { note: "Please fix the text" },
    targets,
    comments: [comment("c1", 1, "Title typo", ["text_data"]), comment("c2", 1, "Logo too small", ["design"]), comment("c3", 2, "Both wrong", ["design", "text_data"])],
  });
  h.attach.mockReset().mockResolvedValue({});
  h.saveRevision.mockReset().mockResolvedValue({ mediaUrls: [] });
  h.upload.mockReset().mockResolvedValue({ url: "/u/1.png", mimeType: "image/png" });
  h.submit.mockReset();
  h.draw.mockReset().mockImplementation(async (indices: number[]) => new Map(indices.map((i) => [i, new Blob(["x"])])));
  Object.values(h.toast).forEach((f) => f.mockReset());
});
afterEach(cleanup);

describe("Comments tab", () => {
  it("sits beside Assistant, and Assistant still works", async () => {
    openRevision();
    await commentsTab();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim())).toEqual(["Properties", "Assistant", "AI Generate", "Comments"]);
    await userEvent.click(screen.getByRole("tab", { name: "Assistant" }));
    // Marketing's Assistant tab is the design chat first (the placeholder is not shown); Generate the design is one click away
    expect(screen.getByTestId("design-chat")).toBeTruthy();
    expect(screen.queryByText("assistant")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Generate variants" }));
    expect(screen.getByTestId("generate-design")).toBeTruthy();
  });

  const group = (n: number) => screen.getByRole("region", { name: `Slide ${n}` });

  it("shows every slide's comments together under Slide N, with red category labels, whatever slide is on screen", async () => {
    openRevision();
    await userEvent.click(await commentsTab());
    expect(await screen.findByText("Title typo")).toBeTruthy();
    expect(screen.getByText("Please fix the text")).toBeTruthy(); // the submission's note stays on top
    expect(within(group(1)).getByText("Title typo")).toBeTruthy();
    expect(within(group(1)).getByText("Logo too small")).toBeTruthy();
    expect(within(group(2)).getByText("Both wrong")).toBeTruthy(); // slide 2's comments are there while slide 1 is on screen
    expect(within(group(1)).queryByText("Both wrong")).toBeNull();
    expect(within(screen.getByText("Title typo").closest("li")!).getByText("Text / data").className).toContain("text-red-600");
    expect(within(screen.getByText("Logo too small").closest("li")!).getByText("Design")).toBeTruthy();
    const both = screen.getByText("Both wrong").closest("li")!;
    expect(within(both).getAllByRole("listitem").map((l) => l.textContent)).toEqual(["Text / data", "Design"]); // both, canonical order
  });

  it("marks the slide on screen, and a click on a group (its heading or a comment) opens that slide", async () => {
    openRevision();
    await userEvent.click(await commentsTab());
    await screen.findByText("Title typo");
    expect(group(1).getAttribute("aria-current")).toBe("true");
    expect(group(2).getAttribute("aria-current")).toBeNull();

    await userEvent.click(screen.getByText("Both wrong")); // a comment of slide 2
    expect(group(2).getAttribute("aria-current")).toBe("true");
    expect(group(1).getAttribute("aria-current")).toBeNull();
    expect(screen.getByText("Title typo")).toBeTruthy(); // nothing is hidden by the move

    await userEvent.click(within(group(1)).getByRole("button", { name: "Slide 1" })); // the heading
    expect(group(1).getAttribute("aria-current")).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "go 2" })); // the navigator moves the mark too
    expect(group(2).getAttribute("aria-current")).toBe("true");
  });

  it("places a comment by its verified slide id, so a reordered deck shows it on the slide it was written for", async () => {
    open("post=p1", REVISION, ["sb", "sa"]); // the two slides swapped since the rejection (sa was slide 1)
    await userEvent.click(await commentsTab());
    await screen.findByText("Title typo");
    expect(within(group(1)).getByText("Both wrong")).toBeTruthy(); // sb is slide 1 now, though its target said position 2
    expect(within(group(2)).getByText("Title typo")).toBeTruthy();
    expect(within(group(2)).getByText("Logo too small")).toBeTruthy();
    expect(group(1).getAttribute("aria-current")).toBe("true"); // slide 1 on screen is sb

    await userEvent.click(screen.getByText("Title typo")); // sa: now the second slide
    expect(group(2).getAttribute("aria-current")).toBe("true");
    expect(group(1).getAttribute("aria-current")).toBeNull();
    await userEvent.click(screen.getByText("Both wrong"));
    expect(group(1).getAttribute("aria-current")).toBe("true");
  });

  it("a comment of a deleted slide stays in its own group, marked removed: never merged into a slide, never clickable", async () => {
    open("post=p1", REVISION, ["sa", "sc"]); // sb (written as slide 2) was deleted and a new slide sc took its place
    await userEvent.click(await commentsTab());
    await screen.findByText("Both wrong");
    const removed = screen.getByRole("region", { name: "Slide 2 (removed)" });
    expect(within(removed).getByText("Both wrong")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Slide 2" })).toBeNull(); // the new slide 2 got none of it
    expect(within(removed).queryByRole("button", { name: /^Slide/ })).toBeNull(); // no navigation heading; the comment item itself is a selection button

    await userEvent.click(screen.getByRole("button", { name: "go 2" }));
    expect(group(1).getAttribute("aria-current")).toBeNull();
    await userEvent.click(screen.getByText("Both wrong"));
    expect(group(1).getAttribute("aria-current")).toBeNull(); // nothing moved, nothing marked
    expect(removed.getAttribute("aria-current")).toBeNull();
  });

  describe("a target with no slide id (legacy): never mapped to a current slide by position", () => {
    const legacyReview = () =>
      h.review.mockResolvedValue({
        submission: { note: null },
        targets: [],
        comments: [comment("c1", 1, "First", ["design"]), comment("c2", 2, "Second", ["design"]), comment("c9", 5, "Gone slide", ["design"])],
      });
    const legacy = (n: number) => screen.getByRole("region", { name: `Slide ${n} (legacy mapping unavailable)` });

    async function expectReadOnlyLegacy() {
      for (const n of [1, 2, 5]) {
        const g = legacy(n);
        expect(within(g).queryByRole("button", { name: /^Slide/ })).toBeNull(); // no navigation heading
        expect(g.getAttribute("aria-current")).toBeNull();
      }
      expect(screen.queryByRole("region", { name: /\(removed\)/ })).toBeNull(); // not called removed
      expect(screen.queryByRole("region", { name: /^Slide \d$/ })).toBeNull(); // none lands on a current slide
      await userEvent.click(screen.getByRole("button", { name: "go 2" }));
      for (const text of ["First", "Second", "Gone slide"]) {
        await userEvent.click(screen.getByText(text)); // a click opens nothing and marks nothing
        for (const n of [1, 2, 5]) expect(legacy(n).getAttribute("aria-current")).toBeNull();
      }
    }

    it("an unchanged deck: all stay visible and read only, none clickable or active", async () => {
      legacyReview();
      openRevision();
      await userEvent.click(await commentsTab());
      await screen.findByText("Gone slide");
      await expectReadOnlyLegacy();
    });

    it("a reordered deck: the same, whatever the new order", async () => {
      legacyReview();
      open("post=p1", REVISION, ["sb", "sa"]);
      await userEvent.click(await commentsTab());
      await screen.findByText("Gone slide");
      await expectReadOnlyLegacy();
    });

    it("the original slide no longer exists (a one-slide deck, a position past it): still visible, never called removed", async () => {
      legacyReview();
      open("post=p1", REVISION, ["sz"]);
      await userEvent.click(await commentsTab());
      await screen.findByText("Gone slide");
      expect(within(legacy(5)).getByText("Gone slide")).toBeTruthy();
      expect(within(legacy(2)).getByText("Second")).toBeTruthy();
      expect(screen.queryByRole("region", { name: /\(removed\)/ })).toBeNull();
    });

    it("never merged with a verified comment of the same position, which keeps its own live group", async () => {
      h.review.mockResolvedValue({
        submission: { note: null },
        targets: [{ id: "t1", position: 1, slideId: "sa" }], // t2 has no slide id
        comments: [comment("c1", 1, "Verified", ["design"]), comment("c2", 2, "Old two", ["design"]), { ...comment("c3", 1, "Old one", ["design"]), targetId: "tx" }],
      });
      open("post=p1", REVISION, ["sb", "sa"]); // reordered: sa is slide 2 now
      await userEvent.click(await commentsTab());
      await screen.findByText("Verified");
      expect(within(group(2)).getByText("Verified")).toBeTruthy();
      expect(within(group(2)).queryByText("Old one")).toBeNull();
      expect(within(legacy(1)).getByText("Old one")).toBeTruthy();
      expect(within(legacy(2)).getByText("Old two")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Slide 1" })).toBeNull(); // nothing was put on slide 1 by position
      await userEvent.click(screen.getByText("Old one"));
      expect(group(2).getAttribute("aria-current")).toBeNull();
    });
  });

  it("a verified comment follows its slide id through a reorder and a deletion together", async () => {
    // sa was slide 1, sb slide 2; now sb moved first, sa was deleted and sc added
    open("post=p1", REVISION, ["sb", "sc"]);
    await userEvent.click(await commentsTab());
    await screen.findByText("Both wrong");
    expect(within(group(1)).getByText("Both wrong")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Slide 1 (removed)" })).getByText("Title typo")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Slide 2" })).toBeNull();
  });

  it("asks for the newest changes-requested submission's review, read only", async () => {
    openRevision();
    await userEvent.click(await commentsTab());
    await screen.findByText("Title typo");
    expect(h.fetchJob).toHaveBeenCalledWith("p1");
    expect(h.review).toHaveBeenCalledTimes(1);
    expect(h.review).toHaveBeenCalledWith("p1", "s2");
    const panel = group(1).closest<HTMLElement>("[role=tabpanel]")!;
    expect(within(panel).queryByRole("textbox")).toBeNull();
    // Only slide headings and read-only comment selection buttons: no reply, send, edit or delete.
    expect(within(panel).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "Slide 1",
      "Comment by Admin Ana: Title typo; Categories: Text / data",
      "Comment by Admin Ana: Logo too small; Categories: Design",
      "Slide 2",
      "Comment by Admin Ana: Both wrong; Categories: Text / data, Design",
    ]);
    expect(within(panel).queryByRole("button", { name: /Reply|Resolve|Delete|Edit|Remove/i })).toBeNull();
  });

  it("is hidden when there is only a general note, only suggestions, or no comments at all", async () => {
    h.review.mockResolvedValue({ submission: { note: "Only a note" }, comments: [] });
    const { unmount } = openRevision();
    await expectNoCommentsTab();
    unmount();
    h.review.mockResolvedValue({ submission: { note: null, generalNote: null, textSuggestions: { title: "New title" } }, targets, comments: [] });
    openRevision();
    await expectNoCommentsTab();
  });

  it("shows for a post whose only comments are legacy (no slide id) or of a removed slide", async () => {
    h.review.mockResolvedValue({ submission: { note: null }, targets: [], comments: [comment("c1", 1, "Legacy one", ["design"])] });
    const { unmount } = openRevision();
    await commentsTab();
    unmount();
    cleanup();
    h.review.mockResolvedValue({ submission: { note: null }, targets, comments: [comment("c3", 2, "Gone", ["design"])] });
    open("post=p1", REVISION, ["sa", "sc"]);
    await commentsTab();
  });

  describe("the Admin note follows the Revision page's rule", () => {
    const two = [comment("c1", 1, "Align", ["design"]), comment("c2", 2, "Fix", ["design"])];
    const rollup = "Slide 1 [Design]: Align\nSlide 2 [Design]: Fix";
    const adminNote = () => screen.queryByRole("region", { name: "Admin note" });
    const openTab = async () => {
      openRevision();
      await userEvent.click(await commentsTab());
      await screen.findByText("Align");
    };

    it("a structured rejection with no general note shows its comments and no Admin note (never the roll-up or the post's note)", async () => {
      h.fetchJob.mockResolvedValue(job({ reviewNote: "Job note" }));
      h.review.mockResolvedValue({ submission: { note: rollup, revisionCategories: ["design"], generalNote: null, textSuggestions: null }, targets, comments: two });
      await openTab();
      expect(adminNote()).toBeNull();
      expect(screen.queryByText(/Job note/)).toBeNull();
      expect(within(group(1)).getByText("Align")).toBeTruthy();
      expect(within(group(2)).getByText("Fix")).toBeTruthy();
    });

    it("a structured rejection shows its general note, not the roll-up", async () => {
      h.review.mockResolvedValue({ submission: { note: rollup, revisionCategories: ["design"], generalNote: " Overall: tighten it ", textSuggestions: null }, targets, comments: two });
      await openTab();
      expect(within(adminNote()!).getByText("Overall: tighten it")).toBeTruthy();
      expect(screen.queryByText(/Slide 1 \[Design\]/)).toBeNull();
    });

    it("a legacy rejection whose note is the generated roll-up hides it, and does not fall back to the post's note", async () => {
      h.fetchJob.mockResolvedValue(job({ reviewNote: "Job note" }));
      h.review.mockResolvedValue({ submission: { note: rollup }, targets, comments: two });
      await openTab();
      expect(adminNote()).toBeNull();
      expect(screen.queryByText(/Job note/)).toBeNull();
    });

    it("a legacy rejection with an explicit note that is not a roll-up shows it", async () => {
      h.review.mockResolvedValue({ submission: { note: "Please redo the cover" }, targets, comments: two });
      await openTab();
      expect(within(adminNote()!).getByText("Please redo the cover")).toBeTruthy();
    });
  });

  it("an older rejection with only a note has no Comments tab", async () => {
    h.fetchJob.mockResolvedValue(job({ submissions: [], reviewNote: "Old note" }));
    openRevision();
    await expectNoCommentsTab();
    expect(h.review).not.toHaveBeenCalled();
  });

  it("a failure to load shows no tab and no toast", async () => {
    h.fetchJob.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
    openRevision();
    await expectNoCommentsTab();
    expect(h.toast.error).not.toHaveBeenCalled();
  });

  it("403 and 404 are quiet: no tab", async () => {
    h.review.mockRejectedValue(Object.assign(new Error("no"), { status: 403 }));
    openRevision();
    await expectNoCommentsTab();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is absent and fetches nothing without a post", () => {
    open("");
    expect(screen.queryByRole("tab", { name: "Comments" })).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(3); // Properties, Assistant, AI Generate
    expect(h.fetchJob).not.toHaveBeenCalled();
    expect(h.review).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Finish Editing/ })).toBeNull();
  });

  describe("spatial pin overlays and Hide / Show Comments", () => {
    const overlayPin = (label: string) => screen.getByRole("button", { name: label });
    const waitOverlay = () => screen.findByRole("button", { name: /Pin 1 of 4 on Slide 1/ });
    const suffix = "; Categories: Design";
    const sidebarName = (name: string) => `${name}${suffix}`;
    const openComments = async () => {
      await userEvent.click(await commentsTab());
      await screen.findByRole("button", { name: sidebarName("Pin 1, comment by Admin Ana: Pin one") });
    };

    it("renders mapped pins on the active slide with host-pixel coordinates, and keeps every comment readable", async () => {
      h.review.mockResolvedValue(spatialReview());
      openRevision();
      const p1 = await waitOverlay();
      const pins = screen.getAllByRole("button", { name: /^Pin \d+ of 4 on Slide 1/ });
      expect(pins).toHaveLength(4);
      expect(pins.map((p) => p.getAttribute("aria-label"))).toEqual([
        "Pin 1 of 4 on Slide 1, Admin Ana: Pin one",
        "Pin 2 of 4 on Slide 1, Admin Ana: Pin two",
        "Pin 3 of 4 on Slide 1, Admin Ana: Overlap A",
        "Pin 4 of 4 on Slide 1, Admin Ana: Overlap B",
      ]);
      expect(p1.tagName).toBe("BUTTON");
      expect(p1.className).toContain("size-10");
      expect(p1.className).toContain("focus-visible:ring-neutral-950");
      expect(p1.getAttribute("aria-pressed")).toBe("false");
      expect((p1 as HTMLElement).style.getPropertyValue("--pin-x")).toBe("35px");
      expect((p1 as HTMLElement).style.getPropertyValue("--pin-y")).toBe("80px");
      const p2 = screen.getByRole("button", { name: "Pin 2 of 4 on Slide 1, Admin Ana: Pin two" });
      expect((p2 as HTMLElement).style.getPropertyValue("--pin-x")).toBe("85px");
      expect((p2 as HTMLElement).style.getPropertyValue("--pin-y")).toBe("50px");

      await openComments();
      expect(screen.getByRole("button", { name: sidebarName("Comment by Admin Ana: Plain one") })).toBeTruthy();
      const mismatch = screen.getByRole("button", { name: "Comment by Admin Ana: Mismatch pin; Mapping unavailable: slide size changed; Categories: Design" });
      expect(within(mismatch).queryByText(/Pin /)).toBeNull();
      expect(within(mismatch).getByText("Mapping unavailable: slide size changed")).toBeTruthy();
      await waitFor(() => expect(screen.getByRole("region", { name: "Slide 2 (removed)" })).toBeTruthy());
      expect(within(screen.getByRole("region", { name: "Slide 2 (removed)" })).getByText("Removed pin")).toBeTruthy();
      expect(within(screen.getByRole("region", { name: "Slide 3 (legacy mapping unavailable)" })).getByText("Legacy pin")).toBeTruthy();
    });

    it("selects synchronously both ways: pin click opens/focuses the Comments panel, list click navigates and highlights its pin", async () => {
      h.review.mockResolvedValue(spatialReview());
      openRevision();
      await waitOverlay();
      expect(screen.getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")).toBe("false");

      await userEvent.click(screen.getByRole("button", { name: "Pin 2 of 4 on Slide 1, Admin Ana: Pin two" }));
      const sidebarP2 = await screen.findByRole("button", { name: sidebarName("Pin 2, comment by Admin Ana: Pin two") });
      expect(screen.getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")).toBe("true");
      await waitFor(() => expect(document.activeElement).toBe(sidebarP2));
      expect(sidebarP2.getAttribute("aria-pressed")).toBe("true");
      expect(sidebarP2.closest("li")!.getAttribute("aria-current")).toBeNull();
      expect(sidebarP2.closest("li")!.className).toContain("border-brand-700");
      expect(screen.queryByRole("dialog")).toBeNull(); // desktop default (matchMedia false) never opens the narrow sheet
      expect(overlayPin("Pin 2 of 4 on Slide 1, Admin Ana: Pin two").getAttribute("aria-pressed")).toBe("true");
      expect(overlayPin("Pin 1 of 4 on Slide 1, Admin Ana: Pin one").getAttribute("aria-pressed")).toBe("false");

      // Reopening Comments manually later must not steal focus back to the previously selected comment.
      await userEvent.click(screen.getByRole("tab", { name: "Properties" }));
      await userEvent.click(screen.getByRole("tab", { name: "Comments" }));
      expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Comments" }));

      const sidebarB = screen.getByRole("button", { name: sidebarName("Pin 1, comment by Admin Ana: Slide two pin") });
      await userEvent.click(sidebarB);
      expect(screen.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")).toBe("true");
      const slide2Pin = await screen.findByRole("button", { name: "Pin 1 of 1 on Slide 2, Admin Ana: Slide two pin" });
      expect(slide2Pin.getAttribute("aria-pressed")).toBe("true");
      expect((slide2Pin as HTMLElement).style.getPropertyValue("--pin-x")).toBe("50px");
      expect((slide2Pin as HTMLElement).style.getPropertyValue("--pin-y")).toBe("70px");
      expect(screen.queryByRole("button", { name: /on Slide 1,/ })).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: sidebarName("Pin 1, comment by Admin Ana: Pin one") }));
      expect(screen.getByRole("region", { name: "Slide 1" }).getAttribute("aria-current")).toBe("true");
      expect((await screen.findByRole("button", { name: "Pin 1 of 4 on Slide 1, Admin Ana: Pin one" })).getAttribute("aria-pressed")).toBe("true");
    });

    it("overlapping pins stay distinct and selectable from the list, and selection persists across slide switches", async () => {
      h.review.mockResolvedValue(spatialReview());
      openRevision();
      await waitOverlay();
      await openComments();
      const overlayA = screen.getByRole("button", { name: "Pin 3 of 4 on Slide 1, Admin Ana: Overlap A" });
      const overlayB = screen.getByRole("button", { name: "Pin 4 of 4 on Slide 1, Admin Ana: Overlap B" });
      expect((overlayA as HTMLElement).style.getPropertyValue("--pin-x")).toBe((overlayB as HTMLElement).style.getPropertyValue("--pin-x"));
      expect((overlayA as HTMLElement).style.getPropertyValue("--pin-y")).toBe((overlayB as HTMLElement).style.getPropertyValue("--pin-y"));
      overlayA.focus();
      expect(document.activeElement).toBe(overlayA);
      overlayB.focus();
      expect(document.activeElement).toBe(overlayB);

      await userEvent.click(screen.getByRole("button", { name: sidebarName("Pin 3, comment by Admin Ana: Overlap A") }));
      expect(overlayA.getAttribute("aria-pressed")).toBe("true");
      expect(overlayA.className).toContain("z-30");
      expect(overlayB.getAttribute("aria-pressed")).toBe("false");
      await userEvent.click(screen.getByRole("button", { name: sidebarName("Pin 4, comment by Admin Ana: Overlap B") }));
      expect(overlayB.getAttribute("aria-pressed")).toBe("true");
      expect(overlayB.className).toContain("z-30");
      expect(overlayA.getAttribute("aria-pressed")).toBe("false");

      // Selection context survives changing slides without picking another comment, and returns with the pin selected.
      await userEvent.click(screen.getByRole("button", { name: sidebarName("Pin 1, comment by Admin Ana: Pin one") }));
      await userEvent.click(screen.getByRole("button", { name: "go 2" }));
      const slide2Pin = await screen.findByRole("button", { name: "Pin 1 of 1 on Slide 2, Admin Ana: Slide two pin" });
      expect(slide2Pin.getAttribute("aria-pressed")).toBe("false");
      expect(screen.getByRole("button", { name: sidebarName("Pin 1, comment by Admin Ana: Pin one") }).getAttribute("aria-pressed")).toBe("true");
      await userEvent.click(screen.getByRole("button", { name: "go 1" }));
      expect((await screen.findByRole("button", { name: "Pin 1 of 4 on Slide 1, Admin Ana: Pin one" })).getAttribute("aria-pressed")).toBe("true");
    });

    it("removed and legacy comments select without navigating or placing a pin; mismatch comments do not place pins", async () => {
      h.review.mockResolvedValue(spatialReview());
      openRevision();
      await waitOverlay();
      await openComments();

      await userEvent.click(screen.getByRole("button", { name: sidebarName("Comment by Admin Ana: Removed pin") }));
      expect(screen.getByRole("button", { name: sidebarName("Comment by Admin Ana: Removed pin") }).getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("region", { name: "Slide 1" }).getAttribute("aria-current")).toBe("true");
      expect(screen.queryByRole("button", { name: /Removed pin/ })?.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("button", { name: "Pin 1 of 4 on Slide 1, Admin Ana: Pin one" }).getAttribute("aria-pressed")).toBe("false");

      await userEvent.click(screen.getByRole("button", { name: sidebarName("Comment by Admin Ana: Legacy pin") }));
      expect(screen.getByRole("button", { name: sidebarName("Comment by Admin Ana: Legacy pin") }).getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("region", { name: "Slide 1" }).getAttribute("aria-current")).toBe("true");

      await userEvent.click(screen.getByRole("button", { name: "go 2" }));
      expect(screen.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")).toBe("true");
      await userEvent.click(screen.getByRole("button", { name: "Comment by Admin Ana: Mismatch pin; Mapping unavailable: slide size changed; Categories: Design" }));
      expect(screen.getByRole("region", { name: "Slide 1" }).getAttribute("aria-current")).toBe("true");
      const overlayButtons = [...document.querySelectorAll("[data-studio-spatial-overlay] button")];
      expect(overlayButtons.some((b) => b.getAttribute("aria-label")?.includes("Mismatch pin"))).toBe(false);
      expect(overlayButtons).toHaveLength(4);
    });

    it("Hide / Show Comments removes only the overlay and keeps the sidebar and navigation working while hidden", async () => {
      h.review.mockResolvedValue(spatialReview());
      openRevision();
      await waitOverlay();
      await openComments();

      const hide = screen.getByRole("button", { name: "Hide Comments" });
      expect(hide.getAttribute("aria-pressed")).toBeNull();
      expect(hide.className).toContain("focus-visible:ring-neutral-950");
      expect(within(hide).getByText("Hide Comments").className).toContain("max-sm:sr-only");
      await userEvent.click(hide);
      const show = screen.getByRole("button", { name: "Show Comments" });
      expect(show.getAttribute("aria-pressed")).toBeNull();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
      expect(screen.getByRole("tab", { name: "Comments" })).toBeTruthy();
      expect(screen.getByRole("button", { name: sidebarName("Pin 1, comment by Admin Ana: Pin one") })).toBeTruthy();

      // Selecting a comment while hidden still navigates/selects, and the overlay stays hidden.
      const sidebarB = screen.getByRole("button", { name: sidebarName("Pin 1, comment by Admin Ana: Slide two pin") });
      await userEvent.click(sidebarB);
      expect(screen.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")).toBe("true");
      expect(sidebarB.getAttribute("aria-pressed")).toBe("true");
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();

      await userEvent.click(show);
      expect(screen.getByRole("button", { name: "Hide Comments" })).toBeTruthy();
      const slide2Pin = await screen.findByRole("button", { name: "Pin 1 of 1 on Slide 2, Admin Ana: Slide two pin" });
      expect(slide2Pin.getAttribute("aria-pressed")).toBe("true");

      // Hidden state survives slide switches; Show restores the pins for the active slide.
      await userEvent.click(screen.getByRole("button", { name: "Hide Comments" }));
      await userEvent.click(screen.getByRole("button", { name: "go 1" }));
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Show Comments" }));
      expect(screen.getAllByRole("button", { name: /^Pin \d+ of 4 on Slide 1/ })).toHaveLength(4);
    });

    it("keeps the Hide/Show control, pins and Comments tab away when there are only suggestions or a note", async () => {
      h.review.mockResolvedValue({ submission: { note: null, generalNote: "A note", textSuggestions: { title: "New title" } }, targets, comments: [] });
      openRevision();
      await expectNoCommentsTab();
      expect(screen.queryByRole("button", { name: /Hide Comments|Show Comments/ })).toBeNull();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
    });

    it("keeps the Comments tab/list but hides Hide/Show when only non-spatial comments exist", async () => {
      h.review.mockResolvedValue({ submission: { note: null }, targets, comments: [comment("c1", 1, "Plain only", ["design"])] });
      openRevision();
      await userEvent.click(await commentsTab());
      await screen.findByRole("button", { name: "Comment by Admin Ana: Plain only; Categories: Design" });
      expect(screen.queryByRole("button", { name: /Hide Comments|Show Comments/ })).toBeNull();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
    });

    it("hides Hide/Show when spatial comments exist but none can be placed on a current slide", async () => {
      h.review.mockResolvedValue({
        submission: { note: null },
        targets: [target("t4", 1, "sa", { width: 200, height: 100 }), target("t3", 2, "gone")],
        comments: [
          pin("mismatch", 1, "Mismatch only", 0.5, 0.5, { targetId: "t4" }),
          pin("removed", 2, "Removed only", 0.5, 0.5, { targetId: "t3" }),
          pin("legacy", 3, "Legacy only", 0.5, 0.5, { targetId: "missing" }),
        ],
      });
      openRevision();
      await userEvent.click(await commentsTab());
      await screen.findByRole("button", { name: "Comment by Admin Ana: Mismatch only; Mapping unavailable: slide size changed; Categories: Design" });
      expect(screen.queryByRole("button", { name: /Hide Comments|Show Comments/ })).toBeNull();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
    });

    it("keeps Hide/Show across slides when only a non-active slide has a mappable pin", async () => {
      h.review.mockResolvedValue({
        submission: { note: null },
        targets: [target("t1", 1, "sa"), target("t2", 2, "sb")],
        comments: [pin("plain", 1, "Plain one", null, null), pin("pB", 2, "Slide two pin", 0.4, 0.5)],
      });
      openRevision();
      const hide = await screen.findByRole("button", { name: "Hide Comments" });
      expect(hide).toBeTruthy();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull(); // active slide 1 has no eligible pin
      await userEvent.click(await commentsTab());
      expect(await screen.findByRole("button", { name: sidebarName("Comment by Admin Ana: Plain one") })).toBeTruthy();

      await userEvent.click(screen.getByRole("button", { name: "go 2" }));
      const slide2Pin = await screen.findByRole("button", { name: "Pin 1 of 1 on Slide 2, Admin Ana: Slide two pin" });
      expect(slide2Pin.getAttribute("aria-pressed")).toBe("false");
      expect(screen.getByRole("button", { name: "Hide Comments" })).toBeTruthy();

      await userEvent.click(screen.getByRole("button", { name: "Hide Comments" }));
      expect(screen.getByRole("button", { name: "Show Comments" })).toBeTruthy();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "go 1" }));
      expect(screen.getByRole("button", { name: "Show Comments" })).toBeTruthy();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "go 2" }));
      expect(screen.getByRole("button", { name: "Show Comments" })).toBeTruthy();
      expect(document.querySelector("[data-studio-spatial-overlay]")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "Show Comments" }));
      expect((await screen.findByRole("button", { name: "Pin 1 of 1 on Slide 2, Admin Ana: Slide two pin" })).getAttribute("aria-pressed")).toBe("false");
    });

    it("opens the narrow right sheet on pin click and focuses the selected comment inside it", async () => {
      const media = vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
        matches: query.includes("max-width"), media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      }) as MediaQueryList);
      try {
        h.review.mockResolvedValue(spatialReview());
        openRevision();
        await waitOverlay();
        expect(screen.getByRole("button", { name: "Properties, assistant, AI Generate and comments" })).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
        await userEvent.click(screen.getByRole("button", { name: "Pin 2 of 4 on Slide 1, Admin Ana: Pin two" }));
        const dialog = await screen.findByRole("dialog", { name: "Properties, assistant, AI Generate and comments" });
        expect(within(dialog).getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")).toBe("true");
        const item = within(dialog).getByRole("button", { name: sidebarName("Pin 2, comment by Admin Ana: Pin two") });
        expect(item.getAttribute("aria-pressed")).toBe("true");
        await waitFor(() => expect(document.activeElement).toBe(item));
      } finally {
        media.mockRestore();
      }
    });

    it("pin, list and toggle interactions send no network writes or extra comment fetches", async () => {
      h.review.mockResolvedValue(spatialReview());
      openRevision();
      await waitOverlay();
      await openComments();
      const jobs = h.fetchJob.mock.calls.length;
      const reviews = h.review.mock.calls.length;
      await userEvent.click(screen.getByRole("button", { name: "Pin 2 of 4 on Slide 1, Admin Ana: Pin two" }));
      await userEvent.click(screen.getByRole("button", { name: sidebarName("Pin 3, comment by Admin Ana: Overlap A") }));
      await userEvent.click(screen.getByRole("button", { name: "Hide Comments" }));
      await userEvent.click(screen.getByRole("button", { name: "Show Comments" }));
      expect(h.fetchJob.mock.calls.length).toBe(jobs);
      expect(h.review.mock.calls.length).toBe(reviews);
      expect(h.attach).not.toHaveBeenCalled();
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.submit).not.toHaveBeenCalled();
      expect(h.push).not.toHaveBeenCalled();
      expect(h.toast.error).not.toHaveBeenCalled();
    });
  });
});

describe("Finish Editing", () => {
  const finish = () => screen.getByRole("button", { name: /Finish Editing/ });

  it("saves, attaches the previews, then returns to the revision page without submitting", async () => {
    openRevision();
    await userEvent.click(finish());
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
    expect(h.flush).toHaveBeenCalled();
    expect(h.attach).toHaveBeenCalledWith("p1", expect.objectContaining({ instanceId: "i1", slides: 2, files: expect.any(Array) }));
    expect(h.submit).not.toHaveBeenCalled();
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(h.push.mock.calls[0][0]).not.toContain("submit");
  });

  it("stays and shows the error when the design could not be attached", async () => {
    h.attach.mockRejectedValue(new Error("refused"));
    openRevision();
    await userEvent.click(finish());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(h.push).not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(finish()).toBeTruthy();
  });

  it("stays when the latest changes could not be saved", async () => {
    h.flush.mockResolvedValue(false);
    openRevision();
    await userEvent.click(finish());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Your latest changes could not be saved yet. Try again."));
    expect(h.attach).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("is only offered when the return is THIS post's revision page", () => {
    open("post=p1", "/jobs/p2/revision");
    expect(screen.queryByRole("button", { name: /Finish Editing/ })).toBeNull();
    cleanup();
    open("post=p1", "/jobs/p1/edit"); // a normal draft: Save only
    expect(screen.queryByRole("button", { name: /Finish Editing/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
  });

  it("the plain Save keeps its own flow (no navigation)", async () => {
    openRevision();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.attach).toHaveBeenCalled());
    expect(h.push).not.toHaveBeenCalled();
  });
});

// A hidden Studio design of a direct-upload revision: two image pages, linked to the post's rejected submission s1.
describe("Revision Studio (direct upload)", () => {
  const bases = ["b1", "b2"].map((id) => ({ id, document: doc, manifest: { schemaVersion: 1, fields: [] } }));
  const LINK: { postJobId: string; submissionId: string; slideByTargetId: Record<string, string>; saved?: boolean } = { postJobId: "p1", submissionId: "s1", slideByTargetId: { t1: "b1", t2: "b2" } };
  const layer = { id: "n1", type: "text", name: "Note", x: 1, y: 1, width: 10, height: 10, text: "hi" } as never;
  const openLinked = ({ edited = false, link = LINK as typeof LINK | undefined }: { edited?: boolean; link?: typeof LINK } = {}) => {
    h.search = new URLSearchParams("post=p1");
    const deck = { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], baseSlideIds: ["b1", "b2"], slideIds: ["b1", "b2"], ...(edited ? { added: [[layer], []] } : {}) };
    return render(<InstanceEditor engine={engine} instance={{ ...instance, slides: bases, overrides: deck, revisionStudio: link } as never} backHref={REVISION} />);
  };
  const finish = () => screen.getByRole("button", { name: /Finish Editing/ });

  describe("Comments tab", () => {
    it("reads the exact linked submission (not the newest changes-requested one) once, and writes nothing", async () => {
      openLinked();
      await userEvent.click(await commentsTab());
      await screen.findByText("Title typo");
      expect(h.review).toHaveBeenCalledTimes(1);
      expect(h.review).toHaveBeenCalledWith("p1", "s1"); // the job lists s2 first: that one is not asked for
      expect(h.submit).not.toHaveBeenCalled();
    });

    it("places each comment on the slide its target maps to, whatever the review's own slide ids say", async () => {
      openLinked({ link: { ...LINK, slideByTargetId: { t1: "b2", t2: "b1" } } }); // t1 is the SECOND page here
      await userEvent.click(await commentsTab());
      await screen.findByText("Title typo");
      const group = (n: number) => screen.getByRole("region", { name: `Slide ${n}` });
      expect(within(group(2)).getByText("Title typo")).toBeTruthy();
      expect(within(group(2)).getByText("Logo too small")).toBeTruthy();
      expect(within(group(1)).getByText("Both wrong")).toBeTruthy();
      await userEvent.click(screen.getByText("Both wrong"));
      expect(group(1).getAttribute("aria-current")).toBe("true");
    });

    it("a target the link does not map stays in the legacy group and opens no slide", async () => {
      openLinked({ link: { ...LINK, slideByTargetId: { t1: "b1" } } });
      await userEvent.click(await commentsTab());
      await screen.findByText("Both wrong");
      expect(within(screen.getByRole("region", { name: "Slide 1" })).getByText("Title typo")).toBeTruthy();
      expect(within(screen.getByRole("region", { name: "Slide 2 (legacy mapping unavailable)" })).getByText("Both wrong")).toBeTruthy();
    });

    it("metadata of another post is ignored: the newest changes-requested submission is read as before", async () => {
      openLinked({ link: { ...LINK, postJobId: "other" } });
      await commentsTab();
      expect(h.review).toHaveBeenCalledWith("p1", "s2");
    });
  });

  describe("Finish Editing / Save", () => {
    let n: number;
    beforeEach(() => {
      n = 0;
      h.upload.mockImplementation(async () => ({ url: `/u/out-${++n}.png`, mimeType: "image/png" }));
    });

    it("draws and uploads every slide in order, saves them once, then returns to the revision page", async () => {
      openLinked({ edited: true });
      await userEvent.click(finish());
      await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
      expect(h.flush).toHaveBeenCalled();
      expect(h.draw).toHaveBeenCalledWith([0, 1], "png");
      expect(h.upload).toHaveBeenCalledTimes(2);
      expect(h.saveRevision).toHaveBeenCalledTimes(1);
      expect(h.saveRevision).toHaveBeenCalledWith("p1", { instanceId: "i1", mediaUrls: ["/u/out-1.png", "/u/out-2.png"] });
      expect(h.attach).not.toHaveBeenCalled(); // never the Path A Canvas attach
      expect(h.submit).not.toHaveBeenCalled();
    });

    it("an untouched design writes nothing: no drawing, no upload, no save call; Finish just goes back", async () => {
      openLinked();
      await userEvent.click(finish());
      await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
      expect(h.draw).not.toHaveBeenCalled();
      expect(h.upload).not.toHaveBeenCalled();
      expect(h.saveRevision).not.toHaveBeenCalled();
      expect(h.attach).not.toHaveBeenCalled();
    });

    it("plain Save writes once, stays, and a second Save with no new change does not write again", async () => {
      openLinked({ edited: true });
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(h.saveRevision).toHaveBeenCalledTimes(1));
      expect(h.push).not.toHaveBeenCalled();
      await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
      await userEvent.click(finish());
      await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
      expect(h.saveRevision).toHaveBeenCalledTimes(1);
    });

    describe("reopened after a saved session (overrides differ from the base)", () => {
      it("saved: true + untouched: Save and Finish draw, upload and save nothing", async () => {
        openLinked({ edited: true, link: { ...LINK, saved: true } });
        await userEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(h.flush).toHaveBeenCalled());
        await userEvent.click(finish());
        await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
        expect(h.draw).not.toHaveBeenCalled();
        expect(h.upload).not.toHaveBeenCalled();
        expect(h.saveRevision).not.toHaveBeenCalled();
        expect(h.attach).not.toHaveBeenCalled();
      });

      it("saved: true + a new edit: exports and saves once, and a second Save writes nothing", async () => {
        openLinked({ edited: true, link: { ...LINK, saved: true } });
        await userEvent.click(screen.getByRole("button", { name: "add text" }));
        await userEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(h.saveRevision).toHaveBeenCalledTimes(1));
        expect(h.draw).toHaveBeenCalledWith([0, 1], "png");
        await userEvent.click(finish());
        await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
        expect(h.saveRevision).toHaveBeenCalledTimes(1);
      });

      it("saved: false still exports the unexported edits", async () => {
        openLinked({ edited: true, link: { ...LINK, saved: false } });
        await userEvent.click(finish());
        await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
        expect(h.saveRevision).toHaveBeenCalledTimes(1);
      });

      it("a saved flag of another post's link is not trusted (that link is ignored: the Path A attach flow)", async () => {
        openLinked({ edited: true, link: { ...LINK, postJobId: "other", saved: true } });
        await userEvent.click(finish());
        await waitFor(() => expect(h.push).toHaveBeenCalledWith(REVISION));
        expect(h.saveRevision).not.toHaveBeenCalled();
        expect(h.attach).toHaveBeenCalledTimes(1);
      });
    });

    it("a refusal (stale / pending) is shown, and nothing navigates", async () => {
      h.saveRevision.mockRejectedValue(Object.assign(new Error("The post changed. Reload and try again."), { status: 409, code: "STALE" }));
      openLinked({ edited: true });
      await userEvent.click(finish());
      await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
      expect(h.push).not.toHaveBeenCalled();
      expect(h.toast.success).not.toHaveBeenCalled();
      expect(finish()).toBeTruthy();
    });

    it("an upload that fails saves nothing", async () => {
      h.upload.mockRejectedValue(new Error("upload down"));
      openLinked({ edited: true });
      await userEvent.click(finish());
      await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
      expect(h.saveRevision).not.toHaveBeenCalled();
      expect(h.push).not.toHaveBeenCalled();
    });

    it("stays when the latest changes could not be saved", async () => {
      h.flush.mockResolvedValue(false);
      openLinked({ edited: true });
      await userEvent.click(finish());
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Your latest changes could not be saved yet. Try again."));
      expect(h.saveRevision).not.toHaveBeenCalled();
      expect(h.push).not.toHaveBeenCalled();
    });
  });
});

describe("AI Generate", () => {
  // The real engine with a stage that can select a layer and lists the text it draws; every edit runs through the editor's own history.
  let real!: typeof import("posthive-canvas");
  let aiEngine!: CanvasEngine;
  beforeAll(async () => {
    real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
    function SelectStage({ doc: d, onSelect }: { doc: CanvasDocument; onSelect(id: string | null): void }) {
      return (
        <div>
          <button onClick={() => onSelect("t1")}>select title</button>
          <button onClick={() => onSelect("p1")}>select protected</button>
          <button onClick={() => onSelect(null)}>select none</button>
          <ul data-testid="stage-texts">{d.nodes.map((n) => (n.type === "text" ? <li key={n.id}>{n.text}</li> : null))}</ul>
        </div>
      );
    }
    aiEngine = { ...real, CanvasStage: SelectStage } as unknown as CanvasEngine;
  });
  beforeEach(() => h.generate.mockReset().mockResolvedValue([{ id: "s1", text: "One" }, { id: "s2", text: "Two" }, { id: "s3", text: "Three" }]));

  const openAi = (search = "", slides = 1) => {
    h.search = new URLSearchParams(search);
    const d = real.createDocument();
    const withTitle = real.addNode(d, { ...real.createText(d), id: "t1", name: "Title", text: "Old title", permission: "text" });
    const document = real.addNode(withTitle, { ...real.createText(d), id: "p1", name: "Legal", text: "Protected", permission: "protected" });
    const ids = ["sa", "sb"].slice(0, slides);
    const overrides = { schemaVersion: 2, format: slides > 1 ? "carousel" : "single", slides, fields: ids.map(() => []), slideIds: ids };
    const inst = { ...instance, document, manifest: { schemaVersion: 1, fields: [{ nodeId: "t1", kind: "text" }] }, overrides } as unknown as React.ComponentProps<typeof InstanceEditor>["instance"];
    return render(<InstanceEditor engine={aiEngine} instance={inst} />);
  };
  const texts = () => within(screen.getByTestId("stage-texts")).getAllByRole("listitem").map((li) => li.textContent);
  const cards = () => within(screen.getByRole("region", { name: "Suggestions" }));
  const undo = () => fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
  const redo = () => fireEvent.keyDown(document.body, { key: "z", ctrlKey: true, shiftKey: true });
  async function generate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("tab", { name: "AI Generate" }));
    await user.type(screen.getByLabelText("What should it say?"), "Spring");
    await user.click(screen.getByRole("button", { name: "Generate text" }));
    await screen.findByText("3 suggestions");
  }

  it("a selected text layer: sends its words and the slide's other text, applies only its text, and undo/redo are one step", async () => {
    const user = userEvent.setup();
    openAi();
    await user.click(screen.getByText("select title"));
    await generate(user);
    expect(h.generate).toHaveBeenCalledWith({
      prompt: "Spring", type: "headline", tone: "professional", length: "short",
      context: { selectedLayer: { id: "t1", type: "text", text: "Old title" }, slide: { id: "sa", texts: ["Protected"] }, designTitle: "Spring" },
    });
    await user.click(screen.getByText("select none")); // the suggestions stay with the layer they were written for
    await user.click(within(cards().getByText("Option 1").closest("li")!).getByRole("button", { name: "Apply to layer" }));
    expect(texts()).toEqual(["One", "Protected"]);
    expect(h.toast.success).toHaveBeenCalledWith("Title updated");
    undo();
    expect(texts()).toEqual(["Old title", "Protected"]); // one step back
    redo();
    expect(texts()).toEqual(["One", "Protected"]);
  });

  it("no selection, or a layer Marketing cannot select: adds a text layer, as one undo step", async () => {
    const user = userEvent.setup();
    openAi();
    await user.click(screen.getByText("select protected")); // refused by the editor: nothing is selected
    await generate(user);
    expect(h.generate.mock.calls[0][0].context.selectedLayer).toBeUndefined();
    await user.click(within(cards().getByText("Option 2").closest("li")!).getByRole("button", { name: "Add as text layer" }));
    expect(texts()).toEqual(["Old title", "Protected", "Two"]);
    expect(h.toast.success).toHaveBeenCalledWith("Text layer added");
    undo();
    expect(texts()).toEqual(["Old title", "Protected"]);
    redo();
    expect(texts()).toEqual(["Old title", "Protected", "Two"]);
  });

  it("a layer on another slide cannot be applied to; Add as text layer goes on the slide on screen", async () => {
    const user = userEvent.setup();
    openAi("", 2);
    await user.click(screen.getByText("select title"));
    await generate(user);
    await user.click(screen.getByRole("button", { name: "go 2" }));
    expect(screen.getByText(/is on another slide/)).toBeTruthy();
    for (const b of screen.getAllByRole("button", { name: "Apply to layer" })) expect((b as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(cards().getByText("Option 3").closest("li")!).getByRole("button", { name: "Add as text layer" }));
    expect(texts()).toEqual(["Old title", "Protected", "Three"]); // slide 2 now has the added layer
    await user.click(screen.getByRole("button", { name: "go 1" }));
    expect(texts()).toEqual(["Old title", "Protected"]);
    expect((screen.getAllByRole("button", { name: "Apply to layer" })[0] as HTMLButtonElement).disabled).toBe(false);
  });

  it("sends the saved post's words as marketing context when the post loads, and nothing when it does not", async () => {
    const user = userEvent.setup();
    h.fetchJob.mockResolvedValue(job({ content: JSON.stringify({ text: "Launch caption" }), targets: [{ accountId: "a1", account: { platform: "linkedin" } }] }));
    openAi("post=p1");
    await waitFor(() => expect(h.fetchJob).toHaveBeenCalled());
    await act(async () => {});
    await generate(user);
    const ctx = h.generate.mock.calls[0][0].context;
    expect(ctx.marketing).toEqual({ instanceId: "i1", postId: "p1", caption: "Launch caption", platforms: ["linkedin"] });
    expect(ctx.post).toBeUndefined(); // replaced by marketing: nothing is said twice
    cleanup();
    h.generate.mockClear();
    h.fetchJob.mockRejectedValue(new Error("down"));
    openAi("post=p1");
    await act(async () => {});
    await generate(userEvent.setup());
    expect(h.generate.mock.calls[0][0].context.marketing).toBeUndefined();
  });
});

// Marketing's AI context: the Edit Content tab's UNSAVED form (BroadcastChannel) wins over the saved post, and a highlighted part of a
// text layer is the only thing an applied suggestion replaces. A stand-in channel, so two "tabs" talk inside one test.
describe("AI Generate: marketing context and text selection", () => {
  let real!: typeof import("posthive-canvas");
  let aiEngine!: CanvasEngine;
  class FakeChannel {
    static all: FakeChannel[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    constructor(public name: string) { FakeChannel.all.push(this); }
    postMessage(data: unknown) { for (const c of FakeChannel.all) if (c !== this && c.name === this.name) c.onmessage?.({ data }); }
    close() { FakeChannel.all = FakeChannel.all.filter((c) => c !== this); }
  }
  const SNAP = { postId: "p1", title: "Live title", caption: "Live caption", pillar: "Promo", category: "", format: "carousel", platforms: ["instagram", "linkedin"], designCopy: "", assetNotes: "use blue" };
  const live = (over: Record<string, unknown> = {}) => new FakeChannel("ph:basic-info").postMessage({ type: "snapshot", snapshot: { ...SNAP, ...over } });

  beforeAll(async () => {
    real = await vi.importActual<typeof import("posthive-canvas")>("posthive-canvas");
    function SelectStage({ onSelect }: { onSelect(id: string | null): void }) {
      return (
        <div>
          <button onClick={() => onSelect("t1")}>select title</button>
          <button onClick={() => onSelect(null)}>select none</button>
        </div>
      );
    }
    aiEngine = { ...real, CanvasStage: SelectStage } as unknown as CanvasEngine;
  });
  beforeEach(() => {
    FakeChannel.all = [];
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    h.inspector = null;
    h.generate.mockReset().mockResolvedValue([{ id: "s1", text: "One" }, { id: "s2", text: "Two" }, { id: "s3", text: "Three" }]);
    h.fetchJob.mockResolvedValue(job({ content: JSON.stringify({ title: "Saved title", text: "Saved caption" }), targets: [{ accountId: "a1", account: { platform: "linkedin" } }] }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const openAi = async (search = "post=p1") => {
    h.search = new URLSearchParams(search);
    const d = real.createDocument();
    const document = real.addNode(d, { ...real.createText(d), id: "t1", name: "Title", text: "Old title", permission: "text" });
    const overrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[]], slideIds: ["sa"] };
    const inst = { ...instance, document, manifest: { schemaVersion: 1, fields: [{ nodeId: "t1", kind: "text" }] }, overrides } as unknown as React.ComponentProps<typeof InstanceEditor>["instance"];
    const view = render(<InstanceEditor engine={aiEngine} instance={inst} />);
    if (search) await waitFor(() => expect(h.fetchJob).toHaveBeenCalled());
    await act(async () => {});
    return { rerender: () => view.rerender(<InstanceEditor engine={aiEngine} instance={inst} />) };
  };
  const select = (r: { start: number; end: number; text?: string } | null) => act(() => h.inspector!.onTextSelection!(r && { layerId: "t1", text: "Old title", ...r }));
  async function generate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole("tab", { name: "AI Generate" }));
    await user.type(screen.getByLabelText("What should it say?"), "Spring");
    await user.click(screen.getByRole("button", { name: "Generate text" }));
    await screen.findByText("3 suggestions");
  }
  const sent = () => h.generate.mock.calls.at(-1)![0].context;
  const applyOption = async (user: ReturnType<typeof userEvent.setup>, n: number, name = "Apply to layer") =>
    user.click(within(within(screen.getByRole("region", { name: "Suggestions" })).getByText(`Option ${n}`).closest("li")!).getByRole("button", { name }));

  it("a live form of the same post wins over the saved one: raw values, empty ones left out, no stale saved value", async () => {
    await openAi();
    live({ caption: "" }); // the person cleared the description; the saved post still has one
    await generate(userEvent.setup());
    expect(sent().marketing).toEqual({ instanceId: "i1", postId: "p1", title: "Live title", pillar: "Promo", format: "carousel", platforms: ["instagram", "linkedin"], assetNotes: "use blue" });
  });

  it("answers Edit Content's live form when it is already open, and follows every later change", async () => {
    const tab = new FakeChannel("ph:basic-info"); // the Edit Content tab: answers a request at once
    tab.onmessage = (e) => { if ((e.data as { type: string }).type === "request") tab.postMessage({ type: "snapshot", snapshot: SNAP }); };
    await openAi();
    const user = userEvent.setup();
    await generate(user);
    expect(sent().marketing.title).toBe("Live title");
    live({ title: "Newer title" });
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect(sent().marketing.title).toBe("Newer title");
  });

  it("when the Edit Content tab closes, its unsaved snapshot is dropped and the saved post speaks again (another post's close is ignored)", async () => {
    await openAi();
    const user = userEvent.setup();
    live();
    await generate(user);
    expect(sent().marketing.title).toBe("Live title");
    new FakeChannel("ph:basic-info").postMessage({ type: "closed", postId: "other" });
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect(sent().marketing.title).toBe("Live title");
    new FakeChannel("ph:basic-info").postMessage({ type: "closed", postId: "p1" });
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(3));
    expect(sent().marketing).toEqual({ instanceId: "i1", postId: "p1", title: "Saved title", caption: "Saved caption", platforms: ["linkedin"] });
  });

  it("another post: the previous post's saved and live words never leak, and a late answer for the old post is ignored", async () => {
    const user = userEvent.setup();
    let p1!: (j: unknown) => void;
    let p2!: (j: unknown) => void;
    // Each post's saved copy is slow, and whoever asks for a post (more than one part of the page does) gets the same answer.
    const slow = { p1: new Promise((r) => { p1 = r; }), p2: new Promise((r) => { p2 = r; }) };
    h.fetchJob.mockClear().mockImplementation((id: "p1" | "p2") => slow[id]);
    const { rerender } = await openAi();
    live(); // p1's Edit Content tab is open
    h.search = new URLSearchParams("post=p2");
    rerender();
    await act(async () => {});
    await waitFor(() => expect(h.fetchJob).toHaveBeenCalledWith("p2"));
    await generate(user);
    expect(sent().marketing).toBeUndefined(); // no live p1 form, no saved p1 post: p2 has no words yet
    p1(job({ content: JSON.stringify({ title: "P1 title" }), targets: [{ accountId: "a1", account: { platform: "linkedin" } }] })); // superseded
    await act(async () => {});
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect(sent().marketing).toBeUndefined(); // the superseded p1 answer changed nothing
    p2(job({ content: JSON.stringify({ title: "P2 title" }), targets: [{ accountId: "a9", account: { platform: "mastodon" } }] }));
    await act(async () => {});
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(3));
    expect(sent().marketing).toEqual({ instanceId: "i1", postId: "p2", title: "P2 title", platforms: ["mastodon"] });
  });

  it("a post removed from the address leaves no words behind", async () => {
    const user = userEvent.setup();
    const { rerender } = await openAi();
    live();
    h.search = new URLSearchParams("");
    rerender();
    await act(async () => {});
    await generate(user);
    expect(sent().marketing).toBeUndefined();
  });

  it("ignores a live form of another post, and the saved post is used", async () => {
    await openAi();
    live({ postId: "other", title: "Other post" });
    await generate(userEvent.setup());
    expect(sent().marketing).toEqual({ instanceId: "i1", postId: "p1", title: "Saved title", caption: "Saved caption", platforms: ["linkedin"] });
  });

  it("a highlighted part is sent exactly; Apply replaces only that range and a second Apply is refused as stale", async () => {
    const user = userEvent.setup();
    await openAi();
    await user.click(screen.getByText("select title"));
    select({ start: 4, end: 9 }); // "title"
    await generate(user);
    expect(sent().selection).toEqual({ layerId: "t1", start: 4, end: 9, originalText: "Old title", selectedText: "title", beforeText: "Old ", afterText: "" });
    await applyOption(user, 1);
    expect(h.toast.success).toHaveBeenCalledWith("Title updated");
    // the layer's text is now "Old One": the other suggestions were written for a text that no longer exists
    expect(screen.getByText(/changed since this was generated/)).toBeTruthy();
    for (const b of screen.getAllByRole("button", { name: "Apply to layer" })) expect((b as HTMLButtonElement).disabled).toBe(true);
  });

  it("the replaced text is exactly the suggestion between the untouched text before and after", async () => {
    const user = userEvent.setup();
    await openAi();
    await user.click(screen.getByText("select title"));
    select({ start: 0, end: 3 }); // "Old"
    await generate(user);
    await applyOption(user, 2);
    // "Two" + " title": read it back through a second generate, whose layer text is the new text
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect(sent().selectedLayer.text).toBe("Two title");
    expect(sent().selection).toBeUndefined(); // the highlight was typed over/applied: nothing is highlighted any more
  });

  it("a partial replacement that would not fit is refused whole: the text after the selection is never cut off, and the layer stays", async () => {
    const user = userEvent.setup();
    await openAi();
    await user.click(screen.getByText("select title"));
    select({ start: 0, end: 3 }); // "Old" + " title" (6 characters) stay outside
    h.generate.mockResolvedValue([{ id: "s1", text: "x".repeat(5000) }, { id: "s2", text: "x".repeat(4995) }, { id: "s3", text: "x".repeat(4994) }]);
    await generate(user);
    await applyOption(user, 1); // 5006 characters: over the 5000 a layer may hold
    expect(h.toast.error).toHaveBeenCalledWith("This design has reached its text limit.");
    expect(h.toast.success).not.toHaveBeenCalledWith("Title updated");
    await applyOption(user, 2); // 5001: still over
    expect(h.toast.error).toHaveBeenCalledTimes(2);
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect(sent().selectedLayer.text).toBe("Old title"); // nothing was patched
    expect(sent().selection).toMatchObject({ start: 0, end: 3, afterText: " title" }); // and the highlight is still good
    await applyOption(user, 3); // 4994 + 6 = 5000: exactly the room
    expect(h.toast.success).toHaveBeenCalledWith("Title updated");
  });

  it("a selection is sent with marketing even when the post has no words yet, and a full selection has no before/after", async () => {
    const user = userEvent.setup();
    h.fetchJob.mockRejectedValue(new Error("down"));
    await openAi();
    await user.click(screen.getByText("select title"));
    select({ start: 0, end: 9 });
    await generate(user);
    expect(sent().marketing).toEqual({ instanceId: "i1", postId: "p1" });
    expect(sent().selection).toMatchObject({ start: 0, end: 9, selectedText: "Old title", beforeText: "", afterText: "" });
    await applyOption(user, 3);
    expect(h.toast.success).toHaveBeenCalledWith("Title updated");
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect(sent().selectedLayer.text).toBe("Three"); // everything was replaced
  });

  it("no highlight: the old shape (no selection key anywhere) and the whole layer is replaced", async () => {
    const user = userEvent.setup();
    await openAi();
    await user.click(screen.getByText("select title"));
    await generate(user);
    expect("selection" in sent()).toBe(false);
    await applyOption(user, 1);
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect(sent().selectedLayer.text).toBe("One");
  });

  it("a highlight is forgotten when the layer is deselected, and a collapsed one never counts", async () => {
    const user = userEvent.setup();
    await openAi();
    await user.click(screen.getByText("select title"));
    select({ start: 4, end: 9 });
    await user.click(screen.getByText("select none"));
    await user.click(screen.getByText("select title"));
    await generate(user);
    expect("selection" in sent()).toBe(false);
    select(null);
    await user.click(screen.getByRole("button", { name: "Regenerate" }));
    await waitFor(() => expect(h.generate).toHaveBeenCalledTimes(2));
    expect("selection" in sent()).toBe(false);
  });

  it("Image: the live post words go with every request (text-independent), and nothing without a post", async () => {
    const user = userEvent.setup();
    h.genImage.mockReset().mockRejectedValue(new Error("stop")); // the request is what is under test
    await openAi();
    live();
    const request = async () => {
      await user.click(screen.getByRole("tab", { name: "AI Generate" }));
      await user.click(screen.getByRole("button", { name: "Image" }));
      const box = screen.getByLabelText("Describe the image");
      await user.clear(box);
      await user.type(box, "A red fox");
      await user.click(screen.getByRole("button", { name: "Generate images" }));
      await waitFor(() => expect(h.genImage).toHaveBeenCalled());
      return h.genImage.mock.calls.at(-1)![0];
    };
    expect(await request()).toEqual({
      prompt: "A red fox", style: "Photo", aspectRatio: "1:1",
      context: { marketing: { instanceId: "i1", postId: "p1", title: "Live title", caption: "Live caption", pillar: "Promo", format: "carousel", platforms: ["instagram", "linkedin"], assetNotes: "use blue" } },
    });
    expect(h.generate).not.toHaveBeenCalled(); // the text side was never involved
    live({ title: "Newer" });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(h.genImage).toHaveBeenCalledTimes(2));
    expect(h.genImage.mock.calls[1][0].context.marketing.title).toBe("Newer");

    cleanup();
    h.genImage.mockClear();
    await openAi(""); // opened from /canvas: no post, so no snapshot and no saved words
    expect(await request()).toEqual({ prompt: "A red fox", style: "Photo", aspectRatio: "1:1" });
  });

  it("a highlight made on text that has since changed is not used", async () => {
    const user = userEvent.setup();
    await openAi();
    await user.click(screen.getByText("select title"));
    select({ start: 4, end: 9, text: "Some other text" });
    await generate(user);
    expect("selection" in sent()).toBe(false);
  });
});
