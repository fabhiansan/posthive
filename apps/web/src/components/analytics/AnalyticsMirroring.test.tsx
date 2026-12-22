// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiMirroring, MirrorRow, PatternRow } from "@/lib/analytics-mirroring";

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), download: vi.fn(), role: "owner", allGroups: true, search: "tab=mirroring" }));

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

const side = (views: number | null, engagement: number | null, rate: number | null) => ({ views, engagement, rate });
const content = (patch: Partial<MirrorRow> = {}): MirrorRow => ({
  id: "eudr", title: "Apa yang berubah setelah EUDR berlaku pada rantai pasok sawit", date: "2026-11-20", category: "Geospatial Insight/Expertise",
  instagram: side(1240, 120, 10.9), linkedin: side(2980, 190, 7.9), viewsDiff: 140, engagementDiff: 58, stronger: "linkedin", ...patch,
});
const pattern = (category: PatternRow["category"], n: number, diff: number | null, ig = 1000, li = 1000): PatternRow => ({ category, n, enough: n >= 5, instagramViews: ig, linkedinViews: li, diff });

const answer = (patch: Partial<ApiMirroring> = {}): ApiMirroring => ({
  month: { key: "2026-11", label: "Nov 2026", running: false },
  months: [{ key: "2026-12", label: "Dec 2026" }, { key: "2026-11", label: "Nov 2026" }],
  patternPeriod: { label: "Jan–Nov 2026" },
  cap: null,
  setup: { readable: { instagram: true, linkedin: true }, mirroringGroup: true },
  sync: { lastSyncedAt: "2026-11-30T05:00:00Z", platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "connected", daysLeft: null, accounts: 1 }] },
  contents: [
    content(),
    content({ id: "sumsel", title: "Dua hari di Sumsel buat pasang satu alat", category: "Behind the Scene", instagram: side(2630, 251, 10.5), linkedin: side(1960, 131, 7.7), viewsDiff: -25, engagementDiff: -48, stronger: "instagram" }),
    content({ id: "new", title: "Belum tersinkron", category: null, instagram: side(null, null, null), viewsDiff: null, engagementDiff: null, stronger: null }),
  ],
  categories: [
    pattern("Product Features", 6, 240, 1000, 3400),
    pattern("Geospatial Insight/Expertise", 9, 118, 1000, 2180),
    pattern("Behind the Scene", 2, -31, 1000, 690),
  ],
  ...patch,
});

const serve = (a: ApiMirroring = answer()) => h.apiFetch.mockImplementation(async (url: string) => {
  if (url.startsWith("/analytics/mirroring")) return a;
  return { month: { key: "2026-12", label: "Dec 2026", running: true }, platform: "all", months: [{ key: "2026-12", label: "Dec 2026" }], periods: [{ key: "ytd", label: "Jan–Dec 2026" }], contents: [] };
});
const asked = () => h.apiFetch.mock.calls.map((c) => c[0] as string);
const table = () => screen.getByRole("table", { name: "Mirrored contents side by side" });
const tableCard = () => screen.getByRole("region", { name: "Mirrored contents · side by side" });
const patternCard = () => screen.getByRole("region", { name: "Pattern per category" });
const cells = (row: HTMLElement) => within(row).getAllByRole("cell").map((c) => c.textContent);

beforeEach(() => { h.apiFetch.mockReset(); h.download.mockReset(); h.role = "owner"; h.allGroups = true; h.search = "tab=mirroring"; });
afterEach(cleanup);

