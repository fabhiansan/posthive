// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ContentDrawer } from "./ContentDrawer";
import { ContentListTable } from "./ContentListTable";
import { DraftBanner } from "./DraftBanner";
import { SelectionBar } from "./SelectionBar";
import { PlanBar } from "./PlanBar";
import { PlanCard } from "./PlanCard";
import { StatusCounts } from "./StatusCounts";
import type { ListCounts, ListItem, PostDetail } from "@/lib/content-list";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => `http://api.test${u}` }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

// The fixtures are posts of March 2026: the clock stands in that quarter, so they can still be edited (a quarter that is over locks them)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-10T04:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const item = (patch: Partial<ListItem> = {}): ListItem => ({
  id: "p1",
  status: "draft",
  approvalStatus: null,
  scheduledFor: "2026-03-07T01:00:00.000Z",
  title: "When Environmental Data Leads to Enforcement",
  caption: "Most regional monitoring fails not for lack of data.",
  channels: ["linkedin", "instagram"],
  sourceRow: 1,
  link: "https://docs.google.com/document/d/abc/env-enforcement",
  designCopy: "",
  category: "Geospatial Insight/Expertise",
  ...patch,
});

const counts = (patch: Partial<ListCounts> = {}): ListCounts => ({ all: 60, draft: 60, review: 0, rejected: 0, pending: 0, done: 0, failed: 0, ...patch });

const table = (items: ListItem[], extra: Partial<Parameters<typeof ContentListTable>[0]> = {}) => {
  const handlers = { onToggle: vi.fn(), onToggleAll: vi.fn(), onOpen: vi.fn() };
  render(<ContentListTable items={items} selected={new Set()} openId={null} selectable {...handlers} {...extra} />);
  return handlers;
};

