// @vitest-environment jsdom
// The Admin's full-page review: what it shows (against the two reference screenshots), per-slide drafts, the Reject / Approve requests,
// every state it can be in, and where it returns to.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CATEGORY_REQUIRED_TEXT, COMMENT_REQUIRED_TEXT, DESIGN_OFF_TEXT, SPATIAL_COMMENT_REQUIRED_TEXT, TEXT_DATA_REQUIRED_TEXT, TEXT_OFF_TEXT, suggestionEmptyText, titleTooLongText,
  type ReviewPage as ReviewPageData, type ReviewTarget,
} from "@/lib/review";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }), useSearchParams: () => new URLSearchParams(window.location.search) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/components/templates/TemplatesHeader", () => ({
  TemplatesHeader: ({ crumbs, title, subtitle }: { crumbs: { label: string }[]; title: string; subtitle?: string }) => (
    <header><nav>{crumbs.map((c) => c.label).join(" / ")}</nav><h1>{title}</h1><p data-testid="subtitle">{subtitle}</p></header>
  ),
}));
vi.mock("@/components/PlatformPreview", () => ({
  PLATFORM_LIMIT: { linkedin: 3000 },
  countGraphemes: (t: string) => Array.from(t).length,
  PlatformPreview: (p: { account: { displayName: string }; text: string; commentText: string; mediaItems: { previewUrl: string; isVideo?: boolean }[]; title?: string }) => (
    <div data-testid="platform-preview" data-account={p.account.displayName} data-text={p.text} data-comment={p.commentText} data-title={p.title} data-media={p.mediaItems.map((m) => `${m.isVideo ? "video" : "image"}:${m.previewUrl}`).join(",")} />
  ),
}));

import { ReviewPage } from "./ReviewPage";
import PageRoute from "@/app/review/page";

const target = (n: number, patch: Partial<ReviewTarget> = {}): ReviewTarget => ({ id: `t${n}`, position: n, kind: "image", mediaUrl: `/u/${n}.png`, posterUrl: null, width: null, height: null, ...patch });

const payload = (patch: Partial<ReviewPageData> = {}): ReviewPageData => ({
  submission: { id: "s1", number: 1, status: "pending", submittedAt: "2026-03-04T03:12:00.000Z", submitter: { name: "Rina Anggraini" }, isResubmission: false, revision: 0 },
  post: { id: "p1", scheduledFor: "2099-03-07T01:00:00.000Z" },
  content: { title: "When Environmental Data Leads to Enforcement", text: "Most regional monitoring fails.", perAccount: { a2: { text: "Instagram caption", commentText: "IG first comment" } } },
  commentText: "First comment",
  channels: [{ accountId: "a1", platform: "linkedin", displayName: "Acme" }, { accountId: "a2", platform: "instagram", displayName: "Acme IG" }],
  artifacts: [],
  path: "B",
  designer: "Dewi",
  targets: [target(1), target(2), target(3)],
  previousRejection: null,
  comments: [],
  canDecide: true,
  ...patch,
});

let answer: () => Promise<unknown>;
let draftSeq = 0;
type Init = { method?: string; body?: string };
/** The saved Design comments' routes: the server stores what it is sent and answers its id and version (null = not a draft route). */
const draftApi = (path: string, init?: Init): unknown => {
  if (path === "/jobs/p1/review/drafts") return { draft: { id: `srv-${++draftSeq}`, version: 1, ...JSON.parse(init!.body!) } };
  const one = /^\/jobs\/p1\/review\/drafts\/([^/?]+)/.exec(path);
  if (!one) return null;
  if (init?.method === "PATCH") { const sent = JSON.parse(init.body!); return { draft: { id: one[1], targetId: "t1", anchorX: null, anchorY: null, ...sent, version: sent.version + 1 } }; }
  return { deleted: true };
};
const calls = (path: string) => h.apiFetch.mock.calls.filter((c) => c[0] === path);
const bodyOf = (path: string) => JSON.parse(calls(path).at(-1)![1].body);
const failure = (status: number, message: string, code?: string) => Object.assign(new Error(message), { status, data: { error: message, ...(code ? { code } : {}) } });
const domRect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
let stageRect = domRect(0, 0, 400, 400);
let overlayRect = domRect(0, 0, 400, 400);

beforeEach(() => {
  h.apiFetch.mockReset();
  h.push.mockReset();
  h.toast.success.mockReset();
  h.toast.error.mockReset();
  window.sessionStorage.clear();
  window.history.pushState({}, "", "/review?job=p1");
  answer = async () => payload();
  stageRect = domRect(0, 0, 400, 400);
  overlayRect = domRect(0, 0, 400, 400);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-spatial-overlay")) return overlayRect;
    if (this.hasAttribute("data-spatial-stage")) return stageRect;
    return domRect(0, 0, 0, 0);
  });
  draftSeq = 0;
  h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
    if (path === "/jobs/p1/review") return answer();
    return draftApi(path, init) ?? {};
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open(page: Partial<ReviewPageData> = {}) {
  answer = async () => payload(page);
  render(<ReviewPage jobId="p1" />);
  await screen.findByText("Design preview");
}
/** The selected slide's Design comment (Design must be selected), or the legacy Comment of a submission with no slides. */
const comment = () => screen.getByRole("textbox", { name: /Comment for Marketing/ }) as HTMLTextAreaElement;
/** Opens a plain (non-spatial) Design comment composer for the current slide. */
const addPlain = () => userEvent.click(screen.getByRole("button", { name: "Add comment without pin" }));
const general = () => screen.getByRole("textbox", { name: /General note for Marketing/ }) as HTMLTextAreaElement;
const titleBox = () => screen.getByRole("textbox", { name: "Content title" }) as HTMLInputElement;
const captionBox = () => screen.getByRole("textbox", { name: "Caption" }) as HTMLTextAreaElement;
const setText = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const slide = (n: number) => screen.getByRole("button", { name: `Slide ${n}` });
const reject = () => screen.getByRole("button", { name: "Reject" });
const approve = () => screen.getByRole("button", { name: "Approve" });
const chip = (name: "Text / data" | "Design") => screen.getByRole("button", { name }) as HTMLButtonElement;
const pressed = (name: "Text / data" | "Design") => chip(name).getAttribute("aria-pressed");
const isActive = (name: "Text / data" | "Design") => chip(name).className.includes("chip-active");
const pick = async (...names: ("Text / data" | "Design")[]) => { for (const n of names) await userEvent.click(chip(n)); };

