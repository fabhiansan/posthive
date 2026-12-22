// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiOverview } from "@/lib/analytics-overview";

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), download: vi.fn(), role: "member", allGroups: true, search: "", wsName: "Braga" as string | undefined }));

vi.mock("@/lib/csv", async (orig) => ({ ...(await orig<typeof import("@/lib/csv")>()), downloadCsv: h.download }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(h.search) }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "https://api.test" }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Putri Anggraini", avatarUrl: null, role: h.role } }) }));
vi.mock("@/context/WorkspaceContext", () => ({ useWorkspace: () => ({ activeWorkspace: { id: "ws-1", name: h.wsName, role: h.role, allGroups: h.allGroups, approvalRequired: true }, loading: false }) }));
vi.mock("@/components/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
// recharts measures the screen, which jsdom has none of: the chart's own numbers are tested in lib/analytics-overview.test.ts
vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div data-testid="chart">{children}</div>;
  return { ResponsiveContainer: Pass, LineChart: Pass, AreaChart: Pass, Area: () => null, Line: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null };
});

import { AnalyticsPage } from "./AnalyticsPage";

const content = (n: number, patch = {}) => ({ id: `p${n}`, title: `Content ${n}`, pillar: "Educational", category: "Tips / How To", format: "Carousel · 4 slides", channels: "Both" as const, engagement: 400 - n * 10, views: 5000 - n * 100, ...patch });

const overview = (patch: Partial<ApiOverview> = {}): ApiOverview => ({
  month: { key: "2026-12", label: "Dec 2026", running: true },
  platform: "all",
  compare: { label: "1–18 Nov" },
  months: [{ key: "2026-12", label: "Dec 2026" }, { key: "2026-11", label: "Nov 2026" }],
  sync: { lastSyncedAt: "2026-12-14T19:00:00.000Z", platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "expiring", daysLeft: 6, accounts: 1 }] },
  cards: {
    views: { total: 33610, byPlatform: { instagram: 14520, linkedin: 19090 }, change: 12 },
    engagement: { total: 2616, byPlatform: { instagram: 1256, linkedin: 1360 }, change: -8 },
    engagementRate: { total: null, byPlatform: { instagram: 9.8, linkedin: 8.5 } },
    followers: { total: 298, byPlatform: { instagram: 112, linkedin: 186 }, change: null },
    posts: { total: 8, both: 6, one: 2, byPlatform: { instagram: 7, linkedin: 7 }, delta: -1 },
  },
  noDataPosts: 0,
  daily: { days: [{ day: "2026-12-01", instagram: 100, linkedin: 50 }, { day: "2026-12-02", instagram: null, linkedin: 60 }], updatingFrom: "2026-12-02" },
  top: [content(1), content(2)],
  bottom: [content(7), content(8)],
  ...patch,
});

const ok = (o: ApiOverview) => h.apiFetch.mockResolvedValue(o);
const card = (name: string) => screen.getByRole("article", { name });

beforeEach(() => { h.apiFetch.mockReset(); h.download.mockReset(); h.search = ""; window.history.replaceState(null, "", "/analytics"); h.role = "member"; h.allGroups = true; h.wsName = "Braga"; });
afterEach(cleanup);

