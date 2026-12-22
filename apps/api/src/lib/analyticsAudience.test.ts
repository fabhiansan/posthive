// The Audience tab's rules, with no database: new followers per day, the followers now, a card's rows (largest four and Other, age and
// gender whole), the target market, and what a target may be.
import { describe, expect, it } from "vitest";
import { addAccounts, buildAudience, cardRows, parseAudienceTargets, readAudienceTargets, type AudienceInput, type AudienceRow } from "./analyticsAudience.js";

const NOW = new Date("2026-12-18T05:00:00Z"); // 12:00 WIB
const slice = (key: string, count: number, label = key) => ({ key, label, count });
const ind = (n: number) => `urn:li:industry:${n}`;
const sen = (n: number) => `urn:li:seniority:${n}`;
const NONE = new Set<string>();

const LI_PAGE: AudienceRow = {
  platform: "linkedin", followers: 3066, demographicsAt: new Date("2026-12-18T00:00:00Z"),
  demographics: {
    industry: [slice(ind(56), 280, "Mining"), slice(ind(4), 150, "Farming"), slice(ind(75), 100, "Government Administration"), slice(ind(48), 90, "Construction"), slice(ind(68), 80, "Higher Education"), slice(ind(96), 300, "IT Services")],
    seniority: [slice(sen(5), 240, "Manager"), slice(sen(4), 220, "Senior")],
  },
};
const IG: AudienceRow = {
  platform: "instagram", followers: 3532, demographicsAt: new Date("2026-12-17T00:00:00Z"),
  demographics: { age: [slice("25-34", 46, "25–34"), slice("13-17", 1, "13–17"), slice("18-24", 16, "18–24"), slice("35-44", 27, "35–44"), slice("45-54", 7, "45–54"), slice("55+", 3, "55+")], gender: [slice("M", 64, "Men"), slice("F", 35, "Women"), slice("U", 1, "Not specified")] },
};

const input = (patch: Partial<AudienceInput> = {}): AudienceInput => ({
  month: "2026-12", now: NOW, daily: [], audience: [LI_PAGE, IG], readable: { instagram: true, linkedin: true }, targets: null,
  accounts: [], lastSyncedAt: null, firstPublishedAt: null, ...patch,
});

describe("new followers per day", () => {
  it("a point per day of the month so far, both platforms; a day with nothing stored is null (no bar), a real 0 stays 0", () => {
    const a = buildAudience(input({ daily: [
      { platform: "instagram", day: "2026-12-01", views: null, followersGained: 4 },
      { platform: "linkedin", day: "2026-12-01", views: null, followersGained: 0 },
      { platform: "instagram", day: "2026-12-02", views: null, followersGained: null },
    ] }));
    expect(a.daily.days).toHaveLength(18);
    expect(a.daily.days[0]).toEqual({ day: "2026-12-01", instagram: 4, linkedin: 0 });
    expect(a.daily.days[1]).toEqual({ day: "2026-12-02", instagram: null, linkedin: null });
    expect(a.daily.days.at(-1)!.day).toBe("2026-12-18");
  });

  it("two accounts of a platform are added on a day; a month that is over has all its days", () => {
    const a = buildAudience(input({ month: "2026-11", daily: [
      { platform: "linkedin", day: "2026-11-30", views: null, followersGained: 3 },
      { platform: "linkedin", day: "2026-11-30", views: null, followersGained: 2 },
    ] }));
    expect(a.daily.days).toHaveLength(30);
    expect(a.daily.days.at(-1)).toEqual({ day: "2026-11-30", instagram: null, linkedin: 5 });
    expect(a.month).toEqual({ key: "2026-11", label: "Nov 2026", running: false });
  });
});

describe("the followers now", () => {
  it("each platform's accounts added; gained = the month's new followers; none stored is null, never 0", () => {
    const a = buildAudience(input({
      audience: [LI_PAGE, { ...LI_PAGE, followers: 34 }, { ...IG, followers: null }],
      daily: [{ platform: "linkedin", day: "2026-12-03", views: null, followersGained: 186 }],
    }));
    expect(a.followers).toEqual({ instagram: { now: null, gained: null }, linkedin: { now: 3100, gained: 186 } });
  });
});

