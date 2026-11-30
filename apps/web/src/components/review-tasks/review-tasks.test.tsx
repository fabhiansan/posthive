// @vitest-environment jsdom
// My Task as the approver uses it: the tabs and their counts, only pending rows can be ticked, a pending row opens the review
// and an answered one the drawer, and the bar approves or rejects what is ticked (a reject needs its note).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReviewCounts, ReviewItem, ReviewList } from "@/lib/review-tasks";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  review: vi.fn(),
  open: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/components/templates/TemplatesHeader", () => ({ TemplatesHeader: ({ title, subtitle }: { title: string; subtitle?: string }) => <header><h1>{title}</h1><p>{subtitle}</p></header> }));
// The drawer and the review dialog have their own tests; here only that the page opens the right one for the right row
vi.mock("@/components/content-list/useContentActions", async () => {
  const { useState } = await import("react");
  return {
    useContentActions: ({ rows }: { rows: { id: string }[] }) => {
      const [picked, setPicked] = useState<Set<string>>(new Set());
      return {
        selected: picked,
        count: picked.size,
        toggle: (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; }),
        toggleAll: (ids: string[], on: boolean) => setPicked((p) => { const n = new Set(p); ids.forEach((i) => (on ? n.add(i) : n.delete(i))); return n; }),
        clear: () => setPicked(new Set()),
        review: h.review,
        open: h.open,
        busy: false,
        layer: <span data-rows={rows.length} />,
      };
    },
  };
});

import { ReviewTasksPage } from "./ReviewTasksPage";

const counts = (patch: Partial<ReviewCounts> = {}): ReviewCounts => ({ pending: 3, approved: 12, rejected: 2, all: 17, approvedThisWeek: 4, urgent: 1, ...patch });

const item = (n: number, patch: Partial<ReviewItem> = {}): ReviewItem => ({
  id: `p${n}`,
  title: `Post ${n}`,
  scheduledFor: "2030-03-20T01:00:00.000Z",
  channels: ["linkedin"],
  path: null,
  review: "pending",
  postStatus: "draft",
  submittedBy: "Rina Anggraini",
  submitCount: 1,
  designer: null,
  attachments: [],
  reviewedBy: null,
  reviewedAt: null,
  note: null,
  ...patch,
});

let answer: ReviewList;
const list = (patch: Partial<ReviewList> = {}): ReviewList => ({
  counts: counts(),
  tab: "pending",
  total: 3,
  page: 1,
  pageCount: 1,
  pageSize: 10,
  items: [item(1), item(2), item(3)],
  ...patch,
});