describe("the page", () => {
  it("asks for this month and all platforms, then shows the five cards with their numbers", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    expect(await screen.findByRole("heading", { name: "Analytics", level: 1 })).toBeTruthy();
    expect(h.apiFetch).toHaveBeenCalledWith("/analytics/overview?platform=all");
    expect(within(card("Total views")).getByText("33,610")).toBeTruthy();
    expect(within(card("Total views")).getByText(/Instagram/).textContent).toContain("14,520");
    expect(within(card("Total views")).getByText("vs 1–18 Nov")).toBeTruthy();
    expect(within(card("Total engagement")).getByText("2,616")).toBeTruthy();
    expect(within(card("New followers")).getByText("+298")).toBeTruthy();
    expect(within(card("Posts published")).getByText("8")).toBeTruthy();
    expect(within(card("Posts published")).getByText(/On both platforms/).textContent).toContain("6");
  });

  it("the subtitle names the workspace (design 8.1)", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    expect(await screen.findByText("Performance of Braga's Instagram and LinkedIn content for the selected period.")).toBeTruthy();
  });

  it("another tab keeps its own subtitle, without the workspace's name", async () => {
    h.search = "tab=posts";
    h.apiFetch.mockResolvedValue({ month: { key: "2026-12", label: "Dec 2026", running: true }, platform: "all", months: [{ key: "2026-12", label: "Dec 2026" }], contents: [] });
    render(<AnalyticsPage />);
    expect(await screen.findByText("One row per content. Open a row to see the numbers per platform.")).toBeTruthy();
    expect(screen.queryByText(/Braga's/)).toBeNull();
  });

  it("without a workspace name the subtitle still reads well", async () => {
    h.wsName = undefined;
    ok(overview());
    render(<AnalyticsPage />);
    expect(await screen.findByText("Performance of Instagram and LinkedIn content for the selected period.")).toBeTruthy();
  });

  it("with both platforms the rate card says it is per platform and shows each; the number is not combined", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    const rate = await waitFor(() => card("Engagement rate"));
    expect(within(rate).getByText("Per platform")).toBeTruthy();
    expect(rate.textContent).toContain("9.8%");
    expect(rate.textContent).toContain("8.5%");
  });

  it("a figure with nothing to compare with shows a dash, not a percent; a drop reads as down", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    const followers = await waitFor(() => card("New followers"));
    expect(followers.textContent).toContain("–");
    expect(card("Total engagement").textContent).toContain("Down 8%");
    expect(card("Total views").textContent).toContain("Up 12%");
    expect(card("Posts published").textContent).toContain("1 post");
  });
});