describe("the page against the reference screenshots", () => {
  it("shows the first submission: header, preview card, Content, Comment and the footer, and no Previous rejection", async () => {
    await open({ artifacts: [{ platform: "linkedin", format: "pdf", slides: 3, width: 1, height: 1, files: ["/u/env-enforcement-carousel.pdf"] }], targets: [1, 2, 3].map((n) => target(n, { kind: "pdf_page", mediaUrl: "/u/env-enforcement-carousel.pdf" })) });
    expect(screen.getByRole("navigation").textContent).toBe("Content workspace / Review");
    expect(screen.getByRole("heading", { name: "Review", level: 1 })).toBeTruthy();
    expect(screen.getByTestId("subtitle").textContent).toBe("Submitted by Rina A. · Wed, 04 Mar 2026 · 10:12 · Path B · Dewi");
    expect(screen.getByText("LinkedIn · PDF · 3 pages")).toBeTruthy();
    expect(screen.getByText("Page 1 / 3 · env-enforcement-carousel.pdf")).toBeTruthy();
    expect(screen.getByText("Content title")).toBeTruthy();
    expect(screen.getByText("When Environmental Data Leads to Enforcement")).toBeTruthy();
    expect(screen.getByText("Caption")).toBeTruthy();
    expect(screen.getByText("Publishing")).toBeTruthy();
    expect(screen.getByText("LinkedIn · Instagram · Sat, 07 Mar 2099 · 08:00 WIB")).toBeTruthy();
    expect(screen.getByText("Read Only")).toBeTruthy(); // under Caption, no Required helper
    expect(screen.queryByText("Required")).toBeNull();
    expect(screen.getByRole("heading", { name: "Comment General / Note" })).toBeTruthy();
    expect(general().placeholder).toBe("Write a note about the whole post…");
    expect(screen.queryByRole("heading", { name: "Design comments" })).toBeNull(); // only with Design selected
    expect(screen.getByText("Only Admin can approve or reject")).toBeTruthy();
    expect(screen.queryByText("Previous rejection")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a resubmission shows Resubmitted, the revision and the Previous rejection card above Comment", async () => {
    await open({
      submission: { ...payload().submission, isResubmission: true, revision: 1 },
      previousRejection: { submissionId: "s0", number: 1, text: "Slide 3 text is too small." },
    });
    expect(screen.getByTestId("subtitle").textContent).toBe("Resubmitted by Rina A. · Wed, 04 Mar 2026 · 10:12 · Revision #1 · Path B · Dewi");
    const card = screen.getByText("Previous rejection").closest("[data-slot=card]") as HTMLElement;
    expect(within(card).getByText("Slide 3 text is too small.")).toBeTruthy();
    expect(card.compareDocumentPosition(screen.getByRole("heading", { name: "Comment General / Note" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(general().value).toBe(""); // old comments are never copied forward
  });

  it("a direct upload has no path token", async () => {
    await open({ path: null, designer: null });
    expect(screen.getByTestId("subtitle").textContent).toBe("Submitted by Rina A. · Wed, 04 Mar 2026 · 10:12");
  });
});

describe("Previous rejection: the earlier rejected submissions' own feedback", () => {
  const comment1 = (id: string, targetId: string, position: number, body: string) => ({ id, targetId, position, body, categories: [], authorName: "Admin A", createdAt: `2026-03-05T02:1${position}:00.000Z` });
  const row = (id: string, number: number, status: string, patch: Record<string, unknown> = {}) => ({ id, number, status, note: null, submittedAt: "2026-03-04T03:12:00.000Z", reviewedAt: null, ...patch });
  const resubmission = { submission: { ...payload().submission, id: "s3", number: 3, isResubmission: true, revision: 2 }, previousRejection: { submissionId: "s2", number: 2, text: "Roll-up of the second rejection" } };
  const first = payload({
    submission: { ...payload().submission, id: "s1", number: 1, status: "changes_requested", revisionCategories: ["text_data", "design"], generalNote: "Tighten the hook", textSuggestions: { title: "New title", text: "New caption" } },
    content: { title: "Old title", text: "Old caption" },
    targets: [target(1, { id: "x1" }), target(2, { id: "x2" })],
    comments: [comment1("c2", "x2", 2, "Logo too small"), comment1("c1", "x1", 1, "Wrong colour")],
    canDecide: false,
  });
  const second = payload({
    submission: { ...payload().submission, id: "s2", number: 2, status: "changes_requested", revisionCategories: ["design"], generalNote: null, textSuggestions: null },
    content: { title: "Other title", text: "Other caption" },
    targets: [target(1, { id: "y1" })],
    comments: [comment1("c3", "y1", 1, "Logo again")],
    canDecide: false,
  });
  const jobRows = [
    row("s3", 3, "pending"),
    row("s2", 2, "changes_requested", { reviewedAt: "2026-03-10T03:00:00.000Z" }),
    row("s1", 1, "changes_requested", { reviewedAt: "2026-03-05T02:14:00.000Z" }),
    row("s0", 0, "publish_ready"),
  ];
  const serve = (reviews: Record<string, unknown>, rows: unknown = jobRows, pending: ReviewPageData = payload(resubmission)) =>
    h.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/jobs/p1/review") return pending;
      if (path === "/jobs/p1") return { id: "p1", submissions: rows };
      const m = /^\/jobs\/p1\/submissions\/(\w+)\/review$/.exec(path);
      if (m && m[1] in reviews) {
        const r = reviews[m[1]];
        if (r instanceof Error) throw r;
        return r;
      }
      return {};
    });
  const show = async () => {
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    await screen.findAllByRole("region", { name: /rejection$/ });
  };
  const record = (n: number) => screen.getByRole("region", { name: `Submission #${n} rejection` });

  it("shows each earlier rejection oldest first with its categories, general note, original and proposed text and slide-grouped comments", async () => {
    serve({ s1: first, s2: second });
    await show();
    const regions = screen.getAllByRole("region", { name: /rejection$/ });
    expect(regions.map((r) => r.getAttribute("aria-label"))).toEqual(["Submission #1 rejection", "Submission #2 rejection"]);
    const one = within(record(1));
    expect(one.getByText("Submission #1 · by Rina A.")).toBeTruthy();
    expect(one.getByText("What needed revision")).toBeTruthy();
    expect(one.getByText("Text / data")).toBeTruthy();
    expect(one.getByText("Design")).toBeTruthy();
    expect(one.getByText("Tighten the hook")).toBeTruthy();
    const titleBlock = one.getByText("Content title").parentElement!;
    expect(within(titleBlock).getByText("Old title")).toBeTruthy();
    expect(within(titleBlock).getByText("New title")).toBeTruthy();
    const captionBlock = one.getByText("Caption").parentElement!;
    expect(within(captionBlock).getByText("Old caption")).toBeTruthy();
    expect(within(captionBlock).getByText("New caption")).toBeTruthy();
    const slide1 = one.getByText("Slide 1").parentElement!;
    const slide2 = one.getByText("Slide 2").parentElement!;
    expect(slide1.textContent).toContain("Wrong colour");
    expect(slide1.textContent).not.toContain("Logo too small");
    expect(slide2.textContent).toContain("Logo too small");
    expect(slide1.compareDocumentPosition(slide2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // slide order, not comment order
  });

  it("the rejection time is the submission's reviewedAt, shown apart from when it was sent", async () => {
    serve({ s1: first, s2: second });
    await show();
    expect(within(record(1)).getByText("Rejected Thu, 05 Mar 2026, 09:14 · Sent Wed, 04 Mar 2026 · 10:12")).toBeTruthy();
    expect(within(record(2)).getByText(/^Rejected Tue, 10 Mar 2026, 10:00/)).toBeTruthy();
  });

  it("each record shows only its own feedback (nothing is merged across submissions) and the roll-up note is not repeated", async () => {
    serve({ s1: first, s2: second });
    await show();
    const two = within(record(2));
    expect(two.getByText(/Logo again/)).toBeTruthy();
    expect(two.queryByText("Tighten the hook")).toBeNull();
    expect(two.queryByText("Text / data")).toBeNull();
    expect(two.queryByText("General note")).toBeNull();
    expect(two.queryByText("Text / data suggestions")).toBeNull();
    expect(within(record(1)).queryByText(/Logo again/)).toBeNull();
    expect(screen.queryByText("Roll-up of the second rejection")).toBeNull();
  });

  it("never reads the pending submission's own (empty) feedback and sends nothing", async () => {
    const pending = payload({
      ...resubmission,
      submission: { ...resubmission.submission, revisionCategories: ["design"], generalNote: "PENDING NOTE" },
      comments: [comment1("cp", "t1", 1, "PENDING COMMENT")],
    });
    serve({ s1: first, s2: second }, jobRows, pending);
    await show();
    const card = screen.getByRole("heading", { name: "Previous rejection" }).closest("[data-slot=card]") as HTMLElement;
    expect(card.textContent).not.toContain("PENDING");
    expect(h.apiFetch.mock.calls.filter((c) => c[1]?.method)).toHaveLength(0);
    expect(calls("/jobs/p1/submissions/s3/review")).toHaveLength(0);
    expect(general().value).toBe(""); // and nothing is copied into the new review
  });

  it("a legacy rejection shows its own note; a generated roll-up of its comments is not shown as a general note", async () => {
    const legacy = payload({ submission: { ...first.submission, revisionCategories: [], generalNote: null, textSuggestions: null, note: "Please redo the cover" }, comments: [], targets: [], content: {}, canDecide: false });
    const rolled = payload({ submission: { ...second.submission, revisionCategories: [], note: "[Design] Logo again" }, comments: second.comments, targets: second.targets, canDecide: false });
    serve({ s1: legacy, s2: rolled });
    await show();
    expect(within(record(1)).getByText("Please redo the cover")).toBeTruthy();
    expect(within(record(1)).queryByText("What needed revision")).toBeNull();
    expect(within(record(2)).queryByText("General note")).toBeNull();
    expect(within(record(2)).getByText(/Logo again/)).toBeTruthy();
  });

  it("falls back to the list row's note when one detail call fails, and to the card's own text when the history cannot be read", async () => {
    serve({ s1: first, s2: failure(500, "down") }, [row("s2", 2, "changes_requested", { note: "List note", reviewedAt: "2026-03-10T03:00:00.000Z" }), row("s1", 1, "changes_requested", { reviewedAt: "2026-03-05T02:14:00.000Z" })]);
    await show();
    expect(within(record(2)).getByText("List note")).toBeTruthy();
    expect(within(record(1)).getByText("Tighten the hook")).toBeTruthy();
    cleanup();

    h.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/jobs/p1/review") return payload(resubmission);
      throw failure(500, "down");
    });
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    expect(await screen.findByText("Roll-up of the second rejection")).toBeTruthy();
    expect(screen.queryAllByRole("region", { name: /rejection$/ })).toHaveLength(0);
    expect(approve().hasAttribute("disabled")).toBe(false); // the page itself is untouched
  });

  it("shows the card's own text while the history loads", async () => {
    h.apiFetch.mockImplementation((path: string) => (path === "/jobs/p1/review" ? Promise.resolve(payload(resubmission)) : new Promise(() => {})));
    render(<ReviewPage jobId="p1" />);
    expect(await screen.findByText("Roll-up of the second rejection")).toBeTruthy();
  });
});

describe("the design preview", () => {
  it("numbered squares for several targets, the active one marked; clicking and the arrow keys move between them", async () => {
    await open();
    expect(slide(1).getAttribute("aria-current")).toBe("true");
    expect(screen.getByAltText("Slide 1 of 3").getAttribute("src")).toBe("/u/1.png");
    await userEvent.click(slide(2));
    expect(slide(2).getAttribute("aria-current")).toBe("true");
    expect(screen.getByAltText("Slide 2 of 3")).toBeTruthy();
    expect(document.activeElement).toBe(slide(2)); // viewer stays mounted, focus stays on the slide button
    expect(screen.getByText("Image 2 of 3", { exact: true }).getAttribute("aria-live")).toBe("polite");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(slide(3).getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(slide(1).getAttribute("aria-current")).toBe("true");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(slide(3).getAttribute("aria-current")).toBe("true");
  });

  it("arrow keys are ignored while typing in the comment", async () => {
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "a");
    fireEvent.keyDown(comment(), { key: "ArrowRight" });
    expect(slide(1).getAttribute("aria-current")).toBe("true");
  });

  it("a single image has one target and no strip", async () => {
    await open({ targets: [target(1)] });
    expect(screen.getByAltText("Design").getAttribute("src")).toBe("/u/1.png");
    expect(screen.queryByRole("group", { name: "Slides" })).toBeNull();
    await pick("Design");
    await addPlain();
    expect(comment()).toBeTruthy();
  });

  it("an image that fails to load shows the placeholder and the comment still works", async () => {
    await open({ targets: [target(1)] });
    fireEvent.error(screen.getByAltText("Design"));
    expect(screen.getByText("This image could not be loaded.")).toBeTruthy();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Re-export");
    expect(comment().value).toBe("Re-export");
  });

  it("a video plays with controls and its poster", async () => {
    await open({ targets: [target(1, { kind: "video", mediaUrl: "/u/v.mp4", posterUrl: "/u/v.jpg" }), target(2)] });
    const video = document.querySelector("video")!;
    expect(video.getAttribute("src")).toBe("/u/v.mp4");
    expect(video.getAttribute("poster")).toBe("/u/v.jpg");
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.getAttribute("preload")).toBe("metadata");
    await userEvent.click(slide(2));
    expect(document.querySelector("video")).toBeNull();
  });

  it("a video with no poster has none", async () => {
    await open({ targets: [target(1, { kind: "video", mediaUrl: "/u/v.mp4" })] });
    expect(document.querySelector("video")!.hasAttribute("poster")).toBe(false);
  });

  it("PDF pages are numbered tiles and a link to the PDF, never page pictures", async () => {
    await open({ targets: [1, 2].map((n) => target(n, { kind: "pdf_page", mediaUrl: "/u/deck.pdf" })) });
    expect(screen.getByRole("button", { name: "Page 2" }).textContent).toBe("2");
    expect(screen.getByText("Page 1 of 2")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the PDF" }).getAttribute("href")).toBe("/u/deck.pdf");
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText("Page 1 / 2 · deck.pdf")).toBeTruthy();
  });
});

describe("the platform preview tab", () => {
  it("is the preserved platform preview: the accounts, their text, the media of the image and video targets (not PDF pages)", async () => {
    await open({ targets: [target(1), target(2, { kind: "video", mediaUrl: "/u/v.mp4" }), target(3, { kind: "pdf_page", mediaUrl: "/u/d.pdf" })] });
    await userEvent.click(screen.getByRole("tab", { name: "Platform preview" }));
    const preview = screen.getByTestId("platform-preview");
    expect(preview.dataset.account).toBe("Acme");
    expect(preview.dataset.text).toBe("Most regional monitoring fails.");
    expect(preview.dataset.comment).toBe("First comment");
    expect(preview.dataset.media).toBe("image:/u/1.png,video:/u/v.mp4");
    expect(screen.getByText(/31 \/ 3\D000 characters/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Acme IG/ }));
    expect(screen.getByTestId("platform-preview").dataset.text).toBe("Instagram caption");
    expect(screen.getByTestId("platform-preview").dataset.comment).toBe("IG first comment");
  });

  it("the selected slide and every draft survive a tab switch; the Design comments card stays on both tabs", async () => {
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.click(slide(2));
    await addPlain();
    await userEvent.type(comment(), "Second");
    await userEvent.click(screen.getByRole("tab", { name: "Platform preview" }));
    expect(comment().value).toBe("Second");
    await userEvent.click(screen.getByRole("tab", { name: "Design preview" }));
    expect(slide(2).getAttribute("aria-current")).toBe("true");
    expect(comment().value).toBe("Second");
  });
});

describe("per-slide Design comments", () => {
  it("the Design comment box appears below the preview only when Design is selected, and sits under the slide", async () => {
    await open();
    expect(screen.queryByRole("heading", { name: "Design comments" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /Comment for Marketing/ })).toBeNull();
    await pick("Design");
    const heading = screen.getByRole("heading", { name: "Design comments" });
    expect(screen.getByAltText("Slide 1 of 3").compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Slide 1 of 3", { selector: "p" })).toBeTruthy();
    await pick("Design"); // off again: hidden, the draft is kept
    expect(screen.queryByRole("heading", { name: "Design comments" })).toBeNull();
  });

  it("each slide has its own draft, restored when it is selected again, and nothing is sent while typing or switching", async () => {
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "One");
    await userEvent.click(slide(3));
    await addPlain();
    expect(comment().value).toBe("");
    await userEvent.type(comment(), "Three");
    await userEvent.click(slide(1));
    expect(comment().value).toBe("One");
    await userEvent.click(slide(3));
    expect(comment().value).toBe("Three");
    expect(h.apiFetch.mock.calls.map((c) => c[0])).toEqual(["/jobs/p1/review"]);
  });

  it("a draft survives turning Design off and on", async () => {
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Kept");
    await pick("Design", "Design");
    expect(comment().value).toBe("Kept");
  });
});

describe("saved Design comments (shared drafts)", () => {
  const draftCalls = () => h.apiFetch.mock.calls.filter((c) => String(c[0]).startsWith("/jobs/p1/review/drafts"));
  const saveBtn = () => screen.getByRole("button", { name: /^(Save comment|Save changes to comment|Retry save comment)/ }) as HTMLButtonElement;
  const stored = { id: "d-1", targetId: "t1", body: "Fix the logo", anchorX: null, anchorY: null, version: 3 };
  const storedPin = { id: "d-2", targetId: "t1", body: "Pinned note", anchorX: 0.25, anchorY: 0.75, version: 2 };
  const pinNew = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Add Design Comment" }));
    fireEvent.click(document.querySelector("[data-spatial-overlay]") as HTMLElement, { clientX: 200, clientY: 200 });
  };
  const pins = () => screen.queryAllByRole("button", { name: /^Pin \d+ of \d+ on / });
  /** A request whose answer the test releases by hand. */
  const hold = () => { let release!: (v: unknown) => void; const promise = new Promise((r) => { release = r; }); return { promise, release }; };
  const onDrafts = (fn: (path: string, init?: Init) => unknown) =>
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => (path === "/jobs/p1/review" ? payload() : path.startsWith("/jobs/p1/review/drafts") ? fn(path, init) : {}));

  it("a new pinned comment goes Not saved yet → Saving… → Saved even when the answer has no anchors, keeps its pin, and a change is a PATCH", async () => {
    const post = hold();
    onDrafts((path, init) => (init?.method === "POST" ? post.promise : draftApi(path, init)));
    await open();
    await pinNew();
    expect(saveBtn().disabled).toBe(true); // blank
    await userEvent.type(comment(), "Fix the logo");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(saveBtn().textContent).toBe("Save");
    await userEvent.click(saveBtn());
    expect(await screen.findByText("Saving\u2026")).toBeTruthy();
    expect(saveBtn().disabled).toBe(true);
    expect(JSON.parse(draftCalls()[0][1].body)).toMatchObject({ body: "Fix the logo", anchorX: 0.5, anchorY: 0.5 });
    post.release({ draft: { id: "srv-9", targetId: "t1", body: "Fix the logo", version: 1 } }); // no anchors in the answer
    await screen.findByText("Saved");
    expect(screen.queryByText("Not saved yet")).toBeNull();
    expect(pins()).toHaveLength(1);
    expect(saveBtn().textContent).toBe("Save changes");
    expect(saveBtn().disabled).toBe(true);

    await userEvent.type(comment(), "!");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    await userEvent.click(saveBtn());
    await screen.findByText("Saved");
    expect(draftCalls().map((c) => c[1].method)).toEqual(["POST", "PATCH"]);
    expect(draftCalls()[1][0]).toBe("/jobs/p1/review/drafts/srv-9");
    expect(JSON.parse(draftCalls()[1][1].body)).toMatchObject({ version: 1, body: "Fix the logo!", anchorX: 0.5, anchorY: 0.5 });
    expect(pins()).toHaveLength(1);
  });

  it("an answer with null anchors for a pinned comment is Saved too", async () => {
    onDrafts((path, init) => (init?.method === "POST" ? { draft: { id: "srv-9", targetId: "t1", body: "Fix", version: 1, anchorX: null, anchorY: null } } : draftApi(path, init)));
    await open();
    await pinNew();
    await userEvent.type(comment(), "Fix");
    await userEvent.click(saveBtn());
    await screen.findByText("Saved");
    expect(pins()).toHaveLength(1);
  });

  it("a saved pinned comment loaded from the server is Saved; editing it is Not saved yet / Save changes, and Save PATCHes it with its version and pin", async () => {
    await open({ drafts: [storedPin, stored] });
    expect(screen.getAllByText("Saved")).toHaveLength(2); // a pinned and a plain one
    expect(pressed("Design")).toBe("true");
    const box = screen.getAllByRole("textbox", { name: /Comment for Marketing/ })[0];
    setText(box, "Pinned note, edited");
    expect(screen.getAllByText("Not saved yet")).toHaveLength(1);
    expect(screen.getAllByText("Saved")).toHaveLength(1);
    const btn = screen.getByRole("button", { name: "Save changes to comment (pin 1)" }) as HTMLButtonElement;
    expect(btn.textContent).toBe("Save changes");
    await userEvent.click(btn);
    await waitFor(() => expect(screen.getAllByText("Saved")).toHaveLength(2));
    expect(draftCalls()).toHaveLength(1);
    expect(draftCalls()[0][0]).toBe("/jobs/p1/review/drafts/d-2");
    expect(draftCalls()[0][1].method).toBe("PATCH");
    expect(JSON.parse(draftCalls()[0][1].body)).toMatchObject({ submissionId: "s1", version: 2, body: "Pinned note, edited", anchorX: 0.25, anchorY: 0.75 });
  });

  it("clicking Save twice in one batch sends one request and ends Saved", async () => {
    const post = hold();
    onDrafts((path, init) => (init?.method === "POST" ? post.promise : draftApi(path, init)));
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Once");
    const btn = saveBtn();
    act(() => { btn.click(); btn.click(); });
    post.release({ draft: { id: "srv-1", targetId: "t1", body: "Once", version: 1, anchorX: null, anchorY: null } });
    await screen.findByText("Saved");
    expect(draftCalls()).toHaveLength(1);

    const patch = hold();
    onDrafts((path, init) => (init?.method === "PATCH" ? patch.promise : draftApi(path, init)));
    await userEvent.type(comment(), "!");
    const again = saveBtn();
    act(() => { again.click(); again.click(); });
    patch.release({ draft: { id: "srv-1", targetId: "t1", body: "Once!", version: 2, anchorX: null, anchorY: null } });
    await screen.findByText("Saved");
    expect(draftCalls().filter((c) => c[1].method === "PATCH")).toHaveLength(1);
    expect(screen.queryByText(/Save failed/)).toBeNull();
  });

  it("after a failed save, typing makes it Not saved yet again (no stale failure) and the next Save works", async () => {
    let fail = true;
    onDrafts((path, init) => { if (fail) throw failure(500, "The server is down."); return draftApi(path, init); });
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Keep");
    await userEvent.click(saveBtn());
    await screen.findByText("Save failed: The server is down.");
    expect(screen.queryByText("Saved")).toBeNull();
    expect(saveBtn().textContent).toBe("Retry");
    await userEvent.type(comment(), " me");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(screen.queryByText(/Save failed/)).toBeNull();
    expect(saveBtn().textContent).toBe("Save");
    fail = false;
    await userEvent.click(saveBtn());
    await screen.findByText("Saved");
    expect(comment().value).toBe("Keep me");
  });

  it("a stale version (409) is Save failed with the text kept, never Saved", async () => {
    await open({ drafts: [stored] });
    onDrafts(() => { throw failure(409, "This comment changed elsewhere. Reload the page.", "STALE_DRAFT"); });
    setText(comment(), "Newer text");
    await userEvent.click(saveBtn());
    await screen.findByText("Save failed: This comment changed elsewhere. Reload the page.");
    expect(screen.queryByText("Saved")).toBeNull();
    expect(comment().value).toBe("Newer text");
  });

  it("a saved comment that was cleared is Not saved yet (not Saved) with Save disabled, and Remove still works", async () => {
    await open({ drafts: [stored] });
    setText(comment(), "   ");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(saveBtn().disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Remove draft comment" }) as HTMLButtonElement).disabled).toBe(false);
    setText(comment(), "Fix the logo "); // back to what the server holds
    expect(screen.getByText("Saved")).toBeTruthy();
  });

  it("each slide's comment keeps its own save status", async () => {
    onDrafts((path, init) => {
      if (init?.method === "POST" && JSON.parse(init.body!).body === "Two") throw failure(500, "Slide two failed.");
      return draftApi(path, init);
    });
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "One");
    await userEvent.click(saveBtn());
    await screen.findByText("Saved");
    await userEvent.click(slide(2));
    await addPlain();
    await userEvent.type(comment(), "Two");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    await userEvent.click(saveBtn());
    await screen.findByText("Save failed: Slide two failed.");
    await userEvent.click(slide(1));
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(screen.queryByText(/Save failed/)).toBeNull();
    await userEvent.click(slide(2));
    expect(screen.getByText("Save failed: Slide two failed.")).toBeTruthy();
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("Reject that deletes a cleared saved comment and then stops on another failed save leaves nothing stuck Saving…", async () => {
    await open({ drafts: [stored] });
    setText(comment(), "");
    await userEvent.click(slide(2));
    await addPlain();
    await userEvent.type(comment(), "Two");
    onDrafts((path, init) => {
      if (init?.method === "POST") throw failure(500, "The server is down.");
      return draftApi(path, init);
    });
    await userEvent.click(reject());
    await screen.findByText("Save failed: The server is down.");
    expect(screen.queryByText("Saving\u2026")).toBeNull();
    expect(draftCalls().some((c) => c[1].method === "DELETE")).toBe(true);
    expect((reject() as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows the comments the reviewers already saved, with Design on, as Saved", async () => {
    await open({ drafts: [stored] });
    expect(pressed("Design")).toBe("true");
    expect(comment().value).toBe("Fix the logo");
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("Saved");
    expect(saveBtn().disabled).toBe(true);
  });

  it("Save stores a new comment once (with its key), then a change goes with the version it was read at", async () => {
    await open();
    await pick("Design");
    await addPlain();
    expect(saveBtn().disabled).toBe(true); // blank: nothing to save
    await userEvent.type(comment(), "  Fix the logo ");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    await userEvent.click(saveBtn());
    await screen.findByText("Saved");
    expect(JSON.parse(draftCalls()[0][1].body)).toEqual({ submissionId: "s1", targetId: "t1", clientKey: expect.any(String), body: "Fix the logo", anchorX: null, anchorY: null });
    await userEvent.type(comment(), "!");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    await userEvent.click(saveBtn());
    await screen.findByText("Saved");
    expect(draftCalls()[1][0]).toBe("/jobs/p1/review/drafts/srv-1");
    expect(draftCalls()[1][1].method).toBe("PATCH");
    expect(JSON.parse(draftCalls()[1][1].body)).toMatchObject({ submissionId: "s1", version: 1, body: "Fix the logo !" });
  });

  it("a failed save says why, keeps the text and can be retried", async () => {
    let fail = true;
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
      if (path === "/jobs/p1/review") return payload();
      if (fail && path === "/jobs/p1/review/drafts") throw failure(409, "This review was already decided.", "NOT_PENDING");
      return draftApi(path, init) ?? {};
    });
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Keep me");
    await userEvent.click(saveBtn());
    await screen.findByText("Save failed: This review was already decided.");
    expect(comment().value).toBe("Keep me");
    fail = false;
    await userEvent.click(saveBtn());
    await screen.findByText("Saved");
  });

  it("Reject saves every comment first and sends their ids; a failed save stops the Reject and keeps the text", async () => {
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Fix the logo");
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(draftCalls()).toHaveLength(1);
    expect(h.apiFetch.mock.calls.findIndex((c) => c[0] === "/jobs/p1/review/drafts")).toBeLessThan(h.apiFetch.mock.calls.findIndex((c) => c[0] === "/jobs/p1/reject"));
    expect(bodyOf("/jobs/p1/reject").comments).toEqual([{ targetId: "t1", body: "Fix the logo", draftId: "srv-1" }]);

    cleanup();
    h.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/jobs/p1/review") return payload();
      throw failure(500, "The server is down.");
    });
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Keep me");
    await userEvent.click(reject());
    await screen.findByText("Save failed: The server is down.");
    expect(calls("/jobs/p1/reject")).toHaveLength(1); // only the first round's
    expect(comment().value).toBe("Keep me");
  });

  it("Remove deletes a saved comment on the server; one already gone (404) is removed too", async () => {
    await open({ drafts: [stored] });
    h.apiFetch.mockImplementation(async (path: string) => { if (path.startsWith("/jobs/p1/review/drafts/")) throw failure(404, "Gone", "DRAFT_NOT_FOUND"); return {}; });
    await userEvent.click(screen.getByRole("button", { name: "Remove draft comment" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: /Comment for Marketing/ })).toBeNull());
    expect(draftCalls()[0][0]).toBe("/jobs/p1/review/drafts/d-1?submissionId=s1");
    expect(draftCalls()[0][1].method).toBe("DELETE");
  });

  it("Approve never touches the draft routes", async () => {
    await open({ drafts: [stored] });
    await userEvent.click(approve());
    await waitFor(() => expect(calls("/jobs/p1/schedule").length).toBeGreaterThan(0));
    expect(draftCalls()).toHaveLength(0);
  });
});
describe("What needs revision?", () => {
  it("is the first card of the right column, above Content, with its description and two independent toggles, none picked at first", async () => {
    await open();
    const heading = screen.getByRole("heading", { name: "What needs revision?" });
    expect(screen.getByText("Select the areas that need changes. You can select both.")).toBeTruthy();
    expect(heading.compareDocumentPosition(screen.getByRole("heading", { name: "Content" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByAltText("Slide 1 of 3").compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // the left column comes first
    expect(["Text / data", "Design"].map((n) => chip(n as "Design").type)).toEqual(["button", "button"]);
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["false", "false"]);
    expect([isActive("Text / data"), isActive("Design")]).toEqual([false, false]);
  });

  it("Text / data only, Design only and both highlight on their own", async () => {
    await open();
    await pick("Text / data");
    expect([pressed("Text / data"), pressed("Design"), isActive("Text / data"), isActive("Design")]).toEqual(["true", "false", true, false]);
    await pick("Text / data"); // toggles off
    expect(pressed("Text / data")).toBe("false");
    await pick("Design");
    expect([pressed("Text / data"), pressed("Design"), isActive("Design")]).toEqual(["false", "true", true]);
    await pick("Text / data"); // the other one stays
    expect([pressed("Text / data"), pressed("Design"), isActive("Text / data"), isActive("Design")]).toEqual(["true", "true", true, true]);
  });

  it("is one choice for the whole submission: it survives slide and tab switches, and no chip is left in the comment box", async () => {
    await open();
    await pick("Design", "Text / data");
    await userEvent.click(slide(2));
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);
    await userEvent.click(screen.getByRole("tab", { name: "Platform preview" }));
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);
    await userEvent.click(screen.getByRole("tab", { name: "Design preview" }));
    await userEvent.click(slide(1));
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);
    expect(screen.getAllByRole("button", { name: "Design" })).toHaveLength(1);
    const card = screen.getByRole("heading", { name: "Design comments" }).closest("[data-slot=card]") as HTMLElement;
    expect(within(card).queryByRole("button", { name: /Design|Text/ })).toBeNull();
  });

  it("a single image shows it too; the toggles are off when the review is read-only; a submission with no slide targets has none", async () => {
    await open({ targets: [target(1)] });
    expect(chip("Design")).toBeTruthy();
    cleanup();
    await open({ canDecide: false });
    expect(chip("Design").disabled).toBe(true);
    expect(chip("Text / data").disabled).toBe(true);
    cleanup();
    await open({ targets: [] });
    expect(screen.queryByRole("heading", { name: "What needs revision?" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Design" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Text / data" })).toBeNull();
  });
});

