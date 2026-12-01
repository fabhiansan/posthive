// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PlanItem, PlansAnswer } from "@/lib/plan-quartal";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  perms: { canEditContent: true },
  search: "",
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push }), useSearchParams: () => new URLSearchParams(h.search) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { name: "Putri Anggraini", avatarUrl: null } }) }));
vi.mock("@/lib/usePermissions", () => ({ usePermissions: () => h.perms }));
vi.mock("@/lib/useNotifications", () => ({
  useNotifications: () => ({ unread: 0, items: null, loading: false, error: null, load: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() }),
}));

import { PlansPage } from "./PlansPage";

const putri = { id: "u1", name: "Putri Anggraini", avatarUrl: null };
const dimas = { id: "u2", name: "Dimas Pratama", avatarUrl: null };

const plan = (id: string, patch: Partial<PlanItem> = {}): PlanItem => ({
  id,
  name: `Plan ${id}`,
  fileName: `${id}.csv`,
  importedAt: "2026-01-05T04:05:00.000Z",
  importedBy: putri,
  count: 44,
  published: 44,
  ...patch,
});

const answer = (patch: Partial<PlansAnswer> = {}): PlansAnswer => ({
  items: [plan("q4", { name: "Q4 2026 Content Plan", count: 60, published: 6 }), plan("q1", { name: "Q1 2026 Content Plan" })],
  total: 12,
  page: 1,
  pageSize: 10,
  pageCount: 2,
  facets: {
    status: { all: 12, full: 9, partial: 3, none: 0 },
    by: [
      { ...putri, count: 4 },
      { ...dimas, count: 3 },
    ],
    years: [
      { year: 2026, count: 6 },
      { year: 2025, count: 4 },
    ],
  },
  ...patch,
});

const calls = () => h.apiFetch.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  h.apiFetch.mockReset();
  h.apiFetch.mockImplementation(async () => answer());
  h.push.mockReset();
  h.perms = { canEditContent: true };
  h.search = "";
});
afterEach(cleanup);

const rowQ1 = () => screen.findByRole("row", { name: "Open Q1 2026 Content Plan" });

