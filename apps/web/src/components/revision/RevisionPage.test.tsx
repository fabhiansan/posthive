// @vitest-environment jsdom
// Marketing's Revision page (docs/comments/reference): what it shows for Path A and Path B, where its buttons go, the one call each makes,
// and that only Submit for Review sends the post back to the Admin.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReviewComment, ReviewPage as ReviewPageData } from "@/lib/review";

const h = vi.hoisted(() => ({
  poster: null as Blob | null,
  apiFetch: vi.fn(),
  push: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u }));
// jsdom cannot read a video: the length and the still come from here
vi.mock("@/lib/post-editor", async () => {
  const real = await vi.importActual<typeof import("@/lib/post-editor")>("@/lib/post-editor");
  return { ...real, readVideoSeconds: async () => 30, captureVideoPoster: async () => h.poster };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }), useParams: () => ({ id: "p1" }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/components/templates/TemplatesHeader", () => ({
  TemplatesHeader: ({ crumbs, title, subtitle }: { crumbs: { label: string }[]; title: string; subtitle?: string }) => (
    <header><nav>{crumbs.map((c) => c.label).join(" / ")}</nav><h1>{title}</h1><p data-testid="subtitle">{subtitle}</p></header>
  ),
}));
// The real submitter draws in a canvas; the page only mounts it once and reacts to its outcome.
vi.mock("@/components/canvas/CanvasSubmitter", () => ({
  CanvasSubmitter: ({ instanceId, postId, action, onDone }: { instanceId: string; postId: string; action: string; onDone: (o: { ok: true } | { ok: false; message: string }) => void }) => (
    <div data-testid="canvas-submitter" data-instance={instanceId} data-post={postId} data-action={action}>
      <button type="button" onClick={() => onDone({ ok: false, message: "The design could not be drawn." })}>fail the send</button>
      <button type="button" onClick={() => onDone({ ok: true })}>finish the send</button>
    </div>
  ),
}));

import { RevisionPage } from "./RevisionPage";
import Route from "@/app/jobs/[id]/revision/page";

const failure = (status: number, message: string) => Object.assign(new Error(message), { status });

const review = (patch: Partial<ReviewPageData> = {}): ReviewPageData => ({
  submission: {
    id: "s1", number: 1, status: "changes_requested", submittedAt: "2026-03-04T03:12:00.000Z", submitter: { name: "Rina Anggraini" }, isResubmission: false, revision: 0, note: null,
    revisionCategories: ["text_data", "design"], generalNote: "Overall: tighten the story.", textSuggestions: { title: "A shorter title", text: "A better caption" },
  },
  post: { id: "p1", scheduledFor: null },
  content: { title: "Title" },
  commentText: null,
  channels: [],
  artifacts: [{ platform: "linkedin", format: "pdf", slides: 2, width: 1, height: 1, files: ["/u/env-enforcement-carousel.pdf"] }],
  path: "A",
  designer: null,
  targets: [1, 2].map((n) => ({ id: `t${n}`, position: n, kind: "image" as const, mediaUrl: `/u/${n}.png`, posterUrl: null, width: null, height: null })),
  previousRejection: null,
  canDecide: false,
  comments: [
    { id: "c2", targetId: "t2", position: 2, body: "Fix the chart colours", authorName: "Dirga", createdAt: "2026-03-05T02:20:00.000Z" },
    { id: "c1", targetId: "t1", position: 1, body: "Align the logo", authorName: "Dirga", createdAt: "2026-03-05T02:14:00.000Z" },
  ],
  ...patch,
});

const request = (patch: Record<string, unknown> = {}) => ({
  id: "dr1", status: "done", assignee: { id: "d1", name: "Rina Sari", avatarUrl: null, active: true },
  deadline: null, brief: "", referenceUrl: null, sentAt: null, updatedAt: "2026-03-02T01:00:00.000Z", doneAt: "2026-03-03T01:00:00.000Z", figmaUrl: null, designerNote: null, ...patch,
});

const job = (patch: Record<string, unknown> = {}) => ({
  id: "p1", status: "draft", approvalStatus: "rejected", scheduledFor: null, commentText: null, dryRun: false, createdAt: "2026-03-01T00:00:00.000Z", updatedAt: "2026-03-05T02:14:00.000Z",
  content: JSON.stringify({ title: "Title", text: "Caption", canvasInstanceId: "inst 1" }), targets: [], designRequest: null,
  reviewNote: "Legacy note", reviewedAt: "2026-03-05T02:14:00.000Z", reviewedBy: { name: "Dirga Pratama" },
  submissions: [{ id: "s1", number: 1, status: "changes_requested", reviewedAt: "2026-03-05T02:14:00.000Z" }],
  ...patch,
});

let current: ReturnType<typeof job>;
let reviewAnswer: () => Promise<unknown> | unknown;
let jobAnswer: () => Promise<unknown> | unknown;
const calls = (path: string, method?: string) => h.apiFetch.mock.calls.filter((c) => c[0] === path && (method ? (c[1]?.method ?? "GET") === method : true));
const writes = () => h.apiFetch.mock.calls.filter((c) => c[1]?.method && c[1].method !== "GET");