describe("Content: read-only until Text / data is selected", () => {
  it("shows the actual title and caption read-only with a Read Only helper, and no inputs", async () => {
    await open();
    expect(screen.getByText("When Environmental Data Leads to Enforcement")).toBeTruthy();
    expect(screen.getByText("Most regional monitoring fails.")).toBeTruthy();
    expect(screen.getByText("Read Only")).toBeTruthy();
    expect(screen.queryByText("Required")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Content title" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Caption" })).toBeNull();
  });

  it("selecting Text / data makes both editable, seeded with the actual values, and removes Read Only; Publishing stays read-only", async () => {
    await open();
    await pick("Text / data");
    expect(titleBox().value).toBe("When Environmental Data Leads to Enforcement");
    expect(captionBox().value).toBe("Most regional monitoring fails.");
    expect(screen.queryByText("Read Only")).toBeNull();
    expect(screen.getByText("Publishing")).toBeTruthy();
    expect(screen.getByText("LinkedIn · Instagram · Sat, 07 Mar 2099 · 08:00 WIB")).toBeTruthy();
    expect(screen.queryAllByRole("textbox", { name: /Publishing/ })).toHaveLength(0);
    await pick("Text / data"); // off again: read-only, and the typed value is kept for the next time
    expect(screen.getByText("Read Only")).toBeTruthy();
  });

  it("an edit is a suggestion only: nothing is sent or saved while typing, and an edit survives switching the toggle", async () => {
    await open();
    await pick("Text / data");
    await userEvent.type(titleBox(), " X");
    await pick("Text / data", "Text / data");
    expect(titleBox().value).toBe("When Environmental Data Leads to Enforcement X");
    expect(h.apiFetch.mock.calls.map((c) => c[0])).toEqual(["/jobs/p1/review"]);
  });

  it("a legacy submission (no slide targets) keeps the read-only Content and the old Comment card", async () => {
    await open({ targets: [] });
    expect(screen.getByText("Read Only")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Comment" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Comment General / Note" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Design comments" })).toBeNull();
  });
});

