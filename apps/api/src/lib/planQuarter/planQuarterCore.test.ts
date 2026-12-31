// Plan the Quarter: the pure rules (quarters in WIB, the settings card, eligibility checks) and the schedule.
import { describe, expect, it } from "vitest";
import { dayCount, computeSlots, explainDistribution, type Occupancy } from "./schedule.js";
import { emptyDraftSettings, mergeSettings, quarterOptions, quarterPeriod, isUsableTemplateForPlatform, sanitizeSuggestion, templateFits, validateConfirmable, type ContextPlatform } from "./core.js";

const NOW = new Date("2026-12-21T05:00:00Z"); // 12:00 WIB, in 2026-Q4

const platforms: ContextPlatform[] = [
  { platform: "instagram", label: "Instagram", accounts: [{ id: "a1", displayName: "IG", platform: "instagram" }, { id: "a2", displayName: "IG 2", platform: "instagram" }] },
  { platform: "linkedin", label: "LinkedIn", accounts: [{ id: "l1", displayName: "LI", platform: "linkedin" }] },
];

const ready = () => ({
  ...emptyDraftSettings(),
  quarter: "2027-Q1", platforms: ["instagram"], accountsByPlatform: { instagram: ["a1"] }, postsPerWeek: 3, frequencyScope: "per_platform" as const, objective: "Grow",
});

describe("quarters in WIB", () => {
  it("offers the current quarter and the next three, suggesting the next one", () => {
    expect(quarterOptions(NOW)).toEqual({ current: "2026-Q4", options: ["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3"], suggested: "2027-Q1" });
  });
  it("uses the WIB date at the turn of a quarter (17:00 UTC on 31 Dec is already 1 Jan in WIB)", () => {
    expect(quarterOptions(new Date("2026-12-31T17:30:00Z")).current).toBe("2027-Q1");
    expect(quarterOptions(new Date("2026-12-31T16:30:00Z")).current).toBe("2026-Q4");
  });
  it("gives the first and the inclusive last day", () => {
    expect(quarterPeriod("2027-Q1")).toEqual({ start: "2027-01-01", end: "2027-03-31" });
    expect(quarterPeriod("2026-Q4")).toEqual({ start: "2026-10-01", end: "2026-12-31" });
  });
});

describe("confirming the settings card", () => {
  it("accepts a complete card on an eligible account", () => {
    const out = validateConfirmable(ready(), platforms, NOW);
    expect(out.ok).toBe(true);
  });
  it.each([
    ["no quarter", { quarter: null }, "INVALID_REQUEST"],
    ["a quarter that is over", { quarter: "2026-Q3" }, "PAST_QUARTER"],
    ["a quarter beyond the options", { quarter: "2028-Q1" }, "INVALID_REQUEST"],
    ["no platform", { platforms: [] }, "INVALID_REQUEST"],
    ["a platform that is not eligible", { platforms: ["tiktok"] }, "INVALID_REQUEST"],
    ["no account for the platform", { accountsByPlatform: { instagram: [] } }, "INVALID_REQUEST"],
    ["an account that is not eligible", { accountsByPlatform: { instagram: ["zzz"] } }, "INVALID_REQUEST"],
    ["no frequency", { postsPerWeek: null }, "INVALID_REQUEST"],
    ["a frequency of 8", { postsPerWeek: 8 }, "INVALID_REQUEST"],
    ["no scope", { frequencyScope: null }, "INVALID_REQUEST"],
    ["no objective", { objective: "  " }, "INVALID_REQUEST"],
  ])("refuses %s", (_name, change, code) => {
    const out = validateConfirmable({ ...ready(), ...change } as never, platforms, NOW);
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.refusal.status).toBe(400);
      expect(out.refusal.body.code).toBe(code);
    }
  });
});

describe("AI suggestions and the person's answers", () => {
  it("marks an AI suggestion as suggested and a person's answer as confirmed", () => {
    const ai = mergeSettings(emptyDraftSettings(), { postsPerWeek: 3, brandContext: { tone: "warm" } }, "ai");
    expect(ai.suggestedFields.sort()).toEqual(["brandContext", "postsPerWeek"]);
    const person = mergeSettings(ai, { postsPerWeek: 4 }, "person");
    expect(person.postsPerWeek).toBe(4);
    expect(person.suggestedFields).toEqual(["brandContext"]);
    expect(person.brandContext.tone).toBe("warm");
  });
  it("defaults the content language to English, and keeps a chosen one through confirmation", () => {
    expect(emptyDraftSettings().contentLanguage).toBe("en");
    const id = mergeSettings(emptyDraftSettings(), { contentLanguage: "id" }, "ai");
    expect(id).toMatchObject({ contentLanguage: "id", suggestedFields: ["contentLanguage"] });
    const out = validateConfirmable({ ...ready(), contentLanguage: "id" } as never, platforms, NOW);
    expect(out.ok && out.settings.contentLanguage).toBe("id");
  });
  it("drops what is not eligible from a suggestion", () => {
    const out = sanitizeSuggestion({ quarter: "2020-Q1", platforms: ["instagram", "tiktok"], accountsByPlatform: { instagram: ["a1", "nope"], tiktok: ["x"] } }, platforms, NOW);
    expect(out.quarter).toBeUndefined();
    expect(out.platforms).toEqual(["instagram"]);
    expect(out.accountsByPlatform).toEqual({ instagram: ["a1"] });
  });
});