describe("Plan Quartal", () => {
  it("lists the plans with when, by whom, how many contents and how far they are published", async () => {
    render(<PlansPage />);
    const row = await screen.findByRole("row", { name: "Open Q4 2026 Content Plan" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Plan Quartal");
    expect(screen.getByText("12 plans · select a plan to open its content list")).toBeTruthy();
    expect(within(row).getByText("q4.csv")).toBeTruthy();
    expect(within(row).getByText("05 Jan 2026 · 11:05")).toBeTruthy();
    expect(within(row).getByText("Putri A.")).toBeTruthy();
    expect(within(row).getByText("60")).toBeTruthy();
    // 60 contents, 6 published: 54 are not
    expect(within(row).getByText("54")).toBeTruthy();
    expect(screen.getByText("Showing 1–2 of 12 plans")).toBeTruthy();
    expect(calls()).toEqual(["/plans?page=1"]);
  });

  it("a row opens that plan's Content List", async () => {
    render(<PlansPage />);
    await userEvent.click(await rowQ1());
    expect(h.push).toHaveBeenCalledWith("/jobs?plan=q1");
  });

  it("the plan the Content List sent the person from is marked Viewing", async () => {
    h.search = "viewing=q1";
    render(<PlansPage />);
    const row = await rowQ1();
    expect(within(row).getByText("Viewing")).toBeTruthy();
    expect(within(screen.getByRole("row", { name: "Open Q4 2026 Content Plan" })).queryByText("Viewing")).toBeNull();
  });

  it("Publish status: a radio list with the counts of every plan, and picking one asks again from page 1", async () => {
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: /Publish status:/ }));
    const list = screen.getByRole("radiogroup", { name: "Publish status" });
    expect(within(list).getAllByRole("radio").map((r) => r.textContent)).toEqual(["All plans12", "Fully published9", "Partially published3", "Not published0"]);
    expect(within(list).getByRole("radio", { name: /All plans/ }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(within(list).getByRole("radio", { name: /Partially published/ }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=1&status=partial"));
    // the panel closes and the trigger says what is on
    expect(screen.queryByRole("radiogroup", { name: "Publish status" })).toBeNull();
    expect(screen.getByRole("button", { name: /Publish status:/ }).textContent).toContain("Partially published");
  });

  it("Imported by: tick people, nothing is asked until Apply; Clear empties it", async () => {
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: /Imported by:/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Putri Anggraini" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Dimas Pratama" }));
    expect(calls()).toEqual(["/plans?page=1"]);
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=1&by=u1%2Cu2"));
    expect(screen.getByRole("button", { name: /Imported by:/ }).textContent).toContain("Putri A. +1");

    await userEvent.click(screen.getByRole("button", { name: /Imported by:/ }));
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=1"));
  });

  it("Imported by: ticks left behind by a closed panel are dropped when it opens again", async () => {
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: /Imported by:/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Putri Anggraini" }));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /Imported by:/ }));
    expect(screen.getByRole("checkbox", { name: "Putri Anggraini" }).getAttribute("aria-checked")).toBe("false");
  });

  it("Year: lists the years the imports are in, with counts", async () => {
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: /Year:/ }));
    const list = screen.getByRole("radiogroup", { name: "Year" });
    expect(within(list).getAllByRole("radio").map((r) => r.textContent)).toEqual(["All years", "20266", "20254"]);
    await userEvent.click(within(list).getByRole("radio", { name: /2025/ }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=1&year=2025"));
  });

  it("Imported on: Any date, the last 30 days, 3 months, this year; picking one asks again", async () => {
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: /Imported on:/ }));
    const list = screen.getByRole("radiogroup", { name: "Imported on" });
    expect(within(list).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Any date", "Last 30 days", "Last 3 months", "This year"]);
    expect(screen.getByRole("button", { name: "Custom range…" })).toBeTruthy();
    await userEvent.click(within(list).getByRole("radio", { name: "Last 30 days" }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=1&on=30d"));
  });

  it("Imported on > Custom range: a calendar, Apply only with two days, and Back returns to the list", async () => {
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: /Imported on:/ }));
    await userEvent.click(screen.getByRole("button", { name: "Custom range…" }));
    expect(screen.queryByRole("radiogroup", { name: "Imported on" })).toBeNull();
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("radiogroup", { name: "Imported on" })).toBeTruthy();
  });

  it("Reset filters shows once a filter is on, and puts every one back", async () => {
    render(<PlansPage />);
    await rowQ1();
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Year:/ }));
    await userEvent.click(within(screen.getByRole("radiogroup", { name: "Year" })).getByRole("radio", { name: /2025/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Reset filters" }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=1"));
    expect(screen.queryByRole("button", { name: "Reset filters" })).toBeNull();
  });

  it("a page turn asks for that page; a filter goes back to page 1", async () => {
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: "Page 2" }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=2"));
    await userEvent.click(screen.getByRole("button", { name: /Publish status:/ }));
    await userEvent.click(within(screen.getByRole("radiogroup", { name: "Publish status" })).getByRole("radio", { name: /Not published/ }));
    await waitFor(() => expect(calls().at(-1)).toBe("/plans?page=1&status=none"));
  });

  it("no plan matches the filters: says so, with a way back", async () => {
    h.apiFetch.mockImplementation(async (path: string) => (path.includes("status=") ? answer({ items: [], total: 0, pageCount: 1 }) : answer()));
    render(<PlansPage />);
    await rowQ1();
    await userEvent.click(screen.getByRole("button", { name: /Publish status:/ }));
    await userEvent.click(within(screen.getByRole("radiogroup", { name: "Publish status" })).getByRole("radio", { name: /Not published/ }));
    expect(await screen.findByText("No plan matches these filters.")).toBeTruthy();
    expect(screen.getByText("No plans to show")).toBeTruthy();
  });

  it("no plan was ever imported: an invitation to import one", async () => {
    h.apiFetch.mockImplementation(async () => answer({ items: [], total: 0, pageCount: 1, facets: { status: { all: 0, full: 0, partial: 0, none: 0 }, by: [], years: [] } }));
    render(<PlansPage />);
    expect(await screen.findByText("No plan imported yet")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Import plan" })[0].getAttribute("href")).toBe("/jobs/import");
    expect(screen.queryByRole("button", { name: /Publish status:/ })).toBeNull();
  });

  it("the buttons to import and add are for the people who make content", async () => {
    h.perms = { canEditContent: false };
    render(<PlansPage />);
    await rowQ1();
    expect(screen.queryByRole("link", { name: "Import plan" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Add content" })).toBeNull();
  });

  it("a failed load says why", async () => {
    h.apiFetch.mockRejectedValue(new Error("Server is down"));
    render(<PlansPage />);
    expect((await screen.findByRole("alert")).textContent).toContain("Server is down");
  });
});