describe("Comment General / Note", () => {
  it("is a submission-level card below Content (and below Previous rejection), never replacing the Design comments", async () => {
    await open({
      submission: { ...payload().submission, isResubmission: true, revision: 1 },
      previousRejection: { submissionId: "s0", number: 1, text: "Slide 3 text is too small." },
    });
    await pick("Design");
    const note = screen.getByRole("heading", { name: "Comment General / Note" });
    expect(screen.getByRole("heading", { name: "Content" }).compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Previous rejection" }).compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Design comments" })).toBeTruthy();
    // it is the same note on every slide
    await userEvent.type(general(), "Overall");
    await userEvent.click(slide(3));
    expect(general().value).toBe("Overall");
  });
});

describe("Reject: validation before any request", () => {
  const nothingSent = () => expect(calls("/jobs/p1/reject")).toHaveLength(0);

  it("no category: refused on the What needs revision? card, focused, and the error clears when one is picked", async () => {
    await open();
    await userEvent.click(reject());
    nothingSent();
    expect(screen.getByRole("alert").textContent).toBe(CATEGORY_REQUIRED_TEXT);
    expect(document.activeElement).toBe(chip("Text / data"));
    await pick("Design");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Text / data selected with no change and no note: refused on the title (focused); a suggestion or a note lets it through", async () => {
    await open();
    await pick("Text / data");
    await userEvent.click(reject());
    nothingSent();
    expect(screen.getByRole("alert").textContent).toBe(TEXT_DATA_REQUIRED_TEXT);
    expect(document.activeElement).toBe(titleBox());
    await userEvent.type(titleBox(), "!");
    await userEvent.type(titleBox(), "{Backspace}"); // restored: no longer a change
    await userEvent.click(reject());
    nothingSent();
    await userEvent.type(general(), "Please reword");
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
  });

  it("Design selected with no non-empty comment: refused on the Design comment (focused); whitespace is no comment", async () => {
    await open();
    await pick("Design");
    await userEvent.click(slide(2));
    await addPlain();
    await userEvent.type(comment(), "   ");
    await userEvent.click(reject());
    nothingSent();
    expect(screen.getByRole("alert").textContent).toBe(COMMENT_REQUIRED_TEXT);
    expect(comment().getAttribute("aria-invalid")).toBe("true");
    expect(comment().getAttribute("aria-describedby")).toBe(screen.getByRole("alert").id);
    expect(document.activeElement).toBe(comment());
    expect(slide(2).getAttribute("aria-current")).toBe("true"); // the selected slide stays
    await userEvent.type(comment(), "x");
    expect(comment().getAttribute("aria-invalid")).toBeNull();
  });

  it("both selected need both: the text side is checked first, then the design side", async () => {
    await open();
    await pick("Text / data", "Design");
    await addPlain();
    await userEvent.type(comment(), "Fix");
    await userEvent.click(reject());
    expect(screen.getByRole("alert").textContent).toBe(TEXT_DATA_REQUIRED_TEXT);
    await userEvent.type(general(), "Note");
    await userEvent.clear(comment());
    await userEvent.click(reject());
    expect(screen.getByRole("alert").textContent).toBe(COMMENT_REQUIRED_TEXT);
    nothingSent();
  });

  it("a suggestion while Text / data is off, or a comment while Design is off, is flagged on the card, not silently sent; the drafts stay", async () => {
    await open();
    await pick("Text / data");
    await userEvent.type(titleBox(), " X");
    await pick("Text / data", "Design");
    await addPlain();
    await userEvent.type(comment(), "Fix");
    await userEvent.click(reject());
    nothingSent();
    expect(screen.getByRole("alert").textContent).toBe(TEXT_OFF_TEXT);
    expect(document.activeElement).toBe(chip("Text / data"));
    await pick("Design"); // Design off, Text / data off... picks Text / data back
    await pick("Text / data");
    expect(titleBox().value).toBe("When Environmental Data Leads to Enforcement X");
    await userEvent.click(reject());
    expect(screen.getByRole("alert").textContent).toBe(DESIGN_OFF_TEXT);
    nothingSent();
    await pick("Design");
    expect(comment().value).toBe("Fix");
  });

  it("an emptied title is refused (restore it or write a new one); a title over 200 is refused with the number", async () => {
    await open();
    await pick("Text / data");
    await userEvent.clear(titleBox());
    await userEvent.click(reject());
    expect(screen.getByRole("alert").textContent).toBe(suggestionEmptyText("title"));
    setText(titleBox(), "a".repeat(201));
    expect(screen.getByRole("alert").textContent).toBe(titleTooLongText(201));
    await userEvent.click(reject());
    nothingSent();
    setText(titleBox(), "a".repeat(200));
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/reject").textSuggestions).toEqual({ title: "a".repeat(200) });
  });

  it("2,000 emoji pass for the general note and a comment (code points, after trim)", async () => {
    await open();
    await pick("Text / data", "Design");
    await addPlain();
    setText(general(), `  ${"😀".repeat(2000)}  `);
    setText(comment(), "😀".repeat(2000));
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/reject").generalNote).toBe("😀".repeat(2000));
    expect(bodyOf("/jobs/p1/reject").comments[0].body).toBe("😀".repeat(2000));
  });

  it("2,001 emoji are refused with the count and the offending field focused/shown, without sending", async () => {
    await open();
    await pick("Text / data", "Design");
    await addPlain();
    setText(general(), "😀".repeat(2001));
    await userEvent.click(reject());
    expect(document.activeElement).toBe(general());
    expect(screen.getByRole("alert").textContent).toMatch(/2,000/);
    setText(general(), "ok");
    await userEvent.click(slide(2));
    await addPlain();
    setText(comment(), "😀".repeat(2001));
    await userEvent.click(slide(1));
    setText(comment(), "fine");
    await userEvent.click(reject());
    expect(slide(2).getAttribute("aria-current")).toBe("true");
    expect(comment().getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toMatch(/2,000/);
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
  });
});

describe("Reject", () => {
  it("sends the categories, changed suggestions, general note and ALL non-empty trimmed comments in ONE call, then returns to the opener", async () => {
    window.sessionStorage.setItem("ph:review-opener", JSON.stringify({ jobId: "p1", path: "/jobs?filter=review" }));
    await open();
    await pick("Design", "Text / data"); // clicked in the other order: sent canonical
    await addPlain();
    setText(titleBox(), titleBox().value.slice(0, -1)); // a changed title
    setText(captionBox(), "Most regional monitoring fails."); // restored: omitted
    setText(general(), "  Overall: tighten it  ");
    setText(comment(), "  Fix the logo  ");
    await userEvent.click(slide(2));
    await addPlain();
    setText(comment(), "   "); // whitespace only: ignored
    await userEvent.click(slide(3));
    await addPlain();
    setText(comment(), "Text too small");
    await userEvent.click(slide(1)); // the selected slide does not matter
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/reject")).toEqual({
      submissionId: "s1",
      revisionCategories: ["text_data", "design"],
      generalNote: "Overall: tighten it",
      textSuggestions: { title: "When Environmental Data Leads to Enforcemen" },
      comments: [{ targetId: "t1", body: "Fix the logo", draftId: expect.any(String) }, { targetId: "t3", body: "Text too small", draftId: expect.any(String) }],
    });
    expect(calls("/jobs/p1/schedule")).toHaveLength(0);
    expect(h.apiFetch.mock.calls.filter((c) => c[1]?.method === "POST" && !String(c[0]).includes("/review/drafts"))).toHaveLength(1); // the reject; the comments were saved first
    expect(h.toast.success).toHaveBeenCalled();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs?filter=review"));
    expect(window.sessionStorage.getItem("ph:review-opener")).toBeNull();
    expect(screen.getByText("Sent back to Marketing")).toBeTruthy();
  });

  it("a design-only rejection sends just the category and the comments; a text-only one just the category, the note and the suggestion", async () => {
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "Logo");
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/reject")).toEqual({ submissionId: "s1", revisionCategories: ["design"], comments: [{ targetId: "t1", body: "Logo", draftId: expect.any(String) }] });

    cleanup();
    h.apiFetch.mockClear();
    await open();
    await pick("Text / data");
    await userEvent.clear(captionBox());
    await userEvent.type(captionBox(), "A new caption");
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/reject")).toEqual({ submissionId: "s1", revisionCategories: ["text_data"], textSuggestions: { text: "A new caption" } });
  });

  it("a failed Reject keeps every draft, category and suggestion and the page; an uncoded failure is a toast", async () => {
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
      if (path === "/jobs/p1/review") return payload();
      const saved = draftApi(path, init);
      if (saved) return saved;
      throw failure(500, "The server is down.");
    });
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    await pick("Text / data", "Design");
    await userEvent.type(titleBox(), "?");
    await userEvent.type(general(), "Note");
    await addPlain();
    await userEvent.type(comment(), "One");
    await userEvent.click(slide(2));
    await addPlain();
    await userEvent.type(comment(), "Two");
    await userEvent.click(reject());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The server is down."));
    expect(h.push).not.toHaveBeenCalled();
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);
    expect(titleBox().value).toBe("When Environmental Data Leads to Enforcement?");
    expect(general().value).toBe("Note");
    expect(comment().value).toBe("Two");
    await userEvent.click(slide(1));
    expect(comment().value).toBe("One");
    expect((reject() as HTMLButtonElement).disabled).toBe(false);
    expect(approve().hasAttribute("disabled")).toBe(false); // Approve is available even with drafts (it discards them)
  });

  it.each([
    ["CATEGORY_REQUIRED", "categories"], ["INVALID_CATEGORY", "categories"],
    ["TEXT_DATA_REQUIRED", "title"], ["INVALID_SUGGESTION", "caption"],
    ["NOTE_TOO_LONG", "general"],
    ["COMMENT_REQUIRED", "comment"], ["COMMENT_TOO_LONG", "comment"], ["INVALID_TARGET", "comment"], ["INVALID_TEXT", "comment"],
  ])("a server %s shows on its field (%s), keeps everything, and is no toast", async (code, field) => {
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
      if (path === "/jobs/p1/review") return payload();
      const saved = draftApi(path, init);
      if (saved) return saved;
      throw failure(400, `Refused: ${code}`, code);
    });
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    await pick("Text / data", "Design");
    await userEvent.type(captionBox(), " more");
    await addPlain();
    await userEvent.type(comment(), "One");
    await userEvent.click(reject());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`Refused: ${code}`);
    expect(h.toast.error).not.toHaveBeenCalled();
    const card: Record<string, string> = { categories: "What needs revision?", title: "Content", caption: "Content", general: "Comment General / Note", comment: "Design comments" };
    expect(alert.closest("[data-slot=card]")!.textContent).toContain(card[field]);
    expect(comment().value).toBe("One");
    expect(captionBox().value).toBe("Most regional monitoring fails. more");
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);
    await userEvent.type(comment(), "!"); // an edit clears the refusal
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each(["NOT_PENDING", "STALE_SUBMISSION", "ALREADY_ANSWERED", "SUBMISSION_REQUIRED", "INVALID_REQUEST"])("a server %s is shown by the buttons, with the drafts kept and no toast", async (code) => {
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
      if (path === "/jobs/p1/review") return payload();
      const saved = draftApi(path, init);
      if (saved) return saved;
      throw failure(409, `Refused: ${code}`, code);
    });
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "One");
    await userEvent.click(reject());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`Refused: ${code}`);
    expect(alert.closest("[data-slot=card]")!.textContent).toContain("Only Admin can approve or reject");
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(comment().value).toBe("One");
    expect(h.push).not.toHaveBeenCalled();
  });

  it("INVALID_TEXT with only a general note is shown on the note", async () => {
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
      if (path === "/jobs/p1/review") return payload();
      const saved = draftApi(path, init);
      if (saved) return saved;
      throw failure(400, "Bad text", "INVALID_TEXT");
    });
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    await pick("Text / data");
    await userEvent.type(general(), "Note");
    await userEvent.click(reject());
    expect((await screen.findByRole("alert")).closest("[data-slot=card]")!.textContent).toContain("Comment General / Note");
  });

  it("a submission with no slide targets rejects with the legacy note alone, no comments array", async () => {
    await open({ targets: [] });
    expect(screen.getByText("No slide media was sent with this submission.")).toBeTruthy();
    await userEvent.click(reject());
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toBe("Write feedback to reject");
    await userEvent.type(comment(), "  Needs a new hook  ");
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/reject")).toEqual({ note: "Needs a new hook" });
    expect(screen.queryByRole("button", { name: "Design" })).toBeNull();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/tasks"));
  });
});