beforeEach(() => {
  h.apiFetch.mockReset();
  h.push.mockReset();
  h.poster = null;
  Object.values(h.toast).forEach((f) => f.mockReset());
  const box = { left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  const zero = { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return this.hasAttribute("data-spatial-stage") || this.hasAttribute("data-spatial-overlay") ? box : zero;
  });
  current = job();
  jobAnswer = () => current;
  reviewAnswer = () => review();
  h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/jobs/p1" && method === "GET") return jobAnswer();
    if (path === "/jobs/p1/submissions/s1/review") return reviewAnswer();
    if (path === "/jobs/p1/submit") return {};
    if (path === "/jobs/p1/design-request/revision") return { request: request({ status: "sent" }) };
    throw new Error(`unexpected ${method} ${path}`);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const open = async () => {
  render(<RevisionPage jobId="p1" />);
  await screen.findByText("Comment General / Note");
};
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("Revision page: Path A (Studio)", () => {
  it("shows the header, the banner and the comments before the design, in slide order, with their categories", async () => {
    await open();
    expect(screen.getByRole("navigation").textContent).toBe("Content workspace / Content detail");
    expect(screen.getByRole("heading", { name: "Content Preview", level: 1 })).toBeTruthy();
    expect(screen.getByTestId("subtitle").textContent).toBe("Revision required — Admin rejected this post. Choose what to revise.");
    expect(screen.getByText("Revision required · Path A (Studio)")).toBeTruthy();
    expect(screen.getByText("Admin rejected this post on Thu, 05 Mar 2026, 09:14. Revisions go back to Marketing first.")).toBeTruthy();

    // the Admin's actual general note and proposed wording, above the design
    expect(screen.getByText("“Overall: tighten the story.”")).toBeTruthy();
    expect(screen.getByText("Dirga Pratama · Admin")).toBeTruthy();
    const suggestions = screen.getByRole("heading", { name: "Text / data suggestions" }).closest("div")!;
    expect(within(suggestions).getByText("Content title").nextElementSibling!.textContent).toBe("A shorter title");
    expect(within(suggestions).getByText("Caption").nextElementSibling!.textContent).toBe("A better caption");
    // reading order: suggestions, the design, its comments (left column), then what needs revising and the general note (right column)
    const order = (a: string, b: string) => screen.getByText(a).compareDocumentPosition(screen.getByText(b)) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(order("Text / data suggestions", "Latest design")).toBeTruthy();
    expect(order("Latest design", "Design comments")).toBeTruthy();
    expect(order("Design comments", "What needs revision?")).toBeTruthy();
    expect(order("What needs revision?", "Comment General / Note")).toBeTruthy();
    // the general note sits in the right column right under What needs revision?, and not in the left one
    let rightColumn = screen.getByText("Comment General / Note").parentElement!;
    while (!rightColumn.contains(screen.getByText("What needs revision?"))) rightColumn = rightColumn.parentElement!;
    expect(rightColumn.contains(screen.getByText("Latest design"))).toBe(false);
    expect(rightColumn.contains(screen.getByText("Design comments"))).toBe(false);
    expect(screen.getAllByText("Comment General / Note")).toHaveLength(1);
    expect(screen.queryByText("Admin comment")).toBeNull();
  });

  it("a structured rejection with no general note never shows the roll-up note (the post's or the submission's) as one", async () => {
    current = job({ reviewNote: "Slide 1: Align the logo" });
    reviewAnswer = () => review({ submission: { ...review().submission, generalNote: null, note: "Slide 1: Align the logo\nSlide 2: Fix the chart colours" } });
    await open();
    expect(screen.getByText("The Admin did not leave a general note.")).toBeTruthy();
    expect(screen.queryByText(/Slide 2: Fix the chart colours/)).toBeNull();
    expect(screen.queryByText(/Slide 1: Align the logo/)).toBeNull();
    expect(screen.getByText("“Align the logo”")).toBeTruthy(); // the Design comment itself stays in its own card
  });

  it("an erased general note still leaves it structured while a category is kept", async () => {
    reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: ["design"], generalNote: null, textSuggestions: null, note: "roll-up" } });
    await open();
    expect(screen.getByText("The Admin did not leave a general note.")).toBeTruthy();
    expect(screen.queryByText("“roll-up”")).toBeNull();
  });

  it("an older rejection (no categories) still shows its note as the General Note", async () => {
    reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: [], generalNote: null, textSuggestions: null, note: "Old submission note" }, comments: [] });
    await open();
    expect(screen.getByText("“Old submission note”")).toBeTruthy();
  });

  it("no suggestions card when the Admin proposed no wording", async () => {
    reviewAnswer = () => review({ submission: { ...review().submission, textSuggestions: null } });
    await open();
    expect(screen.queryByText("Text / data suggestions")).toBeNull();
  });

  it("Latest design: the meta sits under the heading (no file name), the preview is Admin-sized, with a slide strip", async () => {
    await open();
    const card = screen.getByRole("heading", { name: "Latest design" }).closest("div")!.parentElement!.parentElement!;
    const strip = within(card).getByRole("group", { name: "Slides" });
    expect(within(strip).getAllByRole("button")).toHaveLength(2);
    expect(card.innerHTML).toContain("h-[26rem]");
    expect(card.innerHTML).toContain("lg:h-[34rem]");
    expect(within(card).queryByText("env-enforcement-carousel.pdf")).toBeNull();
    expect(within(card).getByText("Path A · Studio")).toBeTruthy();
    expect(within(card).getByText("Slide 1 / 2")).toBeTruthy();
  });

  it("Design comments follow the selected slide: only that slide's comments, read-only, with a Design indicator", async () => {
    await open();
    const card = () => screen.getByRole("heading", { name: "Design comments" }).closest("div")!.parentElement!;
    expect(within(card()).getByText("“Align the logo”")).toBeTruthy();
    expect(within(card()).queryByText("“Fix the chart colours”")).toBeNull();
    expect(within(card()).getByText("Dirga · Admin")).toBeTruthy();
    expect(within(card()).getByText("Slide 1")).toBeTruthy();
    expect(within(card()).getByRole("list", { name: "Revision category" }).textContent).toBe("Design");
    expect(within(card()).queryByRole("textbox")).toBeNull();
    expect(within(card()).queryByRole("button", { name: /Remove|Reply|Resolve|Edit/i })).toBeNull();
    expect(within(card()).getByRole("button", { name: /Comment/ })).toBeTruthy(); // read-only selection control

    await userEvent.click(screen.getByRole("button", { name: "Slide 2" }));
    expect(within(card()).getByText("“Fix the chart colours”")).toBeTruthy();
    expect(within(card()).queryByText("“Align the logo”")).toBeNull();
    expect(within(screen.getByRole("group", { name: "Slides" })).getByRole("button", { name: "Slide 2" }).getAttribute("aria-current")).toBe("true");
  });

  it("a slide with no comment says so; no comments at all says that", async () => {
    reviewAnswer = () => review({ comments: [review().comments[0]] });
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Slide 1" }));
    expect(screen.getByText("No comments on this slide.")).toBeTruthy();
    cleanup();
    reviewAnswer = () => review({ comments: [] });
    await open();
    expect(screen.getByText("The Admin left no Design comments.")).toBeTruthy();
  });

  it("an older comment keeps its own categories as the indicator", async () => {
    reviewAnswer = () => review({ comments: [{ id: "c1", targetId: "t1", position: 1, body: "Old", categories: ["text_data", "design"], authorName: "Dirga", createdAt: "2026-03-05T02:14:00.000Z" }] });
    await open();
    const labels = within(screen.getByRole("list", { name: "Revision category" })).getAllByRole("listitem").map((i) => i.textContent);
    expect(labels).toEqual(["Text / data", "Design"]);
  });

  it("What needs revision? highlights what the Admin picked and greys the rest: both, only text, only design, none", async () => {
    const sections = () => [...document.querySelectorAll("section[data-selected]")].map((s) => [s.querySelector("h3")!.textContent, s.getAttribute("data-selected")]);
    await open();
    expect(sections()).toEqual([["Text or data", "true"], ["Design · Path A", "true"]]);
    cleanup();
    reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: ["text_data"] } });
    await open();
    expect(sections()).toEqual([["Text or data", "true"], ["Design · Path A", "false"]]);
    expect(screen.getByRole("link", { name: "Reopen in Studio" })).toBeTruthy(); // greyed, still usable
    cleanup();
    reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: ["design"] } });
    await open();
    expect(sections()).toEqual([["Text or data", "false"], ["Design · Path A", "true"]]);
    cleanup();
    reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: [] } }); // older rejection: nothing picked
    await open();
    expect(sections()).toEqual([["Text or data", "true"], ["Design · Path A", "true"]]);
  });

  it("Latest design: where it came from, the badge, no file name and no made-up size", async () => {
    await open();
    expect(screen.getByText(/^Edited in Studio · /)).toBeTruthy();
    expect(screen.queryByText("env-enforcement-carousel.pdf")).toBeNull();
    expect(screen.getByText("Path A · Studio")).toBeTruthy();
    expect(screen.queryByText(/\bKB\b|\bMB\b/)).toBeNull();
  });

  it("Edit text / data opens the editor in revision mode; Reopen in Studio returns to this page; no design request box", async () => {
    await open();
    expect(screen.getByText("Choose one or both")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit text / data" }).getAttribute("href")).toBe("/jobs/p1/edit?revision=1");
    expect(screen.getByRole("link", { name: "Reopen in Studio" }).getAttribute("href")).toBe(`/canvas/inst%201?post=p1&returnTo=${encodeURIComponent("/jobs/p1/revision")}`);
    expect(screen.queryByText("Improvement notes *")).toBeNull();
    expect(screen.queryByRole("button", { name: "Assign to Designer again" })).toBeNull();
    expect(screen.getByText("After revising, send this post to Admin again.")).toBeTruthy();
    expect(writes()).toHaveLength(0);
  });

  it("a design uploaded directly has no Reopen in Studio, and says so", async () => {
    current = job({ content: JSON.stringify({ title: "Title" }), designSource: "direct_upload" });
    reviewAnswer = () => review({ path: null });
    await open();
    expect(screen.queryByRole("link", { name: "Reopen in Studio" })).toBeNull();
    expect(button("Upload design")).toBeTruthy();
    expect(screen.queryByText(/no Studio design to reopen/)).toBeNull();
    expect(screen.getByRole("link", { name: "Edit text / data" })).toBeTruthy();
    // the origin is the person's own file, never "Studio"
    expect(screen.getByText(/^Revision required .* Path A \(Direct Upload\)$/)).toBeTruthy();
    expect(screen.getByText(/^Path A .* Direct Upload$/)).toBeTruthy();
    expect(screen.queryByText(/Path A .*Studio/)).toBeNull();
  });

  it("a Canvas design keeps its Studio label even when the post says direct upload", async () => {
    current = job({ designSource: "direct_upload" }); // content holds canvasInstanceId
    await open();
    expect(screen.getByText(/^Revision required .* Path A \(Studio\)$/)).toBeTruthy();
    expect(screen.getByText(/^Path A .* Studio$/)).toBeTruthy();
    expect(screen.queryByText(/Direct Upload/)).toBeNull();
  });

  describe("an older rejection's note against a generated roll-up of its comments", () => {
    const legacy = (note: string | null, extra: Partial<ReviewPageData> = {}) => {
      reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: [], generalNote: null, textSuggestions: null, note }, ...extra });
    };
    const noNote = () => expect(screen.getByText("The Admin did not leave a general note.")).toBeTruthy();

    it.each([
      ["the current multi-slide roll-up", "Slide 1 [Design]: Align the logo\nSlide 2 [Design]: Fix the chart colours"],
      ["the older unlabelled multi-slide roll-up", "Slide 1: Align the logo\nSlide 2: Fix the chart colours"],
      ["the per-comment category roll-up", "Slide 1 [Text / data, Design]: Align the logo\nSlide 2 [Design]: Fix the chart colours"],
    ])("%s is hidden, and the post's note is not a fallback", async (_name, note) => {
      const withCategories = review().comments.map((c) => (c.id === "c1" ? { ...c, categories: ["text_data" as const, "design" as const] } : { ...c, categories: ["design" as const] }));
      legacy(note, { comments: withCategories });
      await open();
      noNote();
      expect(screen.queryByText(/Slide 2.*Fix the chart colours/)).toBeNull();
      expect(screen.queryByText(/Legacy note/)).toBeNull();
    });

    it.each([
      ["[Design] Align the logo", "the current single-target roll-up"],
      ["Align the logo", "the bare single-target roll-up"],
    ])("%s (%s) is hidden", async (note) => {
      legacy(note, { targets: review().targets!.slice(0, 1), comments: review().comments.filter((c) => c.id === "c1") });
      await open();
      noNote();
    });

    it("an explicit note that is not a roll-up is shown", async () => {
      legacy("Please redo the cover");
      await open();
      expect(screen.getByText(/Please redo the cover/)).toBeTruthy();
    });

    it("a structured rejection with no general note hides the roll-up; with one it shows only that", async () => {
      reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: ["design"], generalNote: null, textSuggestions: null, note: "Slide 1 [Design]: Align the logo\nSlide 2 [Design]: Fix the chart colours" } });
      await open();
      noNote();
      cleanup();
      reviewAnswer = () => review({ submission: { ...review().submission, revisionCategories: ["design"], generalNote: "Overall only", textSuggestions: null, note: "Slide 1 [Design]: Align the logo" } });
      await open();
      expect(screen.getByText(/Overall only/)).toBeTruthy();
      expect(screen.queryByText(/Slide 1 \[Design\]/)).toBeNull();
    });

    it("no submission to read: the post's note is shown", async () => {
      current = job({ submissions: [] });
      await open();
      expect(screen.getByText(/Legacy note/)).toBeTruthy();
    });
  });
});

