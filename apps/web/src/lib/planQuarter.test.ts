import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch }));

import {
  applyRevision, conflictsFromError, createDrafts, confirmPlan, dayKey, formatFieldValue, generatePlan, getPlan, groupByMonth, missingSettings, patchItem, patchSettings,
  planQuarterErrorMessage, quarterText, sendChat, settingsOf, type PlanContext, type PlanItem,
} from "./planQuarter";

beforeEach(() => {
  h.apiFetch.mockReset();
});

const item = (id: string, plannedDate: string, orderIndex = 0): PlanItem => ({
  id, plannedDate, platform: "linkedin", accountIds: ["a1"], pillar: "Educational", category: "Blog Post", title: id, format: "single", keyMessage: "",
  suggestedTemplateId: null, suggestedTemplate: null, lifecycleStatus: "planned", draftPostJobId: null, draftError: null, manualFields: [], orderIndex, createdAt: "", updatedAt: "",
});

describe("API calls", () => {
  it("calls the plan-quarter routes with the contract's methods and bodies, and unwraps { plan }", async () => {
    h.apiFetch.mockResolvedValue({ plan: { id: "p1" }, results: [], revision: null });
    expect(await sendChat("p1", "hi")).toEqual({ id: "p1", items: [] }); // a missing items list reads as no items
    expect(h.apiFetch).toHaveBeenLastCalledWith("/plan-quarter/plans/p1/chat", { method: "POST", body: JSON.stringify({ message: "hi" }) });
    await patchSettings("p1", { postsPerWeek: 3 });
    expect(h.apiFetch).toHaveBeenLastCalledWith("/plan-quarter/plans/p1/settings", { method: "PATCH", body: JSON.stringify({ postsPerWeek: 3 }) });
    await patchItem("p1", "i1", { title: "New" });
    expect(h.apiFetch).toHaveBeenLastCalledWith("/plan-quarter/plans/p1/items/i1", { method: "PATCH", body: JSON.stringify({ title: "New" }) });
    await confirmPlan("p1");
    expect(h.apiFetch).toHaveBeenLastCalledWith("/plan-quarter/plans/p1/confirm", { method: "POST", body: "{}" });
    await applyRevision("p1", "r1", [{ itemId: "i1", field: "title", resolution: "keep" }]);
    expect(h.apiFetch).toHaveBeenLastCalledWith("/plan-quarter/plans/p1/revisions/r1/apply", { method: "POST", body: JSON.stringify({ resolutions: [{ itemId: "i1", field: "title", resolution: "keep" }] }) });
    await createDrafts("p1", ["i1", "i2"]);
    expect(h.apiFetch).toHaveBeenLastCalledWith("/plan-quarter/plans/p1/drafts", { method: "POST", body: JSON.stringify({ itemIds: ["i1", "i2"] }) });
  });

  it("returns the generated items as they came, and treats a missing or non-list `items` as empty", async () => {
    const rows = [item("i1", "2027-01-05")];
    h.apiFetch.mockResolvedValue({ plan: { id: "p1", items: rows } });
    expect((await confirmPlan("p1")).items).toBe(rows);
    expect((await generatePlan("p1")).items).toBe(rows);
    expect((await getPlan("p1")).items).toBe(rows);
    h.apiFetch.mockResolvedValue({ plan: { id: "p1", items: null }, results: [] });
    expect((await generatePlan("p1")).items).toEqual([]);
    expect((await createDrafts("p1", ["i1"])).plan.items).toEqual([]);
  });
});

