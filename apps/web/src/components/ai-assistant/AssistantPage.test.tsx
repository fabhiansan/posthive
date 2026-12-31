// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DraftCreationResult, PlanContext, PlanDetail, PlanItem, RevisionView } from "@/lib/planQuarter";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "https://api.test" }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1", name: "Putri Anggraini", avatarUrl: null, role: "member" } }) }));
vi.mock("@/components/dashboard/Topbar", () => ({ TopbarActions: () => null }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { AssistantPage } from "./AssistantPage";

const BRAND = { brandDescription: "", targetAudience: "", tone: "", keyMessages: "" };

const context = (patch: Partial<PlanContext> = {}): PlanContext => ({
  canView: true,
  canManage: true,
  workspace: { id: "ws-1", name: "Bhumi" },
  quarter: { current: "2027-Q1", options: ["2027-Q1", "2027-Q2"], suggested: "2027-Q1" },
  platforms: [
    { platform: "linkedin", label: "LinkedIn", accounts: [{ id: "a1", displayName: "Bhumi Warih", platform: "linkedin" }, { id: "a2", displayName: "Bhumi Labs", platform: "linkedin" }] },
    { platform: "instagram", label: "Instagram", accounts: [{ id: "a3", displayName: "bhumi.ig", platform: "instagram" }] },
  ],
  templates: [
    { id: "t1", name: "Blog Post", pillar: "Educational", category: "Blog Post", format: "single", platforms: ["linkedin"] },
    { id: "t2", name: "Story Cards", pillar: "Educational", category: "Blog Post", format: "carousel", platforms: ["linkedin"] },
  ],
  suggestedDefaults: { quarter: "2027-Q1", platforms: [], accountsByPlatform: {}, postsPerWeek: null, frequencyScope: null, objective: null, contentLanguage: "en", brandContext: BRAND },
  frequency: { min: 1, max: 7 },
  ...patch,
});

const base = { id: "p1", quarter: null, period: null, brandContext: null, distributionExplanation: null, version: 1, items: [], pendingRevision: null, revisions: [], createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
const message = (id: string, role: "assistant" | "user", content: string) => ({ id, role, content, createdAt: "2026-12-01T03:00:00Z" });

const collecting = (patch: Partial<PlanDetail["draftSettings"]> = {}): PlanDetail => ({
  ...base,
  status: "collecting",
  confirmedSettings: null,
  messages: [message("m1", "assistant", "Hi! Which quarter are we planning?")],
  draftSettings: { quarter: "2027-Q1", platforms: ["linkedin"], accountsByPlatform: { linkedin: ["a1"] }, postsPerWeek: 2, frequencyScope: null, objective: null, contentLanguage: "en", brandContext: BRAND, suggestedFields: ["platforms", "postsPerWeek"], ...patch },
});

const item = (id: string, patch: Partial<PlanItem> = {}): PlanItem => ({
  id, plannedDate: "2027-01-05", platform: "linkedin", accountIds: ["a1"], pillar: "Educational", category: "Blog Post", title: `Post ${id}`, format: "single", keyMessage: "Why it matters",
  suggestedTemplateId: "t1", suggestedTemplate: { id: "t1", name: "Blog Post" }, lifecycleStatus: "planned", draftPostJobId: null, draftError: null, manualFields: [], orderIndex: 0, createdAt: "", updatedAt: "2026-12-01T00:00:00Z", ...patch,
});

const active = (items: PlanItem[], patch: Partial<PlanDetail> = {}): PlanDetail => ({
  ...collecting({ frequencyScope: "per_platform", objective: "Grow awareness", suggestedFields: [] }),
  status: "active",
  quarter: "2027-Q1",
  period: { start: "2027-01-01", end: "2027-03-31" },
  confirmedSettings: { quarter: "2027-Q1", periodStart: "2027-01-01", periodEnd: "2027-03-31", platforms: ["linkedin"], accountsByPlatform: { linkedin: ["a1", "a2"] }, postsPerWeek: 2, frequencyScope: "per_platform", objective: "Grow awareness", contentLanguage: "en", brandContext: BRAND },
  distributionExplanation: "Posts are spread evenly across the quarter. Not based on Analytics.",
  items,
  ...patch,
});

type Handler = (body: unknown) => unknown;
/** A fake API: handlers by "METHOD path" (the path after /plan-quarter). Every call is recorded in `calls`. */
function serve(handlers: Record<string, Handler>) {
  const calls: Array<{ key: string; body: unknown }> = [];
  h.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${path.replace("/plan-quarter", "")}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const handler = handlers[key];
    if (!handler) throw Object.assign(new Error(`unexpected ${key}`), { status: 500, data: {} });
    const out = handler(body);
    if (out instanceof Error) throw out;
    return out;
  });
  return { calls, last: (key: string) => calls.filter((c) => c.key === key).at(-1)?.body };
}
const fail = (status: number, data: Record<string, unknown>) => Object.assign(new Error("x"), { status, data });
const listOf = (p: PlanDetail) => ({ plans: [{ id: p.id, quarter: p.quarter, status: p.status, objective: null, itemCount: p.items.length, draftCreatedCount: 0, createdAt: p.createdAt, updatedAt: p.updatedAt }] });

// braces: a returned function would be run by vitest as a cleanup hook
beforeEach(() => {
  h.apiFetch.mockReset();
});
afterEach(cleanup);

describe("starting and resuming", () => {
  it("creates one collecting plan when there is none, with the chat, Suggested badges, the controls and a gated confirm", async () => {
    const api = serve({ "GET /context": () => context(), "GET /plans": () => ({ plans: [] }), "POST /plans": () => ({ plan: collecting() }) });
    render(<AssistantPage />);

    expect(await screen.findByRole("heading", { name: "AI Assistant", level: 1 })).toBeTruthy();
    expect(screen.getByText("Plan the Quarter with AI", { selector: "p" })).toBeTruthy();
    const sources = await screen.findByRole("group", { name: "Context sources" });
    expect(within(sources).getByText("Reads")).toBeTruthy();
    expect(within(sources).getByText("Pillars")).toBeTruthy();
    expect(within(sources).queryByText("Brand context")).toBeNull();
    expect(within(sources).queryByText(/Recent posts/)).toBeNull();
    expect(within(sources).queryByText("Analytics")).toBeNull();
    expect((screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement).placeholder).toBe("Ask the assistant");
    expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Hi! Which quarter are we planning?")).toBeTruthy();
    expect(api.calls.filter((c) => c.key === "POST /plans")).toHaveLength(1);

    // collapsed by default; the button sits in the chat input row beside Send, with no extra panel heading
    expect(screen.queryByRole("form", { name: "Plan settings" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Plan the Quarter with AI" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Tell me basics" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.parentElement).toBe(screen.getByRole("button", { name: "Send" }).parentElement);
    const user = userEvent.setup();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(screen.getByRole("form", { name: "Plan settings" }).parentElement?.id);
    await user.click(toggle);
    expect(screen.queryByRole("form", { name: "Plan settings" })).toBeNull();
    await user.click(toggle);
    const form = screen.getByRole("form", { name: "Plan settings" });
    expect(within(form).getByLabelText("Planning quarter")).toBeTruthy();
    expect(within(form).getByRole("button", { name: "LinkedIn", pressed: true })).toBeTruthy();
    expect(within(form).getByRole("button", { name: "Bhumi Warih", pressed: true })).toBeTruthy();
    expect(within(form).getByRole("button", { name: "2 / week", pressed: true })).toBeTruthy();
    expect(within(form).getByRole("radio", { name: "Per platform", checked: false })).toBeTruthy();
    // Platforms and the frequency were suggested by the AI: marked, in the controls and on the card
    expect(within(form).getAllByText("Suggested")).toHaveLength(2);
    const card = screen.getByRole("region", { name: "Plan settings confirmation" });
    expect(within(card).getAllByText("Suggested").length).toBeGreaterThanOrEqual(2);
    expect((within(card).getByRole("button", { name: "Confirm & Create Plan" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(card).getByText(/Still needed: frequency scope, primary objective/)).toBeTruthy();
  });

  it("shows Brand context only when the plan conversation has it, and omits unavailable sources", async () => {
    const plan = collecting({ brandContext: { ...BRAND, targetAudience: "Port teams" } });
    serve({ "GET /context": () => context(), "GET /plans": () => listOf(plan), "GET /plans/p1": () => ({ plan }) });
    render(<AssistantPage />);
    const sources = await screen.findByRole("group", { name: "Context sources" });
    expect(within(sources).getByText("Reads")).toBeTruthy();
    expect(within(sources).getByText("Brand context")).toBeTruthy();
    expect(within(sources).getByText("Pillars")).toBeTruthy();
    expect(within(sources).queryByText(/Recent posts/)).toBeNull();
    expect(within(sources).queryByText("Analytics")).toBeNull();
    expect((screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement).placeholder).toBe("Ask the assistant");
  });

  it("resumes the newest plan instead of creating one", async () => {
    const api = serve({ "GET /context": () => context(), "GET /plans": () => listOf(collecting()), "GET /plans/p1": () => ({ plan: collecting() }) });
    render(<AssistantPage />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Tell me basics" }));
    await screen.findByRole("form", { name: "Plan settings" });
    expect(api.calls.some((c) => c.key === "POST /plans")).toBe(false);
  });

  it("shows a safe message with Try again when the context cannot be loaded", async () => {
    serve({ "GET /context": () => fail(500, { error: "x".repeat(300) }), "GET /plans": () => ({ plans: [] }) });
    render(<AssistantPage />);
    expect(await screen.findByText("The AI Assistant didn't load")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("a person who may only view (Team Mode owner/admin) sees the plan with every control off and a view-only notice", async () => {
    const api = serve({ "GET /context": () => context({ canManage: false }), "GET /plans": () => listOf(collecting()), "GET /plans/p1": () => ({ plan: collecting() }) });
    render(<AssistantPage />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Tell me basics" }));
    const form = await screen.findByRole("form", { name: "Plan settings" });
    expect(screen.getAllByText(/View only — Plan the Quarter with AI is managed by Marketing in Team Mode\./).length).toBeGreaterThan(0);
    expect((within(form).getByRole("button", { name: "LinkedIn" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Confirm & Create Plan" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "New plan" })).toBeNull();
    expect(api.calls.some((c) => c.key === "POST /plans")).toBe(false);
  });

  it("a viewer with no plan to look at is told so and nothing is created", async () => {
    const api = serve({ "GET /context": () => context({ canManage: false }), "GET /plans": () => ({ plans: [] }) });
    render(<AssistantPage />);
    expect(await screen.findByText("No plan yet")).toBeTruthy();
    expect(api.calls.some((c) => c.key === "POST /plans")).toBe(false);
  });
});

describe("guided collection and confirmation", () => {
  it("saves each control through PATCH /settings, sends a chat message on Enter, and confirms into the active plan table", async () => {
    let plan = collecting();
    const done = active([item("i1"), item("i2", { plannedDate: "2027-02-10", platform: "linkedin", title: "Post i2" })]);
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "PATCH /plans/p1/settings": (b) => ({ plan: (plan = { ...plan, draftSettings: { ...plan.draftSettings, ...(b as object), suggestedFields: ["platforms"] } }) }),
      "POST /plans/p1/chat": () => ({ plan: (plan = { ...plan, messages: [...plan.messages, message("m2", "user", "Focus on ports"), message("m3", "assistant", "Noted, ports it is.")] }) }),
      "POST /plans/p1/confirm": () => ({ plan: done }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Tell me basics" }));
    const form = await screen.findByRole("form", { name: "Plan settings" });

    await user.click(within(form).getByRole("radio", { name: "Per platform" }));
    await waitFor(() => expect(api.last("PATCH /plans/p1/settings")).toEqual({ frequencyScope: "per_platform" }));
    await waitFor(() => expect(within(form).getByRole("radio", { name: "Per platform", checked: true })).toBeTruthy());

    await user.click(within(form).getByRole("button", { name: "Bhumi Labs" }));
    await waitFor(() => expect(api.last("PATCH /plans/p1/settings")).toEqual({ accountsByPlatform: { linkedin: ["a1", "a2"] } }));

    await user.type(within(form).getByLabelText("Primary objective"), "Grow awareness");
    await user.tab();
    await waitFor(() => expect(api.last("PATCH /plans/p1/settings")).toEqual({ objective: "Grow awareness" }));

    // Enter sends, Shift+Enter is a new line; the reply comes from the saved plan
    const box = screen.getByLabelText("Message to the AI Assistant");
    await user.type(box, "Focus on ports");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(api.last("POST /plans/p1/chat")).toEqual({ message: "Focus on ports" }));
    expect(await screen.findByText("Noted, ports it is.")).toBeTruthy();

    const confirm = screen.getByRole("button", { name: "Confirm & Create Plan" }) as HTMLButtonElement;
    await waitFor(() => expect(confirm.disabled).toBe(false));
    await user.click(confirm);

    // The plan is made only now, from what the card shows
    await waitFor(() => expect(api.last("POST /plans/p1/confirm")).toMatchObject({ settings: { quarter: "2027-Q1", platforms: ["linkedin"], frequencyScope: "per_platform", postsPerWeek: 2 } }));
    const table = await screen.findByRole("table", { name: "Proposed plan items" });
    expect(within(table).getByText("Post i1")).toBeTruthy();
    expect(within(table).getByText("January 2027")).toBeTruthy();
    expect(within(table).getByText("February 2027")).toBeTruthy();
    expect(screen.getByText("Posts are spread evenly across the quarter. Not based on Analytics.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Confirm & Create Plan" })).toBeNull();
  });

  it("when generation fails after confirming, the plan is re-read as confirmed and Retry plan generation finishes it", async () => {
    let plan = collecting({ frequencyScope: "per_platform", objective: "Grow", suggestedFields: [] });
    const confirmed: PlanDetail = { ...plan, status: "confirmed", confirmedSettings: active([]).confirmedSettings };
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/confirm": () => {
        plan = confirmed;
        return fail(504, { error: "boom", code: "AI_TIMEOUT" });
      },
      "POST /plans/p1/generate": () => ({ plan: active([item("i1")]) }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Confirm & Create Plan" }));
    expect((await screen.findAllByText(/didn't respond in time/)).length).toBeGreaterThan(0);
    const retry = await screen.findByRole("button", { name: "Retry plan generation" });
    expect((screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement).disabled).toBe(true);
    await user.click(retry);
    expect(await screen.findByRole("table", { name: "Proposed plan items" })).toBeTruthy();
    expect(api.calls.some((c) => c.key === "POST /plans/p1/generate")).toBe(true);
  });

  it("Confirm is enabled while values still show Suggested, sends exactly what the card shows, and keeps the badges if the server refuses", async () => {
    const suggested = collecting({ frequencyScope: "per_platform", objective: "Grow", suggestedFields: ["platforms", "postsPerWeek", "objective"] });
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(suggested),
      "GET /plans/p1": () => ({ plan: suggested }),
      "POST /plans/p1/confirm": () => fail(400, { error: "Choose at least one LinkedIn account.", code: "INVALID_REQUEST" }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    const card = await screen.findByRole("region", { name: "Plan settings confirmation" });
    const confirm = within(card).getByRole("button", { name: "Confirm & Create Plan" }) as HTMLButtonElement;
    expect(within(card).getAllByText("Suggested").length).toBeGreaterThanOrEqual(3);
    expect(confirm.disabled).toBe(false);

    await user.click(confirm);
    await waitFor(() => expect(api.last("POST /plans/p1/confirm")).toEqual({
      settings: { quarter: "2027-Q1", platforms: ["linkedin"], accountsByPlatform: { linkedin: ["a1"] }, postsPerWeek: 2, frequencyScope: "per_platform", objective: "Grow", contentLanguage: "en", brandContext: BRAND },
    }));
    // no manual edit was forced: nothing was saved before the confirm
    expect(api.calls.some((c) => c.key === "PATCH /plans/p1/settings")).toBe(false);
    // the server said no: the sentence is shown and the values stay Suggested and unconfirmed
    expect(await screen.findByText("Choose at least one LinkedIn account.")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Plan settings confirmation" })).getAllByText("Suggested").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByRole("heading", { name: "Confirm your plan settings" })).toBeTruthy();
  });

  it("Content language defaults to English, saves Bahasa Indonesia through PATCH, shows it on the card and confirms it; the labels stay English", async () => {
    let plan = collecting({ frequencyScope: "per_platform", objective: "Grow", suggestedFields: [] });
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "PATCH /plans/p1/settings": (b) => ({ plan: (plan = { ...plan, draftSettings: { ...plan.draftSettings, ...(b as object) } }) }),
      "POST /plans/p1/confirm": () => ({ plan: active([item("i1")]) }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Tell me basics" }));
    const form = await screen.findByRole("form", { name: "Plan settings" });
    const select = within(form).getByLabelText("Content language") as HTMLSelectElement;
    expect(select.value).toBe("en");
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([["en", "English"], ["id", "Bahasa Indonesia"]]);
    // every other label is untouched: no auto-translation
    for (const label of ["Planning quarter", "Primary objective", "Brand description"]) expect(within(form).getByLabelText(label)).toBeTruthy();
    const card = screen.getByRole("region", { name: "Plan settings confirmation" });
    expect(within(card).getByText("Content language")).toBeTruthy();
    expect(within(card).getByText("English")).toBeTruthy();

    await user.selectOptions(select, "id");
    await waitFor(() => expect(api.last("PATCH /plans/p1/settings")).toEqual({ contentLanguage: "id" }));
    await waitFor(() => expect((within(form).getByLabelText("Content language") as HTMLSelectElement).value).toBe("id"));
    expect(within(card).getByText("Bahasa Indonesia")).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "Confirm & Create Plan" }));
    await waitFor(() => expect(api.last("POST /plans/p1/confirm")).toMatchObject({ settings: { contentLanguage: "id", quarter: "2027-Q1" } }));
    expect(await screen.findByRole("table", { name: "Proposed plan items" })).toBeTruthy();
  });

  it("reads a plan with no stored Content language as English, and marks a suggested Bahasa Indonesia as Suggested", async () => {
    const old = collecting({ suggestedFields: [] });
    delete (old.draftSettings as { contentLanguage?: string }).contentLanguage;
    serve({ "GET /context": () => context(), "GET /plans": () => listOf(old), "GET /plans/p1": () => ({ plan: old }) });
    const user = userEvent.setup();
    const first = render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Tell me basics" }));
    expect((within(await screen.findByRole("form", { name: "Plan settings" })).getByLabelText("Content language") as HTMLSelectElement).value).toBe("en");
    first.unmount();

    const suggested = collecting({ contentLanguage: "id", suggestedFields: ["contentLanguage"] });
    serve({ "GET /context": () => context(), "GET /plans": () => listOf(suggested), "GET /plans/p1": () => ({ plan: suggested }) });
    render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Tell me basics" }));
    const form = await screen.findByRole("form", { name: "Plan settings" });
    expect((within(form).getByLabelText(/^Content language/) as HTMLSelectElement).value).toBe("id");
    expect(within(form).getAllByText("Suggested")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Plan settings confirmation" })).getByText("Bahasa Indonesia")).toBeTruthy();
  });

  it("a role the server turns away (designer) sees the safe message and nothing is created", async () => {
    const api = serve({ "GET /context": () => fail(403, { error: "Planning is not available for your role.", code: "FORBIDDEN" }), "GET /plans": () => fail(403, { error: "no", code: "FORBIDDEN" }) });
    render(<AssistantPage />);
    expect(await screen.findByText("The AI Assistant didn't load")).toBeTruthy();
    expect(api.calls.some((c) => c.key === "POST /plans")).toBe(false);
  });
});

describe("the proposed plan", () => {
  const items = [item("i1"), item("i2", { plannedDate: "2027-02-10" })];
  const open = async (plan: PlanDetail, extra: Record<string, Handler> = {}, ctx = context()) => {
    const api = serve({ "GET /context": () => ctx, "GET /plans": () => listOf(plan), "GET /plans/p1": () => ({ plan }), ...extra });
    const user = userEvent.setup();
    render(<AssistantPage />);
    const table = await screen.findByRole("table", { name: "Proposed plan items" });
    return { api, user, table };
  };

  it("ticking a row selects it for Create drafts and does not open the panel or change its status", async () => {
    const { user, table } = await open(active(items));
    const create = screen.getByRole("button", { name: /Create drafts/ }) as HTMLButtonElement;
    expect(create.textContent).toBe("Create drafts (0)");
    expect(create.disabled).toBe(true);

    await user.click(within(table).getByRole("checkbox", { name: "Select Post i1" }));
    expect((screen.getByRole("button", { name: "Create drafts (1)" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(table).getAllByText("Planned").length).toBe(2);

    await user.click(within(table).getByRole("checkbox", { name: "Select all items" }));
    expect(screen.getByRole("button", { name: "Create drafts (2)" })).toBeTruthy();

    await user.click(within(table).getByRole("button", { name: "Post i2" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
    // the page behind the panel is aria-hidden while it is open, the selection is untouched
    expect(screen.getByText("Create drafts (2)")).toBeTruthy();
  });

  it("edits an item in the side panel and sends only the fields that changed", async () => {
    const edited = active([item("i1", { title: "Sharper title", manualFields: ["title"] }), items[1]]);
    const { api, user, table } = await open(active(items), { "PATCH /plans/p1/items/i1": () => ({ plan: edited }) });
    await user.click(within(table).getByRole("button", { name: "Post i1" }));
    const dialog = await screen.findByRole("dialog");
    const save = within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    const title = within(dialog).getByLabelText(/Title \/ topic/);
    await user.clear(title);
    await user.type(title, "Sharper title");
    await user.selectOptions(within(dialog).getByLabelText(/Suggested template/), "");
    await user.click(save);

    await waitFor(() => expect(api.last("PATCH /plans/p1/items/i1")).toEqual({ title: "Sharper title", suggestedTemplateId: null }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(within(screen.getByRole("table", { name: "Proposed plan items" })).getByText("Sharper title")).toBeTruthy();
  });

  it("lists only the templates that fit the item's platform, format and category, and marks manual edits", async () => {
    const { user, table } = await open(active([item("i1", { manualFields: ["keyMessage"] })]));
    await user.click(within(table).getByRole("button", { name: "Post i1" }));
    const dialog = await screen.findByRole("dialog");
    const options = within(within(dialog).getByLabelText(/Suggested template/)).getAllByRole("option").map((o) => o.textContent);
    expect(options).toEqual(["No template", "Blog Post"]); // the carousel template does not fit a single post
    expect(within(dialog).getByText("Edited manually")).toBeTruthy();
  });

  it("clears the template when a format change makes it stop fitting (as the server does) and offers only fitting ones", async () => {
    const { api, user, table } = await open(active([item("i1")]), { "PATCH /plans/p1/items/i1": () => ({ plan: active([item("i1", { format: "carousel", suggestedTemplateId: null, suggestedTemplate: null, manualFields: ["format"] })]) }) });
    await user.click(within(table).getByRole("button", { name: "Post i1" }));
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText(/^Format/), "Carousel");
    const select = within(dialog).getByLabelText(/Suggested template/) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["No template", "Story Cards"]);
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.last("PATCH /plans/p1/items/i1")).toEqual({ format: "carousel", suggestedTemplateId: null }));
  });

  it("Ask Me Anything (no pillar) cannot be saved: the server only plans categories that have a pillar", async () => {
    const { api, user, table } = await open(active([item("i1")]));
    await user.click(within(table).getByRole("button", { name: "Post i1" }));
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(within(dialog).getByLabelText("Content pillar"), "No pillar (Ask Me Anything)");
    expect(within(dialog).getByText(/Ask Me Anything has no pillar/)).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.calls.some((c) => c.key.startsWith("PATCH /plans/p1/items"))).toBe(false);
  });

  it("a draft-created item is read-only with the notice and a link to its draft", async () => {
    const plan = active([item("i1", { lifecycleStatus: "draft_created", draftPostJobId: "job9" })]);
    const { user, table } = await open(plan);
    expect(within(table).getByRole("checkbox", { name: "Select Post i1" }).getAttribute("data-disabled")).not.toBeNull();
    await user.click(within(table).getByText("Post i1"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Draft already created\. Edit it in the Content list; later plan edits do not sync to drafts\./)).toBeTruthy();
    expect(within(dialog).getByRole("link", { name: "Open draft" }).getAttribute("href")).toBe("/jobs/job9/edit");
    expect((within(dialog).getByLabelText(/Title \/ topic/) as HTMLInputElement).disabled).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("view-only: nothing can be selected or edited", async () => {
    const { user, table } = await open(active(items), {}, context({ canManage: false }));
    expect(within(table).getByRole("checkbox", { name: "Select Post i1" }).hasAttribute("disabled")).toBe(true);
    expect((screen.getByRole("button", { name: "Create drafts (0)" }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(table).getByRole("button", { name: "Post i1" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByLabelText(/Title \/ topic/) as HTMLInputElement).disabled).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Save changes" })).toBeNull();
  });

  it("an active plan with no items is a warning, never an apparently successful empty result", async () => {
    serve({ "GET /context": () => context(), "GET /plans": () => listOf(active([])), "GET /plans/p1": () => ({ plan: active([]) }) });
    render(<AssistantPage />);
    const warning = await screen.findByText("This plan has no content items");
    expect(warning.closest("[data-tone]")?.getAttribute("data-tone")).toBe("warning");
    expect(screen.queryByText("No items in this plan")).toBeNull();
    expect(screen.queryByRole("table", { name: "Proposed plan items" })).toBeNull();
    expect((screen.getByRole("button", { name: "Create drafts (0)" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a plan answer with no items list at all reads as no items (warning), without crashing", async () => {
    const { items: _items, ...noItems } = active([]);
    serve({ "GET /context": () => context(), "GET /plans": () => listOf(active([])), "GET /plans/p1": () => ({ plan: noItems }) });
    render(<AssistantPage />);
    expect(await screen.findByText("This plan has no content items")).toBeTruthy();
  });
});

describe("generated items reach the screen and stay", () => {
  const generated = () => active([item("i1"), item("i2", { plannedDate: "2027-02-10", title: "Post i2" })]);

  it("Confirm & Create Plan shows the generated rows at once, and a reload (new page load) still lists them", async () => {
    let plan = collecting({ frequencyScope: "per_platform", objective: "Grow", suggestedFields: [] });
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/confirm": () => ({ plan: (plan = generated()) }),
    });
    const user = userEvent.setup();
    const first = render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Confirm & Create Plan" }));
    const table = await screen.findByRole("table", { name: "Proposed plan items" });
    expect(within(table).getByText("Post i1")).toBeTruthy();
    expect(within(table).getByText("Post i2")).toBeTruthy();
    // nothing but the confirm was needed: no manual reload, no PostJob/draft call
    expect(api.calls.some((c) => c.key === "POST /plans/p1/drafts")).toBe(false);
    expect(screen.queryByText("This plan has no content items")).toBeNull();

    first.unmount();
    render(<AssistantPage />);
    const again = await screen.findByRole("table", { name: "Proposed plan items" });
    expect(within(again).getByText("Post i1")).toBeTruthy();
    expect(within(again).getByText("Post i2")).toBeTruthy();
    expect(api.calls.filter((c) => c.key === "POST /plans/p1/confirm")).toHaveLength(1);
  });

  it("a confirm that answers an active plan with no items shows the warning, not an empty success", async () => {
    let plan = collecting({ frequencyScope: "per_platform", objective: "Grow", suggestedFields: [] });
    serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/confirm": () => ({ plan: (plan = active([])) }),
    });
    render(<AssistantPage />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Confirm & Create Plan" }));
    expect(await screen.findByText("This plan has no content items")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Proposed plan items" })).toBeNull();
  });

  it.each([
    ["AI_INVALID_RESPONSE", /incomplete or unusable plan answer/],
    ["AI_RESPONSE_TRUNCATED", /answer was cut off because the plan was too long/],
    ["PLAN_TOO_LARGE", /too many posts to generate at once/],
  ])("a failed generation (%s) shows an actionable error and keeps Retry plan generation; a failed retry keeps it too, and a later one lists the items", async (code, message) => {
    let plan = collecting({ frequencyScope: "per_platform", objective: "Grow", suggestedFields: [] });
    const confirmed: PlanDetail = { ...plan, status: "confirmed", confirmedSettings: active([]).confirmedSettings };
    let tries = 0;
    serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/confirm": () => {
        plan = confirmed;
        return fail(502, { error: "provider said sk-secret", code });
      },
      "POST /plans/p1/generate": () => (tries++ === 0 ? fail(502, { error: "provider said sk-secret", code }) : { plan: (plan = generated()) }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Confirm & Create Plan" }));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/sk-secret/)).toBeNull();
    expect(screen.queryByRole("table", { name: "Proposed plan items" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Retry plan generation" }));
    await waitFor(() => expect(tries).toBe(1));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Proposed plan items" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Retry plan generation" }));
    const table = await screen.findByRole("table", { name: "Proposed plan items" });
    expect(within(table).getByText("Post i2")).toBeTruthy();
  });
});

describe("create drafts", () => {
  it("reports each item, keeps the plan, and Retry sends only the failed ones (idempotent)", async () => {
    const items = [item("i1"), item("i2", { plannedDate: "2027-01-12" }), item("i3", { plannedDate: "2027-01-19" })];
    let n = 0;
    const first: DraftCreationResult[] = [
      { itemId: "i1", status: "draft_created", draft: { id: "job1", editUrl: "/jobs/job1/edit" } },
      { itemId: "i2", status: "failed", error: { code: "DRAFT_VALIDATION_FAILED", message: "The account can't post this format." } },
    ];
    const afterFirst = active([item("i1", { lifecycleStatus: "draft_created", draftPostJobId: "job1" }), item("i2", { plannedDate: "2027-01-12", lifecycleStatus: "draft_creation_failed", draftError: first[1].error! }), items[2]]);
    const afterRetry = active([afterFirst.items[0], item("i2", { plannedDate: "2027-01-12", lifecycleStatus: "draft_created", draftPostJobId: "job2" }), items[2]]);
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(active(items)),
      "GET /plans/p1": () => ({ plan: active(items) }),
      "POST /plans/p1/drafts": () => (n++ === 0 ? { plan: afterFirst, results: first } : { plan: afterRetry, results: [{ itemId: "i2", status: "draft_created", draft: { id: "job2", editUrl: "/jobs/job2/edit" } }] }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    const table = await screen.findByRole("table", { name: "Proposed plan items" });

    await user.click(within(table).getByRole("checkbox", { name: "Select Post i1" }));
    await user.click(within(table).getByRole("checkbox", { name: "Select Post i2" }));
    await user.click(screen.getByRole("button", { name: "Create drafts (2)" }));
    await waitFor(() => expect(api.last("POST /plans/p1/drafts")).toEqual({ itemIds: ["i1", "i2"] }));

    const results = await screen.findByRole("region", { name: "Draft creation results" });
    expect(within(results).getByText("1 draft created, 1 failed")).toBeTruthy();
    expect(within(results).getByRole("link", { name: /Open draft/ }).getAttribute("href")).toBe("/jobs/job1/edit");
    expect(within(results).getByText(/The account can't post this format\./)).toBeTruthy();
    // The plan keeps all three items with their statuses; the untouched one stays planned
    const t = screen.getByRole("table", { name: "Proposed plan items" });
    expect(within(t).getByText("Draft created")).toBeTruthy();
    expect(within(t).getByText("Draft failed")).toBeTruthy();
    expect(within(t).getAllByText("Planned")).toHaveLength(1);
    // The failed one is still ticked; the created one left the selection
    expect(screen.getByRole("button", { name: "Create drafts (1)" })).toBeTruthy();

    await user.click(within(results).getByRole("button", { name: "Retry failed (1)" }));
    await waitFor(() => expect(api.calls.filter((c) => c.key === "POST /plans/p1/drafts").at(-1)?.body).toEqual({ itemIds: ["i2"] }));
    expect(await within(await screen.findByRole("region", { name: "Draft creation results" })).findByText("1 draft created, 0 failed")).toBeTruthy();
    // what was retried successfully left the selection too
    expect((screen.getByRole("button", { name: "Create drafts (0)" }) as HTMLButtonElement).disabled).toBe(true);
    // a draft-created row cannot be ticked
    expect((within(screen.getByRole("table", { name: "Proposed plan items" })).getByRole("checkbox", { name: "Select Post i1" }) as HTMLInputElement).disabled).toBe(true);
  });

  describe("a selection above the server's 50-item limit", () => {
    const many = (n: number) => Array.from({ length: n }, (_, k) => item(`i${String(k + 1).padStart(2, "0")}`));
    const idsOf = (body: unknown) => (body as { itemIds: string[] }).itemIds;
    const created = (id: string): DraftCreationResult => ({ itemId: id, status: "draft_created", draft: { id: `job-${id}`, editUrl: `/jobs/job-${id}/edit` } });
    const openMany = async (items: PlanItem[], drafts: Handler) => {
      const api = serve({ "GET /context": () => context(), "GET /plans": () => listOf(active(items)), "GET /plans/p1": () => ({ plan: active(items) }), "POST /plans/p1/drafts": drafts });
      const user = userEvent.setup();
      render(<AssistantPage />);
      const table = await screen.findByRole("table", { name: "Proposed plan items" });
      await user.click(within(table).getByRole("checkbox", { name: "Select all items" }));
      return { api, user };
    };

    it("sends 60 items as sequential requests of at most 50, merges the results and keeps only the failed one ticked", async () => {
      const items = many(60);
      let inFlight = 0;
      let overlap = false;
      const { api, user } = await openMany(items, async (body: unknown) => {
        // every handler runs to its end before the next call starts: a second call while one is open would show here
        inFlight++;
        overlap ||= inFlight > 1;
        await Promise.resolve();
        inFlight--;
        const ids = idsOf(body);
        return { plan: active(items), results: ids.map((id): DraftCreationResult => (id === "i03" ? { itemId: id, status: "failed", error: { code: "X", message: "Nope." } } : id === "i55" ? { itemId: id, status: "already_created", draft: { id: "j55", editUrl: "/jobs/j55/edit" } } : created(id))) };
      });
      await user.click(screen.getByRole("button", { name: "Create drafts (60)" }));
      const results = await screen.findByRole("region", { name: "Draft creation results" });
      await within(results).findByText("59 drafts created, 1 failed");

      const posts = api.calls.filter((c) => c.key === "POST /plans/p1/drafts");
      expect(posts.map((c) => idsOf(c.body).length)).toEqual([50, 10]);
      expect(posts.flatMap((c) => idsOf(c.body))).toEqual(items.map((i) => i.id));
      expect(overlap).toBe(false);
      expect(within(results).getByText("Draft was already created")).toBeTruthy();
      expect(within(results).getByText(/Nope\./)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Create drafts (1)" })).toBeTruthy();
    });

    it("stops at a failed chunk: the earlier chunk stays shown, the later items stay ticked and the error is a safe sentence", async () => {
      const items = many(60);
      let n = 0;
      const { api } = await openMany(items, (body: unknown) =>
        n++ === 0 ? { plan: active(items), results: idsOf(body).map(created) } : fail(502, { error: "provider said sk-secret", code: "AI_PROVIDER_UNAVAILABLE" }),
      );
      await userEvent.setup().click(screen.getByRole("button", { name: "Create drafts (60)" }));
      expect(await screen.findByText(/isn't available right now/)).toBeTruthy();
      expect(screen.queryByText(/sk-secret/)).toBeNull();
      expect(api.calls.filter((c) => c.key === "POST /plans/p1/drafts")).toHaveLength(2);
      expect(within(screen.getByRole("region", { name: "Draft creation results" })).getByText("50 drafts created, 0 failed")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Create drafts (10)" })).toBeTruthy();
    });

    it("keeps one request for exactly 50 items", async () => {
      const items = many(50);
      const { api, user } = await openMany(items, (body: unknown) => ({ plan: active(items), results: idsOf(body).map(created) }));
      await user.click(screen.getByRole("button", { name: "Create drafts (50)" }));
      await screen.findByText("50 drafts created, 0 failed");
      expect(api.calls.filter((c) => c.key === "POST /plans/p1/drafts").map((c) => idsOf(c.body).length)).toEqual([50]);
    });
  });

  it("a reload starts with nothing selected and no results", async () => {
    const items = [item("i1")];
    serve({ "GET /context": () => context(), "GET /plans": () => listOf(active(items)), "GET /plans/p1": () => ({ plan: active(items) }) });
    const user = userEvent.setup();
    const first = render(<AssistantPage />);
    await user.click(within(await screen.findByRole("table", { name: "Proposed plan items" })).getByRole("checkbox", { name: "Select Post i1" }));
    expect(screen.getByRole("button", { name: "Create drafts (1)" })).toBeTruthy();
    first.unmount();
    render(<AssistantPage />);
    expect(await screen.findByRole("button", { name: "Create drafts (0)" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Draft creation results" })).toBeNull();
  });
});

describe("two plans: order and switching", () => {
  const sum = (p: PlanDetail) => ({ id: p.id, quarter: p.quarter, status: p.status, objective: null, itemCount: p.items.length, draftCreatedCount: 0, createdAt: p.createdAt, updatedAt: p.updatedAt });
  const planA = active([item("a1")], { id: "pA", createdAt: "2026-12-02T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z" }); // the newest: resumed first
  const planB = active([item("b1"), item("b2", { plannedDate: "2027-01-12" })], { id: "pB", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-05T00:00:00Z" });
  const bAfter = active([item("b1", { lifecycleStatus: "draft_created", draftPostJobId: "jobB" }), item("b2", { plannedDate: "2027-01-12", lifecycleStatus: "draft_creation_failed", draftError: { code: "X", message: "No luck." } })], { id: "pB", createdAt: planB.createdAt, updatedAt: "2026-12-20T00:00:00Z" });
  const results: DraftCreationResult[] = [
    { itemId: "b1", status: "draft_created", draft: { id: "jobB", editUrl: "/jobs/jobB/edit" } },
    { itemId: "b2", status: "failed", error: { code: "X", message: "No luck." } },
  ];
  const open = async () => {
    serve({
      "GET /context": () => context(),
      "GET /plans": () => ({ plans: [sum(planA), sum(planB)] }),
      "GET /plans/pA": () => ({ plan: planA }),
      "GET /plans/pB": () => ({ plan: planB }),
      "POST /plans/pB/drafts": () => ({ plan: bAfter, results }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    const select = (await screen.findByRole("combobox", { name: "Plan" })) as HTMLSelectElement;
    const order = () => within(select).getAllByRole("option").map((o) => (o as HTMLOptionElement).value);
    return { user, select, order };
  };

  it("resumes the most recently updated plan, and a plan that just got drafts moves to the top of the list", async () => {
    const { user, select, order } = await open();
    expect(select.value).toBe("pA");
    expect(order()).toEqual(["pA", "pB"]);
    await user.selectOptions(select, "pB");
    await user.click(await screen.findByRole("checkbox", { name: "Select Post b1" }));
    await user.click(screen.getByRole("checkbox", { name: "Select Post b2" }));
    await user.click(screen.getByRole("button", { name: "Create drafts (2)" }));
    await screen.findByRole("region", { name: "Draft creation results" });
    expect(order()).toEqual(["pB", "pA"]);
    expect(select.value).toBe("pB");
  });

  it("switching plans clears the results and the selection of the plan left behind", async () => {
    const { user, select, order } = await open();
    await user.selectOptions(select, "pB");
    await user.click(await screen.findByRole("checkbox", { name: "Select Post b1" }));
    await user.click(screen.getByRole("checkbox", { name: "Select Post b2" }));
    await user.click(screen.getByRole("button", { name: "Create drafts (2)" }));
    await screen.findByRole("region", { name: "Draft creation results" });
    expect(screen.getByRole("button", { name: "Create drafts (1)" })).toBeTruthy(); // b2 failed and stays ticked

    await user.selectOptions(select, "pA");
    expect(await screen.findByRole("checkbox", { name: "Select Post a1" })).toBeTruthy();
    expect(order()).toEqual(["pB", "pA"]); // opening an older plan does not move it up
    expect(screen.queryByRole("region", { name: "Draft creation results" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create drafts (0)" })).toBeTruthy();
    // and back: the tick on b2 is gone with the old view
    await user.selectOptions(select, "pB");
    await screen.findByRole("checkbox", { name: "Select Post b2" });
    expect(screen.getByRole("button", { name: "Create drafts (0)" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Draft creation results" })).toBeNull();
  });
});

describe("revisions", () => {
  const items = [item("i1", { title: "Edited by hand", manualFields: ["title"] }), item("i2", { plannedDate: "2027-02-10" })];
  const revision = (patch: Partial<RevisionView> = {}): RevisionView => ({
    id: "r1", planId: "p1", status: "proposed", instruction: "Make it more playful", basePlanVersion: 1,
    summary: {
      additions: [{ tempId: "n1", plannedDate: "2027-03-01", platform: "linkedin", accountIds: ["a1"], pillar: "Educational", category: "Blog Post", title: "A brand new post", format: "single", keyMessage: "", suggestedTemplateId: null }],
      updates: [{ itemId: "i2", title: "Post i2", changes: [{ field: "platform", from: "linkedin", to: "instagram" }, { field: "suggestedTemplateId", from: "t1", to: null }] }],
      removals: [{ itemId: "i2", title: "Post i2 (old)" }],
    },
    conflicts: [{ key: "i1:title", itemId: "i1", itemTitle: "Edited by hand", field: "title", kind: "field", currentValue: "Edited by hand", proposedValue: "Playful title", reason: "manual_edit" }],
    createdAt: "2026-12-02T00:00:00Z",
    ...patch,
  });

  it("asks for a revision, shows the proposal while the plan stays unchanged, and applies one choice per conflict", async () => {
    const proposed = active(items, { pendingRevision: revision() });
    const applied = active([item("i1", { title: "Playful title", manualFields: ["title"] }), items[1]], { pendingRevision: null });
    let plan = active(items);
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/revisions": () => ({ plan: (plan = proposed), revision: revision() }),
      "POST /plans/p1/revisions/r1/apply": () => ({ plan: (plan = applied), revision: { ...revision(), status: "applied" } }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await screen.findByRole("table", { name: "Proposed plan items" });
    const box = screen.getByPlaceholderText("Ask the AI to propose plan changes…");
    await user.type(box, "Make it more playful");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(api.last("POST /plans/p1/revisions")).toEqual({ instruction: "Make it more playful" }));

    const card = await screen.findByRole("region", { name: "Proposed changes" });
    expect(within(within(card).getByRole("region", { name: "Additions" })).getByText("A brand new post")).toBeTruthy();
    const updates = within(card).getByRole("region", { name: "Updates" });
    expect(updates.textContent).toContain("LinkedIn → Instagram");
    expect(updates.textContent).toContain("Blog Post → No template");
    expect(within(within(card).getByRole("region", { name: "Removals" })).getByText("Post i2 (old)")).toBeTruthy();
    // The table still shows the active plan: nothing was applied; new requests are blocked
    expect(within(screen.getByRole("table", { name: "Proposed plan items" })).queryByText("A brand new post")).toBeNull();
    expect((screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement).disabled).toBe(true);

    const group = within(card).getByRole("radiogroup", { name: "Edited by hand: Title" });
    expect(within(group).getByRole("radio", { name: "Keep my edit", checked: true })).toBeTruthy();
    await user.click(within(group).getByRole("radio", { name: "Accept AI change" }));
    await user.click(within(card).getByRole("button", { name: "Apply Changes" }));

    await waitFor(() => expect(api.last("POST /plans/p1/revisions/r1/apply")).toEqual({ resolutions: [{ itemId: "i1", field: "title", resolution: "accept_ai" }] }));
    expect(await screen.findByText("Changes applied to your plan.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Proposed changes" })).toBeNull();
    expect(within(screen.getByRole("table", { name: "Proposed plan items" })).getByText("Playful title")).toBeTruthy();
  });

  it("on a 409 it re-reads the plan, shows the new conflicts, keeps the earlier choice and says the plan changed", async () => {
    const second = { key: "i2:keyMessage", itemId: "i2", itemTitle: "Post i2", field: "keyMessage", kind: "field" as const, currentValue: "Mine", proposedValue: "AI's", reason: "changed_since_proposal" as const };
    const stale = active(items, { pendingRevision: revision() });
    const fresh = active(items, { pendingRevision: revision({ conflicts: [...revision().conflicts, second] }) });
    let plan = stale;
    let attempts = 0;
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/revisions/r1/apply": () => {
        if (attempts++ === 0) {
          plan = fresh;
          return fail(409, { error: "changed", code: "REVISION_CONFLICTS", conflicts: fresh.pendingRevision!.conflicts });
        }
        return { plan: (plan = active(items)), revision: { ...revision(), status: "applied" } };
      },
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    const card = await screen.findByRole("region", { name: "Proposed changes" });
    await user.click(within(within(card).getByRole("radiogroup", { name: "Edited by hand: Title" })).getByRole("radio", { name: "Accept AI change" }));
    await user.click(within(card).getByRole("button", { name: "Apply Changes" }));

    expect(await within(card).findByText(/The plan changed since this proposal was made/)).toBeTruthy();
    expect(await within(card).findByRole("radiogroup", { name: "Post i2: Key message" })).toBeTruthy();
    // the server's reason codes are shown as words, never raw
    expect(within(card).getByText(/Key message — changed after this proposal was made/)).toBeTruthy();
    expect(within(card).getByText(/Title — you edited this field/)).toBeTruthy();
    expect(card.textContent).not.toMatch(/manual_edit|changed_since_proposal/);
    expect(within(within(card).getByRole("radiogroup", { name: "Edited by hand: Title" })).getByRole("radio", { name: "Accept AI change", checked: true })).toBeTruthy();

    await user.click(within(card).getByRole("button", { name: "Apply Changes" }));
    await waitFor(() => expect(api.calls.filter((c) => c.key === "POST /plans/p1/revisions/r1/apply").at(-1)?.body).toEqual({
      resolutions: [{ itemId: "i1", field: "title", resolution: "accept_ai" }, { itemId: "i2", field: "keyMessage", resolution: "keep" }],
    }));
  });

  it("a proposal another tab already decided: the plan is re-read and the card goes away with a note", async () => {
    let plan = active(items, { pendingRevision: revision() });
    serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/revisions/r1/apply": () => {
        plan = active(items);
        return fail(409, { error: "This proposal was already applied or discarded.", code: "REVISION_ALREADY_DECIDED" });
      },
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Apply Changes" }));
    expect(await screen.findByText(/already applied or discarded/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Proposed changes" })).toBeNull();
  });

  it("Discard rejects the proposal and the plan is unchanged", async () => {
    let plan = active(items, { pendingRevision: revision() });
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/revisions/r1/reject": () => ({ plan: (plan = active(items)), revision: { ...revision(), status: "rejected" } }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await screen.findByText("Proposal discarded. Your plan is unchanged.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Proposed changes" })).toBeNull();
    expect(api.calls.some((c) => c.key === "POST /plans/p1/revisions/r1/reject")).toBe(true);
    expect(screen.getByText("Post i2")).toBeTruthy();
  });

  it("a reply with no proposal is only a message: no proposal card", async () => {
    let plan = active(items);
    serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(plan),
      "GET /plans/p1": () => ({ plan }),
      "POST /plans/p1/revisions": () => ({ plan: (plan = { ...plan, messages: [...plan.messages, message("m9", "assistant", "Nothing needs to change there.")] }), revision: null }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await screen.findByRole("table", { name: "Proposed plan items" });
    await user.type(screen.getByLabelText("Message to the AI Assistant"), "Is Monday fine?");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Nothing needs to change there.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Proposed changes" })).toBeNull();
  });

  it("keeps the typed message and shows a friendly error when sending fails", async () => {
    serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(collecting()),
      "GET /plans/p1": () => ({ plan: collecting() }),
      "POST /plans/p1/chat": () => fail(502, { error: "provider raw body", code: "AI_PROVIDER_UNAVAILABLE" }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    const box = (await screen.findByLabelText("Message to the AI Assistant")) as HTMLTextAreaElement;
    await user.type(box, "Hello there");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/AI service isn't available/)).toBeTruthy();
    expect(screen.queryByText(/provider raw body/)).toBeNull();
    expect(box.value).toBe("Hello there");
    expect(screen.getByText("Hi! Which quarter are we planning?")).toBeTruthy();
  });
});

describe("assistant modes", () => {
  it("defaults to Plan a quarter and switches to One post from scratch on the same page", async () => {
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(collecting()),
      "GET /plans/p1": () => ({ plan: collecting() }),
      "GET /one-post/context": () => ({
        canView: true, canManage: true, workspace: { id: "ws-1", name: "Bhumi" }, accounts: [], templates: [],
      }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    const planMode = screen.getByRole("button", { name: "Plan a quarter" });
    const onePostMode = screen.getByRole("button", { name: "One post from scratch" });
    expect(planMode.getAttribute("aria-pressed")).toBe("true");
    expect(onePostMode.getAttribute("aria-pressed")).toBe("false");
    await screen.findByRole("group", { name: "Context sources" });
    expect(api.calls.some((c) => c.key === "GET /one-post/context")).toBe(false);

    await user.click(onePostMode);
    expect(planMode.getAttribute("aria-pressed")).toBe("false");
    expect(onePostMode.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByText(/Apa yang ingin kamu posting/)).toBeTruthy();
    expect(screen.getByText("One post from scratch", { selector: "p" })).toBeTruthy();
    expect(api.calls.some((c) => c.key === "GET /one-post/context")).toBe(true);
    expect(screen.queryByRole("heading", { name: "Plan the Quarter with AI" })).toBeNull();
  });

  describe("while a One post draft is being created", () => {
    const onePostContext = {
      canView: true, canManage: true, workspace: { id: "ws-1", name: "Bhumi" },
      accounts: [{ id: "a1", platform: "linkedin", displayName: "Bhumi Warih" }], templates: [],
    };
    const proposal = {
      title: "Port safety", pillar: "Educational", category: "Tips/How To", format: "single", caption: "Wear PPE.",
      keyPoints: [], photoSuggestions: [], suggestedTemplateId: null, suggestedTemplate: null,
      copywriting: { version: 1, slides: [{ headline: "Safety first", body: "Wear PPE.", description: "Stay safe" }] },
    };
    const start = async (drafts: () => Promise<unknown>) => {
      serve({
        "GET /context": () => context(),
        "GET /plans": () => listOf(collecting()),
        "GET /plans/p1": () => ({ plan: collecting() }),
        "GET /one-post/context": () => onePostContext,
        "POST /one-post/chat": () => ({ status: "proposed", reply: "Here is your draft.", proposal, preserved: [] }),
        "POST /one-post/drafts": drafts as Handler,
      });
      const user = userEvent.setup();
      render(<AssistantPage />);
      await screen.findByRole("group", { name: "Context sources" });
      const planMode = screen.getByRole("button", { name: "Plan a quarter" }) as HTMLButtonElement;
      const onePostMode = screen.getByRole("button", { name: "One post from scratch" }) as HTMLButtonElement;
      await user.click(onePostMode);
      await user.type(await screen.findByLabelText("Message to the AI Assistant"), "A post about port safety");
      await user.click(screen.getByRole("button", { name: "Send" }));
      const panel = await screen.findByRole("region", { name: "Proposed draft" });
      await user.click(within(within(panel).getByRole("group", { name: "Channels" })).getByRole("button", { name: /Bhumi Warih/ }));
      const create = within(panel).getByRole("button", { name: "Create draft" }) as HTMLButtonElement;
      return { user, planMode, onePostMode, create, panel };
    };

    it("holds both mode buttons and the view until the draft is created, then shows the result", async () => {
      let resolveDraft: (v: unknown) => void = () => {};
      const { user, planMode, onePostMode, create, panel } = await start(() => new Promise((r) => { resolveDraft = r; }));
      await user.click(create);
      await waitFor(() => expect(planMode.disabled).toBe(true));
      expect(onePostMode.disabled).toBe(true);
      fireEvent.click(planMode);
      expect(onePostMode.getAttribute("aria-pressed")).toBe("true");
      expect(screen.queryByRole("group", { name: "Context sources" })).toBeNull();
      expect(screen.getByRole("region", { name: "Proposed draft" })).toBe(panel);

      resolveDraft({ draft: { id: "job1", editUrl: "/jobs/job1/edit" } });
      expect(await screen.findByText(/Draft created/)).toBeTruthy();
      // the page learns `creating=false` from an effect, a beat after the result text
      await waitFor(() => expect(planMode.disabled).toBe(false));
      expect(onePostMode.disabled).toBe(false);
      expect(onePostMode.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByRole("link", { name: "Open draft" })).toBeTruthy();
    });

    it("re-enables the mode buttons and keeps the error and the proposal when creating fails", async () => {
      let rejectDraft: (e: unknown) => void = () => {};
      const { user, planMode, onePostMode, create, panel } = await start(() => new Promise((_, r) => { rejectDraft = r; }));
      await user.click(create);
      await waitFor(() => expect(planMode.disabled).toBe(true));
      rejectDraft(fail(500, { error: "boom" }));
      await waitFor(() => expect(planMode.disabled).toBe(false));
      expect(onePostMode.disabled).toBe(false);
      expect(onePostMode.getAttribute("aria-pressed")).toBe("true");
      expect((within(panel).getByLabelText("Title") as HTMLInputElement).value).toBe("Port safety");
      expect(within(panel).queryByText(/Draft created/)).toBeNull();
    });
  });

  it("round-trips Plan → One post → Plan: Plan still loads and the One post session is reset", async () => {
    const api = serve({
      "GET /context": () => context(),
      "GET /plans": () => listOf(collecting()),
      "GET /plans/p1": () => ({ plan: collecting() }),
      "GET /one-post/context": () => ({
        canView: true, canManage: true, workspace: { id: "ws-1", name: "Bhumi" }, accounts: [], templates: [],
      }),
      "POST /one-post/chat": () => ({ status: "need_more_info", reply: "Who is this for?" }),
    });
    const user = userEvent.setup();
    render(<AssistantPage />);
    await screen.findByRole("group", { name: "Context sources" });

    await user.click(screen.getByRole("button", { name: "One post from scratch" }));
    await user.type(await screen.findByLabelText("Message to the AI Assistant"), "A post idea");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Who is this for?")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Plan a quarter" }));
    expect(await screen.findByRole("group", { name: "Context sources" })).toBeTruthy();
    expect(await within(screen.getByRole("log", { name: "Conversation" })).findByText("Hi! Which quarter are we planning?")).toBeTruthy();
    expect(screen.queryByText("Who is this for?")).toBeNull();

    await user.click(screen.getByRole("button", { name: "One post from scratch" }));
    expect(await screen.findByText(/Apa yang ingin kamu posting/)).toBeTruthy();
    expect(screen.queryByText("Who is this for?")).toBeNull();
    expect(api.calls.filter((c) => c.key === "GET /one-post/context")).toHaveLength(2);
  });
});
