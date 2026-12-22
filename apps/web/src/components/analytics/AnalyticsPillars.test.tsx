// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiPillars } from "@/lib/analytics-pillars";

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), download: vi.fn(), role: "owner", allGroups: true, search: "tab=pillars" }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(h.search) }));
vi.mock("@/lib/csv", async (orig) => ({ ...(await orig<typeof import("@/lib/csv")>()), downloadCsv: h.download }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "https://api.test" }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Putri Anggraini", avatarUrl: null, role: h.role } }) }));
vi.mock("@/context/WorkspaceContext", () => ({ useWorkspace: () => ({ activeWorkspace: { id: "ws-1", role: h.role, allGroups: h.allGroups, approvalRequired: true }, loading: false }) }));
vi.mock("@/components/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { ResponsiveContainer: Pass, LineChart: Pass, AreaChart: Pass, Area: () => null, Line: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null };
});

import { AnalyticsPage } from "./AnalyticsPage";

const TARGETS = { Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 };
const avg = (posts: number, sample: number, avgViews: number | null, avgReach: number | null, avgRate: number | null) => ({ posts, sample, enough: sample >= 5, avgViews, avgReach, avgRate });

const pillars = (patch: Partial<ApiPillars> = {}): ApiPillars => ({
  period: { key: "ytd", label: "Jan–Nov 2026" },
  platform: "all",
  periods: [{ key: "ytd", label: "Jan–Nov 2026" }, { key: "2025", label: "Jan–Dec 2025" }, { key: "2026-11", label: "Nov 2026" }, { key: "2026-10", label: "Oct 2026" }],
  cap: null,
  targets: TARGETS,
  pillars: [
    { pillar: "Educational", ...avg(29, 29, 1980, 1650, 9.1) },
    { pillar: "Conversational", ...avg(20, 20, 1720, 1490, 8.3) },
    { pillar: "Promotional", ...avg(13, 13, 2310, 1900, 7.4) },
    { pillar: "Entertainment", ...avg(2, 2, 3120, 2640, 10.6) },
  ],
  mix: {
    total: 64, noPillar: 0, hasTarget: true,
    rows: [
      { pillar: "Educational", posts: 29, actual: 45, target: 35, diff: 10 },
      { pillar: "Conversational", posts: 20, actual: 31, target: 25, diff: 6 },
      { pillar: "Promotional", posts: 13, actual: 20, target: 25, diff: -5 },
      { pillar: "Entertainment", posts: 2, actual: 3, target: 15, diff: -12 },
    ],
  },
  categories: [
    { category: "Geospatial Insight/Expertise", pillar: "Educational", ...avg(14, 14, 2090, 1720, 9.8) },
    { category: "Tips/How To", pillar: "Educational", ...avg(9, 9, 2260, 1890, 10.4) },
    { category: "Internal Event", pillar: "Conversational", ...avg(12, 12, 1580, 1400, 7.9) },
    { category: "Behind the Scene", pillar: "Entertainment", ...avg(2, 2, 3120, 2640, 10.6) },
  ],
  ...patch,
});
const overviewAnswer = () => ({
  month: { key: "2026-12", label: "Dec 2026", running: true }, platform: "all", compare: { label: "1–18 Nov" },
  months: [{ key: "2026-12", label: "Dec 2026" }, { key: "2026-11", label: "Nov 2026" }],
  sync: { lastSyncedAt: null, platforms: [] },
  cards: { views: { total: 1, byPlatform: { instagram: 1 }, change: null }, engagement: { total: 1, byPlatform: { instagram: 1 }, change: null }, engagementRate: { total: 1, byPlatform: { instagram: 1 } }, followers: { total: 1, byPlatform: { instagram: 1 }, change: null }, posts: { total: 1, both: null, one: null, byPlatform: { instagram: 1 }, delta: 0 } },
  noDataPosts: 0, daily: { days: [], updatingFrom: null }, top: [], bottom: [],
});
const postsAnswer = () => ({ month: { key: "2026-12", label: "Dec 2026", running: true }, platform: "all", months: [{ key: "2026-12", label: "Dec 2026" }, { key: "2026-11", label: "Nov 2026" }], contents: [] });