beforeEach(() => {
  for (const m of [h.apiFetch, h.review, h.open, h.toast.success, h.toast.error]) m.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-03-10T03:00:00.000Z"));
  answer = list();
  h.apiFetch.mockImplementation(async (path: string) => {
    if (path.startsWith("/review-tasks")) return answer;
    if (path === "/jobs/review-bulk") return { done: ["p1", "p2"], skipped: [] };
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const bulkCall = () => h.apiFetch.mock.calls.find((c) => c[0] === "/jobs/review-bulk");
const bulkBody = () => JSON.parse((bulkCall()![1] as { body: string }).body);

describe("the page", () => {
  it("shows the four cards, the banner and the tabs with their counts", async () => {
    render(<ReviewTasksPage />);
    expect(await screen.findByText("Approved this week")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "3 posts are waiting for your approval" })).toBeTruthy();
    expect(screen.getByText("Rejected · revision")).toBeTruthy();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    const tabs = within(screen.getByRole("tablist", { name: "Approval status" }));
    expect(tabs.getByRole("tab", { name: /Pending approval\s*3/ })).toBeTruthy();
    expect(tabs.getByRole("tab", { name: /Approved\s*12/ })).toBeTruthy();
    expect(tabs.getByRole("tab", { name: /Rejected\s*2/ })).toBeTruthy();
    expect(tabs.getByRole("tab", { name: /All\s*17/ })).toBeTruthy();
  });

  it("starts on the pending tab and asks for another tab, and page 1 of it", async () => {
    render(<ReviewTasksPage />);
    await screen.findByText("Post 1");
    expect(h.apiFetch).toHaveBeenCalledWith("/review-tasks?tab=pending&page=1");
    answer = list({ tab: "approved", total: 12, items: [item(9, { review: "approved", postStatus: "pending", reviewedBy: "Dian Pratama" })] });
    await userEvent.click(screen.getByRole("tab", { name: /Approved/ }));
    await screen.findByText("Post 9");
    expect(h.apiFetch).toHaveBeenCalledWith("/review-tasks?tab=approved&page=1");
    expect(screen.getByText(/Approved by Dian P\./)).toBeTruthy();
  });

  it("nothing is waiting: no banner, and an empty tab says what to do", async () => {
    answer = list({ counts: counts({ pending: 0, urgent: 0 }), total: 0, items: [] });
    render(<ReviewTasksPage />);
    expect(await screen.findByText("No posts here")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /waiting for your approval/ })).toBeNull();
    expect(screen.getByText(/Nothing is waiting for your approval\./)).toBeTruthy();
  });

  it("a failed load says so, and Try again asks again", async () => {
    h.apiFetch.mockRejectedValueOnce(new Error("Network down"));
    render(<ReviewTasksPage />);
    expect(await screen.findByText("Couldn't load the posts")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByText("Post 1")).toBeTruthy();
  });

  it("a due date within a day is red, and an overdue pending post says so", async () => {
    answer = list({ items: [item(1, { scheduledFor: "2030-03-10T20:00:00.000Z" }), item(2, { scheduledFor: "2030-03-09T03:00:00.000Z" }), item(3)] });
    render(<ReviewTasksPage />);
    await screen.findByText("Post 1");
    const row = (name: string) => screen.getByRole("row", { name: `Open ${name}` });
    expect(row("Post 1").querySelector(".text-red-500")).not.toBeNull();
    expect(row("Post 2").textContent).toContain("Overdue");
    expect(row("Post 3").querySelector(".text-red-500")).toBeNull();
  });
});

describe("ticking rows", () => {
  const mixed = () => {
    answer = list({
      tab: "all",
      items: [item(1), item(2, { review: "approved", postStatus: "pending" }), item(3, { review: "rejected" })],
    });
  };

  it("only a pending row has a checkbox", async () => {
    mixed();
    render(<ReviewTasksPage />);
    await screen.findByText("Post 1");
    expect(screen.getByRole("checkbox", { name: "Select Post 1" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Select Post 2" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Select Post 3" })).toBeNull();
  });

  it("the bar is there only while something is ticked, and says how many of the pending", async () => {
    render(<ReviewTasksPage />);
    await screen.findByText("Post 1");
    expect(screen.queryByRole("region", { name: "Selected posts" })).toBeNull();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Post 1" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Post 2" }));
    expect(within(screen.getByRole("region", { name: "Selected posts" })).getByText(/2 selected · 3 pending approval/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.queryByRole("region", { name: "Selected posts" })).toBeNull();
  });

  it("select all ticks the pending rows of the page only", async () => {
    mixed();
    render(<ReviewTasksPage />);
    await screen.findByText("Post 1");
    await userEvent.click(screen.getByRole("checkbox", { name: "Select all pending posts on this page" }));
    expect((screen.getByRole("checkbox", { name: "Select Post 1" }) as HTMLInputElement).getAttribute("data-state")).toBe("checked");
    expect(within(screen.getByRole("region", { name: "Selected posts" })).getByText(/1 selected/)).toBeTruthy();
  });

  it("turning to another tab drops the ticks", async () => {
    render(<ReviewTasksPage />);
    await screen.findByText("Post 1");
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Post 1" }));
    answer = list({ tab: "rejected", total: 2, items: [item(8, { review: "rejected" })] });
    await userEvent.click(screen.getByRole("tab", { name: /Rejected/ }));
    await screen.findByText("Post 8");
    expect(screen.queryByRole("region", { name: "Selected posts" })).toBeNull();
  });
});