describe("the tabs and the controls", () => {
  it("Overview, Posts, Pillar & format, Mirroring and Audience are the open tabs; there is no Consistency tab", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("heading", { name: "Analytics", level: 1 });
    const tabs = screen.getByRole("tablist", { name: "Analytics sections" });
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Overview", "Posts", "Pillar & format", "Mirroring", "Audience"]);
    expect(within(tabs).getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe("true");
    expect((within(tabs).getByRole("tab", { name: "Posts" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(tabs).getByRole("tab", { name: "Pillar & format" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(tabs).getByRole("tab", { name: "Mirroring" }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(tabs).getByRole("tab", { name: "Audience" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/consistency/i)).toBeNull();
    expect(screen.queryByText("Soon")).toBeNull();
  });

  it("has no Workspace or Marketer filter", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("heading", { name: "Analytics", level: 1 });
    expect(screen.queryByText(/Workspace:/)).toBeNull();
    expect(screen.queryByText(/Marketer/)).toBeNull();
  });

  it("picking a platform asks again with it and the cards follow the answer; the month picker asks for that month", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("heading", { name: "Analytics", level: 1 });
    h.apiFetch.mockResolvedValue(overview({
      platform: "linkedin",
      cards: { ...overview().cards, views: { total: 19090, byPlatform: { linkedin: 19090 }, change: 3 }, engagementRate: { total: 8.5, byPlatform: { linkedin: 8.5 } }, posts: { total: 7, both: null, one: null, byPlatform: { linkedin: 7 }, delta: 0 } },
    }));
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    await waitFor(() => expect(h.apiFetch).toHaveBeenLastCalledWith("/analytics/overview?platform=linkedin"));
    await waitFor(() => expect(within(card("Total views")).getAllByText("19,090").length).toBeGreaterThan(0));
    expect(within(card("Total views")).queryByText(/Instagram/)).toBeNull(); // the other platform is not listed
    expect(card("Engagement rate").querySelector("p.type-display-m-6")?.textContent).toBe("8.5%"); // one platform: one big number
    expect(within(card("Engagement rate")).queryByText("Per platform")).toBeNull();
    expect(within(card("Posts published")).queryByText(/On both platforms/)).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-11");
    await waitFor(() => expect(h.apiFetch).toHaveBeenLastCalledWith("/analytics/overview?platform=linkedin&month=2026-11"));
  });
});

describe("the export", () => {
  it("saves what is on the screen as lilt-analytics-<month>.csv", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await user.click(await screen.findByRole("button", { name: "Export" }));
    expect(h.download).toHaveBeenCalledTimes(1);
    const [name, csv] = h.download.mock.calls[0] as [string, string];
    expect(name).toBe("lilt-analytics-2026-12.csv");
    expect(csv).toContain('"Views",14520,19090,33610,12');
    expect(csv).toContain('"Top 5 contents"');
  });

  it("follows the filter: with LinkedIn picked the file is the LinkedIn answer", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("article", { name: "Total views" });
    h.apiFetch.mockResolvedValue(overview({ platform: "linkedin", cards: { ...overview().cards, views: { total: 19090, byPlatform: { linkedin: 19090 }, change: 3 } } }));
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    await waitFor(() => expect(within(card("Total views")).queryByText(/Instagram/)).toBeNull());
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(h.download.mock.calls[0]![1]).toContain('"Platform","LinkedIn"');
  });

  it("is off while there is nothing to save: loading, an error, or an empty month", async () => {
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    const first = render(<AnalyticsPage />);
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
    first.unmount();

    h.apiFetch.mockRejectedValue(new Error("The server is not answering."));
    const second = render(<AnalyticsPage />);
    await screen.findByText("We couldn't load your analytics");
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
    second.unmount();

    ok(overview({
      cards: { ...overview().cards, views: { total: null, byPlatform: {}, change: null }, engagement: { total: null, byPlatform: {}, change: null }, followers: { total: null, byPlatform: {}, change: null }, posts: { total: 0, both: 0, one: 0, byPlatform: {}, delta: 0 } },
      daily: { days: [{ day: "2026-12-01", instagram: null, linkedin: null }], updatingFrom: null }, top: [], bottom: [],
    }));
    render(<AnalyticsPage />);
    await screen.findByText("No numbers for Dec 2026 yet");
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("is off while new numbers load, so an old answer is never saved under the new filter", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("article", { name: "Total views" });
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("a request that fails", () => {
  it("never leaves the numbers of the old question under the new filter: only the error and Try again stay", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("article", { name: "Total views" });
    h.apiFetch.mockRejectedValue(new Error("The server is not answering."));
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ }));
    expect(await screen.findByText("We couldn't load your analytics")).toBeTruthy();
    expect(screen.queryByRole("article", { name: "Total views" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Views per day" })).toBeNull();
    expect(screen.getByRole("radio", { name: /LinkedIn/ }).getAttribute("aria-checked")).toBe("true"); // the controls stay, so the person can pick again
  });
});

describe("the platform switch", () => {
  it("clicking the platform already picked keeps it, and never asks with an empty platform", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("article", { name: "Total views" });
    await user.click(screen.getByRole("radio", { name: "All platforms" }));
    expect(screen.getByRole("radio", { name: "All platforms" }).getAttribute("aria-checked")).toBe("true");
    for (const [url] of h.apiFetch.mock.calls) expect(url).toBe("/analytics/overview?platform=all");
  });
});

describe("the period picker", () => {
  afterEach(() => vi.useRealTimers());

  it("before any answer it shows the month we are in, and cannot be opened (there is nothing to pick from yet)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T05:00:00Z"));
    h.apiFetch.mockRejectedValue(new Error("Internal Server Error"));
    render(<AnalyticsPage />);
    await screen.findByText("We couldn't load your analytics");
    const period = screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement;
    expect(period.value).toBe("2026-12");
    expect(period.selectedOptions[0]?.textContent).toBe("Dec 2026");
    expect(period.disabled).toBe(true);
  });

  it("after a failed request the months it already knew stay, so the person can pick another one", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("article", { name: "Total views" });
    h.apiFetch.mockRejectedValue(new Error("Internal Server Error"));
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-11");
    await screen.findByText("We couldn't load your analytics");
    const period = screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement;
    expect(period.disabled).toBe(false);
    expect(period.value).toBe("2026-11");
    expect([...period.options].map((o) => o.value)).toEqual(["2026-12", "2026-11"]);
  });
});

describe("while the new numbers load", () => {
  it("the old ones are dimmed and the period picker shows the month just chosen, not the old one", async () => {
    const user = userEvent.setup();
    ok(overview());
    render(<AnalyticsPage />);
    await screen.findByRole("article", { name: "Total views" });
    expect(screen.getByRole("article", { name: "Total views" }).closest("[aria-busy]")?.getAttribute("aria-busy")).toBe("false");
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    await user.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-11");
    const busy = screen.getByRole("article", { name: "Total views" }).closest("[aria-busy]") as HTMLElement;
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.className).toContain("opacity-60");
    expect((screen.getByRole("combobox", { name: "Period" }) as HTMLSelectElement).value).toBe("2026-11");
  });
});

describe("answers that arrive late", () => {
  it("an answer to an older question never replaces the answer to the newer one", async () => {
    const user = userEvent.setup();
    let late: (o: ApiOverview) => void = () => {};
    h.apiFetch.mockImplementationOnce(() => Promise.resolve(overview())).mockImplementationOnce(() => new Promise<ApiOverview>((r) => { late = r; }));
    render(<AnalyticsPage />);
    await screen.findByRole("article", { name: "Total views" });
    await user.click(screen.getByRole("radio", { name: /Instagram/ })); // slow answer, still on its way
    h.apiFetch.mockResolvedValue(overview({ platform: "linkedin", cards: { ...overview().cards, views: { total: 777, byPlatform: { linkedin: 777 }, change: null } } }));
    await user.click(screen.getByRole("radio", { name: /LinkedIn/ })); // the person moved on
    await waitFor(() => expect(within(card("Total views")).getAllByText("777").length).toBeGreaterThan(0));
    late(overview({ platform: "instagram", cards: { ...overview().cards, views: { total: 111, byPlatform: { instagram: 111 }, change: null } } })); // the old answer arrives last
    await new Promise((r) => setTimeout(r, 20));
    expect(within(card("Total views")).queryByText("111")).toBeNull();
    expect(within(card("Total views")).getAllByText("777").length).toBeGreaterThan(0);
  });
});

describe("the sync banner", () => {
  it("shows when it last synced and each platform; a platform that needs the person has a button to the connect trip", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    const banner = await screen.findByRole("region", { name: "Data sync" });
    expect(banner.textContent).toContain("Last synced 15 Dec 2026, 02:00");
    expect(banner.textContent).toContain("Instagram connected");
    expect(banner.textContent).toContain("LinkedIn · access expires in 6 days");
    const reconnect = within(banner).getByRole("link", { name: "Reconnect LinkedIn" });
    expect(reconnect.getAttribute("href")).toContain("/auth/linkedin/org");
    expect(within(banner).queryByRole("link", { name: /Reconnect Instagram/ })).toBeNull();
  });

  it("a platform that is not connected has Connect, which goes to the Platform tab of Settings", async () => {
    ok(overview({ sync: { lastSyncedAt: null, platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "not_connected", daysLeft: null, accounts: 0 }] } }));
    render(<AnalyticsPage />);
    const banner = await screen.findByRole("region", { name: "Data sync" });
    expect(banner.textContent).toContain("Not synced yet");
    expect(within(banner).getByRole("link", { name: "Connect LinkedIn" }).getAttribute("href")).toBe("/settings?tab=platform");
  });

  it("a personal LinkedIn profile is named as such, with Connect a Company Page to the Platform tab of Settings", async () => {
    ok(overview({ sync: { lastSyncedAt: null, platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "personal", daysLeft: null, accounts: 0 }] } }));
    render(<AnalyticsPage />);
    const banner = await screen.findByRole("region", { name: "Data sync" });
    expect(banner.textContent).toContain("LinkedIn · personal profile, stats need a Company Page");
    expect(banner.textContent).not.toContain("not connected");
    expect(within(banner).getAllByRole("link")).toHaveLength(1);
    expect(within(banner).getByRole("link", { name: "Connect a Company Page" }).getAttribute("href")).toBe("/settings?tab=platform");
  });

  it("when every platform is connected and healthy there is no banner at all: it only appears when an account needs the person", async () => {
    ok(overview({ sync: { lastSyncedAt: "2026-12-15T19:00:00Z", platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "connected", daysLeft: null, accounts: 1 }] } }));
    render(<AnalyticsPage />);
    expect(await screen.findByRole("article", { name: "Total views" })).toBeTruthy(); // the page is there
    expect(screen.queryByRole("region", { name: "Data sync" })).toBeNull();
    expect(screen.queryByText(/Last synced/)).toBeNull();
  });

  it.each([
    ["not_connected", "LinkedIn not connected"],
    ["reconnect", "LinkedIn · reconnect needed"],
    ["expiring", "LinkedIn · access expires in 3 days"],
    ["personal", "LinkedIn · personal profile, stats need a Company Page"],
  ] as const)("one platform that is %s brings the banner back, with the connected one beside it", async (status, text) => {
    ok(overview({ sync: { lastSyncedAt: "2026-12-15T19:00:00Z", platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status, daysLeft: 3, accounts: status === "not_connected" || status === "personal" ? 0 : 1 }] } }));
    render(<AnalyticsPage />);
    const banner = await screen.findByRole("region", { name: "Data sync" });
    expect(banner.textContent).toContain(text);
    expect(banner.textContent).toContain("Instagram connected");
  });

  it("someone who cannot manage accounts sees the state but no button", async () => {
    h.role = "member"; h.allGroups = false;
    ok(overview());
    render(<AnalyticsPage />);
    const banner = await screen.findByRole("region", { name: "Data sync" });
    expect(banner.textContent).toContain("LinkedIn · access expires in 6 days");
    expect(within(banner).queryByRole("link")).toBeNull();
  });
});