/** The server: every question gets an answer of its tab, and the target PUT answers what was saved. */
const serve = (answer: ApiPillars = pillars()) => h.apiFetch.mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
  if (url.startsWith("/analytics/pillar-targets")) return { targets: JSON.parse(init!.body!).targets };
  if (url.startsWith("/analytics/pillars")) return answer;
  if (url.startsWith("/analytics/posts")) return postsAnswer();
  return overviewAnswer();
});
const asked = () => h.apiFetch.mock.calls.map((c) => c[0] as string);
const pillarTable = () => screen.getByRole("table", { name: "Average performance by pillar" });
const categoryTable = () => screen.getByRole("table", { name: "Average performance by category" });
const mix = () => screen.getByRole("region", { name: "Posting mix vs target" });
const rowOf = (table: HTMLElement, name: string) => within(table).getByRole("row", { name: new RegExp(`^${name}`) });
const open = async () => { render(<AnalyticsPage />); await screen.findByRole("heading", { name: "Pillar & category", level: 1 }); await screen.findByRole("table", { name: "Average performance by pillar" }); };

beforeEach(() => { h.apiFetch.mockReset(); h.download.mockReset(); h.role = "owner"; h.allGroups = true; h.search = "tab=pillars"; window.history.replaceState(null, "", "/analytics?tab=pillars"); });
afterEach(cleanup);