describe("Approve", () => {
  const off = () => approve().hasAttribute("disabled");

  it("stays enabled while any feedback exists (a category, a comment on any slide even hidden, a suggestion, the general note), and still approves", async () => {
    await open();
    expect(off()).toBe(false);
    await pick("Design");
    expect(off()).toBe(false); // a category alone does not gate Approve
    await addPlain();
    setText(comment(), "  ");
    await pick("Design");
    expect(off()).toBe(false); // whitespace is no draft
    await pick("Design");
    await userEvent.click(slide(2));
    await addPlain();
    setText(comment(), "Never saved");
    await userEvent.click(slide(1)); // another slide with a draft: still enabled
    await pick("Design"); // Design off: the hidden comment still does not gate Approve
    expect(screen.queryByRole("heading", { name: "Design comments" })).toBeNull();
    expect(off()).toBe(false);
    await pick("Design");
    await userEvent.click(slide(2));
    await userEvent.clear(comment());
    await pick("Design");
    expect(off()).toBe(false);

    setText(general(), "A note");
    expect(off()).toBe(false);
    await userEvent.clear(general());
    expect(off()).toBe(false);

    await pick("Text / data");
    setText(titleBox(), `${titleBox().value}!`);
    await pick("Text / data"); // off: the changed suggestion does not gate Approve
    expect(off()).toBe(false);
    await pick("Text / data");
    setText(titleBox(), titleBox().value.slice(0, -1)); // restored: no draft
    await pick("Text / data");
    expect(off()).toBe(false);
    await userEvent.click(approve());
    await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
  });

  it("never calls the reject endpoint", async () => {
    await open();
    await userEvent.click(approve());
    await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
  });

  it("approves and schedules with no comments or categories, and returns to /tasks with no opener", async () => {
    const scheduled = vi.fn();
    window.addEventListener("ph:post-scheduled", scheduled);
    await open();
    await userEvent.click(approve());
    await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
    expect(Object.keys(bodyOf("/jobs/p1/schedule"))).toEqual(["scheduledFor"]);
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/tasks"));
    expect(scheduled).toHaveBeenCalled();
    expect(screen.getByText("Approved")).toBeTruthy();
    window.removeEventListener("ph:post-scheduled", scheduled);
  });

  it("approves a legacy submission even with an unsent legacy note, sending only scheduledFor", async () => {
    await open({ targets: [] });
    expect(off()).toBe(false);
    await userEvent.type(comment(), "Legacy unsent note");
    expect(off()).toBe(false);
    await userEvent.click(approve());
    await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/schedule")).toEqual({ scheduledFor: payload().post.scheduledFor });
    expect(Object.keys(bodyOf("/jobs/p1/schedule"))).toEqual(["scheduledFor"]);
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
  });

  it("a failed Approve keeps every local draft and feedback on the page, toasts, and stays usable", async () => {
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
      if (path === "/jobs/p1/review") return payload();
      const saved = draftApi(path, init);
      if (saved) return saved;
      throw failure(409, "The date has passed.", "DATE_PASSED");
    });
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    fireEvent.click(screen.getByRole("button", { name: "Text / data" }));
    fireEvent.click(screen.getByRole("button", { name: "Design" }));
    fireEvent.click(screen.getByRole("button", { name: "Add comment without pin" }));
    setText(comment(), "Plain draft");
    fireEvent.click(screen.getByRole("button", { name: "Add Design Comment" }));
    const layer = document.querySelector("[data-spatial-overlay]") as HTMLElement;
    fireEvent.click(layer, { clientX: 200, clientY: 200 });
    const boxes = screen.getAllByRole("textbox", { name: /Comment for Marketing/ }) as HTMLTextAreaElement[];
    expect(boxes).toHaveLength(2);
    setText(boxes[1], "Pinned draft");
    setText(titleBox(), `${titleBox().value}?`);
    setText(general(), "Keep me");
    expect(screen.getAllByRole("button", { name: /^Pin \d+ of \d+ on / })).toHaveLength(1);

    fireEvent.click(approve());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The date has passed."));
    expect(approve().hasAttribute("disabled")).toBe(false);
    expect(calls("/jobs/p1/schedule")).toHaveLength(1);
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
    expect(h.push).not.toHaveBeenCalled();
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);
    expect(titleBox().value).toBe("When Environmental Data Leads to Enforcement?");
    expect(general().value).toBe("Keep me");
    const afterFailure = screen.getAllByRole("textbox", { name: /Comment for Marketing/ }) as HTMLTextAreaElement[];
    expect(afterFailure).toHaveLength(2);
    expect(afterFailure[0].value).toBe("Plain draft");
    expect(afterFailure[1].value).toBe("Pinned draft");
    expect(screen.getAllByRole("button", { name: /^Pin \d+ of \d+ on / })).toHaveLength(1);
  });
});

