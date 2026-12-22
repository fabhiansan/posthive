// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApiAudience, CardRow } from "@/lib/analytics-audience";

const h = vi.hoisted(() => ({ apiFetch: vi.fn(), download: vi.fn(), role: "owner", allGroups: true, search: "tab=audience" }));

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(h.search) }));
vi.mock("@/lib/csv", async (orig) => ({ ...(await orig<typeof import("@/lib/csv")>()), downloadCsv: h.download }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "https://api.test" }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Putri Anggraini", avatarUrl: null, role: h.role } }) }));
vi.mock("@/context/WorkspaceContext", () => ({ useWorkspace: () => ({ activeWorkspace: { id: "ws-1", role: h.role, allGroups: h.allGroups, approvalRequired: true }, loading: false }) }));
vi.mock("@/components/notifications/NotificationBell", () => ({ NotificationBell: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  // the bars are drawn as a list of their values, so a test can see what each day got
  const BarChart = ({ data, children }: { data: Array<Record<string, unknown>>; children?: React.ReactNode }) => (
    <div>
      <ol aria-label="bars">{data.map((d) => <li key={String(d.day)}>{`${d.label}: ${d.instagram ?? "none"}/${d.linkedin ?? "none"}`}</li>)}</ol>
      {children}
    </div>
  );
  return { ResponsiveContainer: Pass, BarChart, Bar: () => null, LineChart: Pass, AreaChart: Pass, Area: () => null, Line: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null };
});

import { AnalyticsPage } from "./AnalyticsPage";

const row = (key: string, label: string, share: number, target = false): CardRow => ({ key, label, share, target });
const ind = (n: number) => `urn:li:industry:${n}`;
const answer = (patch: Partial<ApiAudience> = {}): ApiAudience => ({
  month: { key: "2026-11", label: "Nov 2026", running: false },
  months: [{ key: "2026-12", label: "Dec 2026" }, { key: "2026-11", label: "Nov 2026" }],
  sync: { lastSyncedAt: "2026-11-30T05:00:00Z", platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "connected", daysLeft: null, accounts: 1 }] },
  readable: { instagram: true, linkedin: true },
  daily: { days: [{ day: "2026-11-01", instagram: 4, linkedin: 6 }, { day: "2026-11-02", instagram: null, linkedin: 0 }] },
  followers: { instagram: { now: 3532, gained: 112 }, linkedin: { now: 3066, gained: 186 } },
  linkedin: {
    asOf: "2026-11-30T00:00:00Z",
    facets: {
      industry: [row(ind(56), "Mining", 28, true), row(ind(4), "Farming", 15, true), row(ind(48), "Construction", 9), row("other", "Other", 48)],
      seniority: [row("urn:li:seniority:5", "Manager", 24, true), row("urn:li:seniority:3", "Entry-level", 21)],
      function: [row("urn:li:function:18", "Operations", 26)],
      companySize: [row("SIZE_2_TO_10", "2–10", 22)],
      country: [],
    },
    targetFit: { share: 53, industries: ["Mining", "Farming"] },
  },
  instagram: {
    asOf: "2026-11-29T00:00:00Z",
    facets: { city: [row("Jakarta, Jakarta", "Jakarta", 31)], age: [row("25-34", "25–34", 46)], gender: [row("M", "Men", 64), row("F", "Women", 35)], country: [row("ID", "Indonesia", 92)] },
  },
  targets: { industries: [ind(56), ind(4)], seniorities: ["urn:li:seniority:5"] },
  targetChoices: { industries: [{ key: ind(56), label: "Mining" }, { key: ind(4), label: "Farming" }, { key: ind(48), label: "Construction" }], seniorities: [{ key: "urn:li:seniority:5", label: "Manager" }] },
  ...patch,
});

const serve = (a: ApiAudience = answer()) => h.apiFetch.mockImplementation(async (url: string, init?: { method?: string }) => {
  if (init?.method === "PUT") return { targets: null };
  if (url.startsWith("/analytics/audience")) return a;
  return { month: { key: "2026-12", label: "Dec 2026", running: true }, platform: "all", months: [{ key: "2026-12", label: "Dec 2026" }], contents: [] };
});
const asked = () => h.apiFetch.mock.calls.map((c) => c[0] as string);
const open = async () => { render(<AnalyticsPage />); await screen.findByRole("region", { name: "New followers per day" }); };
const card = (name: string, inside?: HTMLElement) => (inside ? within(inside) : screen).getByRole("region", { name });
const rowsOf = (el: HTMLElement) => within(el).getAllByRole("listitem").map((li) => li.textContent);

beforeEach(() => { h.apiFetch.mockReset(); h.download.mockReset(); h.role = "owner"; h.allGroups = true; h.search = "tab=audience"; });
afterEach(cleanup);