describe("the page", () => {
  it("opens on year to date, all platforms, with the title and subtitle of this tab", async () => {
    serve();
    await open();
    expect(asked()).toContain("/analytics/pillars?platform=all");
    expect(screen.getByText("Which pillars and categories work best, and whether the mix follows the plan.")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Pillar & format" }).getAttribute("aria-selected")).toBe("true");
    expect((screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement).value).toBe("ytd");
  });

  it("has no Workspace or Marketer filter, and not the format cards that were left out", async () => {
    serve();
    await open();
    for (const text of [/Workspace:/, /Marketer/, /Admin view/, /Performance by format/, /4 vs 5 slides/]) expect(screen.queryByText(text)).toBeNull();
  });

  it("the Pillar & format tab is open, among the five", async () => {
    serve();
    await open();
    const tabs = within(screen.getByRole("tablist", { name: "Analytics sections" })).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["Overview", "Posts", "Pillar & format", "Mirroring", "Audience"]);
    expect((tabs[2] as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("average performance by pillar", () => {
  it("one row per pillar: posts, average views, average reach and average engagement rate", async () => {
    serve();
    await open();
    const edu = rowOf(pillarTable(), "Educational");
    for (const text of ["29", "1,980", "1,650", "9.1%"]) expect(within(edu).getByText(text)).toBeTruthy();
    expect(pillarTable().textContent).toContain("8.3%");
    expect(screen.getByText(/Averages per post · Jan–Nov 2026/)).toBeTruthy();
    expect(screen.getByText("Averages from fewer than 5 posts are flagged and should not be used to change the plan.")).toBeTruthy();
  });

  it("a pillar with fewer than 5 posts with numbers is flagged; the others are not", async () => {
    serve();
    await open();
    expect(within(rowOf(pillarTable(), "Entertainment")).getByText("Not enough data")).toBeTruthy();
    expect(within(pillarTable()).getAllByText("Not enough data")).toHaveLength(1);
  });

  it("the views bar is yellow, and grey for a thin sample, so a thin row never looks as sure as a full one", async () => {
    serve();
    await open();
    const fill = (name: string) => rowOf(pillarTable(), name).querySelector("td:nth-child(3) span[aria-hidden] > span")!.className;
    expect(fill("Educational")).toContain("bg-accent");
    expect(fill("Educational")).not.toContain("bg-neutral-400");
    expect(fill("Entertainment")).toContain("bg-neutral-400");
    expect(fill("Entertainment")).not.toContain("bg-accent");
  });

  it("a pillar with posts that have no numbers yet shows the sample size under the count", async () => {
    serve(pillars({ pillars: [{ pillar: "Educational", ...avg(8, 6, 100, 90, 5) }, { pillar: "Promotional", ...avg(7, 7, 100, 90, 5) }] }));
    await open();
    expect(within(rowOf(pillarTable(), "Educational")).getByText("n = 6")).toBeTruthy();
    expect(within(rowOf(pillarTable(), "Promotional")).queryByText(/n = /)).toBeNull();
  });

  it("a dash is an average nobody could work out; a real zero stays 0", async () => {
    serve(pillars({ pillars: [{ pillar: "Educational", ...avg(3, 0, null, null, null) }, { pillar: "Promotional", ...avg(6, 6, 0, 0, null) }] }));
    await open();
    expect(within(rowOf(pillarTable(), "Educational")).getAllByText("–")).toHaveLength(3);
    const promo = rowOf(pillarTable(), "Promotional");
    expect(within(promo).getAllByText("0")).toHaveLength(2);
    expect(within(promo).getByText("–")).toBeTruthy();
  });

  it("contents with no pillar are a row of their own, named", async () => {
    serve(pillars({ pillars: [{ pillar: "Educational", ...avg(8, 8, 100, 90, 5) }, { pillar: null, ...avg(3, 3, 50, 40, 2) }] }));
    await open();
    expect(rowOf(pillarTable(), "No pillar")).toBeTruthy();
  });
});

describe("posting mix vs target", () => {
  const item = (pillar: string) => within(mix()).getByRole("listitem", { name: pillar });

  it("each pillar shows its actual share, its target and the difference in points", async () => {
    serve();
    await open();
    expect(screen.getByText(/Share of posts per pillar · Jan–Nov 2026 \(64 posts\)/)).toBeTruthy();
    expect(item("Educational").textContent).toMatch(/Actual 45%.*Target 35%/);
    expect(item("Educational").textContent).toContain("+10 pts");
    expect(item("Promotional").textContent).toContain("−5 pts");
    expect(item("Entertainment").textContent).toContain("−12 pts");
  });

  it("the difference is coloured by how far from plan: over, on plan, under", async () => {
    serve();
    await open();
    const badge = (pillar: string, text: string) => within(item(pillar)).getByText(text);
    expect(badge("Educational", "+10 pts").className).toContain("text-blue-700");
    expect(badge("Promotional", "−5 pts").className).not.toMatch(/blue|red/);
    expect(badge("Entertainment", "−12 pts").className).toContain("text-red-600");
  });

  it("with no target it shows the actual share only and says there is no target yet", async () => {
    serve(pillars({ targets: null, mix: { ...pillars().mix, hasTarget: false, rows: pillars().mix.rows.map((r) => ({ ...r, target: null, diff: null })) } }));
    await open();
    expect(item("Educational").textContent).toContain("Actual 45%");
    expect(item("Educational").textContent).not.toMatch(/Target|pts/);
    expect(within(mix()).getByText("No target yet")).toBeTruthy();
  });

  it("says how many contents have no pillar and so are outside the four shares", async () => {
    serve(pillars({ mix: { ...pillars().mix, noPillar: 1 } }));
    await open();
    expect(within(mix()).getByText("1 post has no pillar and is not in these shares.")).toBeTruthy();
  });

  it("an owner and an admin can edit the target; Marketing only reads it", async () => {
    for (const [role, can] of [["owner", true], ["admin", true], ["member", false]] as const) {
      h.role = role;
      serve();
      await open();
      expect(!!screen.queryByRole("button", { name: "Edit target mix" })).toBe(can);
      cleanup();
    }
  });
});

describe("average performance by category", () => {
  it("one row per category with its pillar, posts, averages and sample size", async () => {
    serve();
    await open();
    const tips = rowOf(categoryTable(), "Tips/How To");
    for (const text of ["Educational", "9", "2,260", "1,890", "10.4%", "n = 9"]) expect(within(tips).getByText(text)).toBeTruthy();
    expect(within(rowOf(categoryTable(), "Internal Event")).getByText("Conversational")).toBeTruthy();
  });

  it("a thin category says so instead of a sample size", async () => {
    serve();
    await open();
    const thin = rowOf(categoryTable(), "Behind the Scene");
    expect(within(thin).getByText("Not enough data")).toBeTruthy();
    expect(within(thin).queryByText(/n = /)).toBeNull();
    expect(screen.getByText("Categories come from locked options in the content plan, so wording never splits one category into two.")).toBeTruthy();
  });

  it("an unknown category is named Uncategorized, with no pillar chip", async () => {
    serve(pillars({ categories: [{ category: null, pillar: null, ...avg(6, 6, 100, 90, 3) }] }));
    await open();
    const row = rowOf(categoryTable(), "Uncategorized");
    expect(within(row).getByText("No pillar")).toBeTruthy();
  });
});

describe("what is not there", () => {
  const empty = () => pillars({ pillars: [], categories: [], mix: { total: 0, noPillar: 0, hasTarget: true, rows: TARGET_ROWS() } });
  const TARGET_ROWS = () => (["Conversational", "Educational", "Entertainment", "Promotional"] as const).map((pillar) => ({ pillar, posts: 0, actual: null, target: TARGETS[pillar], diff: null }));

  it("nothing published in the period: all three cards say so, and the target is still there to see", async () => {
    serve(empty());
    render(<AnalyticsPage />);
    expect(await screen.findAllByText("No published posts in this period")).toHaveLength(3);
    expect(within(mix()).getByText("No published posts in this period")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Average performance by pillar" })).toBeNull();
    expect(screen.queryByRole("table", { name: "Average performance by category" })).toBeNull();
    expect(within(mix()).getByRole("listitem", { name: "Educational" }).textContent).toContain("Target 35%");
    expect(screen.getByRole("button", { name: "Edit target mix" })).toBeTruthy();
  });

  it("an answer cut at the cap says so", async () => {
    serve(pillars({ cap: 5000 })); // the page says the API's number, not one of its own
    await open();
    const note = screen.getByText("Based on the first 5,000 posts of this period").closest("[role=status]")!;
    expect(note.textContent).toContain("Pick a shorter period for the whole picture.");
  });

  it("an error is said, with Try again", async () => {
    h.apiFetch.mockRejectedValue(new Error("Internal Server Error"));
    render(<AnalyticsPage />);
    expect(await screen.findByText("We couldn't load your analytics")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the period", () => {
  it("lists year to date, the years and the months from the answer", async () => {
    serve();
    await open();
    const options = within(screen.getByRole("combobox", { name: "Period" })).getAllByRole("option").map((o) => [(o as HTMLOptionElement).value, o.textContent]);
    expect(options).toEqual([["ytd", "Jan–Nov 2026"], ["2025", "Jan–Dec 2025"], ["2026-11", "Nov 2026"], ["2026-10", "Oct 2026"]]);
  });

  it("picking a year asks for it and the address follows", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2025");
    await waitFor(() => expect(asked()).toContain("/analytics/pillars?platform=all&month=2025"));
    expect(window.location.search).toContain("month=2025");
  });

  it("picking a platform asks again with it", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    await waitFor(() => expect(asked()).toContain("/analytics/pillars?platform=linkedin"));
  });

  it("a month picked here goes with the person to the other tabs; year to date and a year do not (they know only a month)", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-11");
    await user.click(screen.getByRole("tab", { name: "Posts" }));
    await waitFor(() => expect(asked()).toContain("/analytics/posts?platform=all&month=2026-11"));
    await user.click(screen.getByRole("tab", { name: "Pillar & format" }));
    await waitFor(() => expect(asked().filter((u) => u === "/analytics/pillars?platform=all&month=2026-11").length).toBeGreaterThan(0));
    await user.selectOptions(await screen.findByRole("combobox", { name: "Period" }), "2025");
    await user.click(screen.getByRole("tab", { name: "Overview" }));
    await waitFor(() => expect(asked().at(-1)).toBe("/analytics/overview?platform=all")); // this month, not "2025"
    expect(window.location.search).not.toContain("2025");
  });

  it("year to date in the address opens the Pillar tab on it, and on the other tabs it is ignored", async () => {
    serve();
    h.search = "tab=pillars&month=ytd";
    await open();
    expect(asked()).toContain("/analytics/pillars?platform=all&month=ytd");
    cleanup();
    h.apiFetch.mockClear();
    h.search = "month=ytd";
    window.history.replaceState(null, "", "/analytics?month=ytd");
    render(<AnalyticsPage />);
    await screen.findByRole("heading", { name: "Analytics", level: 1 });
    expect(asked()).toEqual(["/analytics/overview?platform=all"]);
  });
});

describe("before an answer", () => {
  it("the picker already names year to date and is off until the server says what exists", () => {
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    render(<AnalyticsPage />);
    const period = screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement;
    expect(period.value).toBe("ytd");
    expect(period.disabled).toBe(true);
  });

  it("changing tab does not lend this tab the other one's list while its own answer is on its way", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    h.apiFetch.mockReturnValue(new Promise(() => {})); // the Posts answer never comes
    await user.click(screen.getByRole("tab", { name: "Posts" }));
    const period = screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement;
    expect(period.disabled).toBe(true);
    expect(within(period).queryByRole("option", { name: "Jan–Dec 2025" })).toBeNull();
  });
});

describe("the target dialog", () => {
  it("Enter in a box saves, like the Save button (when the numbers add up)", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    await user.click(screen.getByRole("button", { name: "Edit target mix" }));
    await user.type(within(screen.getByRole("dialog")).getByLabelText("Educational"), "{Enter}");
    await waitFor(() => expect(h.apiFetch.mock.calls.some((c) => c[0] === "/analytics/pillar-targets")).toBe(true));
  });

  it("Enter does nothing while the numbers do not add up to 100", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    await user.click(screen.getByRole("button", { name: "Edit target mix" }));
    const box = within(screen.getByRole("dialog")).getByLabelText("Entertainment");
    await user.clear(box);
    await user.type(box, "5{Enter}");
    // a browser can submit the form from a box whatever the button says, so the form itself must refuse too
    fireEvent.submit(box.closest("form")!);
    expect(h.apiFetch.mock.calls.some((c) => c[0] === "/analytics/pillar-targets")).toBe(false);
  });

  const dialog = () => screen.getByRole("dialog", { name: "Edit target mix" });
  const box = (name: string) => within(dialog()).getByLabelText(name) as HTMLInputElement;
  const openDialog = async () => { const user = userEvent.setup(); serve(); await open(); await user.click(screen.getByRole("button", { name: "Edit target mix" })); return user; };

  it("starts from the saved target and shows the total", async () => {
    await openDialog();
    expect(["Educational", "Conversational", "Promotional", "Entertainment"].map((p) => box(p).value)).toEqual(["35", "25", "25", "15"]);
    expect(dialog().textContent).toContain("Total 100%");
    expect((within(dialog()).getByRole("button", { name: "Save target" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("with no target the boxes are empty and the total is 0", async () => {
    const user = userEvent.setup();
    serve(pillars({ targets: null, mix: { ...pillars().mix, hasTarget: false } }));
    await open();
    await user.click(screen.getByRole("button", { name: "Edit target mix" }));
    expect(box("Educational").value).toBe("");
    expect(dialog().textContent).toContain("Total 0%");
    expect(within(dialog()).queryByRole("button", { name: "Clear target" })).toBeNull();
  });

  it("Save is off until the four add up to exactly 100, and says how far off it is", async () => {
    const user = await openDialog();
    await user.clear(box("Entertainment"));
    await user.type(box("Entertainment"), "5");
    expect(dialog().textContent).toContain("Total 90%");
    expect(dialog().textContent).toContain("10 left to assign");
    expect((within(dialog()).getByRole("button", { name: "Save target" }) as HTMLButtonElement).disabled).toBe(true);
    await user.clear(box("Entertainment"));
    await user.type(box("Entertainment"), "25");
    expect(dialog().textContent).toContain("10 over 100");
    expect((within(dialog()).getByRole("button", { name: "Save target" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a number that is not a whole 0–100 is refused in the box's own words", async () => {
    const user = await openDialog();
    await user.clear(box("Educational"));
    await user.type(box("Educational"), "3.5");
    expect(dialog().textContent).toContain("Use whole numbers from 0 to 100");
    expect((within(dialog()).getByRole("button", { name: "Save target" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Save sends the four numbers, closes, and the page asks again so the mix shows the new target", async () => {
    const user = await openDialog();
    await user.clear(box("Educational"));
    await user.type(box("Educational"), "40");
    await user.clear(box("Entertainment"));
    await user.type(box("Entertainment"), "10");
    const before = asked().length;
    await user.click(within(dialog()).getByRole("button", { name: "Save target" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const put = h.apiFetch.mock.calls.find((c) => c[0] === "/analytics/pillar-targets")!;
    expect(put[1]).toMatchObject({ method: "PUT" });
    expect(JSON.parse(put[1].body)).toEqual({ targets: { Educational: 40, Conversational: 25, Promotional: 25, Entertainment: 10 } });
    await waitFor(() => expect(asked().slice(before).some((u) => u.startsWith("/analytics/pillars"))).toBe(true));
  });

  it("Clear target sends null", async () => {
    const user = await openDialog();
    await user.click(within(dialog()).getByRole("button", { name: "Clear target" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const put = h.apiFetch.mock.calls.find((c) => c[0] === "/analytics/pillar-targets")!;
    expect(JSON.parse(put[1].body)).toEqual({ targets: null });
  });

  it("a refusal from the server is shown inside the dialog, which stays open with what was typed", async () => {
    const user = await openDialog();
    h.apiFetch.mockImplementation(async (url: string) => { if (url.startsWith("/analytics/pillar-targets")) throw new Error("Only workspace owners and admins can perform this action."); return pillars(); });
    await user.click(within(dialog()).getByRole("button", { name: "Save target" }));
    expect(await within(dialog()).findByRole("alert")).toBeTruthy();
    expect(dialog().textContent).toContain("Only workspace owners and admins can perform this action.");
    expect(box("Educational").value).toBe("35");
    expect((within(dialog()).getByRole("button", { name: "Save target" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Cancel closes it and saves nothing", async () => {
    const user = await openDialog();
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(asked().some((u) => u.startsWith("/analytics/pillar-targets"))).toBe(false);
  });
});

describe("Export", () => {
  const exportButton = () => screen.getByRole("button", { name: /Export/ }) as HTMLButtonElement;

  it("saves lilt-pillars-<period>.csv with the three cards, for the period and platform on screen", async () => {
    serve();
    await open();
    await userEvent.click(exportButton());
    expect(h.download).toHaveBeenCalledTimes(1);
    expect(h.download.mock.calls[0]![0]).toBe("lilt-pillars-ytd-2026-11.csv");
    const csv = h.download.mock.calls[0]![1] as string;
    expect(csv).toContain('"Period","Jan–Nov 2026"');
    expect(csv).toContain('"Posting mix vs target"');
    expect(csv).toContain('"Geospatial Insight/Expertise","Educational",14,14,2090,1720,9.8,"Yes"');
  });

  it("is off when the period has no published post (a target alone is nothing to save)", async () => {
    serve(pillars({ pillars: [], categories: [], mix: { total: 0, noPillar: 0, hasTarget: true, rows: [] } }));
    render(<AnalyticsPage />);
    await screen.findAllByText("No published posts in this period");
    expect(exportButton().disabled).toBe(true);
  });

  it("is off while another period loads, so it never saves the period being left", async () => {
    serve();
    await open();
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-10");
    await waitFor(() => expect(exportButton().disabled).toBe(true));
  });
});