describe("the lists", () => {
  it("Top and Bottom 5 link each content to its post in the Content List", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    const top = await screen.findByRole("region", { name: "Top 5 contents" });
    const row = within(top).getByRole("link", { name: /Content 1/ });
    expect(row.getAttribute("href")).toBe("/jobs?open=p1");
    expect(row.textContent).toContain("390 eng.");
    expect(row.textContent).toContain("4,900 views");
    expect(within(row).getByText("Educational")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Bottom 5 contents" })).getAllByRole("link")).toHaveLength(2);
  });

  it("with no Bottom list from the server (six contents or fewer) the section is not drawn", async () => {
    ok(overview({ bottom: [] }));
    render(<AnalyticsPage />);
    await screen.findByRole("region", { name: "Top 5 contents" });
    expect(screen.queryByRole("region", { name: "Bottom 5 contents" })).toBeNull();
  });
});

describe("the chart", () => {
  it("is described for a screen reader, and says the numbers are the whole account's, not the posts'", async () => {
    ok(overview());
    render(<AnalyticsPage />);
    const chart = await screen.findByRole("img", { name: /Daily views, Dec 2026, Instagram and LinkedIn/ });
    expect(chart).toBeTruthy();
    const section = screen.getByRole("region", { name: "Views per day" });
    expect(section.textContent).toContain("not the sum of the posts below");
    expect(section.textContent).toContain("Dashed days are still being updated");
    expect(section.textContent).toContain("Instagram views");
    expect(section.textContent).toContain("LinkedIn impressions");
  });

  it("with one platform picked only that platform is in the legend", async () => {
    ok(overview({ platform: "instagram" }));
    const user = userEvent.setup();
    render(<AnalyticsPage />);
    await screen.findByRole("region", { name: "Views per day" });
    await user.click(screen.getByRole("radio", { name: /Instagram/ }));
    await waitFor(() => expect(screen.getByRole("region", { name: "Views per day" }).textContent).not.toContain("LinkedIn impressions"));
  });
});