describe("Revision page: read-only spatial feedback", () => {
  const anchored = (id: string, targetId: string, position: number, body: string, anchorX: number | null, anchorY: number | null, createdAt = "2026-03-05T02:20:00.000Z"): ReviewComment => ({
    id, targetId, position, body, categories: ["design"], authorName: "Dirga", createdAt, anchorX, anchorY,
  });
  const comments = [
    anchored("c1", "t1", 1, "Pin one", 0.25, 0.6, "2026-03-05T02:14:00.000Z"),
    anchored("c2", "t1", 1, "Overlapping pin", 0.25, 0.6, "2026-03-05T02:15:00.000Z"),
    anchored("plain", "t1", 1, "Plain feedback", null, null, "2026-03-05T02:16:00.000Z"),
    anchored("c4", "t2", 2, "Other slide pin", 0.5, 0.5, "2026-03-05T02:17:00.000Z"),
  ];

  it("renders the same persisted pins read-only with position, pin numbers, non-spatial comments and no authoring controls", async () => {
    reviewAnswer = () => review({ comments });
    await open();
    const latest = screen.getByRole("heading", { name: "Latest design" }).closest("[data-slot=card]") as HTMLElement;
    const pins = within(latest).getAllByRole("button", { name: /^Pin / });
    expect(pins.map((p) => p.getAttribute("aria-label"))).toEqual([
      "Pin 1 of 2 on Image 1 of 2, Dirga: Pin one",
      "Pin 2 of 2 on Image 1 of 2, Dirga: Overlapping pin",
    ]);
    expect((pins[0] as HTMLElement).style.getPropertyValue("--pin-x")).toBe("25%");
    expect((pins[0] as HTMLElement).style.getPropertyValue("--pin-y")).toBe("60%");
    expect(within(latest).getByText("Image 1 of 2")).toBeTruthy();
    expect(screen.getByText("Reference only — comments apply to this rejected submission.")).toBeTruthy();
    expect(pins.every((p) => p.className.includes("focus-visible:ring-neutral-950"))).toBe(true);

    // no authoring anywhere on the Marketing revision page
    expect(screen.queryByRole("button", { name: /Add Design Comment|Add comment without pin|Cancel pin placement/ })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/Click the image, or use arrow keys/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Remove|Reply|Resolve|Edit/i })).toBeNull();

    const commentsCard = screen.getByRole("heading", { name: "Design comments" }).closest("[data-slot=card]") as HTMLElement;
    const items = within(commentsCard).getAllByRole("button");
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain("Pin 1");
    expect(items[0].textContent).toContain("Pin one");
    expect(items[1].textContent).toContain("Pin 2");
    expect(items[2].textContent).toContain("Comment");
    expect(items[2].textContent).toContain("Plain feedback");
    expect(items[2].textContent).not.toContain("Pin");
  });

  it("synchronizes pin and list selection both ways, keeping overlapping pins and non-spatial comments reachable", async () => {
    reviewAnswer = () => review({ comments });
    await open();
    const latest = screen.getByRole("heading", { name: "Latest design" }).closest("[data-slot=card]") as HTMLElement;
    const commentsCard = screen.getByRole("heading", { name: "Design comments" }).closest("[data-slot=card]") as HTMLElement;
    const pins = () => within(latest).getAllByRole("button", { name: /^Pin / });
    const items = () => within(commentsCard).getAllByRole("button");
    const itemFor = (body: string) => items().find((el) => el.textContent?.includes(body)) as HTMLButtonElement;

    await userEvent.click(pins()[1]);
    expect(pins()[1].getAttribute("aria-pressed")).toBe("true");
    expect(pins()[0].getAttribute("aria-pressed")).toBe("false");
    expect(pins()[1].className).toContain("focus-visible:ring-neutral-950");
    expect(itemFor("Overlapping pin").getAttribute("aria-pressed")).toBe("true");
    expect(itemFor("Overlapping pin").className).toContain("focus-visible:ring-neutral-950");
    expect(itemFor("Overlapping pin").closest("li")!.getAttribute("aria-current")).toBe("true");
    expect(itemFor("Overlapping pin").closest("li")!.className).toContain("border-brand-700");
    expect(itemFor("Overlapping pin").closest("li")!.className).toContain("ring-brand-700");
    expect(document.activeElement).toBe(itemFor("Overlapping pin")); // pin click focuses its list entry

    await userEvent.click(itemFor("Plain feedback"));
    expect(itemFor("Plain feedback").getAttribute("aria-pressed")).toBe("true");
    expect(itemFor("Overlapping pin").getAttribute("aria-pressed")).toBe("false");
    expect(pins().every((p) => p.getAttribute("aria-pressed") === "false")).toBe(true); // non-spatial has no pin

    await userEvent.click(itemFor("Pin one"));
    expect(pins()[0].getAttribute("aria-pressed")).toBe("true");
    expect(pins()[1].getAttribute("aria-pressed")).toBe("false");
    expect(itemFor("Pin one").getAttribute("aria-pressed")).toBe("true");

    // multi-image navigation shows the target's own pin and list; slide selection clears old selection
    const slide2 = screen.getByRole("button", { name: "Slide 2" });
    await userEvent.click(slide2);
    expect(document.activeElement).toBe(slide2); // strip stays mounted and keeps keyboard focus
    const position = screen.getByText("Image 2 of 2");
    expect(position.getAttribute("aria-live")).toBe("polite");
    expect(pins()).toHaveLength(1);
    expect(pins()[0].getAttribute("aria-label")).toBe("Pin 1 of 1 on Image 2 of 2, Dirga: Other slide pin");
    expect(pins()[0].getAttribute("aria-pressed")).toBe("false");
    expect(items()).toHaveLength(1);
    expect(items()[0].textContent).toContain("Other slide pin");
  });

  it("binds comments by exact targetId, never by position, and ignores unknown target ids", async () => {
    reviewAnswer = () => review({
      comments: [
        anchored("c1", "t1", 1, "On target one", 0.2, 0.3),
        anchored("foreign", "ghost", 1, "Unknown target", 0.5, 0.5),
        anchored("c2", "t2", 1, "Target two wrong position", 0.7, 0.8), // position 1 but targetId is t2
      ],
    });
    await open();
    const latest = screen.getByRole("heading", { name: "Latest design" }).closest("[data-slot=card]") as HTMLElement;
    expect(within(latest).getAllByRole("button", { name: /^Pin / })).toHaveLength(1);
    expect(within(screen.getByRole("heading", { name: "Design comments" }).closest("[data-slot=card]") as HTMLElement).getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByText("Unknown target")).toBeNull();
    expect(screen.queryByText("Target two wrong position")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Slide 2" }));
    expect(within(latest).getAllByRole("button", { name: /^Pin / })).toHaveLength(1);
    expect(within(screen.getByRole("heading", { name: "Design comments" }).closest("[data-slot=card]") as HTMLElement).getByText("“Target two wrong position”")).toBeTruthy();
    expect(screen.queryByText("On target one")).toBeNull();
  });

  it("reads the exact newest changes-requested submission's comments only (historical submission isolation)", async () => {
    const orig = h.apiFetch.getMockImplementation()!;
    current = job({
      submissions: [
        { id: "s2", number: 2, status: "changes_requested", reviewedAt: "2026-03-06T02:14:00.000Z" },
        { id: "s1", number: 1, status: "changes_requested", reviewedAt: "2026-03-05T02:14:00.000Z" },
      ],
    });
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === "/jobs/p1/submissions/s2/review") {
        return review({
          submission: { ...review().submission, id: "s2", number: 2, isResubmission: true, revision: 1 },
          comments: [anchored("from-s2", "t1", 1, "Latest rejection pin", 0.3, 0.4)],
        });
      }
      if (path === "/jobs/p1/submissions/s1/review") throw new Error("must not read an older submission");
      return orig(path, init);
    });
    await open();
    expect(screen.getByText("“Latest rejection pin”")).toBeTruthy();
    expect(calls("/jobs/p1/submissions/s2/review")).toHaveLength(1);
    expect(calls("/jobs/p1/submissions/s1/review")).toHaveLength(0);
    const latest = screen.getByRole("heading", { name: "Latest design" }).closest("[data-slot=card]") as HTMLElement;
    expect(within(latest).getAllByRole("button", { name: /^Pin / })).toHaveLength(1);
  });

  it("clicking an image on the Revision page never creates or moves an anchor", async () => {
    reviewAnswer = () => review({ comments: [anchored("c1", "t1", 1, "Existing", 0.25, 0.25)] });
    await open();
    const latest = screen.getByRole("heading", { name: "Latest design" }).closest("[data-slot=card]") as HTMLElement;
    const overlay = latest.querySelector("[data-spatial-overlay]") as HTMLElement;
    fireEvent.click(overlay, { clientX: 200, clientY: 200 });
    fireEvent.click(within(latest).getByAltText("Slide 1 of 2"), { clientX: 200, clientY: 200 });
    expect(writes()).toHaveLength(0);
    const pins = within(latest).getAllByRole("button", { name: /^Pin / });
    expect(pins).toHaveLength(1);
    expect((pins[0] as HTMLElement).style.getPropertyValue("--pin-x")).toBe("25%");
  });
});