describe("the page", () => {
  it("is the Mirroring tab: its title, its own question to the server, and no platform switch (it always compares both)", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(screen.getByRole("heading", { level: 1, name: "Mirroring comparison" })).toBeTruthy();
    expect(screen.getByText("Content mirrored between Instagram and LinkedIn, compared side by side.")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Mirroring" }).getAttribute("aria-selected")).toBe("true");
    expect(asked().some((u) => u.startsWith("/analytics/mirroring"))).toBe(true);
    expect(screen.queryByRole("radio", { name: "All platforms" })).toBeNull();
    expect(screen.queryByRole("radio", { name: /Instagram/ })).toBeNull();
    expect(screen.queryByText("Bonus feature")).toBeNull();
  });

  it("the period picker lists the months; picking one asks for it", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    const period = screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement;
    expect([...period.options].map((o) => o.textContent)).toEqual(["Dec 2026", "Nov 2026"]);
    await userEvent.selectOptions(period, "2026-12");
    await waitFor(() => expect(asked().at(-1)).toContain("month=2026-12"));
  });

  it("a year to date from the Pillar tab is not a Mirroring period: it asks for this month", async () => {
    h.search = "tab=mirroring&month=ytd";
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(asked().find((u) => u.startsWith("/analytics/mirroring"))).not.toContain("month=");
  });

  it("Export saves lilt-mirroring-<month>.csv with both cards", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    await userEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(h.download).toHaveBeenCalledTimes(1);
    expect(h.download.mock.calls[0]![0]).toBe("lilt-mirroring-2026-11.csv");
    const csv = h.download.mock.calls[0]![1] as string;
    expect(csv).toContain("Apa yang berubah setelah EUDR");
    expect(csv).toContain('"Pattern per category · Jan–Nov 2026"');
  });

  it("Export is off with nothing to save, and still on with only the pattern since January", async () => {
    serve(answer({ contents: [], categories: [] }));
    render(<AnalyticsPage />);
    await screen.findByText(/No mirrored content in this period/);
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    serve(answer({ contents: [] }));
    render(<AnalyticsPage />);
    await screen.findByText(/No mirrored content in this period/);
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    serve(answer({ categories: [], contents: [content({ instagram: side(null, null, null), viewsDiff: null, engagementDiff: null, stronger: null })] }));
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("Export is off while another month loads, so it never saves the month being left", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-12");
    await waitFor(() => expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true));
  });

  it("the sync banner of the Overview shows here too when an account needs the person", async () => {
    serve(answer({ sync: { lastSyncedAt: null, platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "personal", daysLeft: null, accounts: 0 }] } }));
    render(<AnalyticsPage />);
    const banner = await screen.findByRole("region", { name: "Data sync" });
    expect(banner.textContent).toContain("LinkedIn · personal profile, stats need a Company Page");
  });

  it("no banner when every account is healthy", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(screen.queryByRole("region", { name: "Data sync" })).toBeNull();
  });
});

describe("the side-by-side table", () => {
  it("says how many and of which month, and what a difference is", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(tableCard().textContent).toContain("3 mirrored contents · Nov 2026. Difference = LinkedIn vs Instagram.");
    expect(within(table()).getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Content", "Views IG", "Views LI", "Diff", "Eng. IG", "Eng. LI", "Diff", "ER IG", "ER LI", "Stronger on"]);
  });

  it("a row: the title and category, both sides, the differences, the rates and the stronger platform", async () => {
    serve();
    render(<AnalyticsPage />);
    const rows = within(await screen.findByRole("table", { name: "Mirrored contents side by side" })).getAllByRole("row").slice(1);
    expect(cells(rows[0]!)).toEqual(["Apa yang berubah setelah EUDR berlaku pada rantai pasok sawitGeospatial Insight/Expertise", "1,240", "2,980", "+140%", "120", "190", "+58%", "10.9%", "7.9%", "LinkedIn"]);
    expect(cells(rows[1]!).slice(1)).toEqual(["2,630", "1,960", "−25%", "251", "131", "−48%", "10.5%", "7.7%", "Instagram"]);
    expect(within(rows[0]!).getByTitle("Apa yang berubah setelah EUDR berlaku pada rantai pasok sawit")).toBeTruthy();
  });

  it("a row with nothing to compare shows dashes and Uncategorized", async () => {
    serve();
    render(<AnalyticsPage />);
    const rows = within(await screen.findByRole("table", { name: "Mirrored contents side by side" })).getAllByRole("row").slice(1);
    expect(cells(rows[2]!)).toEqual(["Belum tersinkronUncategorized", "–", "2,980", "–", "–", "190", "–", "–", "7.9%", "–"]);
  });

  it("the note on ER is under the table", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(tableCard().textContent).toContain("ER is not compared across platforms. It is shown for reference only, because Instagram and LinkedIn count audience differently.");
  });

  it("a cut period says so", async () => {
    serve(answer({ cap: 2000 }));
    render(<AnalyticsPage />);
    expect(await screen.findByText("Based on the first 2,000 posts of Jan–Nov 2026")).toBeTruthy();
  });
});

