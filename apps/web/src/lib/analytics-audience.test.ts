import { describe, expect, it } from "vitest";
import { asOfText, audienceCsv, audienceCsvName, dayLabel, fitSentence, gainedText, isEmptyAudience, toggle, type ApiAudience } from "./analytics-audience";

describe("the Audience tab's words", () => {
  it("a day on the axis is its day and month", () => {
    expect(dayLabel("2026-11-01")).toBe("1 Nov");
    expect(dayLabel("2026-12-30")).toBe("30 Dec");
  });

  it("when the breakdowns were read, in WIB", () => {
    expect(asOfText("2026-12-17T18:30:00Z")).toBe("as of 18 Dec 2026"); // 01:30 WIB the next day
  });

  it("the month's new followers as a chip; none stored is no chip, a real zero is one", () => {
    expect(gainedText(1112)).toBe("+1,112 this period");
    expect(gainedText(0)).toBe("+0 this period");
    expect(gainedText(null)).toBeNull();
  });

  it("the target card names up to three industries, more as a count", () => {
    expect(fitSentence(["Mining"], 1)).toBe("of followers work in Mining");
    expect(fitSentence(["Mining", "Farming"], 2)).toBe("of followers work in Mining or Farming");
    expect(fitSentence(["Mining", "Farming", "Government Administration"], 3)).toBe("of followers work in Mining, Farming or Government Administration");
    expect(fitSentence(["Mining", "Farming", "Government Administration", "Utilities"], 5)).toBe("of followers work in your 5 target industries");
    expect(fitSentence([], 1)).toBe("of followers work in your target industry"); // its followers left, or it has no name yet
    expect(fitSentence([], 2)).toBe("of followers work in your 2 target industries");
  });

  it("ticking adds a code, ticking again takes it off", () => {
    expect(toggle(["a"], "b")).toEqual(["a", "b"]);
    expect(toggle(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("the export", () => {
  const none = { industry: [], seniority: [], function: [], companySize: [], country: [] };
  const answer = (patch: Partial<ApiAudience> = {}): ApiAudience => ({
    month: { key: "2026-11", label: "Nov 2026", running: false },
    months: [],
    sync: { lastSyncedAt: null, platforms: [] },
    readable: { instagram: true, linkedin: true },
    daily: { days: [{ day: "2026-11-01", instagram: 4, linkedin: 0 }, { day: "2026-11-02", instagram: null, linkedin: 6 }] },
    followers: { instagram: { now: 3532, gained: 4 }, linkedin: { now: null, gained: 6 } },
    linkedin: {
      asOf: "2026-11-30T00:00:00Z",
      facets: { ...none, industry: [{ key: "urn:li:industry:56", label: "Mining", share: 60, target: true }, { key: "other", label: "Other", share: 40, target: false }], seniority: [{ key: "urn:li:seniority:5", label: "Manager", share: 100, target: false }] },
      targetFit: { share: 60, industries: ["Mining"] },
    },
    instagram: { asOf: null, facets: { city: [], age: [{ key: "25-34", label: "25–34", share: 100, target: false }], gender: [], country: [] } },
    targets: { industries: ["urn:li:industry:56"], seniorities: [] },
    targetChoices: { industries: [], seniorities: [] },
    ...patch,
  });

  it("is named after the month", () => {
    expect(audienceCsvName(answer())).toBe("lilt-audience-2026-11.csv");
  });

  it("the days, the followers, the target market, then LinkedIn's cards (with Target) and Instagram's, as on screen", () => {
    expect(audienceCsv(answer()).split("\r\n")).toEqual([
      '"Period","Nov 2026"',
      "",
      '"New followers per day"',
      '"Date","Instagram","LinkedIn"',
      '"2026-11-01",4,0',
      '"2026-11-02",,6',
      "",
      '"Followers"',
      '"Platform","Followers now","New this period"',
      '"Instagram",3532,4',
      '"LinkedIn",,6',
      "",
      '"Target-market fit · LinkedIn (%)",60',
      "",
      '"LinkedIn followers · as of 30 Nov 2026"',
      '"Breakdown","Group","Share (%)","Target"',
      '"Industry","Mining",60,"Yes"',
      '"Industry","Other",40,"No"',
      '"Seniority","Manager",100,"No"',
      "",
      '"Instagram followers"',
      '"Breakdown","Group","Share (%)"',
      '"Age group","25–34",100',
      "",
    ]);
  });

  it("no target market: no target line", () => {
    expect(audienceCsv(answer({ linkedin: { ...answer().linkedin, targetFit: null } }))).not.toContain("Target-market fit");
  });

  it("is empty only with no day, no follower count and no breakdown at all", () => {
    const blank = answer({
      daily: { days: [{ day: "2026-11-01", instagram: null, linkedin: null }] },
      followers: { instagram: { now: null, gained: null }, linkedin: { now: null, gained: null } },
      linkedin: { asOf: null, facets: none, targetFit: null },
      instagram: { asOf: null, facets: { city: [], age: [], gender: [], country: [] } },
    });
    expect(isEmptyAudience(blank)).toBe(true);
    expect(isEmptyAudience({ ...blank, daily: { days: [{ day: "2026-11-01", instagram: 0, linkedin: null }] } })).toBe(false);
    expect(isEmptyAudience({ ...blank, daily: { days: [{ day: "2026-11-01", instagram: null, linkedin: 3 }] } })).toBe(false);
    expect(isEmptyAudience({ ...blank, followers: { ...blank.followers, linkedin: { now: 5, gained: null } } })).toBe(false);
    expect(isEmptyAudience({ ...blank, followers: { ...blank.followers, linkedin: { now: null, gained: 5 } } })).toBe(false);
    expect(isEmptyAudience({ ...blank, instagram: { asOf: null, facets: { city: [], age: [], gender: [{ key: "M", label: "Men", share: 100, target: false }], country: [] } } })).toBe(false);
  });
});