describe("what is not there", () => {
  it("nothing published and no numbers: one clear message instead of zeroes", async () => {
    ok(overview({
      cards: { ...overview().cards, views: { total: null, byPlatform: {}, change: null }, engagement: { total: null, byPlatform: {}, change: null }, followers: { total: null, byPlatform: {}, change: null }, posts: { total: 0, both: 0, one: 0, byPlatform: {}, delta: 0 } },
      daily: { days: [{ day: "2026-12-01", instagram: null, linkedin: null }], updatingFrom: null }, top: [], bottom: [],
    }));
    render(<AnalyticsPage />);
    expect(await screen.findByText("No numbers for Dec 2026 yet")).toBeTruthy();
    expect(screen.queryByRole("article", { name: "Total views" })).toBeNull();
    expect(screen.getByRole("region", { name: "Data sync" })).toBeTruthy(); // the banner stays: it is how the person finds out why
  });

  it("posts that have no numbers yet are said so, above the cards", async () => {
    ok(overview({ noDataPosts: 2 }));
    render(<AnalyticsPage />);
    expect(await screen.findByText("2 posts have no numbers yet")).toBeTruthy();
    ok(overview({ noDataPosts: 1 }));
  });

  it("a failed request shows the reason with Try again, which asks again", async () => {
    const user = userEvent.setup();
    h.apiFetch.mockRejectedValueOnce(new Error("The server is not answering."));
    render(<AnalyticsPage />);
    expect(await screen.findByText("We couldn't load your analytics")).toBeTruthy();
    expect(screen.getByText(/The server is not answering/)).toBeTruthy();
    ok(overview());
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("article", { name: "Total views" })).toBeTruthy();
    expect(screen.queryByText("We couldn't load your analytics")).toBeNull();
  });

  it("while the first answer is on its way there is a loading state, never zeroes", () => {
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    render(<AnalyticsPage />);
    expect(screen.getByLabelText("Loading analytics")).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
  });
});