describe("template compatibility", () => {
  const t = { category: "Tips/How To", format: "carousel", platforms: ["instagram"] };
  it("needs the same category, format and platform", () => {
    expect(templateFits(t, { platform: "instagram", category: "Tips/How To", format: "carousel" })).toBe(true);
    expect(templateFits(t, { platform: "linkedin", category: "Tips/How To", format: "carousel" })).toBe(false);
    expect(templateFits(t, { platform: "instagram", category: "Tips/How To", format: "single" })).toBe(false);
    expect(templateFits({ ...t, format: null }, { platform: "instagram", category: "Tips/How To", format: "single" })).toBe(false);
  });
});

describe("which templates make a platform plannable", () => {
  const ok = { category: "Tips/How To", format: "carousel", platforms: ["instagram"] };
  it("accepts a plan category in single or carousel format on the platform", () => {
    expect(isUsableTemplateForPlatform(ok, "instagram")).toBe(true);
    expect(isUsableTemplateForPlatform({ ...ok, format: "single" }, "instagram")).toBe(true);
  });
  it.each([
    ["no format", { format: null }],
    ["a reel cover", { format: "reel_cover" }],
    ["a story", { format: "story" }],
    ["a video", { format: "video" }],
    ["Ask Me Anything (no pillar)", { category: "Ask Me Anything" }],
    ["an unknown category", { category: "Nope" }],
    ["no category", { category: null }],
    ["another platform", { platforms: ["linkedin"] }],
  ])("rejects %s", (_n, change) => {
    expect(isUsableTemplateForPlatform({ ...ok, ...change } as never, "instagram")).toBe(false);
  });
});
const none = (): Occupancy => ({ hard: new Map(), soft: new Map() });
const base = { from: "2027-01-01", to: "2027-03-31", postsPerWeek: 2 };

