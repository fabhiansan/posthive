// @vitest-environment jsdom
// Reopen in Studio from the revision page: the Comments tab (the Admin's feedback, read only, per slide) and Finish Editing
// (save + attach, then back to the revision page; never a submit). The engine, the stage and the panels are stand-ins.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CanvasDocument } from "posthive-canvas";

const h = vi.hoisted(() => ({
  search: new URLSearchParams(),
  push: vi.fn(),
  flush: vi.fn(async () => true),
  fetchJob: vi.fn(),
  review: vi.fn(),
  attach: vi.fn(),
  upload: vi.fn(),
  submit: vi.fn(),
  draw: vi.fn(),
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }), useSearchParams: () => h.search }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), editorFonts: () => ({}), ensureFonts: async () => {} }));
vi.mock("@/lib/jobActions", async (orig) => ({ ...(await orig<typeof import("@/lib/jobActions")>()), fetchJob: h.fetchJob }));
vi.mock("@/lib/review", async (orig) => ({ ...(await orig<typeof import("@/lib/review")>()), fetchSubmissionReview: h.review }));
vi.mock("@/lib/submissions", () => ({ packSubmission: vi.fn(), reviewPlatforms: () => [], submissionRender: () => "png", submitContent: h.submit }));
vi.mock("@/lib/designExport", () => ({
  attachDesignExport: h.attach,
  designExportOf: () => null,
  discardDesignFile: vi.fn(),
  formatFromMime: () => "png",
  notifyDesignExportSaved: vi.fn(),
  previewPlan: (_prev: unknown, slides: unknown[]) => ({ reusable: new Map(), render: slides.map((_, i) => i) }),
  slideHash: () => "hash",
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
vi.mock("./Toolbar", () => ({ Toolbar: () => null }));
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

class ExportError extends Error {}
const doc: CanvasDocument = { schemaVersion: 1, width: 100, height: 100, background: { color: "#fff" }, nodes: [] };
const engine = {
  CanvasStage: () => <span data-testid="stage" />,
  applyOverrides: (d: CanvasDocument) => d,
  nodeById: () => undefined,
  sameOverrides: () => true,
  createHistory: (present: unknown) => ({ present }),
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
const comment = (id: string, position: number, body: string, categories: string[]) => ({ id, targetId: `t${position}`, position, body, categories, authorName: "Admin Ana", createdAt: "" });
// The API's public targets: the verified Canvas slide of each position when the submission was made (slide 1 was `sa`, slide 2 `sb`).
const targets = [
  { id: "t1", position: 1, slideId: "sa" },
  { id: "t2", position: 2, slideId: "sb" },
];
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
  expect(screen.getAllByRole("tab")).toHaveLength(2);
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
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim())).toEqual(["Properties", "Assistant", "Comments"]);
    await userEvent.click(screen.getByRole("tab", { name: "Assistant" }));
    expect(screen.getByText("assistant")).toBeTruthy();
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
    expect(within(removed).queryByRole("button")).toBeNull();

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
        expect(within(g).queryByRole("button")).toBeNull();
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
    // the only buttons are the slide headings: no reply, send, edit or delete
    expect(within(panel).getAllByRole("button").map((b) => b.textContent)).toEqual(["Slide 1", "Slide 2"]);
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
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(h.fetchJob).not.toHaveBeenCalled();
    expect(h.review).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Finish Editing/ })).toBeNull();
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