describe("planQuarterErrorMessage", () => {
  const fail = (status: number | null, data?: unknown) => Object.assign(new Error("x"), status === null ? {} : { status, data });

  it("maps the AI codes to friendly sentences and never shows the server's words for them", () => {
    expect(planQuarterErrorMessage(fail(502, { error: "provider said sk-secret", code: "AI_PROVIDER_UNAVAILABLE" }))).toMatch(/isn't available/);
    expect(planQuarterErrorMessage(fail(504, { code: "AI_TIMEOUT" }))).toMatch(/in time/);
    expect(planQuarterErrorMessage(fail(503, { code: "AI_NOT_CONFIGURED" }))).not.toMatch(/sk-/);
  });

  it("gives an actionable sentence for a truncated, too-large or unusable plan answer, never the server's words", () => {
    const truncated = planQuarterErrorMessage(fail(502, { error: "finish_reason=length sk-secret", code: "AI_RESPONSE_TRUNCATED" }));
    expect(truncated).toBe("The AI's answer was cut off because the plan was too long. Lower posts per week or try fewer platforms, then try again.");
    const large = planQuarterErrorMessage(fail(400, { error: "item_count 412 > 300", code: "PLAN_TOO_LARGE" }));
    expect(large).toBe("This plan has too many posts to generate at once. Lower posts per week or choose fewer platforms, then try again.");
    const invalid = planQuarterErrorMessage(fail(502, { error: "bad json at 0x12", code: "AI_INVALID_RESPONSE" }));
    expect(invalid).toBe("The AI returned an incomplete or unusable plan answer. Try again, or lower posts per week or choose fewer platforms.");
    for (const m of [truncated, large, invalid]) expect(m).not.toMatch(/sk-secret|finish_reason|item_count|0x12/);
    // the other mappings did not move
    expect(planQuarterErrorMessage(fail(504, { code: "AI_TIMEOUT" }))).toMatch(/in time/);
    expect(planQuarterErrorMessage(fail(502, { code: "AI_EMPTY_RESULT" }))).toMatch(/didn't return a usable answer/);
  });

  it("falls back by status, then to a short server sentence, then to the generic line", () => {
    expect(planQuarterErrorMessage(fail(null))).toMatch(/reach the server/);
    expect(planQuarterErrorMessage(fail(403, {}))).toMatch(/Marketing/);
    expect(planQuarterErrorMessage(fail(400, { error: "Choose at least one account." }))).toBe("Choose at least one account.");
    expect(planQuarterErrorMessage(fail(500, { error: "x".repeat(300) }))).toBe("Something went wrong. Try again.");
    expect(planQuarterErrorMessage(fail(500, {}), "Custom")).toBe("Custom");
  });

  it("reads the conflicts a 409 carries", () => {
    const list = [{ key: "i1:title" }];
    expect(conflictsFromError(fail(409, { code: "REVISION_CONFLICTS", conflicts: list }))).toEqual(list);
    expect(conflictsFromError(fail(409, { revision: { conflicts: list } }))).toEqual(list);
    expect(conflictsFromError(fail(409, {}))).toBeNull();
  });
});

describe("display helpers", () => {
  const ctx = {
    platforms: [{ platform: "linkedin", label: "LinkedIn", accounts: [{ id: "a1", displayName: "Bhumi", platform: "linkedin" }] }],
    templates: [{ id: "t1", name: "Blog Post", pillar: null, category: null, format: null, platforms: ["linkedin"] }],
  } as unknown as PlanContext;

  it("writes a quarter with its months, and keeps unknown text", () => {
    expect(quarterText("2027-Q1")).toBe("Q1 2027 · Jan – Mar 2027");
    expect(quarterText("Next")).toBe("Next");
    expect(quarterText(null)).toBe("Not chosen yet");
  });

  it("turns an instant into its WIB day (a late evening UTC is already tomorrow in Jakarta)", () => {
    expect(dayKey("2027-01-05")).toBe("2027-01-05");
    expect(dayKey("2027-01-05T20:00:00.000Z")).toBe("2027-01-06");
    expect(dayKey("nope")).toBe("");
  });

  it("groups by month in date order", () => {
    const groups = groupByMonth([item("c", "2027-02-02"), item("a", "2027-01-20"), item("b", "2027-01-05")]);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([["January 2027", ["b", "a"]], ["February 2027", ["c"]]]);
  });

  it("names platforms, accounts and templates in a revision's values", () => {
    expect(formatFieldValue("platform", "linkedin", ctx)).toBe("LinkedIn");
    expect(formatFieldValue("accountIds", ["a1", "zz"], ctx, "linkedin")).toBe("Bhumi, Unavailable account");
    expect(formatFieldValue("accountIds", ["a1", "zz"], ctx)).toBe("Bhumi, Unavailable account");
    expect(formatFieldValue("accountIds", ["a1", "zz"], ctx)).not.toMatch(/a1|zz/);
    expect(formatFieldValue("accountIds", ["zz"], null)).toBe("Unavailable account");
    expect(formatFieldValue("suggestedTemplateId", "t1", ctx)).toBe("Blog Post");
    expect(formatFieldValue("suggestedTemplateId", null, ctx)).toBe("No template");
    expect(formatFieldValue("format", "carousel", ctx)).toBe("Carousel");
  });

  it("lists what is still missing before the plan can be confirmed", () => {
    const base = { quarter: "2027-Q1", platforms: ["linkedin"], accountsByPlatform: { linkedin: ["a1"] }, postsPerWeek: 2, frequencyScope: "per_platform" as const, objective: "Grow", contentLanguage: "en" as const, brandContext: { brandDescription: "", targetAudience: "", tone: "", keyMessages: "" } };
    const f = { min: 1, max: 7 };
    expect(missingSettings(base, f)).toEqual([]);
    expect(missingSettings({ ...base, accountsByPlatform: { linkedin: [] }, postsPerWeek: 9, frequencyScope: null, objective: " " }, f)).toEqual([
      "at least one account per platform", "posting frequency", "frequency scope", "primary objective",
    ]);
    expect(missingSettings({ ...base, quarter: null, platforms: [] }, f)).toContain("at least one platform");
    expect(settingsOf({ ...base, suggestedFields: ["platforms"] })).not.toHaveProperty("suggestedFields");
  });
});