describe("opening a row", () => {
  it("a pending row opens the review", async () => {
    render(<ReviewTasksPage />);
    await userEvent.click(await screen.findByRole("row", { name: "Open Post 2" }));
    expect(h.review).toHaveBeenCalledWith("p2");
    expect(h.open).not.toHaveBeenCalled();
  });

  it("an approved or rejected row opens the post's drawer", async () => {
    answer = list({ tab: "all", items: [item(1, { review: "approved", postStatus: "pending" }), item(2, { review: "rejected" })] });
    render(<ReviewTasksPage />);
    await userEvent.click(await screen.findByRole("row", { name: "Open Post 1" }));
    await userEvent.click(screen.getByRole("row", { name: "Open Post 2" }));
    expect(h.open.mock.calls).toEqual([["p1"], ["p2"]]);
    expect(h.review).not.toHaveBeenCalled();
  });

  it("Enter on a row opens it; Enter on its checkbox only ticks", async () => {
    render(<ReviewTasksPage />);
    const row = await screen.findByRole("row", { name: "Open Post 1" });
    row.focus();
    await userEvent.keyboard("{Enter}");
    expect(h.review).toHaveBeenCalledWith("p1");
    h.review.mockClear();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Post 1" }));
    expect(h.review).not.toHaveBeenCalled();
  });
});

describe("the bar", () => {
  const tick = async () => {
    render(<ReviewTasksPage />);
    await screen.findByText("Post 1");
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Post 1" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Post 2" }));
  };

  it("Approve sends the ticked posts, tells what was scheduled, and asks the list again", async () => {
    await tick();
    h.apiFetch.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Approved 2 posts: scheduled for their go-live dates."));
    expect(bulkBody()).toEqual({ ids: ["p1", "p2"], action: "approve" });
    expect(h.apiFetch).toHaveBeenCalledWith("/review-tasks?tab=pending&page=1");
    expect(screen.queryByRole("region", { name: "Selected posts" })).toBeNull();
  });

  it("a post the server skipped is named, not hidden", async () => {
    await tick();
    h.apiFetch.mockImplementation(async (path: string) =>
      path === "/jobs/review-bulk" ? { done: ["p2"], skipped: [{ id: "p1", title: "Post 1", code: "DATE_PASSED", error: "The date has passed." }] } : answer,
    );
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Skipped 1: “Post 1” — The date has passed."));
    expect(h.toast.success).toHaveBeenCalledWith("Approved 1 post: scheduled for their go-live dates.");
  });

  it("a failed call is told, and the ticks stay for another try", async () => {
    await tick();
    h.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/jobs/review-bulk") throw new Error("Too many requests");
      return answer;
    });
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Too many requests"));
    expect(screen.getByRole("region", { name: "Selected posts" })).toBeTruthy();
  });

  it("Reject asks for the note first, and nothing is sent without one", async () => {
    await tick();
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Reject 2 posts?")).toBeTruthy();
    const send = within(dialog).getByRole("button", { name: "Reject and send back" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.type(within(dialog).getByRole("textbox", { name: /What should be fixed/ }), "   ");
    expect(send.disabled).toBe(true);
    expect(bulkCall()).toBeUndefined();
  });

  it("Reject sends every ticked post back with the one note", async () => {
    await tick();
    h.apiFetch.mockImplementation(async (path: string) => (path === "/jobs/review-bulk" ? { done: ["p1", "p2"], skipped: [] } : answer));
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByRole("textbox", { name: /What should be fixed/ }), "Fix the timeline");
    await userEvent.click(within(dialog).getByRole("button", { name: "Reject and send back" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Sent 2 posts back to Marketing with your note."));
    expect(bulkBody()).toEqual({ ids: ["p1", "p2"], action: "reject", note: "Fix the timeline" });
  });

  it("a failed reject keeps the dialog open with the note in it", async () => {
    await tick();
    h.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/jobs/review-bulk") throw new Error("Network down");
      return answer;
    });
    await userEvent.click(screen.getByRole("button", { name: "Reject" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.type(within(dialog).getByRole("textbox", { name: /What should be fixed/ }), "Fix the timeline");
    await userEvent.click(within(dialog).getByRole("button", { name: "Reject and send back" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Network down"));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect((within(screen.getByRole("alertdialog")).getByRole("textbox", { name: /What should be fixed/ }) as HTMLTextAreaElement).value).toBe("Fix the timeline");
  });
});