describe("Revision page: Path B (Designer)", () => {
  beforeEach(() => {
    current = job({ content: JSON.stringify({ title: "Title" }), designRequest: request() });
    reviewAnswer = () => review({ path: "B", designer: "Rina Sari" });
  });

  it("shows the Path B banner and meta, the designer, and no Reopen in Studio", async () => {
    await open();
    expect(screen.getByText("Revision required · Path B (Designer)")).toBeTruthy();
    expect(screen.getByText(/^Figma by Rina S\. · /)).toBeTruthy();
    expect(screen.getByText("Path B · Designer")).toBeTruthy();
    expect(screen.getByText("Assign again to the designer with improvement notes. The Admin comment is included.")).toBeTruthy();
    expect(screen.getByText("Designer (PIC)").nextElementSibling!.textContent).toContain("Rina S.");
    expect(screen.queryByRole("link", { name: "Reopen in Studio" })).toBeNull();
  });

  it("Assign to Designer again needs the improvement notes, then posts them once and shows the waiting state", async () => {
    await open();
    expect(button("Assign to Designer again").disabled).toBe(true);
    await userEvent.type(screen.getByLabelText(/Improvement notes/), "  Use the brand blue.  ");
    // the server's answer to the reload that follows: the request is with the designer again
    current = job({ content: JSON.stringify({ title: "Title" }), designRequest: request({ status: "sent" }) });
    await userEvent.click(button("Assign to Designer again"));
    await waitFor(() => expect(calls("/jobs/p1/design-request/revision", "POST")).toHaveLength(1));
    expect(JSON.parse(calls("/jobs/p1/design-request/revision")[0][1].body)).toEqual({ note: "Use the brand blue." });
    expect(h.toast.success).toHaveBeenCalledWith("Sent to the designer again.");
    await waitFor(() => expect(screen.getByText(/The design is with the designer/)).toBeTruthy());
    expect(button("Assign to Designer again").disabled).toBe(true);
    expect(button("Submit for Review").disabled).toBe(true);
  });

  it("a refusal (409) is shown, the notes stay and nothing else is sent", async () => {
    const orig = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/jobs/p1/design-request/revision") throw failure(409, "The designer is no longer available.");
      return orig(path, init);
    });
    await open();
    await userEvent.type(screen.getByLabelText(/Improvement notes/), "Use the brand blue.");
    await userEvent.click(button("Assign to Designer again"));
    expect((await screen.findByRole("alert")).textContent).toBe("The designer is no longer available.");
    expect((screen.getByLabelText(/Improvement notes/) as HTMLTextAreaElement).value).toBe("Use the brand blue.");
    expect(h.toast.success).not.toHaveBeenCalled();
  });

  it("is disabled, with the reason, when the designer is gone", async () => {
    current = job({ content: JSON.stringify({ title: "Title" }), designRequest: request({ assignee: { id: "d1", name: "Rina Sari", avatarUrl: null, active: false } }) });
    await open();
    expect(screen.getByText("The designer is no longer on the design team.")).toBeTruthy();
    expect(button("Assign to Designer again").disabled).toBe(true);
    expect((screen.getByLabelText(/Improvement notes/) as HTMLTextAreaElement).disabled).toBe(true);
  });
});