describe("Phase 2B: spatial design comments", () => {
  const overlay = () => document.querySelector("[data-spatial-overlay]") as HTMLElement;
  const pinButtons = () => screen.queryAllByRole("button", { name: /^Pin \d+ of \d+ on / });
  const designCard = () => screen.getByRole("heading", { name: "Design comments" }).closest("[data-slot=card]") as HTMLElement;
  const boxes = () => screen.queryAllByRole("textbox", { name: /Comment for Marketing/ }) as HTMLTextAreaElement[];
  const startPlacing = () => userEvent.click(screen.getByRole("button", { name: "Add Design Comment" }));

  it("keeps placement off by default, arms/cancels explicitly, ignores ordinary clicks and disarms on Platform preview", async () => {
    await open();
    expect(screen.getByRole("button", { name: "Add Design Comment" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("Add a pinned comment at a point on the design image.")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(overlay()).toBeNull();

    fireEvent.click(screen.getByAltText("Slide 1 of 3"), { clientX: 200, clientY: 200 });
    expect(pinButtons()).toHaveLength(0);
    expect(screen.queryByRole("heading", { name: "Design comments" })).toBeNull();
    expect(approve().hasAttribute("disabled")).toBe(false);

    await startPlacing();
    const cancel = screen.getByRole("button", { name: "Cancel pin placement" });
    expect(cancel.getAttribute("aria-pressed")).toBe("true");
    const status = screen.getByText("Click the image, or use arrow keys and Enter to place a pin. Esc cancels.");
    expect(status.getAttribute("role")).toBe("status");
    expect(document.activeElement).toBe(overlay());
    expect(overlay()).toBeTruthy();

    await userEvent.click(cancel);
    expect(screen.getByRole("button", { name: "Add Design Comment" }).getAttribute("aria-pressed")).toBe("false");
    expect(overlay()).toBeNull();

    await startPlacing();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Add Design Comment" }).getAttribute("aria-pressed")).toBe("false");
    expect(overlay()).toBeNull();

    await startPlacing();
    await userEvent.click(screen.getByRole("tab", { name: "Platform preview" }));
    fireEvent.click(screen.getByTestId("platform-preview"), { clientX: 200, clientY: 200 });
    await userEvent.click(screen.getByRole("tab", { name: "Design preview" }));
    expect(screen.getByRole("button", { name: "Add Design Comment" }).getAttribute("aria-pressed")).toBe("false");
    expect(pinButtons()).toHaveLength(0);
    expect(approve().hasAttribute("disabled")).toBe(false);
  });

  it("shows the limitation instead of a placement control for non-image targets, and the control on image targets", async () => {
    await open({ targets: [target(1, { kind: "video", mediaUrl: "/u/v.mp4" }), target(2)] });
    expect(screen.getByText("Pins can be added to image designs only.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add Design Comment|Cancel pin placement/ })).toBeNull();
    expect(document.querySelector("video")).toBeTruthy();
    await userEvent.click(slide(2));
    expect(screen.getByRole("button", { name: "Add Design Comment" })).toBeTruthy();
    expect(screen.queryByText("Pins can be added to image designs only.")).toBeNull();
  });

  it("places one shared draft pin/list item, auto-enables Design, focuses its composer and turns placement off", async () => {
    await open();
    expect(approve().hasAttribute("disabled")).toBe(false);
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 200 });

    expect(screen.getByRole("button", { name: "Add Design Comment" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("button", { name: "Cancel pin placement" })).toBeNull();
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["false", "true"]);
    expect(isActive("Design")).toBe(true);
    expect(approve().hasAttribute("disabled")).toBe(false); // a blank pin does not gate Approve (it would be discarded)

    const pins = pinButtons();
    expect(pins).toHaveLength(1);
    expect(pins[0].getAttribute("aria-label")).toBe("Pin 1 of 1 on Image 1 of 3: New comment");
    expect((pins[0] as HTMLElement).style.getPropertyValue("--pin-x")).toBe("50%");
    expect((pins[0] as HTMLElement).style.getPropertyValue("--pin-y")).toBe("50%");

    const card = designCard();
    expect(within(card).getByRole("button", { name: "Pin 1, draft" })).toBeTruthy();
    const box = comment();
    expect(box.getAttribute("aria-label")).toBe("Comment for Marketing — pin 1");
    expect(document.activeElement).toBe(box);

    // placement was one-shot: clicking the image content again does not create another pin
    fireEvent.click(overlay(), { clientX: 100, clientY: 100 });
    expect(pinButtons()).toHaveLength(1);
    expect(boxes()).toHaveLength(1);
  });

  it("maps placement clicks against the letterboxed content rect and rejects outside/letterbox clicks", async () => {
    stageRect = domRect(0, 0, 400, 400);
    overlayRect = domRect(0, 100, 400, 200); // 1000x500 image inside a 400x400 stage: top 25%, height 50%
    await open({ targets: [target(1, { width: 1000, height: 500 })] });
    await startPlacing();
    const layer = overlay();
    expect(layer.style.getPropertyValue("--content-top")).toBe("25%");
    expect(layer.style.getPropertyValue("--content-height")).toBe("50%");

    fireEvent.click(layer, { clientX: 200, clientY: 200 }); // center of actual content
    expect(pinButtons()).toHaveLength(1);
    expect((pinButtons()[0] as HTMLElement).style.getPropertyValue("--pin-x")).toBe("50%");
    expect((pinButtons()[0] as HTMLElement).style.getPropertyValue("--pin-y")).toBe("50%");

    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 99 }); // letterbox just above content: rejected
    fireEvent.click(overlay(), { clientX: 200, clientY: 301 }); // letterbox just below content: rejected
    fireEvent.click(screen.getByAltText("Design"), { clientX: 200, clientY: 50 }); // top padding on the image
    fireEvent.click(screen.getByAltText("Design"), { clientX: 200, clientY: 200 }); // image itself, not the overlay
    expect(pinButtons()).toHaveLength(1);
    expect(boxes()).toHaveLength(1);

    fireEvent.click(overlay(), { clientX: 100, clientY: 150 }); // x 100/400=.25, y (150-100)/200=.25
    expect(pinButtons()).toHaveLength(2);
    expect((pinButtons()[1] as HTMLElement).style.getPropertyValue("--pin-x")).toBe("25%");
    expect((pinButtons()[1] as HTMLElement).style.getPropertyValue("--pin-y")).toBe("25%");
  });

  it("supports multiple pins on one target, selects an existing pin while armed instead of adding, and syncs list/textarea selection", async () => {
    await open();
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 200 });
    await userEvent.type(comment(), "First pin");
    expect(pinButtons()[0].getAttribute("aria-label")).toBe("Pin 1 of 1 on Image 1 of 3: First pin");

    await startPlacing();
    // clicking an existing pin while armed selects it and never creates another anchor
    await userEvent.click(pinButtons()[0]);
    expect(pinButtons()).toHaveLength(1);
    expect(pinButtons()[0].getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Cancel pin placement" })).toBeTruthy();

    fireEvent.click(overlay(), { clientX: 100, clientY: 100 }); // .25,.25
    expect(screen.getByRole("button", { name: "Add Design Comment" })).toBeTruthy();
    expect(pinButtons()).toHaveLength(2);
    expect(document.activeElement).toBe(boxes()[1]);
    await userEvent.type(boxes()[1], "Second pin");

    const card = designCard();
    const row1 = within(card).getByRole("button", { name: "Pin 1, draft" });
    expect(row1.className).toContain("focus-visible:ring-neutral-950");
    expect(boxes()[0].className).toContain("focus-visible:ring-neutral-950");
    expect(boxes()[0].className).toContain("focus-visible:ring-offset-2");
    expect(within(card).getByRole("button", { name: "Pin 1, draft" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Pin 2, draft" })).toBeTruthy();

    // pin click selects the list entry and focuses its composer; textarea focus selects the pin
    await userEvent.click(pinButtons()[0]);
    expect(pinButtons()[0].getAttribute("aria-pressed")).toBe("true");
    expect(pinButtons()[1].getAttribute("aria-pressed")).toBe("false");
    expect(document.activeElement).toBe(boxes()[0]);
    expect(within(card).getByRole("button", { name: "Pin 1, draft" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(card).getByRole("button", { name: "Pin 1, draft" }).closest("li")!.className).toContain("border-brand-700");
    expect(within(card).getByRole("button", { name: "Pin 1, draft" }).closest("li")!.className).toContain("ring-brand-700");

    await userEvent.click(boxes()[1]);
    expect(pinButtons()[1].getAttribute("aria-pressed")).toBe("true");
    expect(pinButtons()[0].getAttribute("aria-pressed")).toBe("false");

    await userEvent.click(within(card).getByRole("button", { name: "Pin 1, draft" }));
    expect(pinButtons()[0].getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(boxes()[0]);
  });

  it("supports keyboard placement: focused overlay, clamped arrow cursor, Enter commit and Escape cancel", async () => {
    await open();
    await startPlacing();
    const layer = overlay();
    expect(document.activeElement).toBe(layer);
    expect(layer.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(layer, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Add Design Comment" }).getAttribute("aria-pressed")).toBe("false");
    expect(overlay()).toBeNull();

    await startPlacing();
    const again = overlay();
    expect(document.activeElement).toBe(again);
    fireEvent.keyDown(again, { key: "ArrowRight" });
    fireEvent.keyDown(again, { key: "ArrowDown" });
    const cursor = document.querySelector("[data-placement-cursor]") as HTMLElement;
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-x"))).toBeCloseTo(55, 5);
    expect(parseFloat(cursor.style.getPropertyValue("--cursor-y"))).toBeCloseTo(55, 5);
    expect(slide(1).getAttribute("aria-current")).toBe("true"); // placement arrows do not navigate slides

    fireEvent.keyDown(again, { key: "Enter" });
    expect(pinButtons()).toHaveLength(1);
    expect(parseFloat((pinButtons()[0] as HTMLElement).style.getPropertyValue("--pin-x"))).toBeCloseTo(55, 5);
    expect(parseFloat((pinButtons()[0] as HTMLElement).style.getPropertyValue("--pin-y"))).toBeCloseTo(55, 5);
    expect(pressed("Design")).toBe("true");
    expect(document.activeElement).toBe(comment()); // composer focus after placement remains
  });

  it("moves focus to the next draft textarea after removing a draft, else to Add comment without pin", async () => {
    await open();
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 200 });
    await userEvent.type(comment(), "First pin");
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 100, clientY: 300 });
    await userEvent.type(boxes()[1], "Second pin");
    expect(pinButtons()).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "Remove draft comment (pin 1)" }));
    expect(pinButtons()).toHaveLength(1);
    const remaining = boxes();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].value).toBe("Second pin");
    expect(document.activeElement).toBe(remaining[0]);

    await userEvent.click(screen.getByRole("button", { name: "Remove draft comment (pin 1)" }));
    expect(pinButtons()).toHaveLength(0);
    expect(boxes()).toHaveLength(0);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add comment without pin" }));
  });

  it("disarms placement when the image fails to load while armed", async () => {
    await open({ targets: [target(1)] });
    await startPlacing();
    expect(screen.getByRole("button", { name: "Cancel pin placement" })).toBeTruthy();
    fireEvent.error(screen.getByAltText("Design"));
    expect(screen.getByText("This image could not be loaded.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel pin placement" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add Design Comment" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("sends multiple anchored comments and a plain comment for one target in one atomic Reject body", async () => {
    await open();
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 200 });
    await userEvent.type(comment(), "First pin");
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 100, clientY: 300 });
    expect(document.activeElement).toBe(boxes()[1]);
    await userEvent.type(boxes()[1], "Second pin");
    await addPlain();
    expect(document.activeElement).toBe(boxes()[2]);
    await userEvent.type(boxes()[2], "Plain note");

    expect(pinButtons()).toHaveLength(2); // the plain comment has no pin
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    const body = bodyOf("/jobs/p1/reject");
    expect(body).toEqual({
      submissionId: "s1",
      revisionCategories: ["design"],
      comments: [
        { targetId: "t1", body: "First pin", anchorX: 0.5, anchorY: 0.5, draftId: expect.any(String) },
        { targetId: "t1", body: "Second pin", anchorX: 0.25, anchorY: 0.75, draftId: expect.any(String) },
        { targetId: "t1", body: "Plain note", draftId: expect.any(String) },
      ],
    });
    expect("anchorX" in body.comments[2]).toBe(false);
    expect("anchorY" in body.comments[2]).toBe(false);
    expect(h.apiFetch.mock.calls.filter((c) => c[1]?.method === "POST" && !String(c[0]).includes("/review/drafts"))).toHaveLength(1); // the reject; the comments were saved first
  });

  it("blocks a blank spatial pin with a clear comment error and keeps it until fixed; whitespace plain comments stay ignored", async () => {
    await open();
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 200 });
    const box = comment();
    await userEvent.click(reject());
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
    expect(screen.getByRole("alert").textContent).toBe(SPATIAL_COMMENT_REQUIRED_TEXT);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(box);
    expect(pinButtons()).toHaveLength(1); // the pin is not silently dropped
    expect(approve().hasAttribute("disabled")).toBe(false);

    await userEvent.type(box, "  Fix the logo  ");
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(reject());
    await waitFor(() => expect(calls("/jobs/p1/reject")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/reject").comments).toEqual([{ targetId: "t1", body: "Fix the logo", anchorX: 0.5, anchorY: 0.5, draftId: expect.any(String) }]);

    cleanup();
    h.apiFetch.mockReset();
    h.apiFetch.mockImplementation(async (path: string) => (path === "/jobs/p1/review" ? payload() : {}));
    await open();
    await pick("Design");
    await addPlain();
    await userEvent.type(comment(), "   ");
    await addPlain();
    await userEvent.type(boxes()[1], "   "); // second whitespace-only plain draft
    await userEvent.click(reject());
    expect(screen.getByRole("alert").textContent).toBe(COMMENT_REQUIRED_TEXT);
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
  });

  it("auto-enables Design with Text / data in canonical order and locks Design while any pin exists until all are removed", async () => {
    await open();
    await pick("Text / data");
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 200 });
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);

    const chipDesign = () => chip("Design");
    expect(chipDesign().disabled).toBe(false);
    expect(chipDesign().getAttribute("aria-disabled")).toBe("true");
    expect(chipDesign().title).toMatch(/Design stays selected while pinned design comments are here/);
    expect(screen.getByText(/Design stays selected while pinned design comments are here/)).toBeTruthy();
    chipDesign().focus();
    expect(document.activeElement).toBe(chipDesign()); // still keyboard reachable while locked
    await userEvent.click(chipDesign());
    expect(pressed("Design")).toBe("true"); // cannot be turned off while pinned
    await userEvent.keyboard("{Enter}");
    expect(pressed("Design")).toBe("true"); // keyboard activation is also prevented while locked

    await userEvent.click(screen.getByRole("button", { name: "Remove draft comment (pin 1)" }));
    expect(pinButtons()).toHaveLength(0);
    expect(chipDesign().disabled).toBe(false);
    expect(chipDesign().getAttribute("aria-disabled")).toBeNull();
    expect(pressed("Design")).toBe("true"); // not auto-deselected when the last pin goes
    await userEvent.click(chipDesign());
    expect(pressed("Design")).toBe("false");

    // a plain non-spatial comment does not lock the category
    await pick("Design");
    await addPlain();
    expect(chipDesign().disabled).toBe(false);
    expect(chipDesign().getAttribute("aria-disabled")).toBeNull();
    await pick("Design");
    expect(pressed("Design")).toBe("false");
  });

  it("renders persisted comments read-only alongside drafts and keeps Design locked while persisted pins exist", async () => {
    await open({
      comments: [{
        id: "pc1", targetId: "t1", position: 1, body: "Persisted pin", categories: ["design"], authorName: "Dirga",
        createdAt: "2026-03-05T02:14:00.000Z", anchorX: 0.25, anchorY: 0.5,
      }],
    });
    await waitFor(() => expect(pressed("Design")).toBe("true"));
    expect(pinButtons()).toHaveLength(1);
    expect(pinButtons()[0].getAttribute("aria-label")).toBe("Pin 1 of 1 on Image 1 of 3, Dirga: Persisted pin");
    expect((pinButtons()[0] as HTMLElement).style.getPropertyValue("--pin-x")).toBe("25%");
    expect((pinButtons()[0] as HTMLElement).style.getPropertyValue("--pin-y")).toBe("50%");
    const card = designCard();
    expect(within(card).getByText("Persisted pin")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: /Remove/ })).toBeNull();
    expect(within(card).queryByRole("textbox")).toBeNull();
    expect(chip("Design").disabled).toBe(false);
    expect(chip("Design").getAttribute("aria-disabled")).toBe("true");

    await addPlain();
    expect(boxes()).toHaveLength(1);
    expect(pinButtons()).toHaveLength(1); // plain draft has no pin
    expect(within(card).getByRole("button", { name: "Remove draft comment" })).toBeTruthy();
    expect(within(card).getByText("Persisted pin")).toBeTruthy();
  });

  it("keeps a spatial draft and its anchor after a failed Reject and sends it again", async () => {
    h.apiFetch.mockImplementation(async (path: string, init?: Init) => {
      if (path === "/jobs/p1/review") return payload();
      const saved = draftApi(path, init);
      if (saved) return saved;
      throw failure(500, "The server is down.");
    });
    render(<ReviewPage jobId="p1" />);
    await screen.findByText("Design preview");
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 200, clientY: 200 });
    await userEvent.type(comment(), "Keep me");
    await userEvent.click(reject());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The server is down."));
    expect(pinButtons()).toHaveLength(1);
    expect((pinButtons()[0] as HTMLElement).style.getPropertyValue("--pin-y")).toBe("50%");
    expect(comment().value).toBe("Keep me");
    expect(pressed("Design")).toBe("true");
    expect(approve().hasAttribute("disabled")).toBe(false);
    expect((reject() as HTMLButtonElement).disabled).toBe(false);
    expect(h.push).not.toHaveBeenCalled();
  });

  it("Approves with unsent spatial/plain drafts, categories, note and suggestion present: sends only scheduledFor, no reject/comments, leaves persisted comments untouched", async () => {
    const persisted = {
      id: "persisted-c1", targetId: "t1", position: 1, body: "Historical persisted comment", categories: ["design"] as ("design")[],
      authorName: "Dirga", createdAt: "2026-03-05T02:14:00.000Z", anchorX: null, anchorY: null,
    };
    const persistedSnapshot = { ...persisted };
    await open({ comments: [persisted] });
    await pick("Text / data", "Design");
    setText(titleBox(), `${titleBox().value}!`);
    setText(general(), "General note draft");
    await addPlain();
    setText(comment(), "Plain draft");
    await startPlacing();
    fireEvent.click(overlay(), { clientX: 100, clientY: 100 });
    expect(pinButtons()).toHaveLength(1);
    setText(boxes()[1], "Anchored draft");

    expect(screen.getByText("Historical persisted comment")).toBeTruthy();
    expect(approve().hasAttribute("disabled")).toBe(false);
    expect([pressed("Text / data"), pressed("Design")]).toEqual(["true", "true"]);
    expect(boxes().map((b) => b.value)).toEqual(["Plain draft", "Anchored draft"]);
    expect(titleBox().value).toBe("When Environmental Data Leads to Enforcement!");
    expect(general().value).toBe("General note draft");

    await userEvent.click(approve());
    await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
    const scheduleBody = bodyOf("/jobs/p1/schedule");
    expect(scheduleBody).toEqual({ scheduledFor: payload().post.scheduledFor });
    expect(Object.keys(scheduleBody)).toEqual(["scheduledFor"]);
    const serialized = JSON.stringify(scheduleBody);
    expect(serialized).not.toMatch(/comments|targetId|anchorX|anchorY|revisionCategories|categories|generalNote|textSuggestions|Plain draft|Anchored draft|General note draft|Historical persisted comment/);
    expect(calls("/jobs/p1/reject")).toHaveLength(0);
    expect(h.apiFetch.mock.calls.filter((c) => c[1]?.method === "POST" && !String(c[0]).includes("/review/drafts"))).toHaveLength(1); // the reject; the comments were saved first
    expect(h.apiFetch.mock.calls.map((c) => c[0])).toEqual(["/jobs/p1/review", "/jobs/p1/schedule"]);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/tasks"));
    expect(screen.getByText("Approved")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull(); // local drafts cleared on success
    expect(persisted).toEqual(persistedSnapshot); // persisted historical comment untouched
  });
});