describe("an empty table", () => {
  const empty = (setup: ApiMirroring["setup"]) => answer({ contents: [], categories: [], setup });

  it("a platform that cannot be read: what to connect, and a button for the people who manage accounts", async () => {
    serve(empty({ readable: { instagram: true, linkedin: false }, mirroringGroup: true }));
    render(<AnalyticsPage />);
    await screen.findByText("Connect a LinkedIn Company Page to compare mirrored content.");
    expect(tableCard().textContent).toContain("0 mirrored contents · Nov 2026.");
    expect(within(tableCard()).getByRole("link", { name: "Connect a Company Page" }).getAttribute("href")).toBe("/settings?tab=platform");
    expect(screen.queryByRole("table", { name: "Mirrored contents side by side" })).toBeNull();
    expect(tableCard().textContent).not.toContain("ER is not compared");
  });

  it.each([
    [{ instagram: false, linkedin: true }, "Connect an Instagram account to compare mirrored content.", "Connect Instagram"],
    [{ instagram: false, linkedin: false }, "Connect an Instagram account and a LinkedIn Company Page to compare mirrored content.", "Connect accounts"],
  ])("%o names what is missing", async (readable, text, button) => {
    serve(empty({ readable, mirroringGroup: false }));
    render(<AnalyticsPage />);
    await screen.findByText(text);
    expect(within(tableCard()).getByRole("link", { name: button })).toBeTruthy();
  });

  it("no group mirrors between the two: Set up mirroring opens the Account groups tab", async () => {
    serve(empty({ readable: { instagram: true, linkedin: true }, mirroringGroup: false }));
    render(<AnalyticsPage />);
    await screen.findByText("No account group mirrors Instagram and LinkedIn yet.");
    expect(within(tableCard()).getByRole("link", { name: "Set up mirroring" }).getAttribute("href")).toBe("/settings?tab=groups");
  });

  it.each([
    [{ readable: { instagram: true, linkedin: true }, mirroringGroup: false }, "No account group mirrors Instagram and LinkedIn yet."],
    [{ readable: { instagram: true, linkedin: false }, mirroringGroup: true }, "Connect a LinkedIn Company Page to compare mirrored content."],
  ])("someone who cannot manage accounts reads why, with no button (%o)", async (setup, text) => {
    h.role = "member"; h.allGroups = false;
    serve(empty(setup));
    render(<AnalyticsPage />);
    await screen.findByText(text);
    expect(within(tableCard()).queryByRole("link")).toBeNull();
  });

  it("everything set up, nothing this month", async () => {
    serve(empty({ readable: { instagram: true, linkedin: true }, mirroringGroup: true }));
    render(<AnalyticsPage />);
    await screen.findByText("No mirrored content in this period.");
    expect(within(tableCard()).queryByRole("link")).toBeNull();
    expect(within(patternCard()).getByText("No mirrored content with views on both platforms in Jan–Nov 2026.")).toBeTruthy();
  });
});

describe("the pattern per category", () => {
  it("covers January to the month, with a legend", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(patternCard().textContent).toContain("Average difference in views, LinkedIn vs Instagram · all mirrored contents Jan–Nov 2026");
    expect(patternCard().textContent).toContain("Stronger on Instagram");
    expect(patternCard().textContent).toContain("Stronger on LinkedIn");
  });

  it("each category with its sample and difference; a thin one is flagged; the totals are in the tooltip", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    const items = within(screen.getByRole("list", { name: "Difference per category" })).getAllByRole("listitem");
    expect(items.map((i) => i.textContent)).toEqual(["Product Featuresn = 6+240%", "Geospatial Insight/Expertisen = 9+118%", "Behind the Scenen = 2 · not enough data−31%"]);
    expect(items[0]!.getAttribute("title")).toBe("Instagram 1,000 views · LinkedIn 3,400 views");
    expect(within(items[2]!).getByText("n = 2 · not enough data").className).toContain("text-red-600");
    expect(within(items[0]!).getByText("n = 6").className).not.toContain("text-red-600");
  });

  it("the bars: LinkedIn to the right, Instagram to the left, relative to the biggest difference, a thin one faded", async () => {
    serve();
    const { container } = render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    const bars = [...container.querySelectorAll<HTMLElement>("[style*='--bar']")];
    expect(bars.map((b) => b.style.getPropertyValue("--bar"))).toEqual(["100%", "49%", "13%"]);
    expect(bars[0]!.className).toContain("bg-[#0077b5]");
    expect(bars[0]!.parentElement!.className).toContain("border-l");
    expect(bars[2]!.className).toContain("bg-[#e1306c]");
    expect(bars[2]!.parentElement!.className).toContain("justify-end");
    expect(bars[2]!.className).toContain("opacity-40");
    expect(bars[0]!.className).not.toContain("opacity-40");
  });

  it("the summary sentence under the chart", async () => {
    serve();
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(patternCard().textContent).toContain("Product Features run about 3.4× stronger on LinkedIn than on Instagram. Behind the Scene is the only category stronger on Instagram, but with n = 2 it is not enough to decide yet.");
  });

  it("no sentence when no category has enough posts", async () => {
    serve(answer({ categories: [pattern("Behind the Scene", 2, -31)] }));
    render(<AnalyticsPage />);
    await screen.findByRole("table", { name: "Mirrored contents side by side" });
    expect(patternCard().textContent).not.toContain("stronger on");
  });
});