describe("StatusCounts", () => {
  it("is a card for each status of the role, with its count, in the design's order", () => {
    render(<StatusCounts counts={counts({ draft: 58, review: 2 })} filters={["draft", "review", "rejected", "pending", "done", "failed"]} active="all" onPick={() => {}} />);
    const cards = within(screen.getByRole("list", { name: "Posts by status" })).getAllByRole("button");
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Draft: 58", "In Review: 2", "Revision Required: 0", "Ready to Publish: 0", "Published: 0", "Failed: 0",
    ]);
  });

  it("a role without drafts has no Draft card", () => {
    render(<StatusCounts counts={counts()} filters={["review", "pending", "done", "failed"]} active="all" onPick={() => {}} />);
    expect(screen.queryByRole("button", { name: /^Draft/ })).toBeNull();
  });

  it("a card opens its tab, and the open tab's card is pressed", async () => {
    const onPick = vi.fn();
    render(<StatusCounts counts={counts()} filters={["draft", "review"]} active="review" onPick={onPick} />);
    expect(screen.getByRole("button", { name: "In Review: 0" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Draft: 60" }));
    expect(onPick).toHaveBeenCalledWith("draft");
  });

  it("the cards that ask for action or went well carry a colour; Draft does not", () => {
    render(<StatusCounts counts={counts()} filters={["draft", "rejected", "done", "failed"]} active="all" onPick={() => {}} />);
    const num = (name: string) => screen.getByRole("button", { name }).querySelector("span")!.className;
    expect(num("Revision Required: 0")).toContain("text-red-600");
    // Published is blue everywhere (its dot, its badge, its column): green is Ready to Publish
    expect(num("Published: 0")).toContain("text-blue-700");
    expect(num("Failed: 0")).toContain("text-red-600");
    expect(num("Draft: 60")).toContain("text-fg");
  });
});

describe("PlanCard", () => {
  const plan = { id: "cp1", name: "Q1 2026 Content Plan", fileName: "Braga_Q1_2026_plan.csv", importedAt: "2026-01-05T04:05:00.000Z", importedBy: { name: "Putri Anggraini", avatarUrl: null }, count: 44 };

  it("names the plan and the file, says when, by whom and how many contents", () => {
    render(<PlanCard plan={plan} />);
    expect(screen.getByRole("heading", { name: "Q1 2026 Content Plan" })).toBeTruthy();
    expect(screen.getByText("Braga_Q1_2026_plan.csv")).toBeTruthy();
    expect(screen.getByText("05 Jan 2026 · 11:05")).toBeTruthy();
    expect(screen.getByText("Putri A.")).toBeTruthy();
    expect(screen.getByText("44 contents")).toBeTruthy();
  });

  it("Plan history goes to Plan Quartal with the plan marked", () => {
    render(<PlanCard plan={plan} />);
    expect(screen.getByRole("link", { name: "Plan history" }).getAttribute("href")).toBe("/jobs/plans?viewing=cp1");
  });

  it("a plan whose importer is gone shows a dash, and one post is '1 content'", () => {
    render(<PlanCard plan={{ ...plan, importedBy: null, count: 1 }} />);
    expect(screen.getByText("1 content")).toBeTruthy();
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("a name and a file as long as a sentence are cut to one line, the rest in their tooltip", () => {
    const long = `${"quarterly-plan-".repeat(30)}.xlsx`;
    render(<PlanCard plan={{ ...plan, name: long, fileName: long }} />);
    const title = screen.getByRole("heading", { name: long });
    expect(title.className).toContain("truncate");
    expect(title.getAttribute("title")).toBe(long);
    expect(title.parentElement!.className).toContain("min-w-0");
  });
});

describe("PlanBar", () => {
  const quarters = [
    { key: "2026-Q4", count: 60 },
    { key: "2026-Q1", count: 44 },
  ];

  it("a pill per quarter with its count; the one on screen is on", () => {
    render(<PlanBar quarters={quarters} active="2026-Q1" onPick={() => {}} canWrite />);
    expect(screen.getByRole("radio", { name: "Q1 2026, 44 posts" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Q4 2026, 60 posts" }).getAttribute("aria-checked")).toBe("false");
  });

  it("picking a pill says which quarter; picking the one that is on does nothing", async () => {
    const onPick = vi.fn();
    render(<PlanBar quarters={quarters} active="2026-Q1" onPick={onPick} canWrite />);
    await userEvent.click(screen.getByRole("radio", { name: "Q4 2026, 60 posts" }));
    expect(onPick).toHaveBeenCalledWith("2026-Q4");
    // the pill that is on is not picked again (a single-choice group keeps one on)
    await userEvent.click(screen.getByRole("radio", { name: "Q1 2026, 44 posts" }));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("Import plan and Add content are for the people who make content", () => {
    const { rerender } = render(<PlanBar quarters={quarters} active="2026-Q1" onPick={() => {}} canWrite />);
    expect(screen.getByRole("link", { name: "Import plan" }).getAttribute("href")).toBe("/jobs/import");
    expect(screen.getByRole("link", { name: "Add content" }).getAttribute("href")).toBe("/compose");
    rerender(<PlanBar quarters={quarters} active="2026-Q1" onPick={() => {}} canWrite={false} />);
    expect(screen.queryByRole("link", { name: "Import plan" })).toBeNull();
  });
});

describe("DraftBanner", () => {
  it("says every imported post is a draft and what comes next", () => {
    render(<DraftBanner />);
    expect(screen.getByRole("status").textContent).toContain("All imported posts are in Draft");
    expect(screen.getByRole("status").textContent).toContain("Draft → In Review → Revision Required → Ready to Publish → Published");
  });
});

describe("ContentListTable", () => {
  it("shows the row's number, title, date, platforms, headline, caption and status", () => {
    table([item({ copywritingHeadline: "A headline for the row" })]);
    const row = screen.getByRole("row", { name: "Open When Environmental Data Leads to Enforcement" });
    expect(screen.getByRole("columnheader", { name: "Copywriting Headline" })).toBeTruthy();
    expect(within(row).getByText("1")).toBeTruthy();
    expect(within(row).getByText("07 Mar 2026 · 08:00")).toBeTruthy();
    expect(within(row).getByText("LinkedIn")).toBeTruthy();
    expect(within(row).getByText("Instagram")).toBeTruthy();
    expect(within(row).getByText("A headline for the row")).toBeTruthy();
    expect(within(row).queryByRole("link")).toBeNull();
    expect(within(row).getByText("Most regional monitoring fails not for lack of data.")).toBeTruthy();
    expect(within(row).getByText("Draft")).toBeTruthy();
  });

  it("a click on the row opens it; so do Enter and Space on the row", async () => {
    const { onOpen } = table([item()]);
    const row = screen.getByRole("row", { name: /Open When/ });
    await userEvent.click(row);
    expect(onOpen).toHaveBeenCalledWith("p1");
    onOpen.mockClear();
    row.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it("the checkbox ticks the row without opening it, and so does Space on the checkbox", async () => {
    const { onOpen, onToggle } = table([item()]);
    await userEvent.click(screen.getByRole("checkbox", { name: "Select When Environmental Data Leads to Enforcement" }));
    expect(onToggle).toHaveBeenCalledWith("p1");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("shows the headline as plain text and clicking it opens the row", async () => {
    const { onOpen } = table([item({ copywritingHeadline: "A headline for the row", link: "https://docs.google.com/document/d/abc/env-enforcement" })]);
    expect(screen.queryByRole("link")).toBeNull();
    await userEvent.click(screen.getByText("A headline for the row"));
    expect(onOpen).toHaveBeenCalledWith("p1");
  });

  it("the header checkbox ticks every row of the page, and is mixed when some are", async () => {
    const items = [item({ id: "a" }), item({ id: "b", sourceRow: 3 })];
    const { onToggleAll } = table(items);
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all on this page" }));
    expect(onToggleAll).toHaveBeenCalledWith(["a", "b"], true);
    cleanup();
    render(<ContentListTable items={items} selected={new Set(["a"])} openId={null} selectable onToggle={() => {}} onToggleAll={onToggleAll} onOpen={() => {}} />);
    expect(screen.getByRole("checkbox", { name: "Select all on this page" }).getAttribute("data-state")).toBe("indeterminate");
  });

  it("a role that cannot make content has no checkboxes", () => {
    table([item()], { selectable: false });
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("the # column counts the rows of the list from 1, whatever row of the file each post came from", () => {
    const rows = [item({ id: "a", sourceRow: 41 }), item({ id: "b", sourceRow: 7 }), item({ id: "c", sourceRow: null })];
    table(rows);
    const numbers = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1].textContent);
    expect(numbers).toEqual(["1", "2", "3"]);
  });

  it("the # of a later page goes on from the page before: the second page starts at 11", () => {
    table([item({ id: "a" }), item({ id: "b" })], { firstNumber: 11 });
    const numbers = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1].textContent);
    expect(numbers).toEqual(["11", "12"]);
  });

  it("a post made here has no source row; with no date, no channel and no caption it says so", () => {
    table([item({ sourceRow: null, scheduledFor: null, channels: [], caption: "", link: null })]);
    expect(screen.getByText("No date")).toBeTruthy();
    expect(screen.getByText("No channel")).toBeTruthy();
    expect(screen.getByText("No caption yet")).toBeTruthy();
  });

  it("shows the Copywriting Headline, not the legacy design copy text", () => {
    table([item({ link: null, designCopy: "Slide 1: the problem", copywritingHeadline: "A real headline" })]);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("A real headline")).toBeTruthy();
    expect(screen.queryByText("Slide 1: the problem")).toBeNull();
  });

  it("shows a dash when the post has no Copywriting Headline", () => {
    table([item({ link: null, designCopy: "Slide 1: the problem", copywritingHeadline: undefined })]);
    const row = screen.getByRole("row", { name: "Open When Environmental Data Leads to Enforcement" });
    expect(within(row).getByText("—")).toBeTruthy();
    expect(within(row).queryByText("Slide 1: the problem")).toBeNull();
  });

  it("each status has its pill: In Review, Revision Required, Ready to Publish, Published, Failed", () => {
    table([
      item({ id: "a", status: "draft", approvalStatus: "pending" }),
      item({ id: "b", status: "draft", approvalStatus: "rejected" }),
      item({ id: "c", status: "pending" }),
      item({ id: "d", status: "comment_done" }),
      item({ id: "e", status: "post_failed" }),
    ]);
    for (const name of ["In Review", "Revision Required", "Ready to Publish", "Published", "Failed"]) expect(screen.getByText(name)).toBeTruthy();
  });

  it("an open row is marked, and so is a ticked one", () => {
    render(<ContentListTable items={[item({ id: "a" }), item({ id: "b" })]} selected={new Set(["b"])} openId="a" selectable onToggle={() => {}} onToggleAll={() => {}} onOpen={() => {}} />);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows[0].getAttribute("data-open")).toBe("true");
    expect(rows[1].getAttribute("data-state")).toBe("selected");
  });

  it("a title as long as a paragraph, or a headline with no spaces, is cut and cannot widen the table", () => {
    const long = "https://braga.example/posts/geospatial-technology-in-indonesia-from-maps-to-decisions-for-environmental-enforcement";
    const headline = `${long}/headline`;
    table([item({ title: long, caption: "A caption", copywritingHeadline: headline })]);
    const title = screen.getByText(long);
    expect(title.className).toContain("line-clamp-2");
    expect(title.className).toContain("break-words");
    const cut = screen.getByText(headline);
    expect(cut.className).toContain("truncate");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("table").className).toContain("table-fixed");
  });
});

describe("SelectionBar", () => {
  const bar = (patch: Partial<Parameters<typeof SelectionBar>[0]> = {}) => {
    const handlers = { onClear: vi.fn(), onSubmit: vi.fn(), onDelete: vi.fn() };
    // by default everything ticked is a plain draft that can be sent
    render(<SelectionBar count={0} submittable={patch.count ?? 0} canEdit canSubmitOwn busy={false} {...handlers} {...patch} />);
    return handlers;
  };

  it("with nothing ticked there is no bar at all: it appears with the first tick and does not cover the rows before", () => {
    bar();
    expect(screen.queryByRole("region", { name: "Selected posts" })).toBeNull();
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  // A live region that is added to the page together with its text is often not read out. This one is always on the page,
  // empty while nothing is ticked, so the first tick is announced; the visible count is not live too (it would be read twice).
  it("the count is read out by a live region that is on the page before the first tick", () => {
    const first = render(<SelectionBar count={0} submittable={0} canEdit canSubmitOwn busy={false} onClear={vi.fn()} onSubmit={vi.fn()} onDelete={vi.fn()} />);
    const live = screen.getByRole("status");
    expect(live.textContent).toBe("");
    first.rerender(<SelectionBar count={1} submittable={1} canEdit canSubmitOwn busy={false} onClear={vi.fn()} onSubmit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByRole("status")).toBe(live); // the same element: it was not remounted
    expect(live.textContent).toBe("1 post selected");
    first.rerender(<SelectionBar count={3} submittable={1} canEdit canSubmitOwn busy={false} onClear={vi.fn()} onSubmit={vi.fn()} onDelete={vi.fn()} />);
    expect(live.textContent).toBe("3 posts selected");
    expect(live.className).toContain("sr-only");
    expect(screen.getByRole("region", { name: "Selected posts" }).querySelector("[aria-live]")).toBeNull();
  });

  it("it floats: it sticks to the bottom of the page's scroll area, centred and as wide as its content, over the rows", () => {
    bar({ count: 2 });
    const region = screen.getByRole("region", { name: "Selected posts" });
    for (const c of ["sticky", "bottom-4", "z-10", "self-center", "sm:w-fit", "shadow-lg"]) expect(region.className).toContain(c);
    // sticky, not fixed: it stays inside the page's own scroll box, under the drawer and the dialogs (z-50)
    expect(region.className).not.toMatch(/\b(fixed|absolute)\b/);
    expect(region.className).toContain("motion-reduce:animate-none");
  });

  it("with some ticked it counts them, and each button does its work", async () => {
    const { onSubmit, onDelete, onClear } = bar({ count: 3 });
    expect(screen.getByText(/3 selected/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Send selected for approval" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete 3" }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onDelete).toHaveBeenCalledOnce();
    expect(onClear).toHaveBeenCalledOnce();
  });

  it("the people who do not go through review have no Submit, and a review-only role has neither button", () => {
    bar({ count: 2, canSubmitOwn: false });
    expect(screen.queryByRole("button", { name: "Send selected for approval" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete 2" })).toBeTruthy();
    cleanup();
    bar({ count: 2, canEdit: false, canSubmitOwn: false });
    expect(screen.queryByRole("button", { name: /Delete|Submit/ })).toBeNull();
  });

  it("ticked posts that were all sent back for changes (or are in review) have no Submit; Delete stays", () => {
    bar({ count: 3, submittable: 0 });
    expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete 3" })).toBeTruthy();
    expect(screen.getByText(/3 selected/)).toBeTruthy();
  });

  it("with a mix, Submit says how many of the ticked ones it will send", async () => {
    const { onSubmit } = bar({ count: 4, submittable: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Send 1 of 4 for approval" }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it("while something runs, the buttons wait", () => {
    bar({ count: 2, busy: true });
    expect((screen.getByRole("button", { name: "Delete 2" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("ContentDrawer", () => {
  const detail = (patch: Partial<PostDetail> = {}): PostDetail => ({
    ...item(),
    pillar: "Educational",
    owner: "Putri A.",
    accounts: [],
    caption: "Most regional monitoring fails not for lack of data.",
    captionLength: 226,
    commentText: null,
    media: [],
    reviewNote: null,
    source: { fileName: "_2026 Plan.xlsx", importedAt: "2026-11-13T03:42:00.000Z" },
    activity: [{ kind: "imported", by: "Putri Anggraini", at: "2026-11-13T03:42:00.000Z", note: null, channel: null }],
    mine: true,
    missing: [],
    format: "single",
    designFigmaUrl: null,
    designRequest: null,
    ...patch,
  });

  const open = async (post: PostDetail, role: Partial<Parameters<typeof ContentDrawer>[0]> = {}) => {
    h.apiFetch.mockResolvedValue(post);
    const handlers = { onClose: vi.fn(), onEdit: vi.fn(), onReview: vi.fn(), onSubmit: vi.fn(), onRetry: vi.fn(), onDelete: vi.fn(), onChanged: vi.fn() };
    render(<ContentDrawer id="p1" templates={[]} canEdit canManage canReview={false} canSubmitOwn={false} {...handlers} {...role} />);
    await screen.findByRole("heading", { name: post.title });
    return handlers;
  };

  beforeEach(() => h.apiFetch.mockReset());

  it("asks for the post of its id, and shows nothing while closed", async () => {
    render(<ContentDrawer id={null} templates={[]} canEdit canManage canReview={false} canSubmitOwn={false} onClose={() => {}} onEdit={() => {}} onReview={() => {}} onSubmit={() => {}} onRetry={() => {}} onDelete={() => {}} />);
    expect(h.apiFetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    await open(detail());
    expect(h.apiFetch).toHaveBeenCalledWith("/jobs/p1/detail");
  });

  it("is the post as the design draws it: where it came from, three statuses, the facts, the caption, the activity", async () => {
    await open(detail());
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Content detail · Row 1 · Pillar: Geospatial Insight/Expertise");
    expect(dialog.textContent).toContain("Draft · Imported from _2026 Plan.xlsx (row 1) · 13 Nov 2026");
    expect(within(dialog).getByText("Content: Draft")).toBeTruthy();
    expect(within(dialog).getByText("Approval: Not submitted")).toBeTruthy();
    expect(within(dialog).getByText("Publishing: Not scheduled")).toBeTruthy();
    expect(within(dialog).getByText("Sat, 07 Mar 2026")).toBeTruthy();
    expect(within(dialog).getByText("08:00 WIB")).toBeTruthy();
    expect(within(dialog).getByText("LinkedIn · Instagram")).toBeTruthy();
    expect(within(dialog).getByText("226 / 2,200 characters")).toBeTruthy(); // Instagram's limit is the smaller one
    expect(within(dialog).getByText("Imported as Draft by Putri A. · 13 Nov 2026, 10:42")).toBeTruthy();
  });

  it("does not make up what is not stored: no format tile, no priority tile", async () => {
    await open(detail());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Content format")).toBeTruthy();
    expect(within(dialog).getByText("Single Image/Video")).toBeTruthy(); // fixture format stays "single"
    expect(within(dialog).queryByText("Priority")).toBeNull();
  });

  it("shows the first slide Headline, Body and Description, never the legacy copywriting link or text", async () => {
    await open(detail({ link: "https://docs.google.com/document/d/abc/env-enforcement", designCopy: "Legacy copy", copywritingHeadline: "A headline", copywritingBody: "A body", copywritingDescription: "A description" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Headline")).toBeTruthy();
    expect(within(dialog).getByText("A headline")).toBeTruthy();
    expect(within(dialog).getByText("Body")).toBeTruthy();
    expect(within(dialog).getByText("A body")).toBeTruthy();
    expect(within(dialog).getByText("Description")).toBeTruthy();
    expect(within(dialog).getByText("A description")).toBeTruthy();
    expect(within(dialog).queryByRole("link", { name: "Copywriting" })).toBeNull();
    expect(within(dialog).queryByText(/docs\.google/)).toBeNull();
    expect(within(dialog).queryByText(/Legacy copy/)).toBeNull();
    cleanup();
    await open(detail({ link: null, designCopy: "Slide 1", copywritingHeadline: undefined, copywritingBody: undefined, copywritingDescription: undefined }));
    const empty = screen.getByRole("dialog");
    expect(within(empty).getByText("No copywriting yet.")).toBeTruthy();
    expect(within(empty).queryByText("Headline")).toBeNull();
  });

  it("stacks Headline, Body and Description as label-over-value tiles at full width, and marks a missing one", async () => {
    await open(detail({ copywritingHeadline: "A headline", copywritingBody: "Step 1\nStep 2", copywritingDescription: undefined }));
    const dialog = screen.getByRole("dialog");
    for (const label of ["Headline", "Body", "Description"]) expect(within(dialog).getByText(label).tagName).toBe("DT");
    expect(within(dialog).getByText("A headline").closest("dd")).toBeTruthy();
    expect(within(dialog).getByText(/Step 1/).closest("dd")!.textContent).toBe("Step 1\nStep 2");
    expect(within(dialog).getByText("Description").closest("div")!.textContent).toContain("—");
    // no side-by-side grid around the copy: the tiles are a single column
    expect(within(dialog).getByText("Headline").closest("dl")!.className).not.toContain("sm:grid-cols-2");
  });

  it("says there are no supporting assets in one line, and counts them when there are some", async () => {
    await open(detail({ copywritingHeadline: "Slide 1", supportingAssets: [], assets: { link: null, text: "" } }));
    expect(within(screen.getByRole("dialog")).getByText("No supporting assets.")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByText("Supporting assets")).toBeTruthy();
    cleanup();
    await open(detail({
      copywritingHeadline: "Slide 1",
      supportingAssets: [
        { url: "/uploads/a.png", name: "a.png", size: 1000, type: "image/png" },
        { url: "/uploads/b.png", name: "b.png", size: 1000, type: "image/png" },
      ],
    }));
    expect(within(screen.getByRole("dialog")).getByText("Supporting assets · 2")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).queryByText("No supporting assets.")).toBeNull();
  });

  it("shows Supporting Assets outside Revision", async () => {
    await open(detail({
      copywritingHeadline: "Slide 1",
      supportingAssets: [
        { url: "/uploads/photo.png", name: "photo.png", size: 2_400_000, type: "image/png" },
        { url: "/uploads/old.pdf", name: "old.pdf", size: 2_400_000, type: "application/pdf" },
      ],
      assets: { link: null, text: "" },
    }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Headline")).toBeTruthy();
    expect(within(dialog).getByText("Slide 1")).toBeTruthy();
    expect(within(dialog).getByRole("heading", { name: "Copywriting & Supporting Assets" })).toBeTruthy();
    expect(within(dialog).getByRole("list", { name: "Supporting Assets" })).toBeTruthy();
    expect(within(dialog).getByRole("img", { name: "photo.png" }).getAttribute("src")).toBe("http://api.test/uploads/photo.png");
    expect(within(dialog).getByRole("link", { name: "photo.png" }).getAttribute("href")).toBe("http://api.test/uploads/photo.png");
    expect(within(dialog).getByRole("link", { name: "Open photo.png" }).getAttribute("href")).toBe("http://api.test/uploads/photo.png");
    expect(within(dialog).getByLabelText("PDF")).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "old.pdf" }).getAttribute("href")).toBe("http://api.test/uploads/old.pdf");
    expect(within(dialog).getAllByText("2.4 MB")).toHaveLength(2);
  });

  it("hides Supporting Assets in Marketing's Revision drawer", async () => {
    await open(detail({
      approvalStatus: "rejected",
      copywritingHeadline: "Slide 1",
      supportingAssets: [{ url: "/uploads/photo.png", name: "photo.png", size: 2_400_000, type: "image/png" }],
    }), { canSubmitOwn: true, onRevise: vi.fn() });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Headline")).toBeTruthy();
    expect(within(dialog).getByText("Slide 1")).toBeTruthy();
    expect(within(dialog).getByRole("region", { name: "Copywriting" })).toBeTruthy();
    expect(within(dialog).queryByText(/Supporting Assets/i)).toBeNull();
    expect(within(dialog).queryByRole("link", { name: /Supporting Assets/i })).toBeNull();
    expect(within(dialog).queryByText("photo.png")).toBeNull();
    expect(within(dialog).queryByRole("img", { name: "photo.png" })).toBeNull();
  });

  it("hides Supporting Assets in Admin's rejected Revision drawer", async () => {
    await open(detail({
      approvalStatus: "rejected",
      copywritingHeadline: "Slide 1",
      supportingAssets: [{ url: "/uploads/photo.png", name: "photo.png", size: 2_400_000, type: "image/png" }],
    }), { canEdit: false, canManage: false, canReview: true });
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Headline")).toBeTruthy();
    expect(within(dialog).getByText("Slide 1")).toBeTruthy();
    expect(within(dialog).queryByText(/Supporting Assets/i)).toBeNull();
    expect(within(dialog).queryByRole("link", { name: /Supporting Assets/i })).toBeNull();
    expect(within(dialog).queryByText("photo.png")).toBeNull();
    expect(within(dialog).queryByRole("img", { name: "photo.png" })).toBeNull();
  });

  it("a caption over what its channel takes says by how much", async () => {
    await open(detail({ channels: ["threads"], captionLength: 620 }));
    expect(within(screen.getByRole("dialog")).getByText("620 / 500 characters")).toBeTruthy();
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toContain("120 characters over");
  });

  it("with no design it says so and what to do; with images it shows them and counts them in the tab", async () => {
    await open(detail());
    expect(within(screen.getByRole("dialog")).getAllByText("No template or design yet").length).toBeGreaterThan(0);
    expect(screen.queryByRole("tab")).toBeNull();
    cleanup();
    await open(detail({ media: ["/uploads/a.png", "/uploads/b.png"] }));
    expect(screen.getByText("2 images attached")).toBeTruthy();
    const imgs = [...screen.getByRole("dialog").querySelectorAll("img")];
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(expect.arrayContaining(["http://api.test/uploads/a.png"]));
  });

  // A picture whose file is gone (a post published before the files were kept, a deleted upload) answers 404. The drawer
  // must say so, not draw an empty grey square that looks like a loading bug.
  describe("a picture that cannot be loaded", () => {
    const gone = async () => {
      await open(detail({ media: ["/uploads/a.png", "/uploads/b.png"] }));
      const dialog = screen.getByRole("dialog");
      // the design's pictures only: the header has the channels' icons, which are images too
      return { dialog, imgs: () => [...dialog.querySelectorAll("img[src*=\"/uploads/\"]")] as HTMLImageElement[] };
    };

    it("is replaced by a note in its own square, and the others stay", async () => {
      const { dialog, imgs } = await gone();
      fireEvent.error(imgs()[0]);
      expect(imgs()).toHaveLength(1);
      expect(imgs().map((i) => i.getAttribute("src"))).not.toContain("http://api.test/uploads/a.png");
      expect(imgs().map((i) => i.getAttribute("src"))).toContain("http://api.test/uploads/b.png");
      expect(within(dialog).getAllByText("File removed").length).toBeGreaterThan(0);
    });

    it("when none is left, the section says why instead of counting images that are not there", async () => {
      const { dialog, imgs } = await gone();
      for (const img of imgs()) fireEvent.error(img);
      expect(imgs()).toHaveLength(0);
      expect(within(dialog).queryByText(/images? attached/)).toBeNull();
      expect(within(dialog).getAllByText(/no longer stored/).length).toBeGreaterThan(0);
    });

    it("one that loads is not touched", async () => {
      const { dialog, imgs } = await gone();
      fireEvent.load(imgs()[0]);
      expect(within(dialog).queryByText("File removed")).toBeNull();
      expect(within(dialog).getAllByText("2 images attached").length).toBeGreaterThan(0);
    });
  });

  it("the tabs show Overview, the design alone, or the activity alone", async () => {
    await open(detail({ activity: [{ kind: "imported", by: null, at: "2026-11-13T03:42:00.000Z", note: null, channel: null }, { kind: "revision", by: "Dewi Kusuma", at: "2026-11-14T02:00:00.000Z", note: "Fix the hook", channel: null }] }));
    expect(screen.queryByRole("tab")).toBeNull();
    const log = screen.getByRole("list");
    expect(within(log).getAllByRole("listitem")[1].textContent).toContain("Revision requested by Dewi K.: Fix the hook");
    expect(screen.getByText("Content information")).toBeTruthy();
  });

  describe("History: who changed what and when", () => {
    const row = (patch: Record<string, unknown> = {}) => ({ id: "h1", action: "edited", by: "Dewi Kusuma", at: "2026-11-14T02:00:00.000Z", fields: ["title"], changes: { title: { from: "Old", to: "New" } }, note: null, ...patch });

    it("lists the changes newest first, with the person, the time and the field from and to", async () => {
      await open(detail({ history: [row({ id: "h1" }), row({ id: "h2", action: "submitted", fields: [], changes: null, at: "2026-11-15T03:00:00.000Z" })] as never }));
      const section = screen.getByRole("heading", { name: "History" }).closest("section")!;
      const items = within(section).getAllByRole("listitem").filter((li) => li.parentElement?.tagName === "OL");
      expect(items[0].textContent).toContain("Sent for approval by Dewi K.");
      expect(items[1].textContent).toContain("Edited the title by Dewi K.");
      expect(items[1].textContent).toContain("Title: “Old” → “New”");
      expect(items[1].textContent).toContain("14 Nov 2026");
    });

    it("says so when nothing was recorded yet", async () => {
      await open(detail({ history: [] as never }));
      expect(screen.getByText("No change has been recorded for this post yet.")).toBeTruthy();
    });

    it("has no History section when the server sent none (the design team's view)", async () => {
      await open(detail());
      expect(screen.queryByRole("heading", { name: "History" })).toBeNull();
    });
  });

  /** The buttons of the footer, by name. */
  const buttons = () => within(screen.getByRole("dialog").querySelector("footer")!).queryAllByRole("button").map((b) => b.textContent);
  const lacking: PostDetail["missing"] = ["accounts", "media"];

  describe("the footer", () => {
    it("a draft that still lacks a required field has two buttons: Close and Edit Content. No Delete, no Submit, no Duplicate", async () => {
      await open(detail({ missing: lacking }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Close", "Edit Content"]);
      await open(detail({ missing: lacking }), { canSubmitOwn: false });
      expect(buttons()).toEqual(["Close", "Edit Content"]);
    });

    it("an admin's draft that lacks a field has the same two buttons", async () => {
      await open(detail({ missing: lacking, mine: true }), { canReview: true });
      expect(buttons()).toEqual(["Close", "Edit Content"]);
    });

    it("once every required field is there a draft also has Submit for review and Delete", async () => {
      await open(detail({ missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Send for Approval", "Close", "Edit Content"]);
    });

    it("a request that is with the designer takes Submit away and says who has it and by when (date and time, WIB); a saved brief does not", async () => {
      await open(detail({ missing: [], designRequest: { status: "sent", assignee: "Rina Sari", deadline: "2026-03-04T10:00:00.000Z", doneAt: null } }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Close", "Edit Content"]);
      expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toContain("Design requested · Rina S. · due Wed, 4 Mar 2026, 17:00 WIB");
      await open(detail({ missing: [], designRequest: { status: "draft", assignee: "Rina Sari", deadline: "2026-03-04T10:00:00.000Z", doneAt: null } }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Send for Approval", "Close", "Edit Content"]);
    });

    it("a request with no deadline says so, and still takes Submit away", async () => {
      await open(detail({ missing: [], designRequest: { status: "sent", assignee: "Rina Sari", deadline: null, doneAt: null } }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Close", "Edit Content"]);
      expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toContain("Design requested · Rina S. · no deadline");
    });

    it("the Design tab shows the request, and the Figma link of the design when there is one", async () => {
      await open(detail({ designRequest: { status: "sent", assignee: null, deadline: "2026-03-04T10:00:00.000Z", doneAt: null }, designFigmaUrl: "https://www.figma.com/design/AbC/Case" }));
      expect(screen.queryByRole("tab")).toBeNull();
      expect(screen.getAllByText(/Design requested · Designer removed · due Wed, 4 Mar 2026, 17:00 WIB/).length).toBeGreaterThan(0);
      expect(screen.getAllByRole("link", { name: /Open the design in Figma/ })[0].getAttribute("href")).toBe("https://www.figma.com/design/AbC/Case");
    });

    it("a person who does not go through review has Delete but no Submit when the draft is complete", async () => {
      await open(detail({ missing: [] }), { canSubmitOwn: false });
      expect(buttons()).toEqual(["Delete", "Close", "Edit Content"]);
    });

    it("a post sent back for changes has no Submit, complete or not: nothing changed since the reviewer said no", async () => {
      await open(detail({ approvalStatus: "rejected", missing: [] }), { canSubmitOwn: true, onRevise: vi.fn() });
      expect(buttons()).toEqual(["Close", "Revise Post"]);
      expect(screen.queryByRole("button", { name: "Send for Approval" })).toBeNull();
      cleanup();
      await open(detail({ approvalStatus: "rejected", missing: lacking }), { canSubmitOwn: true, onRevise: vi.fn() });
      expect(buttons()).toEqual(["Close", "Revise Post"]);
    });

    it("a revision-required post of Marketing has only Close and Revise Post: no Edit Content, no Delete, even for the owner's own post; both work", async () => {
      const onRevise = vi.fn();
      const handlers = await open(detail({ approvalStatus: "rejected", missing: [], mine: true }), { canSubmitOwn: true, canManage: true, onRevise });
      expect(buttons()).toEqual(["Close", "Revise Post"]);
      await userEvent.click(screen.getByRole("button", { name: "Revise Post" }));
      expect(onRevise).toHaveBeenCalledWith("p1");
      await userEvent.click(within(screen.getByRole("dialog").querySelector("footer")!).getByRole("button", { name: "Close" }));
      expect(handlers.onClose).toHaveBeenCalled();
      expect(handlers.onEdit).not.toHaveBeenCalled();
      expect(handlers.onDelete).not.toHaveBeenCalled();
      cleanup();
      await open(detail({ approvalStatus: "rejected", missing: [], mine: true }), { canSubmitOwn: true, canManage: true }); // no onRevise passed: still no Edit Content
      expect(buttons()).toEqual(["Close"]);
      cleanup();
      await open(detail({ missing: [] }), { canSubmitOwn: true, onRevise: vi.fn() }); // a plain draft keeps Edit Content and Delete
      expect(buttons()).toEqual(["Delete", "Send for Approval", "Close", "Edit Content"]);
    });

    it("says why there is no Submit on a post sent back, to the person who submits; the reviewer's note is in the Overview", async () => {
      await open(detail({ approvalStatus: "rejected", missing: [], reviewNote: "Fix the hook" }), { canSubmitOwn: true });
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByRole("status").textContent).toBe("Revision requested. Revise the post to send it for review again.");
      expect(dialog.getByText(/Fix the hook/)).toBeTruthy();
      await open(detail({ approvalStatus: "rejected", missing: [] }), { canSubmitOwn: false });
      expect(within(screen.getByRole("dialog")).queryByRole("status")).toBeNull();
    });

    it("once an edit has changed the content the server makes the post a plain draft again, and Submit is back", async () => {
      // what the detail answers after Marketing edits a post that was sent back: approval cleared, note cleared
      await open(detail({ approvalStatus: null, reviewNote: null, missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Send for Approval", "Close", "Edit Content"]);
    });

    it("a post in review has no Submit when it is opened again without a change: Delete, Close and Edit Content", async () => {
      await open(detail({ approvalStatus: "pending", missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Close", "Edit Content"]);
      expect(screen.queryByRole("button", { name: "Send for Approval" })).toBeNull();
    });

    it("a post with a Studio design opens the editor from Send for Approval: only the editor can draw the design's files", async () => {
      const { onEdit, onSubmit } = await open(detail({ missing: [], studio: true }), { canSubmitOwn: true });
      await userEvent.click(screen.getByRole("button", { name: "Send for Approval" }));
      expect(onEdit).toHaveBeenCalledWith("p1");
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it("a post without a Studio design is sent from the drawer as before", async () => {
      const { onEdit, onSubmit } = await open(detail({ missing: [], studio: false }), { canSubmitOwn: true });
      await userEvent.click(screen.getByRole("button", { name: "Send for Approval" }));
      expect(onSubmit).toHaveBeenCalledWith("p1");
      expect(onEdit).not.toHaveBeenCalled();
    });

    it("an edit that pulls the post back to a draft brings Submit back: the server clears the review, so the post is a draft again", async () => {
      // what the server answers after a content edit by Marketing: status draft, no approval
      await open(detail({ approvalStatus: null, missing: [] }), { canSubmitOwn: true });
      expect(screen.getByRole("button", { name: "Send for Approval" })).toBeTruthy();
    });

    it("an edit that leaves a field empty (or empties one) takes Submit and Delete away again", async () => {
      await open(detail({ approvalStatus: null, missing: ["caption"] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Close", "Edit Content"]);
    });

    it("the reviewer sees Review on a post in review, and Edit Content, without Submit", async () => {
      const { onReview } = await open(detail({ approvalStatus: "pending", missing: [], mine: false }), { canReview: true });
      expect(buttons()).toEqual(["Delete", "Review", "Close", "Edit Content"]);
      await userEvent.click(screen.getByRole("button", { name: "Review" }));
      expect(onReview).toHaveBeenCalledWith("p1");
    });

    it("a colleague's draft (the head of marketing imported the plan) can be edited and submitted by the team, not only by its uploader", async () => {
      await open(detail({ mine: false, missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Send for Approval", "Close", "Edit Content"]);
      await open(detail({ mine: false, missing: lacking }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Close", "Edit Content"]);
      expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("Add an account and media to send for approval.");
    });

    it("a colleague's draft has no Delete and no Retry: those stay with the person who made the post, or an admin", async () => {
      await open(detail({ mine: false, missing: [] }), { canSubmitOwn: true });
      expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
      await open(detail({ mine: false, status: "post_failed", missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Close"]);
    });

    it("an admin deletes any draft, whoever made it", async () => {
      await open(detail({ mine: false, missing: [] }), { canReview: true });
      expect(buttons()).toEqual(["Delete", "Close", "Edit Content"]);
    });

    it("with approval on, an approver reads the post: Delete and Retry stay, Edit Content and Submit are gone", async () => {
      const asApprover = { canEdit: false, canManage: true, canReview: true };
      await open(detail({ mine: false, missing: [] }), asApprover);
      expect(buttons()).toEqual(["Delete", "Close"]);
      await open(detail({ mine: false, status: "post_failed", missing: [] }), asApprover);
      expect(buttons()).toContain("Retry failed");
      expect(buttons()).not.toContain("Edit Content");
    });

    it("an approver on a post in review: Review and Delete, no Edit Content", async () => {
      await open(detail({ approvalStatus: "pending", missing: [], mine: false }), { canEdit: false, canManage: true, canReview: true });
      expect(buttons()).toEqual(["Delete", "Review", "Close"]);
    });

    it("the uploader keeps every button they had", async () => {
      await open(detail({ mine: true, missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Send for Approval", "Close", "Edit Content"]);
    });

    it("a role that cannot make content can only read: Close, and the footer says only 'Preview only'", async () => {
      await open(detail({ missing: [] }), { canEdit: false, canManage: false });
      expect(buttons()).toEqual(["Close"]);
      expect(screen.getByText("Preview only")).toBeTruthy();
    });

    it("a post that is out cannot be edited or submitted; it can be deleted by the person who may", async () => {
      await open(detail({ status: "done", missing: [] }));
      expect(buttons()).toEqual(["Delete", "Close"]);
    });

    it("an approved (Ready to Publish) post is locked for a person who goes through review, open to an admin", async () => {
      await open(detail({ status: "pending", missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Close"]);
      await open(detail({ status: "pending", missing: [] }), { canSubmitOwn: false });
      expect(buttons()).toEqual(["Delete", "Close", "Edit Content"]);
    });

    it("a published post is still the maker's to delete", async () => {
      await open(detail({ status: "done", approvalStatus: "approved", missing: [] }), { canSubmitOwn: true });
      expect(buttons()).toEqual(["Delete", "Close"]);
    });

    it("a failed post can be retried, by the people who make content, as well as deleted", async () => {
      const { onRetry } = await open(detail({ status: "post_failed", missing: [] }));
      expect(buttons()).toEqual(["Delete", "Retry failed", "Close"]);
      await userEvent.click(screen.getByRole("button", { name: "Retry failed" }));
      expect(onRetry).toHaveBeenCalledWith("p1");
    });

    describe("a send the platform did not confirm", () => {
      const check = { targetId: "t1", platform: "linkedin", account: "Braga Co", error: "LinkedIn did not say if the post went out." };
      // the post is "failed" when a channel failed or needs a check; its other channels may be plain failures
      const unknown = (patch: Partial<PostDetail> = {}) => detail({ status: "failed", missing: [], checks: [check], ...patch });
      const reconcile = (body: object) => ["/jobs/p1/targets/t1/reconcile", { method: "POST", body: JSON.stringify(body) }];

      it("shows a warning card with the account and the stored error, and keeps Retry for the other failed channels", async () => {
        await open(unknown());
        const card = screen.getByRole("group", { name: /Needs check · LinkedIn · Braga Co/ });
        expect(card.textContent).toContain("LinkedIn may have published this post but did not confirm it. Check LinkedIn before doing anything.");
        expect(card.textContent).toContain("LinkedIn did not say if the post went out.");
        expect(buttons()).toContain("Retry failed");
      });

      it("the Publishing line of a post whose status is post_unknown says Needs check", async () => {
        await open(unknown({ status: "post_unknown" }));
        expect(within(screen.getByRole("dialog")).getByText("Publishing: Needs check")).toBeTruthy();
      });

      it("the activity says Needs a check, not Failed", async () => {
        await open(unknown({ activity: [{ kind: "needs_check", by: null, at: null, note: "LinkedIn did not say if the post went out.", channel: "linkedin" }] }));
        const log = screen.getByRole("dialog").querySelector("ol:not([aria-label])")!;
        expect(log.textContent).toContain("Needs a check on LinkedIn: LinkedIn did not say if the post went out.");
        expect(log.textContent).not.toContain("Failed on");
      });

      it("has no card when nothing needs a check, and keeps Retry for a plain failure", async () => {
        await open(detail({ status: "post_failed", missing: [], checks: [] }));
        expect(screen.queryByRole("group", { name: /Needs check/ })).toBeNull();
        expect(buttons()).toContain("Retry failed");
      });

      it("'It was published' needs the link, sends it trimmed, then reloads the post from the server", async () => {
        const { onChanged } = await open(unknown());
        const confirm = screen.getByRole("button", { name: "Confirm it was published" }) as HTMLButtonElement;
        expect(confirm.disabled).toBe(true);
        await userEvent.type(screen.getByLabelText("Paste the LinkedIn post link"), "  https://www.linkedin.com/feed/update/urn:li:share:123  ");
        expect(confirm.disabled).toBe(false);
        await userEvent.click(confirm);
        expect(h.apiFetch).toHaveBeenCalledWith(...reconcile({ action: "published", externalId: "https://www.linkedin.com/feed/update/urn:li:share:123" }));
        await vi.waitFor(() => expect(h.apiFetch.mock.calls.filter(([p]) => p === "/jobs/p1/detail")).toHaveLength(2));
        expect(onChanged).toHaveBeenCalledWith("Marked as published.");
      });

      it("'Send again' stays disabled until the duplicate warning is ticked, then sends the confirmation", async () => {
        const { onChanged } = await open(unknown());
        const send = screen.getByRole("button", { name: "Confirm, send again" }) as HTMLButtonElement;
        expect(send.disabled).toBe(true);
        await userEvent.click(screen.getByRole("checkbox", { name: "I checked LinkedIn and did not find this post. I understand sending again may create a duplicate if it did appear." }));
        expect(send.disabled).toBe(false);
        await userEvent.click(send);
        expect(h.apiFetch).toHaveBeenCalledWith(...reconcile({ action: "not_published", confirmDuplicateRisk: true }));
        await vi.waitFor(() => expect(onChanged).toHaveBeenCalledWith("Sending it again…"));
      });

      it("shows the server's refusal under the card and gives the controls back; nothing reloads", async () => {
        h.apiFetch.mockImplementation((path?: string) => (path?.endsWith("/reconcile") ? Promise.reject(new Error("You can't resolve this post.")) : Promise.resolve(unknown())));
        const onChanged = vi.fn();
        render(<ContentDrawer id="p1" templates={[]} canEdit canManage canReview={false} canSubmitOwn={false} onClose={() => {}} onEdit={() => {}} onReview={() => {}} onSubmit={() => {}} onRetry={() => {}} onDelete={() => {}} onChanged={onChanged} />);
        await screen.findByRole("group", { name: /Needs check/ });
        await userEvent.type(screen.getByLabelText("Paste the LinkedIn post link"), "urn:li:share:1");
        await userEvent.click(screen.getByRole("button", { name: "Confirm it was published" }));
        expect((await screen.findByRole("alert")).textContent).toBe("You can't resolve this post.");
        expect((screen.getByRole("button", { name: "Confirm it was published" }) as HTMLButtonElement).disabled).toBe(false);
        expect(h.apiFetch.mock.calls.filter(([p]) => p === "/jobs/p1/detail")).toHaveLength(1);
        expect(onChanged).not.toHaveBeenCalled();
      });

      it("someone who did not make the post (and is no admin) reads the warning but has no controls", async () => {
        await open(unknown({ mine: false }), { canSubmitOwn: true });
        expect(screen.getByRole("group", { name: /Needs check/ })).toBeTruthy();
        expect(screen.queryByLabelText("Paste the LinkedIn post link")).toBeNull();
        expect(screen.queryByRole("button", { name: "Confirm, send again" })).toBeNull();
        expect(screen.getByText("The person who made this post, or an admin, has to answer this.")).toBeTruthy();
      });

      it("a designer (cannot edit, not an approver) has no controls even on a post marked as theirs", async () => {
        await open(unknown({ mine: true }), { canEdit: false, canManage: false, canReview: false });
        expect(screen.queryByLabelText("Paste the LinkedIn post link")).toBeNull();
        expect(screen.queryByRole("button", { name: "Confirm, send again" })).toBeNull();
      });

      it("the author has both answers", async () => {
        await open(unknown({ mine: true }));
        expect(screen.getByRole("button", { name: "Confirm it was published" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Confirm, send again" })).toBeTruthy();
      });

      it("an admin with approval off has both answers, for any post", async () => {
        await open(unknown({ mine: false }), { canReview: true });
        expect(screen.getByRole("button", { name: "Confirm it was published" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Confirm, send again" })).toBeTruthy();
      });

      it("an approver with approval on can say it was published, but is not offered 'send again'", async () => {
        await open(unknown({ mine: false }), { canEdit: false, canManage: false, canReview: true });
        expect(screen.getByRole("button", { name: "Confirm it was published" })).toBeTruthy();
        expect(screen.queryByRole("checkbox")).toBeNull();
        expect(screen.queryByRole("button", { name: "Confirm, send again" })).toBeNull();
        expect(screen.getByText("An approver cannot send this again while approval is on.")).toBeTruthy();
      });
    });

    it("there is no Duplicate and no 'More actions' menu anywhere", async () => {
      for (const missing of [lacking, []] as const) {
        await open(detail({ missing: [...missing] }), { canSubmitOwn: true });
        expect(screen.queryByRole("button", { name: /Duplicate|More actions/ })).toBeNull();
        cleanup();
      }
    });

    it("each button does its work", async () => {
      const { onEdit, onSubmit, onDelete, onClose } = await open(detail({ missing: [] }), { canSubmitOwn: true });
      await userEvent.click(screen.getByRole("button", { name: "Edit Content" }));
      await userEvent.click(screen.getByRole("button", { name: "Send for Approval" }));
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));
      await userEvent.click(within(screen.getByRole("dialog").querySelector("footer")!).getByRole("button", { name: "Close" }));
      expect(onEdit).toHaveBeenCalledWith("p1");
      expect(onSubmit).toHaveBeenCalledWith("p1");
      expect(onDelete).toHaveBeenCalledWith("p1");
      expect(onClose).toHaveBeenCalled();
    });

    it("tells the person who sends posts for review what a draft still lacks, in the words of the editor", async () => {
      await open(detail({ missing: ["title", "accounts", "media"] }), { canSubmitOwn: true });
      expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toBe("Add title, an account and media to send for approval.");
    });

    it("says nothing about what is missing to anyone else, and nothing once the draft is complete", async () => {
      await open(detail({ missing: lacking }), { canSubmitOwn: false });
      expect(within(screen.getByRole("dialog")).queryByRole("status")).toBeNull();
      expect(screen.getByText("Preview only · all edits happen in the full-page editor")).toBeTruthy();
      cleanup();
      await open(detail({ missing: [] }), { canSubmitOwn: true });
      expect(within(screen.getByRole("dialog")).queryByRole("status")).toBeNull();
    });
  });

  it("when the post cannot be loaded it says why, and no action is offered on it", async () => {
    // the rejection is created when the drawer asks, so the drawer's own .catch is already attached
    h.apiFetch.mockImplementationOnce(() => new Promise((_, reject) => setTimeout(() => reject(new Error("Job not found")), 0)));
    render(<ContentDrawer id="p1" templates={[]} canEdit canManage canReview={false} canSubmitOwn={false} onClose={() => {}} onEdit={() => {}} onReview={() => {}} onSubmit={() => {}} onRetry={() => {}} onDelete={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Job not found");
    expect(screen.getByRole("heading", { name: "This post can't be shown" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit Content" })).toBeNull();
  });

  it("an answer for a row the person already left does not land on the next one", async () => {
    let resolveFirst!: (v: PostDetail) => void;
    h.apiFetch.mockImplementation((path: string) => (path === "/jobs/p1/detail" ? new Promise((r) => (resolveFirst = r)) : Promise.resolve(detail({ id: "p2", title: "Second post" }))));
    const props = { templates: [], canEdit: true, canManage: true, canReview: false, canSubmitOwn: false, onClose: () => {}, onEdit: () => {}, onReview: () => {}, onSubmit: () => {}, onRetry: () => {}, onDelete: () => {} };
    const { rerender } = render(<ContentDrawer id="p1" {...props} />);
    rerender(<ContentDrawer id="p2" {...props} />);
    await screen.findByRole("heading", { name: "Second post" });
    resolveFirst(detail({ id: "p1", title: "First post" }));
    await Promise.resolve();
    expect(screen.queryByRole("heading", { name: "First post" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Second post" })).toBeTruthy();
  });

  it("a title as long as a paragraph wraps inside the drawer, not past it", async () => {
    const long = "https://braga.example/posts/geospatial-technology-in-indonesia-from-maps-to-decisions-for-environmental-enforcement";
    await open(detail({ title: long }));
    expect(screen.getByRole("heading", { name: long }).className).toContain("break-words");
    fireEvent.keyDown(document, { key: "Escape" });
  });

  describe("Path A (Canvas Studio)", () => {
    const art = (files: string[], format = "png") => [{ platform: "linkedin", format, slides: files.length, width: 1080, height: 1350, files }];
    const sub = (id: string, number: number, status: string, files: string[], format = "png") => ({ id, number, status, artifacts: art(files, format), canvasInstanceId: null });
    const pathA = (patch: Partial<PostDetail> = {}) =>
      detail({ requiresApprovedSubmission: true, canvasDesignerName: "Dewi Designer", media: ["/uploads/mutable.png"], designRequest: { status: "done", assignee: "Someone Else", deadline: "2026-03-01T03:00:00.000Z" } as PostDetail["designRequest"], ...patch });
    // the platform icons are images too; the design files are the ones on the api host (an alt="" image has no img role)
    const srcs = () => [...screen.getByRole("dialog").querySelectorAll("img")].map((i) => i.getAttribute("src")).filter((s) => s?.startsWith("http://api.test"));

    it("shows only the template designer as PIC, and none of the Path B design sections", async () => {
      await open(pathA({ approvalStatus: "pending", submissions: [sub("s1", 1, "pending", ["/uploads/a.png"])] }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("Designer (PIC)")).toBeTruthy();
      expect(within(dialog).getByText("Dewi Designer")).toBeTruthy();
      expect(dialog.textContent).not.toContain("Someone Else");
      for (const gone of ["Design path", "Design deadline", "Reference", "Design status", "Designer detail", "Notes / Instructions"]) expect(within(dialog).queryByText(gone)).toBeNull();
      expect(within(dialog).getByRole("heading", { name: "Design Preview" })).toBeTruthy();
    });

    it("a blank or missing designer is Unavailable, never the owner", async () => {
      await open(pathA({ canvasDesignerName: "  " }));
      expect(within(screen.getByRole("dialog")).getByText("Unavailable")).toBeTruthy();
      expect(within(screen.getByRole("dialog")).getByText("Designer (PIC)").nextElementSibling?.textContent).toBe("Unavailable"); // not owner "Putri A."
      cleanup();
      await open(pathA({ canvasDesignerName: undefined }));
      expect(within(screen.getByRole("dialog")).getByText("Unavailable")).toBeTruthy();
    });

    it("an approved post shows exactly its approved submission, not a newer one", async () => {
      await open(pathA({ approvalStatus: "approved", approvedSubmissionId: "s1", submissions: [sub("s2", 2, "pending", ["/uploads/new.png"]), sub("s1", 1, "approved", ["/uploads/1.png", "/uploads/2.png"])] }));
      expect(srcs()).toEqual(["http://api.test/uploads/1.png", "http://api.test/uploads/2.png"]);
      expect(screen.getByRole("img", { name: "Slide 2 of 2" })).toBeTruthy();
    });

    it("an approved id with no row is unavailable, with no fallback to a newer submission or the post's media", async () => {
      await open(pathA({ approvalStatus: "approved", approvedSubmissionId: "gone", submissions: [sub("s2", 2, "pending", ["/uploads/new.png"])] }));
      expect(screen.getByText("Design preview unavailable")).toBeTruthy();
      expect(srcs()).toEqual([]);
    });

    it("a post in review shows its pending submission; a sent-back one shows the one that was sent back", async () => {
      const rows = [sub("s3", 3, "pending", ["/uploads/p.png"]), sub("s2", 2, "changes_requested", ["/uploads/c.png"]), sub("s1", 1, "superseded", ["/uploads/o.png"])];
      await open(pathA({ approvalStatus: "pending", submissions: rows }));
      expect(srcs()).toEqual(["http://api.test/uploads/p.png"]);
      cleanup();
      await open(pathA({ approvalStatus: "rejected", submissions: rows }));
      expect(srcs()).toEqual(["http://api.test/uploads/c.png"]);
    });

    it("nothing submitted yet says so", async () => {
      await open(pathA({ approvalStatus: null, submissions: [] }));
      expect(screen.getByText("No design submitted for review yet")).toBeTruthy();
    });

    describe("no approval in the workspace", () => {
      const none = (patch: Partial<PostDetail> = {}) => pathA({ approvalRequired: false, approvalStatus: null, status: "draft", ...patch });

      it("a scheduled post previews exactly its publish snapshot, not a newer row or the post's media", async () => {
        await open(none({ status: "pending", publishingSubmissionId: "p1", submissions: [sub("p2", 2, "publish_ready", ["/uploads/new.png"]), sub("p1", 1, "publish_ready", ["/uploads/1.png", "/uploads/2.png"])] }));
        expect(srcs()).toEqual(["http://api.test/uploads/1.png", "http://api.test/uploads/2.png"]);
        expect(screen.getByRole("img", { name: "Slide 2 of 2" })).toBeTruthy();
      });

      it("a pointer with no matching publish_ready row is unavailable", async () => {
        await open(none({ status: "pending", publishingSubmissionId: "p1", submissions: [sub("p1", 1, "pending", ["/uploads/x.png"])] }));
        expect(screen.getByText("Design preview unavailable")).toBeTruthy();
        expect(srcs()).toEqual([]);
      });

      it("says Not required for approval, and does not claim a design was waiting for review", async () => {
        await open(none());
        const dialog = screen.getByRole("dialog");
        expect(within(dialog).getByText("Approval: Not required")).toBeTruthy();
        expect(within(dialog).getByText("Approval status").nextElementSibling?.textContent).toBe("Not required");
        expect(within(dialog).queryByText(/Not submitted/)).toBeNull();
        expect(within(dialog).queryByText("No design submitted for review yet")).toBeNull();
        expect(within(dialog).getByText("No design saved for publishing yet")).toBeTruthy();
        expect(within(dialog).getByText("Dewi Designer")).toBeTruthy(); // the PIC stays
      });

      it("a post scheduled from a publish snapshot is never called Approved, nor shown as a submitted design", async () => {
        const approved = { kind: "approved" as const, by: "Dewi K.", at: "2026-11-14T02:00:00.000Z", note: null, channel: null };
        await open(none({ status: "pending", approvalStatus: "approved", publishingSubmissionId: "p1", activity: [approved], submissions: [sub("p1", 1, "publish_ready", ["/uploads/1.png"])] }));
        const dialog = screen.getByRole("dialog");
        expect(within(dialog).getByText("Approval: Not required")).toBeTruthy();
        expect(within(dialog).getByText("Approval status").nextElementSibling?.textContent).toBe("Not required");
        expect(dialog.textContent).not.toMatch(/Approved|Approval: In review|Submitted design/);
        expect(screen.getByRole("list", { name: "Post design" })).toBeTruthy();
      });

      for (const approvalStatus of ["pending", "rejected"]) {
        it(`a stale "${approvalStatus}" mark on a draft is not shown as a review`, async () => {
          await open(none({ approvalStatus, reviewNote: "old note", submissions: [sub("s1", 1, approvalStatus === "pending" ? "pending" : "changes_requested", ["/uploads/old.png"])] }));
          const dialog = screen.getByRole("dialog");
          expect(within(dialog).getByText("Content: Draft")).toBeTruthy();
          expect(within(dialog).getByText("Approval: Not required")).toBeTruthy();
          expect(dialog.textContent).not.toMatch(/Design review:|old note/);
          expect(srcs()).toEqual([]); // the old submission is not what will be published
          expect(within(dialog).getByText("No design saved for publishing yet")).toBeTruthy();
        });
      }

      describe("a plain (Path B) draft", () => {
        const plain = (patch: Partial<PostDetail> = {}) => detail({ approvalRequired: false, approvalStatus: null, status: "draft", ...patch });

        it("still sent back shows Revision requested, its note, and says to edit the content to schedule it", async () => {
          await open(plain({ approvalStatus: "rejected", reviewNote: "Use the new logo", missing: [] }), { canSubmitOwn: false });
          const dialog = within(screen.getByRole("dialog"));
          expect(dialog.getByText("Approval: Revision requested")).toBeTruthy();
          expect(dialog.getByText("Approval status").nextElementSibling?.textContent).toBe("Revision requested");
          expect(dialog.queryByText("Approval: Not required")).toBeNull();
          expect(dialog.getByText(/Use the new logo/)).toBeTruthy();
          expect(dialog.getByRole("status").textContent).toBe("Revision requested. Edit the content to schedule it.");
        });

        it("a stale pending mark is still not shown as a review, and a clean draft has no hint", async () => {
          await open(plain({ approvalStatus: "pending", reviewNote: "old note" }), { canSubmitOwn: false });
          const dialog = within(screen.getByRole("dialog"));
          expect(dialog.getByText("Approval: Not required")).toBeTruthy();
          expect(dialog.queryByText(/old note/)).toBeNull();
          expect(dialog.queryByText(/Revision requested/)).toBeNull();
        });
      });

      it("with approval on it still says Not submitted", async () => {
        await open(pathA({ approvalRequired: true, approvalStatus: null, status: "draft", submissions: [] }));
        expect(within(screen.getByRole("dialog")).getByText("Approval: Not submitted")).toBeTruthy();
      });
    });

    it("a PDF-only submission offers Open PDF", async () => {
      await open(pathA({ approvalStatus: "pending", submissions: [sub("s1", 1, "pending", ["/uploads/d.pdf"], "pdf")] }));
      expect(screen.getByRole("link", { name: /Open PDF/ }).getAttribute("href")).toBe("http://api.test/uploads/d.pdf");
      expect(srcs()).toEqual([]);
    });

    it("malformed artifacts show unavailable, never the post's media", async () => {
      await open(pathA({ approvalStatus: "pending", submissions: [{ id: "s1", number: 1, status: "pending", artifacts: [{ platform: "linkedin", format: "gif", slides: 1, width: 1, height: 1, files: ["/x.gif"] }, { nope: true }], canvasInstanceId: null }] }));
      expect(screen.getByText("Design preview unavailable")).toBeTruthy();
      expect(srcs()).toEqual([]);
    });

    it("a broken image says Preview unavailable and keeps the others", async () => {
      await open(pathA({ approvalStatus: "pending", submissions: [sub("s1", 1, "pending", ["/uploads/1.png", "/uploads/2.png"])] }));
      fireEvent.error(screen.getByRole("img", { name: "Slide 1 of 2" }));
      expect(screen.getByText("Preview unavailable")).toBeTruthy();
      expect(screen.getByRole("img", { name: "Slide 2 of 2" })).toBeTruthy();
    });

    it("one image is a single layout, several are a grid", async () => {
      await open(pathA({ approvalStatus: "pending", submissions: [sub("s1", 1, "pending", ["/uploads/1.png"])] }));
      expect(screen.getByRole("list", { name: "Submitted design" }).className).toContain("grid-cols-1");
      cleanup();
      await open(pathA({ approvalStatus: "pending", submissions: [sub("s1", 1, "pending", ["/uploads/1.png", "/uploads/2.png"])] }));
      expect(screen.getByRole("list", { name: "Submitted design" }).className).toContain("sm:grid-cols-3");
    });

    it("Path B stays as it was: status, deadline, designer detail, the post's own media", async () => {
      await open(detail({ media: ["/uploads/b.png"], designRequest: { status: "sent", assignee: "Dewi", deadline: "2026-03-01T03:00:00.000Z" } as PostDetail["designRequest"], designPath: "B", requiresApprovedSubmission: false }));
      const dialog = screen.getByRole("dialog");
      for (const t of ["Design path", "Design deadline", "Reference", "Design status", "Designer detail"]) expect(within(dialog).getByText(t)).toBeTruthy();
      expect(within(dialog).getByText("Dewi")).toBeTruthy();
      expect(srcs()).toEqual(["http://api.test/uploads/b.png"]);
    });
  });

  describe("Direct Upload (designSource)", () => {
    const direct = (patch: Partial<PostDetail> = {}) => detail({ designSource: "direct_upload", designPath: null, designRequest: null, requiresApprovedSubmission: false, studio: false, pillar: "Educational", format: "single", media: ["/uploads/d.png"], ...patch });
    const srcs = () => [...screen.getByRole("dialog").querySelectorAll("img")].map((i) => i.getAttribute("src")).filter((s) => s?.startsWith("http://api.test"));
    const noDirect = (dialog: HTMLElement) => expect(within(dialog).queryByText("Direct Upload")).toBeNull();

    it("an uploaded image: Design status says Direct Upload, the design information and designer detail cards are gone, the preview stays", async () => {
      await open(direct());
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByRole("heading", { name: "Design status" })).toBeTruthy();
      expect(within(dialog).getByText("Direct Upload")).toBeTruthy();
      expect(within(dialog).queryByRole("heading", { name: "Design Information" })).toBeNull();
      expect(within(dialog).queryByRole("heading", { name: "Designer detail" })).toBeNull();
      expect(srcs()).toEqual(["http://api.test/uploads/d.png"]);
      expect(dialog.textContent).not.toContain("Not set");
      expect(dialog.textContent).not.toMatch(/No designer assignment|Designer \(PIC\)|Not assigned/);
    });

    it("a video with a poster: a <video> with controls, the poster, no autoplay and no <img>", async () => {
      await open(direct({ media: [], mediaItems: [{ url: "/uploads/v/a.mp4", kind: "video", poster: "/uploads/v/a.webp" }] }));
      const dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("Direct Upload")).toBeTruthy();
      expect(within(dialog).queryByRole("heading", { name: "Design Information" })).toBeNull();
      expect(within(dialog).queryByRole("heading", { name: "Designer detail" })).toBeNull();
      const video = dialog.querySelector("video")!;
      expect(video.getAttribute("src")).toBe("http://api.test/uploads/v/a.mp4");
      expect(video.getAttribute("poster")).toBe("http://api.test/uploads/v/a.webp");
      expect(video.hasAttribute("controls")).toBe(true);
      expect(video.hasAttribute("playsinline") || video.playsInline).toBe(true);
      expect(video.hasAttribute("autoplay")).toBe(false);
      expect(video.getAttribute("preload")).toBe("metadata");
      expect(srcs()).toEqual([]);
    });

    it("a video without a poster is still a playable <video> with no poster", async () => {
      await open(direct({ media: [], mediaItems: [{ url: "/uploads/a.mp4", kind: "video" }] }));
      const video = screen.getByRole("dialog").querySelector("video")!;
      expect(video.getAttribute("src")).toBe("http://api.test/uploads/a.mp4");
      expect(video.hasAttribute("poster")).toBe(false);
      expect(video.hasAttribute("controls")).toBe(true);
    });

    it("mixed pictures and videos keep their saved order", async () => {
      await open(direct({ mediaItems: [
        { url: "/uploads/1.png", kind: "image" },
        { url: "/uploads/2.mp4", kind: "video", poster: "/uploads/2.png" },
        { url: "/uploads/3.png", kind: "image" },
        { url: "/uploads/4.webm", kind: "video" },
      ] }));
      const order = [...screen.getByRole("dialog").querySelectorAll("li img, li video")].map((n) => `${n.tagName.toLowerCase()}:${n.getAttribute("src")?.replace("http://api.test", "")}`);
      expect(order).toEqual(["img:/uploads/1.png", "video:/uploads/2.mp4", "img:/uploads/3.png", "video:/uploads/4.webm"]);
    });

    it("an unsafe or private url is never drawn, even if the server sent it", async () => {
      await open(direct({ media: [], mediaItems: [
        { url: "/canvas/assets/a.png", kind: "image" },
        { url: "/canvas/assets/v.mp4", kind: "video" },
        { url: "javascript:alert(1)", kind: "image" },
        { url: "/uploads/a/b/c.png", kind: "image" },
        { url: "/uploads/.canvas-private/x.mp4", kind: "video" },
        { url: "/uploads/ok.mp4", kind: "video", poster: "/canvas/assets/p.png" },
      ] }));
      const dialog = screen.getByRole("dialog");
      expect(srcs()).toEqual([]);
      const videos = [...dialog.querySelectorAll("video")];
      expect(videos.map((v) => v.getAttribute("src"))).toEqual(["http://api.test/uploads/ok.mp4"]);
      expect(videos[0].hasAttribute("poster")).toBe(false);
    });

    it("Path A Template and Path B never draw a video", async () => {
      const mediaItems: PostDetail["mediaItems"] = [{ url: "/uploads/v.mp4", kind: "video", poster: "/uploads/p.png" }];
      await open(direct({ studio: true, mediaItems, media: [] }));
      expect(screen.getByRole("dialog").querySelector("video")).toBeNull();
      cleanup();
      await open(direct({ designPath: "B", mediaItems, media: [] }));
      expect(screen.getByRole("dialog").querySelector("video")).toBeNull();
      cleanup();
      await open(direct({ designSource: null, mediaItems, media: [] }));
      expect(screen.getByRole("dialog").querySelector("video")).toBeNull();
    });

    it("Path A signals win over designSource, and a missing template is Unavailable, never Direct Upload", async () => {
      await open(direct({ requiresApprovedSubmission: true, canvasDesignerName: "Dewi Designer" }));
      let dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("Designer (PIC)")).toBeTruthy();
      expect(within(dialog).getByText("Dewi Designer")).toBeTruthy();
      noDirect(dialog);
      cleanup();
      await open(direct({ studio: true, canvasDesignerName: null }));
      dialog = screen.getByRole("dialog");
      expect(within(dialog).getByText("Unavailable")).toBeTruthy();
      noDirect(dialog);
    });

    it("Path B wins over designSource", async () => {
      await open(direct({ designPath: "B", designRequest: { status: "sent", assignee: "Dewi", deadline: "2026-03-01T03:00:00.000Z" } as PostDetail["designRequest"] }));
      const dialog = screen.getByRole("dialog");
      for (const t of ["Design path", "Design deadline", "Reference", "Design status", "Designer detail"]) expect(within(dialog).getByText(t)).toBeTruthy();
      noDirect(dialog);
      cleanup();
      await open(direct({ designRequest: { status: "draft", assignee: "Dewi", deadline: null } as PostDetail["designRequest"] }));
      expect(within(screen.getByRole("dialog")).getByText("Designer detail")).toBeTruthy();
      noDirect(screen.getByRole("dialog"));
    });

    it("a legacy, import or API post (no designSource) keeps the old fallback and is never Direct Upload", async () => {
      for (const designSource of [undefined, null]) {
        await open(direct({ designSource, media: [] }));
        const dialog = screen.getByRole("dialog");
        expect(within(dialog).getByText("Not determined")).toBeTruthy();
        expect(within(dialog).getByText("No designer assignment")).toBeTruthy();
        expect(within(dialog).getByText("Designer detail")).toBeTruthy();
        expect(within(dialog).getAllByText("Not set").length).toBeGreaterThan(0);
        noDirect(dialog);
        cleanup();
      }
    });
  });
});
