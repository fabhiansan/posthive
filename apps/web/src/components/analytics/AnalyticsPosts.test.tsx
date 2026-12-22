// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiPosts, Numbers, PostRow } from "@/lib/analytics-posts";

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), download: vi.fn(), role: "member", allGroups: true, search: "tab=posts" }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(h.search) }));
vi.mock("@/lib/csv", async (orig) => ({ ...(await orig<typeof import("@/lib/csv")>()), downloadCsv: h.download }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "https://api.test" }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Putri Anggraini", avatarUrl: null, role: h.role } }) }));
vi.mock("@/context/WorkspaceContext", () => ({ useWorkspace: () => ({ activeWorkspace: { id: "ws-1", role: h.role, allGroups: h.allGroups, approvalRequired: true }, loading: false }) }));
vi.mock("@/components/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { AnalyticsPage } from "./AnalyticsPage";

const nums = (patch: Partial<Numbers> = {}): Numbers => ({ views: 4220, reach: 3515, likes: 162, comments: 16, shares: 32, saves: 37, clicks: 72, profileVisits: 20, follows: 3, engagement: 310, rate: 8.8, ...patch });
const igNums = (patch = {}) => ({ platform: "instagram" as const, synced: true, ...nums({ views: 1240, reach: 1105, likes: 68, comments: 4, shares: 11, saves: 37, clicks: null, engagement: 120, rate: 10.9 }), ...patch });
const liNums = (patch = {}) => ({ platform: "linkedin" as const, synced: true, ...nums({ views: 2980, reach: 2410, likes: 94, comments: 12, shares: 21, saves: null, clicks: 63, profileVisits: null, follows: null, engagement: 190, rate: 7.9 }), ...patch });

const row = (n: number, patch: Partial<PostRow> = {}): PostRow => ({
  id: `p${n}`, title: `Content ${n}`, date: `2026-11-${String(n).padStart(2, "0")}`, pillar: "Educational", category: "Geospatial Insight", format: "Carousel · 4 slides", kind: "carousel", slides: 4,
  channels: "Both", designPic: null, designFigmaUrl: null, synced: true, total: nums(), platforms: [igNums(), liNums()],
  only: { saves: "instagram", clicks: "linkedin", profileVisits: "instagram", follows: "instagram" }, ...patch,
});

const posts = (patch: Partial<ApiPosts> = {}): ApiPosts => ({
  month: { key: "2026-11", label: "Nov 2026", running: false }, platform: "all",
  months: [{ key: "2026-12", label: "Dec 2026" }, { key: "2026-11", label: "Nov 2026" }],
  contents: [row(5), row(10, { title: "Hari Pahlawan", pillar: "Conversational", category: "Commemoration", kind: "single", slides: null, format: "Single", channels: "Instagram", platforms: [igNums()], only: {} })],
  ...patch,
});
const overviewAnswer = () => ({
  month: { key: "2026-11", label: "Nov 2026", running: false }, platform: "instagram", compare: { label: "Oct 2026" },
  months: [{ key: "2026-12", label: "Dec 2026" }, { key: "2026-11", label: "Nov 2026" }],
  sync: { lastSyncedAt: null, platforms: [] },
  cards: { views: { total: 1, byPlatform: { instagram: 1 }, change: null }, engagement: { total: 1, byPlatform: { instagram: 1 }, change: null }, engagementRate: { total: 1, byPlatform: { instagram: 1 } }, followers: { total: 1, byPlatform: { instagram: 1 }, change: null }, posts: { total: 1, both: null, one: null, byPlatform: { instagram: 1 }, delta: 0 } },
  noDataPosts: 0, daily: { days: [], updatingFrom: null }, top: [], bottom: [],
});
const ok = (p: ApiPosts) => h.apiFetch.mockResolvedValue(p);
/** The server answers the month it is asked for, as the real one does. */
const okFor = (build: (month: string) => ApiPosts) => h.apiFetch.mockImplementation(async (url: string) => build(new URL(url, "http://x").searchParams.get("month") ?? "2026-11"));
const table = () => screen.getByRole("table", { name: "Post performance" });
const rowOf = (title: RegExp | string) => within(table()).getByRole("link", { name: title }).closest("tr") as HTMLElement;

beforeEach(() => { h.apiFetch.mockReset(); h.download.mockReset(); h.role = "member"; h.allGroups = true; h.search = "tab=posts"; window.localStorage.clear(); window.history.replaceState(null, "", "/analytics?tab=posts"); });
afterEach(cleanup);

describe("the page", () => {
  it("asks for this month and all platforms, and says how many contents there are", async () => {
    ok(posts());
    render(<AnalyticsPage />);
    expect(await screen.findByRole("heading", { name: "Post performance", level: 1 })).toBeTruthy();
    expect(h.apiFetch).toHaveBeenCalledWith("/analytics/posts?platform=all");
    expect(await screen.findByText("2 contents · Nov 2026")).toBeTruthy();
    expect(screen.getByText(/One row per content/)).toBeTruthy();
  });

  it("the Posts tab is selected, and Overview can be opened", async () => {
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Post performance" });
    const tabs = screen.getByRole("tablist", { name: "Analytics sections" });
    expect(within(tabs).getByRole("tab", { name: "Posts" }).getAttribute("aria-selected")).toBe("true");
    expect(within(tabs).getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("false");
    expect((within(tabs).getByRole("tab", { name: "Overview" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("while the first answer is on its way there is a loading state, never zeroes", () => {
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    render(<AnalyticsPage />);
    expect(screen.getByLabelText("Loading analytics")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("a failed request shows the reason with Try again, which asks again; the controls stay", async () => {
    const user = userEvent.setup();
    h.apiFetch.mockRejectedValueOnce(new Error("The server is not answering."));
    render(<AnalyticsPage />);
    expect(await screen.findByText("We couldn't load your analytics")).toBeTruthy();
    expect(screen.getByRole("radio", { name: /LinkedIn/ })).toBeTruthy();
    ok(posts());
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table", { name: "Post performance" })).toBeTruthy();
  });

  it("a month with nothing published says so instead of an empty table", async () => {
    ok(posts({ contents: [] }));
    render(<AnalyticsPage />);
    expect(await screen.findByText("No contents in Nov 2026")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("platform and period ask again, as in the Overview", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    await waitFor(() => expect(h.apiFetch).toHaveBeenLastCalledWith("/analytics/posts?platform=linkedin"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-12");
    await waitFor(() => expect(h.apiFetch).toHaveBeenLastCalledWith("/analytics/posts?platform=linkedin&month=2026-12"));
  });
});

describe("a row", () => {
  it("the date with its weekday, the title linked to the post in the Content List, the chips, the platforms and the format", async () => {
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    const r = rowOf("Content 5");
    expect(within(r).getByRole("link", { name: "Content 5" }).getAttribute("href")).toBe("/jobs?open=p5");
    expect(within(r).getByText("Thu")).toBeTruthy(); // 5 Nov 2026
    expect(within(r).getByText("Educational")).toBeTruthy();
    expect(within(r).getByText("Geospatial Insight")).toBeTruthy();
    expect(within(r).getByText("Mirrored")).toBeTruthy();
    expect(within(r).getByText("Carousel · 4 slides")).toBeTruthy();
    expect(within(rowOf("Hari Pahlawan")).getByText("Instagram only")).toBeTruthy();
  });

  it("the platforms sit in the Content cell under the chips; there is no Platform column (design 8.2)", async () => {
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(within(table()).queryByRole("columnheader", { name: "Platform" })).toBeNull();
    const content = within(table()).getByRole("link", { name: "Content 5" }).closest("td") as HTMLElement;
    expect(within(content).getByText("Mirrored")).toBeTruthy();
    expect(within(content).getByText("Geospatial Insight")).toBeTruthy();
    const hari = within(table()).getByRole("link", { name: "Hari Pahlawan" }).closest("td") as HTMLElement;
    expect(within(hari).getByText("Instagram only")).toBeTruthy();
  });

  it("the numbers of the row, a dash for a number the platform does not give, and a 0 stays 0", async () => {
    ok(posts({ contents: [row(5, { total: nums({ views: 4220, saves: null, clicks: 0 }), only: {} })] }));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    const cells = within(rowOf("Content 5")).getAllByRole("cell").map((c) => c.textContent);
    expect(cells.some((t) => t?.startsWith("4,220"))).toBe(true);
    expect(cells).toContain("–"); // saves
    expect(cells).toContain("0"); // clicks: a real zero
    expect(cells.some((t) => t?.includes("8.8%"))).toBe(true);
  });

  it("'IG only' sits under Saves and 'LinkedIn only' under Clicks for a mirrored content on all platforms; not on a one-platform content", async () => {
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    const r = rowOf("Content 5");
    expect(within(r).getByText("IG only")).toBeTruthy();
    expect(within(r).getByText("LinkedIn only")).toBeTruthy();
    expect(within(rowOf("Hari Pahlawan")).queryByText("IG only")).toBeNull();
    expect(within(rowOf("Hari Pahlawan")).queryByText("LinkedIn only")).toBeNull();
  });

  it("a content the platforms have not given numbers for yet says so", async () => {
    const none = nums({ views: null, reach: null, likes: null, comments: null, shares: null, saves: null, clicks: null, engagement: null, rate: null });
    ok(posts({ contents: [row(5, { synced: false, total: none, platforms: [{ ...igNums(), ...none, synced: false }], only: {} })] }));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(within(rowOf("Content 5")).getByText("No numbers yet")).toBeTruthy();
  });

  it("opens to one line per platform with the platform's own names for the numbers, and closes again", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    const open = within(rowOf("Content 5")).getByRole("button", { name: "Show numbers per platform" });
    expect(open.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("impressions")).toBeNull();
    await user.click(open);
    expect(open.getAttribute("aria-expanded")).toBe("true");
    const ig = screen.getByRole("row", { name: "Instagram" });
    expect(ig.textContent).toContain("1,240");
    expect(ig.textContent).toContain("views");
    expect(ig.textContent).toContain("saved");
    const li = screen.getByRole("row", { name: "LinkedIn" });
    expect(li.textContent).toContain("2,980");
    expect(li.textContent).toContain("impressions");
    expect(li.textContent).toContain("unique impr.");
    expect(li.textContent).toContain("reactions");
    expect(li.textContent).toContain("n/a"); // LinkedIn has no saves
    expect(within(ig).getByText("Professional account")).toBeTruthy();
    expect(within(li).getByText("Company page")).toBeTruthy();
    expect(ig.textContent).not.toContain("Company page");
    expect(li.textContent).not.toContain("Professional account");
    // an opened line spans exactly the table's columns, so each number sits under its own header
    const span = (tr: HTMLElement) => [...tr.querySelectorAll("td")].reduce((n, td) => n + td.colSpan, 0);
    const heads = within(table()).getAllByRole("columnheader").length;
    expect(span(ig)).toBe(heads);
    expect(span(li)).toBe(heads);
    await user.click(open);
    expect(screen.queryByText("impressions")).toBeNull();
  });

  it("every row can be opened, also a content of one platform", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.click(within(rowOf("Hari Pahlawan")).getByRole("button", { name: "Show numbers per platform" }));
    expect(screen.getAllByRole("row", { name: "Instagram" })).toHaveLength(1);
    expect(screen.queryByRole("row", { name: "LinkedIn" })).toBeNull();
  });

  it("the design columns: off by default; once on, the designer's name and an 'Open' link (a web address only)", async () => {
    const user = userEvent.setup();
    ok(posts({ contents: [row(5, { designPic: "Dewi", designFigmaUrl: "https://figma.com/f/1" }), row(6, { designPic: null, designFigmaUrl: null })] }));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(screen.queryByText("Dewi")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Edit columns" }));
    await user.click(screen.getByRole("checkbox", { name: "Design PIC" }));
    await user.click(screen.getByRole("checkbox", { name: "Design file link" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(within(rowOf("Content 5")).getByText("Dewi")).toBeTruthy();
    const open = within(rowOf("Content 5")).getByRole("link", { name: "Open design file" });
    expect(open.getAttribute("href")).toBe("https://figma.com/f/1");
    expect(open.getAttribute("rel")).toContain("noopener");
    expect(within(rowOf("Content 6")).queryByRole("link", { name: "Open design file" })).toBeNull();
  });
});

describe("the filters", () => {
  const many = () => posts({ contents: [
    row(5, { title: "Apa yang berubah", pillar: "Educational", category: "Geospatial Insight" }),
    row(10, { title: "Hari Pahlawan", pillar: "Conversational", category: "Commemoration", kind: "single", slides: null, format: "Single", platforms: [igNums()], channels: "Instagram", only: {} }),
    row(12, { title: "Smart Dewatering", pillar: "Promotional", category: "Product Features", slides: 5, format: "Carousel · 5 slides" }),
  ] });
  const titles = () => within(table()).getAllByRole("link").map((a) => a.textContent).filter((t) => /Apa|Hari|Smart/.test(t ?? ""));
  const search = () => screen.getByRole("searchbox", { name: "Search content title" });

  it("the title search filters as you type and the count follows", async () => {
    const user = userEvent.setup();
    ok(many());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.type(search(), "dewatering");
    expect(titles()).toEqual(["Smart Dewatering"]);
    expect(screen.getByText("3 contents · Nov 2026")).toBeTruthy(); // the month's own count: a filter does not change it
    expect(screen.getByText("Showing 1–1 of 1 content")).toBeTruthy(); // the filtered count is in the footer
  });

  it("Pillar, Category, Format and Slides offer only what the month holds, and filter", async () => {
    const user = userEvent.setup();
    ok(many());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    const pillar = screen.getByRole("combobox", { name: "Pillar" }) as HTMLSelectElement;
    expect([...pillar.options].map((o) => o.value)).toEqual(["", "Conversational", "Educational", "Promotional"]);
    await user.selectOptions(pillar, "Educational");
    expect(titles()).toEqual(["Apa yang berubah"]);
    await user.selectOptions(pillar, "");
    await user.selectOptions(screen.getByRole("combobox", { name: "Format" }), "single");
    expect(titles()).toEqual(["Hari Pahlawan"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Format" }), "");
    expect([...(screen.getByRole("combobox", { name: "Slides" }) as HTMLSelectElement).options].map((o) => o.value)).toEqual(["", "4", "5"]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Slides" }), "5");
    expect(titles()).toEqual(["Smart Dewatering"]);
  });

  it("Reset filters is always there (design 8.2), off until a filter is on, and clears them all", async () => {
    const user = userEvent.setup();
    ok(many());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    const reset = () => screen.getByRole("button", { name: "Reset filters" }) as HTMLButtonElement;
    expect(reset().disabled).toBe(true);
    await user.selectOptions(screen.getByRole("combobox", { name: "Pillar" }), "Educational");
    expect(reset().disabled).toBe(false);
    await user.type(search(), "apa");
    await user.click(reset());
    expect(reset().disabled).toBe(true);
    expect(titles()).toHaveLength(3);
    expect((search() as HTMLInputElement).value).toBe("");
  });

  it("a filter that matches nothing says so, with Reset filters", async () => {
    const user = userEvent.setup();
    ok(many());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.type(search(), "zzzz");
    expect(screen.getByText("No contents match these filters")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Reset filters" }).length).toBeGreaterThan(0);
  });

  it("a new month or platform starts with no filter, so an old pick can never hide a month's contents", async () => {
    const user = userEvent.setup();
    okFor((month) => ({ ...many(), month: { key: month, label: month, running: false } }));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.selectOptions(screen.getByRole("combobox", { name: "Pillar" }), "Educational");
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-12");
    await waitFor(() => expect(h.apiFetch).toHaveBeenLastCalledWith("/analytics/posts?platform=all&month=2026-12"));
    await screen.findByRole("table");
    expect((screen.getByRole("combobox", { name: "Pillar" }) as HTMLSelectElement).value).toBe("");
    expect(titles()).toHaveLength(3);
  });
});

describe("the sort", () => {
  const sorted = () => posts({ contents: [
    row(5, { title: "Small", total: nums({ views: 100, rate: 5 }) }),
    row(6, { title: "Big", total: nums({ views: 900, rate: 9 }) }),
    row(7, { title: "None", total: nums({ views: null, rate: null }) }),
  ] });
  const order = () => within(table()).getAllByRole("link").map((a) => a.textContent).filter((t) => ["Small", "Big", "None"].includes(t ?? ""));

  it("starts oldest first; a click on Views puts the biggest first, a second click the smallest first; a dash stays last", async () => {
    const user = userEvent.setup();
    ok(sorted());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(order()).toEqual(["Small", "Big", "None"]);
    const head = () => within(table()).getByRole("columnheader", { name: /Views/ });
    expect(head().getAttribute("aria-sort")).toBe("none");
    await user.click(within(head()).getByRole("button"));
    expect(order()).toEqual(["Big", "Small", "None"]);
    expect(head().getAttribute("aria-sort")).toBe("descending");
    await user.click(within(head()).getByRole("button"));
    expect(order()).toEqual(["Small", "Big", "None"]);
    expect(head().getAttribute("aria-sort")).toBe("ascending");
  });

  it("Date is sortable too", async () => {
    const user = userEvent.setup();
    ok(sorted());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    const head = within(table()).getByRole("columnheader", { name: /Date/ });
    expect(head.getAttribute("aria-sort")).toBe("ascending");
    await user.click(within(head).getByRole("button"));
    expect(order()).toEqual(["None", "Big", "Small"]);
  });
});

describe("the pages", () => {
  const lots = (n: number) => posts({ contents: Array.from({ length: n }, (_, i) => row(i + 1, { id: "p" + (i + 1), title: "Item " + String(i + 1).padStart(2, "0"), date: "2026-11-05" })) });
  const shown = () => within(table()).getAllByRole("link", { name: /^Item \d\d$/ });

  it("25 a page with 'Showing 1–25 of 60 contents', and Next and Previous", async () => {
    const user = userEvent.setup();
    ok(lots(60));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(screen.getByText("Showing 1–25 of 60 contents")).toBeTruthy();
    expect(shown()).toHaveLength(25);
    expect((screen.getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Showing 26–50 of 60 contents")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Showing 51–60 of 60 contents")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("narrowing the filter while on a later page goes back to the first page", async () => {
    const user = userEvent.setup();
    ok(lots(60));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await user.type(screen.getByRole("searchbox", { name: "Search content title" }), "Item 0");
    expect(screen.getByText("Showing 1–9 of 9 contents")).toBeTruthy();
  });

  it("one content reads 'Showing 1–1 of 1 content' (no plural)", async () => {
    ok(lots(1));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(screen.getByText("Showing 1–1 of 1 content")).toBeTruthy();
  });
});

describe("the column picker", () => {
  const open = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole("button", { name: "Edit columns" }));

  it("shows the two groups, with the design's defaults ticked", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await open(user);
    const panel = screen.getByRole("dialog", { name: "Columns shown" });
    expect(within(panel).getByText("Content context (from content plan)")).toBeTruthy();
    expect(within(panel).getByText("Metrics (from platforms)")).toBeTruthy();
    for (const on of ["Pillar & category", "Format & slide count", "Platform", "Views", "Unique reach", "Likes / reactions", "Comments", "Shares", "Saves", "Clicks", "Eng.", "Engagement rate"]) {
      expect(within(panel).getByRole("checkbox", { name: on }).getAttribute("aria-checked")).toBe("true");
    }
    for (const off of ["Design PIC", "Design file link", "Profile visits", "Followers from post"]) {
      expect(within(panel).getByRole("checkbox", { name: off }).getAttribute("aria-checked")).toBe("false");
    }
  });

  it("a change counts only after Apply: the table follows Apply, and the choice is kept for next time", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(within(table()).queryByRole("columnheader", { name: /Profile visits/ })).toBeNull();
    await open(user);
    await user.click(screen.getByRole("checkbox", { name: "Profile visits" }));
    await user.click(screen.getByRole("checkbox", { name: "Comments" }));
    expect(within(table()).queryByRole("columnheader", { name: /Profile visits/ })).toBeNull(); // not yet
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.queryByRole("dialog", { name: "Columns shown" })).toBeNull();
    expect(within(table()).getByRole("columnheader", { name: /Profile visits/ })).toBeTruthy();
    expect(within(table()).queryByRole("columnheader", { name: /Comments/ })).toBeNull();
    expect(JSON.parse(window.localStorage.getItem("lilt.analytics.columns.u1.ws-1")!)).toContain("profileVisits");
  });

  it("unticking Platform takes the platform line out of the Content cell", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(within(rowOf("Content 5")).getByText("Mirrored")).toBeTruthy();
    await open(user);
    await user.click(screen.getByRole("checkbox", { name: "Platform" }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(within(rowOf("Content 5")).queryByText("Mirrored")).toBeNull();
    expect(within(rowOf("Hari Pahlawan")).queryByText("Instagram only")).toBeNull();
    expect(within(rowOf("Content 5")).getByText("Educational")).toBeTruthy();
  });

  it("Escape closes it without applying, and so does a click outside; it reopens from what is applied", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await open(user);
    await user.click(screen.getByRole("checkbox", { name: "Profile visits" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Columns shown" })).toBeNull();
    expect(within(table()).queryByRole("columnheader", { name: /Profile visits/ })).toBeNull();
    await open(user);
    expect(screen.getByRole("checkbox", { name: "Profile visits" }).getAttribute("aria-checked")).toBe("false");
    await user.click(screen.getByRole("heading", { name: "Post performance", level: 1 }));
    expect(screen.queryByRole("dialog", { name: "Columns shown" })).toBeNull();
  });

  it("Apply is off when no metric is ticked: a table of titles says nothing", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await open(user);
    for (const m of ["Views", "Unique reach", "Likes / reactions", "Comments", "Shares", "Saves", "Clicks", "Eng.", "Engagement rate"]) await user.click(screen.getByRole("checkbox", { name: m }));
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Pick at least one metric.")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Views" }));
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Reset to default puts the design's choice back in the panel, and it applies once Apply is pressed", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("lilt.analytics.columns.u1.ws-1", JSON.stringify(["views"]));
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(within(table()).queryByRole("columnheader", { name: /Reach/ })).toBeNull();
    await open(user);
    await user.click(screen.getByRole("button", { name: "Reset to default" }));
    expect(screen.getByRole("checkbox", { name: "Unique reach" }).getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(within(table()).getByRole("columnheader", { name: /Reach/ })).toBeTruthy();
  });

  it("a stored choice is used from the first screen", async () => {
    window.localStorage.setItem("lilt.analytics.columns.u1.ws-1", JSON.stringify(["views", "rate"]));
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(within(table()).getByRole("columnheader", { name: /Views/ })).toBeTruthy();
    expect(within(table()).queryByRole("columnheader", { name: /Likes/ })).toBeNull();
  });
});

describe("the address", () => {
  it("opens on the tab, platform and month in it; with none it opens on Overview", async () => {
    h.search = "tab=posts&platform=linkedin&month=2026-10";
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(h.apiFetch).toHaveBeenCalledWith("/analytics/posts?platform=linkedin&month=2026-10");
    cleanup(); h.apiFetch.mockReset(); h.search = "";
    h.apiFetch.mockResolvedValue({ ...posts(), contents: [] });
    render(<AnalyticsPage />);
    expect(h.apiFetch).toHaveBeenCalledWith("/analytics/overview?platform=all");
  });

  it("a month or platform that is not valid is ignored, not sent to the server", async () => {
    h.search = "tab=posts&platform=bluesky&month=nov";
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(h.apiFetch).toHaveBeenCalledWith("/analytics/posts?platform=all");
  });

  it("follows what the person picks (replace, not push), so a reload or a shared link comes back to the same view", async () => {
    const user = userEvent.setup();
    const before = window.history.length;
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    await waitFor(() => expect(window.location.search).toBe("?tab=posts&platform=linkedin"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-12");
    await waitFor(() => expect(window.location.search).toBe("?tab=posts&platform=linkedin&month=2026-12"));
    expect(window.history.length).toBe(before); // never a step in the Back button
  });

  it("switching tab keeps platform and month, and Overview has no tab in its address", async () => {
    const user = userEvent.setup();
    h.search = "tab=posts&platform=instagram&month=2026-11";
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    h.apiFetch.mockResolvedValue(overviewAnswer());
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await waitFor(() => expect(h.apiFetch).toHaveBeenLastCalledWith("/analytics/overview?platform=instagram&month=2026-11"));
    expect(window.location.search).toBe("?platform=instagram&month=2026-11");
    expect(await screen.findByRole("heading", { name: "Analytics", level: 1 })).toBeTruthy();
  });
});

describe("a month from the address that the list does not have", () => {
  it("is still named in the picker, so the label never says another month than the one on screen", async () => {
    h.search = "tab=posts&month=2024-03";
    ok(posts({ month: { key: "2024-03", label: "Mar 2024", running: false }, contents: [] }));
    render(<AnalyticsPage />);
    await screen.findByText("No contents in Mar 2024");
    const period = screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement;
    expect(period.value).toBe("2024-03");
    expect(period.selectedOptions[0]?.textContent).toBe("Mar 2024");
    expect([...period.options].map((o) => o.value)).toEqual(["2024-03", "2026-12", "2026-11"]);
  });

  it("a month that is in the list is not added twice", async () => {
    h.search = "tab=posts&month=2026-11";
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect([...(screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement).options].map((o) => o.value)).toEqual(["2026-12", "2026-11"]);
  });
});

describe("the export", () => {
  const exportButton = () => screen.getByRole("button", { name: "Export" }) as HTMLButtonElement;
  const csvOf = () => h.download.mock.calls[0]![1] as string;

  it("saves lilt-posts-<month>.csv with every content, every column, and a row per platform", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.click(exportButton());
    expect(h.download).toHaveBeenCalledTimes(1);
    expect(h.download.mock.calls[0]![0]).toBe("lilt-posts-2026-11.csv");
    const lines = csvOf().split("\r\n");
    expect(lines[0]).toContain("Followers from post"); // columns the table does not show are in the file
    expect(lines[0]).toContain("Design PIC");
    expect(lines.filter((l) => l.startsWith('"All"'))).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith('"Instagram"'))).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith('"LinkedIn"'))).toHaveLength(1);
  });

  it("is what is on screen after the filters, in the order on screen", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.type(screen.getByRole("searchbox", { name: "Search content title" }), "pahlawan");
    await user.click(exportButton());
    const all = csvOf().split("\r\n").filter((l) => l.startsWith('"All"'));
    expect(all).toHaveLength(1);
    expect(all[0]).toContain("Hari Pahlawan");
    expect(csvOf()).not.toContain("Content 5");
  });

  it("keeps the order of the sort, and all pages (not only the 25 shown)", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 30 }, (_, i) => row(i + 1, { id: "p" + (i + 1), title: "Item " + String(i + 1).padStart(2, "0"), date: "2026-11-05", total: nums({ views: i }) }));
    ok(posts({ contents: many }));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.click(within(within(table()).getByRole("columnheader", { name: /Views/ })).getByRole("button")); // biggest first
    await user.click(exportButton());
    const all = csvOf().split("\r\n").filter((l) => l.startsWith('"All"'));
    expect(all).toHaveLength(30); // every page
    expect(all[0]).toContain("Item 30");
    expect(all[29]).toContain("Item 01");
  });

  it("is off while loading, after an error, and when a filter leaves nothing", async () => {
    const user = userEvent.setup();
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    const first = render(<AnalyticsPage />);
    expect(exportButton().disabled).toBe(true);
    first.unmount();
    h.apiFetch.mockRejectedValue(new Error("down"));
    const second = render(<AnalyticsPage />);
    await screen.findByText("We couldn't load your analytics");
    expect(exportButton().disabled).toBe(true);
    second.unmount();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(exportButton().disabled).toBe(false);
    await user.type(screen.getByRole("searchbox", { name: "Search content title" }), "zzzz");
    expect(exportButton().disabled).toBe(true);
  });

  it("a new month saves that month's contents, never the last month's, and the file is named for it", async () => {
    const user = userEvent.setup();
    okFor((month) => (month === "2026-12"
      ? { ...posts(), month: { key: "2026-12", label: "Dec 2026", running: true }, contents: [row(2, { id: "dec", title: "December only" })] }
      : posts()));
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-12");
    await screen.findByText("December only");
    await user.click(exportButton());
    expect(h.download.mock.calls[0]![0]).toBe("lilt-posts-2026-12.csv");
    expect(csvOf()).toContain("December only");
    expect(csvOf()).not.toContain("Hari Pahlawan");
    expect(csvOf()).not.toContain("Content 5");
  });

  it("a filter picked and then removed saves the whole month again", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    await user.type(screen.getByRole("searchbox", { name: "Search content title" }), "pahlawan");
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    await user.click(exportButton());
    expect(csvOf().split("\r\n").filter((l) => l.startsWith('"All"'))).toHaveLength(2);
  });

  it("is off for a month with no contents", async () => {
    ok(posts({ contents: [] }));
    render(<AnalyticsPage />);
    await screen.findByText("No contents in Nov 2026");
    expect(exportButton().disabled).toBe(true);
  });

  it("is off while new numbers load, so an old answer is never saved under the new filter", async () => {
    const user = userEvent.setup();
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    expect(exportButton().disabled).toBe(true);
  });
});

describe("the notes under the table", () => {
  it("explains the dash and the engagement rate, as the design does", async () => {
    ok(posts());
    render(<AnalyticsPage />);
    await screen.findByRole("table");
    expect(screen.getByRole("heading", { name: "Why some cells show a dash" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "How engagement rate is read" })).toBeTruthy();
    expect(screen.getByText(/Saves column is Instagram-only/)).toBeTruthy();
  });
});