describe("the page", () => {
  it("is the Audience tab: its title, its own question, and no platform switch", async () => {
    serve();
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Audience" })).toBeTruthy();
    expect(screen.getByText("Follower growth and who your followers are.")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Audience" }).getAttribute("aria-selected")).toBe("true");
    expect(asked().some((u) => u.startsWith("/analytics/audience"))).toBe(true);
    expect(screen.queryByRole("radio", { name: "All platforms" })).toBeNull();
  });

  it("Export saves lilt-audience-<month>.csv with the whole tab", async () => {
    serve();
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(h.download).toHaveBeenCalledTimes(1);
    expect(h.download.mock.calls[0]![0]).toBe("lilt-audience-2026-11.csv");
    const csv = h.download.mock.calls[0]![1] as string;
    expect(csv).toContain('"Industry","Mining",28,"Yes"');
    expect(csv).toContain('"Instagram",3532,112');
  });

  it("Export is off with nothing to save, and while another month loads", async () => {
    const a = answer();
    serve(answer({
      daily: { days: [{ day: "2026-11-01", instagram: null, linkedin: null }] },
      followers: { instagram: { now: null, gained: null }, linkedin: { now: null, gained: null } },
      linkedin: { asOf: null, facets: { industry: [], seniority: [], function: [], companySize: [], country: [] }, targetFit: null },
      instagram: { asOf: null, facets: { city: [], age: [], gender: [], country: [] } },
    }));
    await open();
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    serve(a);
    await open();
    expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(false);
    h.apiFetch.mockReturnValue(new Promise(() => {}));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-12");
    await waitFor(() => expect((screen.getByRole("button", { name: "Export" }) as HTMLButtonElement).disabled).toBe(true));
  });

  it("picking a month asks for it; a year to date from the Pillar tab asks for this month", async () => {
    serve();
    await open();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Period" }), "2026-12");
    await waitFor(() => expect(asked().at(-1)).toContain("month=2026-12"));
    cleanup();
    h.apiFetch.mockClear();
    h.search = "tab=audience&month=ytd";
    await open();
    expect(asked().find((u) => u.startsWith("/analytics/audience"))).not.toContain("month=");
  });

  it("the sync banner shows when an account needs the person", async () => {
    serve(answer({ sync: { lastSyncedAt: null, platforms: [{ platform: "instagram", status: "connected", daysLeft: null, accounts: 1 }, { platform: "linkedin", status: "personal", daysLeft: null, accounts: 0 }] } }));
    await open();
    expect(card("Data sync").textContent).toContain("personal profile");
  });
});

describe("followers", () => {
  it("a bar per day of the month, both platforms; a day with nothing is no bar; the legend names both", async () => {
    serve();
    await open();
    const chart = card("New followers per day");
    expect(within(chart).getByText("Daily follower gain by platform · Nov 2026")).toBeTruthy();
    expect(rowsOf(within(chart).getByRole("list", { name: "bars" }))).toEqual(["1 Nov: 4/6", "2 Nov: none/0"]);
    expect(chart.textContent).toContain("Instagram followers");
    expect(chart.textContent).toContain("LinkedIn Company Page followers");
  });

  it("each platform's followers now, with the month's new ones; none stored is a dash and no chip", async () => {
    serve(answer({ followers: { instagram: { now: 3532, gained: 112 }, linkedin: { now: null, gained: null } } }));
    await open();
    expect(card("Instagram followers").textContent).toBe("Instagram followers3,532+112 this period");
    expect(card("LinkedIn followers").textContent).toBe("LinkedIn followers–");
  });
});

describe("the target market", () => {
  it("the share of LinkedIn followers in the target industries, named", async () => {
    serve();
    await open();
    const target = card("Target-market fit");
    expect(target.textContent).toContain("53%");
    expect(target.textContent).toContain("of followers work in Mining or Farming");
  });

  it("no target yet says so", async () => {
    serve(answer({ linkedin: { ...answer().linkedin, targetFit: null }, targets: null }));
    await open();
    expect(card("Target-market fit").textContent).toContain("No target market yet");
  });

  it("a target with no LinkedIn industries read yet waits for the sync", async () => {
    serve(answer({ linkedin: { ...answer().linkedin, targetFit: { share: null, industries: [] } } }));
    await open();
    expect(card("Target-market fit").textContent).toContain("Shown after the first LinkedIn sync.");
  });

  it.each([["member"], ["designer"]])("%s reads it and cannot edit it", async (role) => {
    h.role = role;
    serve();
    await open();
    expect(within(card("Target-market fit")).queryByRole("button", { name: "Edit target market" })).toBeNull();
  });

  it("an owner edits it: the choices LinkedIn gave, the saved ones ticked; Save sends the codes and the page asks again", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    await user.click(within(card("Target-market fit")).getByRole("button", { name: "Edit target market" }));
    const dialog = screen.getByRole("dialog", { name: "Edit target market" });
    const box = (name: string) => within(dialog).getByRole("checkbox", { name });
    expect(box("Mining").getAttribute("aria-checked")).toBe("true");
    expect(box("Construction").getAttribute("aria-checked")).toBe("false");
    await user.click(box("Construction"));
    await user.click(box("Farming"));
    const before = h.apiFetch.mock.calls.length;
    await user.click(within(dialog).getByRole("button", { name: "Save target" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const put = h.apiFetch.mock.calls.find((c) => c[1]?.method === "PUT")!;
    expect(put[0]).toBe("/analytics/audience-targets");
    expect(JSON.parse(put[1].body)).toEqual({ targets: { industries: [ind(56), ind(48)], seniorities: ["urn:li:seniority:5"] } });
    await waitFor(() => expect(h.apiFetch.mock.calls.slice(before).some((c) => String(c[0]).startsWith("/analytics/audience?") || c[0] === "/analytics/audience")).toBe(true));
  });

  it("Clear target sends none; a refusal stays in the dialog", async () => {
    const user = userEvent.setup();
    serve();
    await open();
    await user.click(within(card("Target-market fit")).getByRole("button", { name: "Edit target market" }));
    h.apiFetch.mockImplementationOnce(async () => { throw new Error("Only workspace owners and admins can perform this action."); });
    await user.click(screen.getByRole("button", { name: "Clear target" }));
    expect(await within(screen.getByRole("dialog")).findByText("Only workspace owners and admins can perform this action.")).toBeTruthy();
    expect(JSON.parse(h.apiFetch.mock.calls.at(-1)![1].body)).toEqual({ targets: null });
  });

  it("before the first LinkedIn sync there is nothing to pick: the button is off and says why", async () => {
    serve(answer({ targetChoices: { industries: [], seniorities: [] } }));
    await open();
    const target = card("Target-market fit");
    expect((within(target).getByRole("button", { name: "Edit target market" }) as HTMLButtonElement).disabled).toBe(true);
    expect(target.textContent).toContain("Available after the first LinkedIn sync");
  });
});

describe("who the followers are", () => {
  it("LinkedIn's five cards and Instagram's four, with the note and the date they were read", async () => {
    serve();
    await open();
    const li = card("LinkedIn followers demographics");
    expect(li.textContent).toContain("Demographics cover all followers, not the viewers of one post. Shown as of 30 Nov 2026.");
    expect(within(li).getAllByRole("heading", { level: 3 }).map((x) => x.textContent)).toEqual(["Industry", "Seniority", "Job function", "Company size", "Country"]);
    const ig = card("Instagram followers demographics");
    expect(ig.textContent).toContain("Demographics are available once the account has at least 100 followers. Shown as of 29 Nov 2026.");
    expect(within(ig).getAllByRole("heading", { level: 3 }).map((x) => x.textContent)).toEqual(["City", "Age group", "Gender", "Country"]);
  });

  it("a card's rows with their share; a target is marked; an empty breakdown says it is not there yet", async () => {
    serve();
    await open();
    expect(rowsOf(card("Industry"))).toEqual(["MiningTarget28%", "FarmingTarget15%", "Construction9%", "Other48%"]);
    expect(rowsOf(card("Seniority"))).toEqual(["ManagerTarget24%", "Entry-level21%"]);
    const linkedinCountry = screen.getAllByRole("region", { name: "Country" })[0]!;
    expect(linkedinCountry.textContent).toContain("Not available yet");
  });

  it("never synced: the empty cards say so", async () => {
    const a = answer();
    serve(answer({ sync: { ...a.sync, lastSyncedAt: null } }));
    await open();
    expect(screen.getAllByRole("region", { name: "Country" })[0]!.textContent).toContain("Not synced yet");
  });

  it("a personal LinkedIn profile: no cards, the reason, and a way to connect a Company Page for those who manage accounts", async () => {
    serve(answer({ readable: { instagram: true, linkedin: false } }));
    await open();
    expect(screen.queryByRole("region", { name: "Industry" })).toBeNull();
    expect(screen.getByText("LinkedIn shares who your followers are for a Company Page only.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Connect a Company Page" }).getAttribute("href")).toBe("/settings?tab=platform");
  });

  it("no Instagram account: the reason and a way to connect one", async () => {
    serve(answer({ readable: { instagram: false, linkedin: true } }));
    await open();
    expect(screen.queryByRole("region", { name: "City" })).toBeNull();
    expect(screen.getByRole("link", { name: "Connect Instagram" }).getAttribute("href")).toBe("/settings?tab=platform");
  });

  it("Marketing limited to some groups does not manage accounts: the reason, no button", async () => {
    h.role = "member";
    h.allGroups = false;
    serve(answer({ readable: { instagram: false, linkedin: false } }));
    await open();
    expect(screen.getByText("LinkedIn shares who your followers are for a Company Page only.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Connect/ })).toBeNull();
  });
});