describe("the schedule", () => {
  it("counts the days of the period", () => {
    expect(dayCount("2027-01-01", "2027-03-31")).toBe(90);
  });

  it("spreads evenly and in WIB dates, round-robin for an all-platforms count", () => {
    const r = computeSlots({ ...base, platforms: [{ platform: "instagram", accountIds: ["a1", "a2"] }, { platform: "linkedin", accountIds: ["l1"] }], scope: "all_platforms", occupancy: none() });
    expect(r.slots).toHaveLength(Math.round((2 * 90) / 7)); // 26 in total
    expect(r.slots.filter((s) => s.platform === "instagram")).toHaveLength(13);
    expect(r.slots.every((s) => s.plannedDate >= "2027-01-01" && s.plannedDate <= "2027-03-31")).toBe(true);
    expect(r.slots.map((s) => s.orderIndex)).toEqual(r.slots.map((_, i) => i));
    const dates = r.slots.map((s) => s.plannedDate);
    expect([...dates].sort()).toEqual(dates);
    // several accounts on one platform make ONE shared item
    expect(r.slots.find((s) => s.platform === "instagram")?.accountIds).toEqual(["a1", "a2"]);
  });

  it("gives every platform the full count when it is per platform", () => {
    const r = computeSlots({ ...base, platforms: [{ platform: "instagram", accountIds: ["a1"] }, { platform: "linkedin", accountIds: ["l1"] }], scope: "per_platform", occupancy: none() });
    expect(r.slots.filter((s) => s.platform === "instagram")).toHaveLength(26);
    expect(r.slots.filter((s) => s.platform === "linkedin")).toHaveLength(26);
  });

  it("never puts two items of one platform on one day", () => {
    const r = computeSlots({ ...base, postsPerWeek: 7, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: none() });
    expect(new Set(r.slots.map((s) => s.plannedDate)).size).toBe(r.slots.length);
  });

  it("moves away from days that already hold a scheduled post, and says so", () => {
    const free = computeSlots({ ...base, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: none() });
    const taken = new Set(free.slots.map((s) => s.plannedDate));
    const r = computeSlots({ ...base, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: { hard: new Map([["instagram", taken]]), soft: new Map() } });
    expect(r.slots).toHaveLength(free.slots.length);
    expect(r.slots.some((s) => taken.has(s.plannedDate))).toBe(false);
    expect(r.shifted).toBeGreaterThan(0);
    expect(r.hardOverlaps).toEqual([]);
  });

  it("prefers a day without a dated draft, and reports an overlap only when there is no other day", () => {
    const all = new Set(Array.from({ length: 7 }, (_, i) => `2027-01-0${i + 1}`));
    const r = computeSlots({ from: "2027-01-01", to: "2027-01-07", postsPerWeek: 7, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: { hard: new Map(), soft: new Map([["instagram", all]]) } });
    expect(r.slots).toHaveLength(7);
    expect(r.softOverlaps).toHaveLength(7);
    const text = explainDistribution({ quarterLabel: "Q1 2027", from: "2027-01-01", to: "2027-01-07", postsPerWeek: 7, scope: "per_platform", platforms: [{ platform: "instagram", label: "Instagram" }], result: r, existing: { hard: 0, soft: 7 } });
    expect(text).toMatch(/dated draft/);
  });

  it("does not claim Analytics-based timing", () => {
    const r = computeSlots({ ...base, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: none() });
    const text = explainDistribution({ quarterLabel: "Q1 2027", from: base.from, to: base.to, postsPerWeek: 2, scope: "per_platform", platforms: [{ platform: "instagram", label: "Instagram" }], result: r, existing: { hard: 2, soft: 0 } });
    expect(text).toMatch(/not based on Analytics/);
    expect(text).toMatch(/evenly/);
    expect(text).toMatch(/2 already scheduled post/);
  });

  it("counts the confirmed frequency in both modes, with one shared Instagram item and separate LinkedIn items", () => {
    const ps = [{ platform: "instagram", accountIds: ["a1", "a2"] }, { platform: "linkedin", accountIds: ["l1"] }];
    const per = computeSlots({ ...base, platforms: ps, scope: "per_platform", occupancy: none() });
    const all = computeSlots({ ...base, platforms: ps, scope: "all_platforms", occupancy: none() });
    expect(per.slots).toHaveLength(52); // 26 for each platform
    expect(all.slots).toHaveLength(26); // 26 in total, shared out in turn
    for (const r of [per, all]) {
      expect(r.slots.filter((s) => s.platform === "instagram").every((s) => s.accountIds.join() === "a1,a2")).toBe(true); // ONE item for both accounts
      expect(r.slots.filter((s) => s.platform === "linkedin").every((s) => s.accountIds.join() === "l1")).toBe(true);
    }
    expect(new Set(per.slots.filter((s) => s.platform === "instagram").map((s) => s.plannedDate)).size).toBe(26);
  });

  it("names a platform that gets no item when the all-platforms total is lower than the platforms", () => {
    const labelled = [{ platform: "instagram", label: "Instagram" }, { platform: "linkedin", label: "LinkedIn" }, { platform: "mastodon", label: "Mastodon" }];
    const r = computeSlots({ from: "2027-01-01", to: "2027-01-07", postsPerWeek: 1, platforms: labelled.map((p) => ({ platform: p.platform, accountIds: [p.platform[0]] })), scope: "all_platforms", occupancy: none() });
    expect(r.slots).toHaveLength(1);
    const text = explainDistribution({ quarterLabel: "Q1 2027", from: "2027-01-01", to: "2027-01-07", postsPerWeek: 1, scope: "all_platforms", platforms: labelled, result: r, existing: { hard: 0, soft: 0 } });
    expect(text).toMatch(/No item was planned for LinkedIn, Mastodon/);
    expect(text).not.toMatch(/No item was planned for[^.]*Instagram/);
    expect(text).toMatch(/not based on Analytics/);
    expect(text).toMatch(/Instagram, LinkedIn, Mastodon each get an even spread/);
    expect(text).not.toMatch(/best day|recommended|Analytics-backed/i);
  });

  it("does not mention an unplanned platform when every platform has an item", () => {
    const labelled = [{ platform: "instagram", label: "Instagram" }];
    const r = computeSlots({ ...base, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: none() });
    expect(explainDistribution({ quarterLabel: "Q1 2027", from: base.from, to: base.to, postsPerWeek: 2, scope: "per_platform", platforms: labelled, result: r, existing: { hard: 0, soft: 0 } })).not.toMatch(/No item was planned/);
  });

  it("plans one item at least, and nothing for an empty period", () => {
    expect(computeSlots({ from: "2027-03-31", to: "2027-03-31", postsPerWeek: 1, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: none() }).slots).toHaveLength(1);
    expect(computeSlots({ from: "2027-04-02", to: "2027-04-01", postsPerWeek: 1, platforms: [{ platform: "instagram", accountIds: ["a1"] }], scope: "per_platform", occupancy: none() }).slots).toHaveLength(0);
  });
});