describe("a card's rows", () => {
  it("in whole percent, largest first; more than five: the largest four and Other with the rest", () => {
    const rows = cardRows(LI_PAGE.demographics!.industry as never, "industry", NONE);
    expect(rows.map((r) => [r.label, r.share])).toEqual([["IT Services", 30], ["Mining", 28], ["Farming", 15], ["Government Administration", 10], ["Other", 17]]);
  });

  it("five or fewer are all shown, with no Other", () => {
    const rows = cardRows([slice("a", 3, "A"), slice("b", 1, "B")], "country", NONE);
    expect(rows.map((r) => [r.label, r.share])).toEqual([["A", 75], ["B", 25]]);
  });

  it("a code the platform could not name is always in Other, and counts toward the five", () => {
    expect(cardRows([slice("a", 5, "A"), slice("x", 5, "Other")], "function", NONE).map((r) => r.label)).toEqual(["A", "Other"]);
    const five = ["A", "B", "C", "D", "E"].map((l, i) => slice(l, 10 - i, l));
    expect(cardRows([...five, slice("x", 1, "Other")], "function", NONE).map((r) => [r.label, r.share])).toEqual([["A", 24], ["B", 22], ["C", 20], ["D", 17], ["Other", 17]]);
  });

  it("age and gender are whole, however many groups", () => {
    expect(cardRows(IG.demographics!.age as never, "age", NONE).map((r) => r.label)).toEqual(["25–34", "35–44", "18–24", "45–54", "55+", "13–17"]);
  });

  it("a target is marked; Other never is; an equal count is ordered by name", () => {
    const rows = cardRows([slice(sen(4), 5, "Senior"), slice(sen(5), 5, "Manager")], "seniority", new Set([sen(4)]));
    expect(rows).toEqual([{ key: sen(5), label: "Manager", share: 50, target: false }, { key: sen(4), label: "Senior", share: 50, target: true }]);
  });

  it("nothing given is no rows", () => {
    expect(cardRows([], "city", NONE)).toEqual([]);
    expect(cardRows([slice("a", 0, "A")], "city", NONE)).toEqual([]);
  });

  it("two accounts are added by code; a stored value that is not a breakdown is ignored", () => {
    const rows: AudienceRow[] = [
      { ...IG, demographics: { city: [slice("J", 3, "Jakarta"), { key: "B", label: "Bandung", count: -1 }, { nope: 1 }] } },
      { ...IG, demographics: { city: [slice("J", 2, "Jakarta")] } },
      { ...IG, demographics: "broken" },
      { ...IG, demographics: { city: "x" } },
    ];
    expect(addAccounts(rows, "city")).toEqual([slice("J", 5, "Jakarta")]);
  });
});

describe("the breakdowns in the answer", () => {
  it("LinkedIn's five cards and Instagram's four, each with the date it was read (the oldest account's)", () => {
    const a = buildAudience(input({ audience: [LI_PAGE, IG, { ...IG, demographicsAt: new Date("2026-12-10T00:00:00Z") }, { ...IG, demographics: null, demographicsAt: new Date("2026-12-01T00:00:00Z") }] }));
    expect(Object.keys(a.linkedin.facets)).toEqual(["industry", "seniority", "function", "companySize", "country"]);
    expect(Object.keys(a.instagram.facets)).toEqual(["city", "age", "gender", "country"]);
    expect(a.linkedin.facets.function).toEqual([]);
    expect(a.linkedin.asOf).toBe("2026-12-18T00:00:00.000Z");
    expect(a.instagram.asOf).toBe("2026-12-10T00:00:00.000Z"); // the account with no breakdowns does not count
    expect(a.instagram.facets.gender.map((r) => r.share)).toEqual([64, 35, 1]);
  });

  it("never read: no date", () => {
    const a = buildAudience(input({ audience: [] }));
    expect(a.linkedin.asOf).toBeNull();
    expect(a.instagram.asOf).toBeNull();
  });
});

