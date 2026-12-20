// @vitest-environment jsdom
// My Task as Marketing uses it: the tabs and their counts, no checkboxes, a post to fix opens the editor and any other row opens
// the drawer, and the next step follows the workspace's flow.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MyTaskCounts, MyTaskItem, MyTaskList } from "@/lib/my-tasks";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  open: vi.fn(),
  approval: true,
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/usePermissions", () => ({ usePermissions: () => ({ canSubmitOwn: h.approval }) }));
vi.mock("@/components/templates/TemplatesHeader", () => ({ TemplatesHeader: ({ title, subtitle }: { title: string; subtitle?: string }) => <header><h1>{title}</h1><p>{subtitle}</p></header> }));
// The drawer has its own tests; here only that the page opens it for the right row
vi.mock("@/components/content-list/useContentActions", () => ({
  useContentActions: ({ rows }: { rows: { id: string }[] }) => ({ open: h.open, layer: <span data-rows={rows.length} /> }),
}));

import { MyTasksPage } from "./MyTasksPage";

const counts = (patch: Partial<MyTaskCounts> = {}): MyTaskCounts => ({ todo: 3, waiting: 4, done: 12, all: 19, sentBack: 1, designReady: 1, ...patch });

const item = (n: number, patch: Partial<MyTaskItem> = {}): MyTaskItem => ({
  id: `p${n}`,
  title: `Post ${n}`,
  scheduledFor: "2030-03-20T01:00:00.000Z",
  channels: ["linkedin"],
  path: null,
  state: "draft",
  postStatus: "draft",
  reviewer: null,
  note: null,
  designer: null,
  deadline: null,
  failedOn: [],
  ...patch,
});

let answer: MyTaskList;
const list = (patch: Partial<MyTaskList> = {}): MyTaskList => ({
  counts: counts(),
  tab: "todo",
  total: 3,
  page: 1,
  pageCount: 1,
  pageSize: 10,
  items: [item(1, { state: "sent_back", reviewer: "Dian Pratama", note: "Logo too small" }), item(2, { state: "design_ready", designer: "Rina Sari" }), item(3, { state: "failed", failedOn: ["linkedin"] })],
  ...patch,
});

beforeEach(() => {
  for (const m of [h.apiFetch, h.push, h.open]) m.mockReset();
  h.approval = true;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-03-10T03:00:00.000Z"));
  answer = list();
  h.apiFetch.mockImplementation(async (path: string) => {
    if (path.startsWith("/my-tasks")) return answer;
    throw new Error(`unexpected ${path}`);
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the page", () => {
  it("shows the four cards, the banner and the tabs with their counts", async () => {
    render(<MyTasksPage />);
    expect(await screen.findByText("Sent back · revision")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "3 posts need your action" })).toBeTruthy();
    expect(screen.getByText("Design ready", { selector: "h2" })).toBeTruthy();
    const tabs = within(screen.getByRole("tablist", { name: "Your posts" }));
    expect(tabs.getByRole("tab", { name: /To do\s*3/ })).toBeTruthy();
    expect(tabs.getByRole("tab", { name: /Waiting\s*4/ })).toBeTruthy();
    expect(tabs.getByRole("tab", { name: /Done\s*12/ })).toBeTruthy();
    expect(tabs.getByRole("tab", { name: /All\s*19/ })).toBeTruthy();
  });

  it("starts on To do, and another tab asks for page 1 of it", async () => {
    render(<MyTasksPage />);
    await screen.findByText("Post 1");
    expect(h.apiFetch).toHaveBeenCalledWith("/my-tasks?tab=todo&page=1");
    answer = list({ tab: "waiting", total: 4, items: [item(4, { state: "in_review" })] });
    await userEvent.click(screen.getByRole("tab", { name: /Waiting/ }));
    await screen.findByText("Post 4");
    expect(h.apiFetch).toHaveBeenLastCalledWith("/my-tasks?tab=waiting&page=1");
  });

  it("a row has no checkbox: sending many at once stays in the Content List", async () => {
    render(<MyTasksPage />);
    await screen.findByText("Post 1");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("each row says what to do next, and its status", async () => {
    render(<MyTasksPage />);
    await screen.findByText("Post 1");
    expect(screen.getByText("Fix: Logo too small (Dian P.)")).toBeTruthy();
    expect(screen.getByText("Rina S. sent the design: check it, then send it for review")).toBeTruthy();
    expect(screen.getByText("Failed on LinkedIn: open it to retry")).toBeTruthy();
    expect(screen.getByText("Changes requested")).toBeTruthy();
  });

  it("with approval off the next step is to schedule, not to send for review", async () => {
    h.approval = false;
    render(<MyTasksPage />);
    await screen.findByText("Post 1");
    expect(screen.getByText("Rina S. sent the design: check it, then schedule it")).toBeTruthy();
  });

  it("an empty tab says what would fill it", async () => {
    answer = list({ tab: "done", total: 0, items: [], counts: counts({ todo: 0, done: 0 }) });
    render(<MyTasksPage />);
    expect(await screen.findByText("No posts here")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull(); // no banner with nothing to do
  });

  it("a failed load says so, with Try again", async () => {
    h.apiFetch.mockRejectedValue(new Error("Network down"));
    render(<MyTasksPage />);
    expect(await screen.findByText("Couldn't load your posts")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });
});

describe("where a row goes", () => {
  it("a post sent back opens its Revision page and a post to fix or send opens the editor, not the drawer", async () => {
    render(<MyTasksPage />);
    await screen.findByText("Post 1");
    await userEvent.click(screen.getByRole("row", { name: "Open Post 1" }));
    await userEvent.click(screen.getByRole("row", { name: "Open Post 2" }));
    expect(h.push.mock.calls).toEqual([["/jobs/p1/revision"], ["/jobs/p2/edit"]]);
    expect(h.open).not.toHaveBeenCalled();
  });

  it("a failed post opens the drawer, where Retry is", async () => {
    render(<MyTasksPage />);
    await screen.findByText("Post 3");
    await userEvent.click(screen.getByRole("row", { name: "Open Post 3" }));
    expect(h.open).toHaveBeenCalledWith("p3");
    expect(h.push).not.toHaveBeenCalled();
  });

  it("a post that waits or is done opens the drawer, and Enter works like a click", async () => {
    answer = list({ tab: "all", total: 2, items: [item(5, { state: "in_review" }), item(6, { state: "published" })] });
    render(<MyTasksPage />);
    await screen.findByText("Post 5");
    await userEvent.click(screen.getByRole("row", { name: "Open Post 5" }));
    screen.getByRole("row", { name: "Open Post 6" }).focus();
    await userEvent.keyboard("{Enter}");
    expect(h.open.mock.calls).toEqual([["p5"], ["p6"]]);
    expect(h.push).not.toHaveBeenCalled();
  });
});