describe("Revision page: the old note and the states it can be in", () => {
  it("a rejection with no submission falls back to the post's note as one Admin comment, with no slide", async () => {
    current = job({ submissions: [], content: JSON.stringify({ title: "Title" }), designSource: "direct_upload" });
    await open();
    expect(calls("/jobs/p1/submissions/s1/review")).toHaveLength(0);
    expect(screen.getByText("“Legacy note”")).toBeTruthy();
    expect(screen.getByText("Dirga Pratama · Admin")).toBeTruthy();
    expect(screen.queryByText(/^Slide \d/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Revision category" })).toBeNull();
    expect(screen.queryByText("Text / data suggestions")).toBeNull();
    expect(screen.queryByText("Design comments")).toBeNull(); // no slide to comment on
    expect(screen.getByText("No design was sent with the rejected submission.")).toBeTruthy();
  });

  it("loading, then not found, forbidden, failed (with Try again) and not waiting for a revision", async () => {
    jobAnswer = () => new Promise(() => undefined);
    render(<RevisionPage jobId="p1" />);
    expect(screen.getByLabelText("Loading the revision").getAttribute("aria-busy")).toBe("true");
    cleanup();

    jobAnswer = () => { throw failure(404, "Not found"); };
    render(<RevisionPage jobId="p1" />);
    expect(await screen.findByText("Post not found")).toBeTruthy();
    cleanup();

    jobAnswer = () => { throw failure(403, "No"); };
    render(<RevisionPage jobId="p1" />);
    expect(await screen.findByText("You can't open this revision")).toBeTruthy();
    cleanup();

    jobAnswer = () => { throw failure(500, "The server is down."); };
    render(<RevisionPage jobId="p1" />);
    expect(await screen.findByText("Couldn't load the revision")).toBeTruthy();
    jobAnswer = () => current;
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByText("Comment General / Note")).toBeTruthy();
    cleanup();

    current = job({ approvalStatus: null });
    render(<RevisionPage jobId="p1" />);
    expect(await screen.findByText("This post is not waiting for a revision")).toBeTruthy();
    expect(screen.queryByText("Submit for Review")).toBeNull();
  });

  it("the route page opens the post of its address", async () => {
    render(<Route />);
    expect(await screen.findByText("Comment General / Note")).toBeTruthy();
  });
});

describe("Revision page: Save as Draft and Submit for Review", () => {
  it("Save as Draft only leaves: nothing is sent", async () => {
    await open();
    await userEvent.click(button("Save as Draft"));
    expect(h.push).toHaveBeenCalledWith("/jobs?open=p1");
    expect(writes()).toHaveLength(0);
  });

  it("Path B / a direct upload: Submit for Review calls POST /jobs/:id/submit exactly once, then thanks and goes to the Content List", async () => {
    current = job({ content: JSON.stringify({ title: "Title" }), designRequest: request() });
    reviewAnswer = () => review({ path: "B", designer: "Rina Sari" });
    await open();
    await userEvent.dblClick(button("Submit for Review"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
    expect(calls("/jobs/p1/submit", "POST")).toHaveLength(1);
    expect(h.toast.success).toHaveBeenCalledWith("Sent to the admin for approval.");
    expect(screen.queryByTestId("canvas-submitter")).toBeNull();
  });

  it("a refusal (409) is shown, nothing is lost, and it can be sent again", async () => {
    current = job({ content: JSON.stringify({ title: "Title" }), designSource: "direct_upload" });
    reviewAnswer = () => review({ path: null });
    const orig = h.apiFetch.getMockImplementation()!;
    let refuse = true;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === "/jobs/p1/submit" && refuse) throw failure(409, "Edit the post first: it was sent back for changes.");
      return orig(path, init);
    });
    await open();
    await userEvent.click(button("Submit for Review"));
    expect((await screen.findByRole("alert")).textContent).toContain("Edit the post first: it was sent back for changes.");
    expect(h.push).not.toHaveBeenCalled();
    expect(button("Submit for Review").disabled).toBe(false);
    refuse = false;
    await userEvent.click(button("Submit for Review"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
  });

  it("Path A Canvas: Submit for Review mounts the submitter once (it makes the call), and /submit is not called by the page", async () => {
    await open();
    expect(screen.queryByTestId("canvas-submitter")).toBeNull();
    await userEvent.click(button("Submit for Review"));
    const submitter = await screen.findByTestId("canvas-submitter");
    expect(submitter.dataset).toMatchObject({ instance: "inst 1", post: "p1", action: "submit" });
    expect(button("Sending…").disabled).toBe(true);
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "finish the send" }));
    expect(h.toast.success).toHaveBeenCalledWith("Sent to the admin for approval.");
    expect(h.push).toHaveBeenCalledWith("/jobs");
  });

  it("Path A Canvas: a failed send is shown and the button comes back", async () => {
    await open();
    await userEvent.click(button("Submit for Review"));
    await userEvent.click(await screen.findByRole("button", { name: "fail the send" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The design could not be drawn.");
    expect(screen.queryByTestId("canvas-submitter")).toBeNull();
    expect(button("Submit for Review").disabled).toBe(false);
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe("Revision page: Path A Direct Upload, Upload design", () => {
  const FIGMA = "https://www.figma.com/design/abc/old";
  const direct = (content: Record<string, unknown> = {}, categories: ("text_data" | "design")[] = ["design"], patch: Record<string, unknown> = {}) => {
    current = job({ content: JSON.stringify({ title: "Title", format: "carousel", ...content }), designSource: "direct_upload", targets: [{ accountId: "a1", account: { platform: "linkedin", displayName: "L", avatarUrl: null } }], ...patch });
    reviewAnswer = () => review({ path: null, submission: { ...review().submission, revisionCategories: categories } });
  };
  const sections = () => [...document.querySelectorAll("section[data-selected]")].map((s) => [s.querySelector("h3")!.textContent, s.getAttribute("data-selected")]);
  const file = (name: string, type: string) => new File([new Uint8Array(1000)], name, { type });
  const choose = (...f: File[]) => userEvent.upload(screen.getByLabelText("Choose design files"), f, { applyAccept: false });
  const dialog = () => screen.getByRole("dialog");
  const patches = () => calls("/jobs/p1", "PATCH");
  const uploads = () => calls("/upload?keep=1", "POST");

  let n: number;
  let uploadAnswer: (f: File) => string | Error;
  let patchAnswer: () => unknown;
  beforeEach(() => {
    n = 0;
    uploadAnswer = (f) => `/uploads/n${++n}.${f.name.split(".").pop()}`;
    patchAnswer = () => ({});
    const orig = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string | FormData }) => {
      if (path === "/upload?keep=1") {
        const out = uploadAnswer((init!.body as FormData).get("file") as File);
        if (out instanceof Error) throw out;
        return { url: out };
      }
      if (path === "/jobs/p1" && init?.method === "PATCH") {
        const sent = JSON.parse(init.body as string) as { mediaUrls: string[]; videoPosters: Record<string, string>; designFigmaUrl: string };
        const answer = patchAnswer();
        // the server keeps the new files on the post; the page reloads them
        current = job({ ...current, content: JSON.stringify({ ...JSON.parse(current.content), mediaUrls: sent.mediaUrls, videoPosters: sent.videoPosters, designFigmaUrl: sent.designFigmaUrl }) });
        return answer;
      }
      return orig(path, init);
    });
  });

  it.each([
    ["design", ["design"], true],
    ["text and design", ["text_data", "design"], true],
    ["an older rejection that picked nothing", [], true],
    ["text / data only", ["text_data"], false],
  ] as const)("%s: Upload design is %s", async (_name, categories, shown) => {
    direct({}, [...categories]);
    await open();
    expect(screen.queryByRole("button", { name: "Upload design" }) !== null).toBe(shown);
    expect(screen.queryByRole("link", { name: "Reopen in Studio" })).toBeNull();
    expect(screen.queryByText(/no Studio design to reopen/)).toBeNull();
    expect(sections()[1]).toEqual(["Design · Path A", shown ? "true" : "false"]);
    expect(screen.getByRole("link", { name: "Edit text / data" })).toBeTruthy(); // Text / Data revision is untouched
    expect(writes()).toHaveLength(0);
  });

  it("a Studio design keeps Reopen in Studio, a Path B post keeps its own controls, and a Path A post that is not a direct upload keeps the old note", async () => {
    current = job({ designSource: "direct_upload" }); // content holds canvasInstanceId
    await open();
    expect(screen.getByRole("link", { name: "Reopen in Studio" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Upload design" })).toBeNull();
    cleanup();
    current = job({ content: JSON.stringify({ title: "Title" }), designRequest: request() });
    reviewAnswer = () => review({ path: "B", designer: "Rina Sari" });
    await open();
    expect(screen.queryByRole("button", { name: "Upload design" })).toBeNull();
    expect(button("Assign to Designer again")).toBeTruthy();
    cleanup();
    current = job({ content: JSON.stringify({ title: "Title" }), requiresApprovedSubmission: true }); // a template-only Path A: no designSource
    reviewAnswer = () => review({ path: "A" });
    await open();
    expect(screen.queryByRole("button", { name: "Upload design" })).toBeNull();
    expect(screen.getByText(/no Studio design to reopen/)).toBeTruthy();
  });

  it("opens the existing upload card with nothing in it: Save is off until a file is uploaded, and Cancel changes nothing", async () => {
    direct({ mediaUrls: ["/u/1.png", "/u/2.png"] });
    await open();
    await userEvent.click(button("Upload design"));
    const d = within(dialog());
    expect(d.getByLabelText("Choose design files")).toBeTruthy();
    expect(d.queryByRole("list", { name: "Uploaded files" })).toBeNull(); // the rejected files are not offered: a replacement, not an append
    expect((d.getByRole("button", { name: "Save design" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(d.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it("replaces a carousel in the chosen order: uploads, one PATCH with preserveRejection, then the new design is shown and nothing is submitted", async () => {
    direct({ mediaUrls: ["/u/1.png", "/u/2.png"], designFigmaUrl: FIGMA });
    await open();
    await userEvent.click(button("Upload design"));
    await choose(file("b.png", "image/png"), file("a.jpg", "image/jpeg"), file("c.webp", "image/webp"));
    await within(dialog()).findByRole("list", { name: "Uploaded files" });
    await waitFor(() => expect(within(dialog()).getAllByRole("img")).toHaveLength(3));
    await userEvent.click(within(dialog()).getByRole("button", { name: "Save design" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(uploads()).toHaveLength(3);
    expect(patches()).toHaveLength(1);
    expect(JSON.parse(patches()[0][1].body)).toEqual({
      mediaUrls: ["/uploads/n1.png", "/uploads/n2.jpg", "/uploads/n3.webp"], videoPosters: {}, designFigmaUrl: FIGMA, preserveRejection: true,
    });
    expect(h.toast.success).toHaveBeenCalledWith("Design replaced. The post is still Revision Required.");
    // the page reloaded: the new files are the latest design, the rejected submission is still read
    expect(await screen.findByText("Your new design replaces the rejected one. It is still Revision Required until you submit for review.")).toBeTruthy();
    expect(screen.getByText("Uploaded by you")).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Slides" })).getAllByRole("button")).toHaveLength(3);
    expect(calls("/jobs/p1", "GET").length).toBeGreaterThanOrEqual(2);
    expect(calls("/jobs/p1/submissions/s1/review").length).toBeGreaterThanOrEqual(2);
    // never submitted, never scheduled, nothing else written; the Admin's old comments stay as a reference
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    expect(writes().map((c) => `${c[1].method} ${c[0]}`)).toEqual(["POST /upload?keep=1", "POST /upload?keep=1", "POST /upload?keep=1", "PATCH /jobs/p1"]);
    expect(Object.keys(JSON.parse(patches()[0][1].body)).sort()).toEqual(["designFigmaUrl", "mediaUrls", "preserveRejection", "videoPosters"]);
    expect(screen.getByText("Admin comments on the previous design")).toBeTruthy();
    expect(button("Submit for Review").disabled).toBe(false);
  });

  it("a single video keeps its still, and the Figma link can be cleared", async () => {
    h.poster = new Blob(["jpeg"], { type: "image/jpeg" });
    direct({ format: "single", mediaUrls: ["/u/1.png"], designFigmaUrl: FIGMA });
    await open();
    await userEvent.click(button("Upload design"));
    await userEvent.clear(within(dialog()).getByLabelText(/Figma link/));
    await choose(file("clip.mp4", "video/mp4"));
    await waitFor(() => expect(within(dialog()).getByLabelText("Video, file 1")).toBeTruthy());
    await userEvent.click(within(dialog()).getByRole("button", { name: "Save design" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(JSON.parse(patches()[0][1].body)).toEqual({
      mediaUrls: ["/uploads/n1.mp4"], videoPosters: { "/uploads/n1.mp4": "/uploads/n2.jpg" }, designFigmaUrl: "", preserveRejection: true,
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("an invalid file is refused by the card before any upload; an upload that fails shows why, sends nothing, and can be tried again", async () => {
    direct({});
    await open();
    await userEvent.click(button("Upload design"));
    await choose(file("notes.txt", "text/plain"));
    expect((await within(dialog()).findByRole("alert")).textContent).toContain("notes.txt");
    expect(uploads()).toHaveLength(0);

    uploadAnswer = () => new Error("The upload service is down.");
    await choose(file("a.png", "image/png"));
    expect((await within(dialog()).findByRole("alert")).textContent).toContain("a.png: The upload service is down.");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((within(dialog()).getByRole("button", { name: "Save design" }) as HTMLButtonElement).disabled).toBe(true);
    expect(patches()).toHaveLength(0);
    expect(h.toast.success).not.toHaveBeenCalled();

    uploadAnswer = (f) => `/uploads/ok.${f.name.split(".").pop()}`;
    await choose(file("a.png", "image/png"));
    await waitFor(() => expect((within(dialog()).getByRole("button", { name: "Save design" }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(within(dialog()).getByRole("button", { name: "Save design" }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    expect(JSON.parse(patches()[0][1].body).mediaUrls).toEqual(["/uploads/ok.png"]);
  });

  it.each([
    [403, "This post is in review. You can't change it now."],
    [409, "This post is in a quarter that is over."],
    [409, "One of the files is no longer available. Upload it again."],
    [409, "The post changed. Reload the page and try again."],
  ])("a refusal (%i: %s) is shown in the dialog, which stays open; no success, no reload, nothing submitted", async (status, message) => {
    direct({ mediaUrls: ["/u/1.png", "/u/2.png"] });
    await open();
    await userEvent.click(button("Upload design"));
    await choose(file("a.png", "image/png"));
    await waitFor(() => expect((within(dialog()).getByRole("button", { name: "Save design" }) as HTMLButtonElement).disabled).toBe(false));
    const reads = calls("/jobs/p1", "GET").length;
    patchAnswer = () => { throw failure(status, message); };
    await userEvent.click(within(dialog()).getByRole("button", { name: "Save design" }));
    expect((await within(dialog()).findByText(message))).toBeTruthy();
    expect(within(dialog()).getByRole("alert").textContent).toContain(message);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(calls("/jobs/p1", "GET")).toHaveLength(reads);
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    expect((within(dialog()).getByRole("button", { name: "Save design" }) as HTMLButtonElement).disabled).toBe(false); // the file stays: it can be saved again
  });

  describe("Open Studio", () => {
    const studio = () => calls("/jobs/p1/revision-studio", "POST");
    let studioAnswer: () => unknown;
    beforeEach(() => {
      studioAnswer = () => ({ instanceId: "inst 9" });
      const orig = h.apiFetch.getMockImplementation()!;
      h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string | FormData }) => {
        if (path === "/jobs/p1/revision-studio") return studioAnswer();
        return orig(path, init);
      });
    });

    it.each([
      ["design", ["design"], true],
      ["text and design", ["text_data", "design"], true],
      ["text / data only", ["text_data"], false],
    ] as const)("%s: shown beside Upload design only for a design revision", async (_name, categories, shown) => {
      direct({}, [...categories]);
      await open();
      expect(screen.queryByRole("button", { name: "Open Studio" }) !== null).toBe(shown);
      expect(writes()).toHaveLength(0); // nothing is sent until it is clicked
    });

    it("is not offered for a Studio design, Path B or a template-only Path A", async () => {
      current = job({ designSource: "direct_upload" }); // content holds canvasInstanceId
      await open();
      expect(screen.queryByRole("button", { name: "Open Studio" })).toBeNull();
      cleanup();
      current = job({ content: JSON.stringify({ title: "Title" }), designRequest: request() });
      reviewAnswer = () => review({ path: "B", designer: "Rina Sari" });
      await open();
      expect(screen.queryByRole("button", { name: "Open Studio" })).toBeNull();
      cleanup();
      current = job({ content: JSON.stringify({ title: "Title" }), requiresApprovedSubmission: true });
      reviewAnswer = () => review({ path: "A" });
      await open();
      expect(screen.queryByRole("button", { name: "Open Studio" })).toBeNull();
    });

    it("opens the hidden design once and goes to the Studio with the post and the way back", async () => {
      direct({ mediaUrls: ["/u/1.png", "/u/2.png"] });
      await open();
      await userEvent.click(button("Open Studio"));
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/inst%209?post=p1&returnTo=%2Fjobs%2Fp1%2Frevision"));
      expect(studio()).toHaveLength(1);
      expect(h.push).toHaveBeenCalledTimes(1);
      expect(patches()).toHaveLength(0);
    });

    it("also shows after a replacement; Upload design keeps working", async () => {
      direct({ mediaUrls: ["/u/other.png"] }); // the post's files differ from the rejected ones
      await open();
      expect(button("Open Studio")).toBeTruthy();
      await userEvent.click(button("Upload design"));
      expect(screen.getByRole("dialog")).toBeTruthy();
    });

    it("a refusal is shown, nothing opens and it can be tried again", async () => {
      direct({ mediaUrls: ["/u/1.png"] });
      studioAnswer = () => { throw failure(422, "Only PNG and JPG designs can be opened in Studio."); };
      await open();
      await userEvent.click(button("Open Studio"));
      expect((await screen.findByRole("alert")).textContent).toContain("Only PNG and JPG designs can be opened in Studio.");
      expect(h.push).not.toHaveBeenCalled();
      expect(button("Open Studio").disabled).toBe(false);
      studioAnswer = () => ({ instanceId: "i2" });
      await userEvent.click(button("Open Studio"));
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/i2?post=p1&returnTo=%2Fjobs%2Fp1%2Frevision"));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("an answer without an instance id is an error, not a navigation", async () => {
      direct({ mediaUrls: ["/u/1.png"] });
      studioAnswer = () => ({});
      await open();
      await userEvent.click(button("Open Studio"));
      expect((await screen.findByRole("alert")).textContent).toContain("could not be opened");
      expect(h.push).not.toHaveBeenCalled();
    });
  });
});