describe("the target market", () => {
  const targets = { industries: [ind(56), ind(4), ind(75), ind(68)], seniorities: [sen(5)] };

  it("the share of LinkedIn followers in the target industries, over every industry (a small one in Other still counts), named largest first", () => {
    const a = buildAudience(input({ targets }));
    // 280 + 150 + 100 + 80 = 610 of 1000
    expect(a.linkedin.targetFit).toEqual({ share: 61, industries: ["Mining", "Farming", "Government Administration", "Higher Education"] });
    expect(a.linkedin.facets.industry.filter((r) => r.target).map((r) => r.label)).toEqual(["Mining", "Farming", "Government Administration"]);
    expect(a.linkedin.facets.seniority.find((r) => r.label === "Manager")!.target).toBe(true);
  });

  it("a target industry LinkedIn could not name this time counts in the number but is never named \"Other\" in the sentence", () => {
    const unnamed: AudienceRow = { ...LI_PAGE, demographics: { industry: [slice(ind(56), 60, "Mining"), slice(ind(77), 40, "Other")] } };
    expect(buildAudience(input({ audience: [unnamed], targets: { industries: [ind(56), ind(77)], seniorities: [] } })).linkedin.targetFit).toEqual({ share: 100, industries: ["Mining"] });
  });

  it("no target industries: no card number (seniorities alone only mark rows); no LinkedIn industries yet: no share", () => {
    expect(buildAudience(input({ targets: { industries: [], seniorities: [sen(5)] } })).linkedin.targetFit).toBeNull();
    expect(buildAudience(input({ targets: null })).linkedin.targetFit).toBeNull();
    expect(buildAudience(input({ targets, audience: [IG] })).linkedin.targetFit).toEqual({ share: null, industries: [] });
  });

  it("the dialog's choices: every industry and seniority LinkedIn named, largest first, never Other", () => {
    const a = buildAudience(input({ audience: [{ ...LI_PAGE, demographics: { ...LI_PAGE.demographics as object, seniority: [slice(sen(5), 240, "Manager"), slice(sen(99), 999, "Other")] } }] }));
    expect(a.targetChoices.industries.map((c) => c.label)).toEqual(["IT Services", "Mining", "Farming", "Government Administration", "Construction", "Higher Education"]);
    expect(a.targetChoices.seniorities).toEqual([{ key: sen(5), label: "Manager" }]);
  });

  it("what may be saved: LinkedIn industry and seniority codes, each once; none (or null) clears it; anything else is refused", () => {
    expect(parseAudienceTargets({ targets: { industries: [ind(56), ind(56)], seniorities: [sen(5)] } })).toEqual({ ok: true, targets: { industries: [ind(56)], seniorities: [sen(5)] } });
    expect(parseAudienceTargets({ targets: { industries: [], seniorities: [] } })).toEqual({ ok: true, targets: null });
    expect(parseAudienceTargets({ targets: null })).toEqual({ ok: true, targets: null });
    for (const bad of [{}, { targets: "x" }, { targets: [] }, { targets: { industries: [sen(5)], seniorities: [] } }, { targets: { industries: [ind(1)] } },
      { targets: { industries: ["urn:li:industry:1 OR 1"], seniorities: [] } }, { targets: { industries: Array.from({ length: 101 }, (_, i) => ind(i)), seniorities: [] } }, null]) {
      expect(parseAudienceTargets(bad).ok).toBe(false);
    }
  });

  it("a stored value that is not a target reads as none", () => {
    expect(readAudienceTargets(null)).toBeNull();
    expect(readAudienceTargets({ industries: "x" })).toBeNull();
    expect(readAudienceTargets({ industries: [ind(1)], seniorities: [] })).toEqual({ industries: [ind(1)], seniorities: [] });
  });
});

describe("the rest of the answer", () => {
  it("the months, the sync banner, and which platforms can be read", () => {
    const a = buildAudience(input({
      readable: { instagram: true, linkedin: false },
      accounts: [{ platform: "linkedin", expiresAt: null, canRead: false, personal: true }],
      lastSyncedAt: new Date("2026-12-18T00:00:00Z"), firstPublishedAt: new Date("2026-10-05T00:00:00Z"),
    }));
    expect(a.months.map((m) => m.key)).toEqual(["2026-12", "2026-11", "2026-10"]);
    expect(a.sync.lastSyncedAt).toBe("2026-12-18T00:00:00.000Z");
    expect(a.sync.platforms.find((p) => p.platform === "linkedin")!.status).toBe("personal");
    expect(a.readable).toEqual({ instagram: true, linkedin: false });
  });
});