describe("states", () => {
  const failWith = async (error: Error) => {
    answer = async () => { throw error; };
    render(<ReviewPage jobId="p1" />);
  };

  it("loading shows a busy skeleton", () => {
    answer = () => new Promise(() => {});
    render(<ReviewPage jobId="p1" />);
    expect(screen.getByLabelText("Loading the review").getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("subtitle").textContent).toBe("Loading the review…");
  });

  it("no job in the address", () => {
    render(<ReviewPage jobId={null} />);
    expect(screen.getByText("No post to review")).toBeTruthy();
    expect(h.apiFetch).not.toHaveBeenCalled();
  });

  it("403: only owners and admins", async () => {
    await failWith(failure(403, "Only owners and admins", "FORBIDDEN"));
    expect(await screen.findByText("Only owners and admins can review posts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("404: not found, with a way back to the Content List", async () => {
    await failWith(failure(404, "Job not found"));
    expect(await screen.findByText("Post not found")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the Content List" }).getAttribute("href")).toBe("/jobs");
  });

  it("409 NOT_PENDING: not waiting for review, with a link to the post and no form", async () => {
    await failWith(failure(409, "This post is not waiting for review.", "NOT_PENDING"));
    expect(await screen.findByText("This post is not waiting for review")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the post" }).getAttribute("href")).toBe("/jobs?open=p1");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("another failure can be retried", async () => {
    await failWith(failure(500, "Server error"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Server error/);
    answer = async () => payload();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByText("Design preview")).toBeTruthy();
  });

  it("canDecide false: read-only, both buttons and the general note disabled, no request", async () => {
    await open({ canDecide: false });
    expect(screen.getByText(/read-only/)).toBeTruthy();
    expect(general().disabled).toBe(true);
    expect((reject() as HTMLButtonElement).disabled).toBe(true);
    expect((approve() as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(reject());
    await userEvent.click(approve());
    expect(h.apiFetch.mock.calls.map((c) => c[0])).toEqual(["/jobs/p1/review"]);
  });
});

describe("the route", () => {
  it("reads the post from ?job= and shows the page", async () => {
    answer = async () => payload();
    render(<PageRoute />);
    expect(await screen.findByText("Design preview")).toBeTruthy();
    expect(calls("/jobs/p1/review")).toHaveLength(1);
  });
});
