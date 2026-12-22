import { describe, expect, it } from "vitest";
import { diffText, emptyReason, missingAccounts, mirroringCsv, mirroringCsvName, patternBar, patternSummary, strongerText, type ApiMirroring, type PatternRow } from "./analytics-mirroring";

const row = (category: PatternRow["category"], n: number, instagramViews: number, linkedinViews: number): PatternRow => ({
  category, n, enough: n >= 5, instagramViews, linkedinViews,
  diff: instagramViews > 0 ? Math.round(((linkedinViews - instagramViews) / instagramViews) * 100) : null,
});

describe("a difference", () => {
  it("is signed whole percent with a real minus sign; no difference is a dash", () => {
    expect(diffText(140)).toBe("+140%");
    expect(diffText(-25)).toBe("−25%");
    expect(diffText(0)).toBe("0%");
    expect(diffText(null)).toBe("–");
  });

  it("stronger on names the platform, or says even, or nothing", () => {
    expect(strongerText("linkedin")).toBe("LinkedIn");
    expect(strongerText("instagram")).toBe("Instagram");
    expect(strongerText("even")).toBe("Even");
    expect(strongerText(null)).toBe("–");
  });
});

describe("a pattern bar", () => {
  const rows = [row("Product Features", 6, 100, 340), row("Behind the Scene", 2, 100, 69), row("Commemorative Content", 8, 0, 50)];

  it("is the share of the biggest difference either way, on its own half of the chart", () => {
    expect(patternBar(240, rows)).toBe(100);
    expect(patternBar(-31, rows)).toBe(13);
  });

  it("the biggest difference may be on the Instagram side", () => {
    const igBig = [row("Behind the Scene", 6, 100, 20), row("Product Features", 6, 100, 140)];
    expect(patternBar(-80, igBig)).toBe(100);
    expect(patternBar(40, igBig)).toBe(50);
  });

  it("a small real difference still shows, none shows nothing", () => {
    expect(patternBar(1, rows)).toBe(2);
    expect(patternBar(0, rows)).toBe(0);
    expect(patternBar(null, rows)).toBe(0);
  });
});

describe("the summary under the chart", () => {
  it("the design's sentence: the strongest category with enough posts, and the only one on the other side too thin to decide", () => {
    const rows = [row("Product Features", 6, 1000, 3400), row("Geospatial Insight/Expertise", 9, 1000, 2180), row("Behind the Scene", 2, 1000, 690)];
    expect(patternSummary(rows)).toBe(
      "Product Features run about 3.4× stronger on LinkedIn than on Instagram. Behind the Scene is the only category stronger on Instagram, but with n = 2 it is not enough to decide yet.",
    );
  });

  it("a strong side each, with enough posts, is two plain sentences; a whole ratio has no decimal", () => {
    const rows = [row("Product Features", 6, 1000, 2000), row(null, 5, 1500, 1000)];
    expect(patternSummary(rows)).toBe("Product Features run about 2× stronger on LinkedIn than on Instagram. Uncategorized run about 1.5× stronger on Instagram than on LinkedIn.");
  });

  it("the strongest is found whatever order the rows come in", () => {
    const rows = [row("Tips/How To", 9, 1000, 1500), row("Product Features", 6, 1000, 3000), row("Case Study", 5, 1000, 900), row("Behind the Scene", 5, 1000, 500)];
    expect(patternSummary(rows)).toBe("Product Features run about 3× stronger on LinkedIn than on Instagram. Behind the Scene run about 2× stronger on Instagram than on LinkedIn.");
  });

  it("several thin ones on the other side are named together", () => {
    const rows = [row("Product Features", 6, 1000, 2000), row("Behind the Scene", 2, 100, 50), row("Tips/How To", 3, 100, 80), row("Case Study", 1, 100, 90)];
    expect(patternSummary(rows)).toBe(
      "Product Features run about 2× stronger on LinkedIn than on Instagram. Behind the Scene, Tips/How To and Case Study are stronger on Instagram, but with fewer than 5 posts each that is not enough to decide yet.",
    );
  });

  it("nothing with enough posts is no sentence at all, and neither is an empty chart", () => {
    expect(patternSummary([row("Product Features", 4, 1000, 3000), row("Behind the Scene", 2, 1000, 500)])).toBeNull();
    expect(patternSummary([])).toBeNull();
  });

  it("a category LinkedIn gave no views to is never the strongest on Instagram (no \"Infinity×\")", () => {
    const rows = [row("Product Features", 6, 1000, 2000), row("Behind the Scene", 6, 1000, 0), row("Case Study", 5, 1000, 500)];
    expect(patternSummary(rows)).toBe("Product Features run about 2× stronger on LinkedIn than on Instagram. Case Study run about 2× stronger on Instagram than on LinkedIn.");
    expect(patternSummary([row("Behind the Scene", 6, 1000, 0)])).toBeNull();
  });

  it("an even category or one Instagram never gave views to is on neither side", () => {
    expect(patternSummary([row("Product Features", 6, 1000, 1000), row("Case Study", 2, 0, 900)])).toBeNull();
  });
});

describe("why the table is empty", () => {
  const ok = { readable: { instagram: true, linkedin: true }, mirroringGroup: true };

  it("a platform that cannot be read comes first, then no mirroring group, else the period simply has none", () => {
    expect(emptyReason({ ...ok, readable: { instagram: true, linkedin: false } })).toBe("unreadable");
    expect(emptyReason({ ...ok, readable: { instagram: true, linkedin: false }, mirroringGroup: false })).toBe("unreadable");
    expect(emptyReason({ ...ok, mirroringGroup: false })).toBe("no-group");
    expect(emptyReason(ok)).toBe("none");
  });

  it("names what to connect", () => {
    expect(missingAccounts({ instagram: true, linkedin: false })).toBe("a LinkedIn Company Page");
    expect(missingAccounts({ instagram: false, linkedin: true })).toBe("an Instagram account");
    expect(missingAccounts({ instagram: false, linkedin: false })).toBe("an Instagram account and a LinkedIn Company Page");
  });
});

describe("the export", () => {
  const side = (views: number | null, engagement: number | null, rate: number | null) => ({ views, engagement, rate });
  const answer = (patch: Partial<ApiMirroring> = {}): ApiMirroring => ({
    month: { key: "2026-11", label: "Nov 2026", running: false },
    months: [],
    patternPeriod: { label: "Jan–Nov 2026" },
    cap: null,
    setup: { readable: { instagram: true, linkedin: true }, mirroringGroup: true },
    sync: { lastSyncedAt: null, platforms: [] },
    contents: [
      { id: "a", title: "EUDR, \"apa\" yang berubah", date: "2026-11-20", category: "Geospatial Insight/Expertise", instagram: side(1240, 120, 10.9), linkedin: side(2980, 190, 7.9), viewsDiff: 140, engagementDiff: 58, stronger: "linkedin" },
      { id: "b", title: "=Belum tersinkron", date: "2026-11-02", category: null, instagram: side(null, null, null), linkedin: side(500, 0, null), viewsDiff: null, engagementDiff: null, stronger: null },
    ],
    categories: [
      { category: "Product Features", n: 6, enough: true, instagramViews: 1000, linkedinViews: 3400, diff: 240 },
      { category: null, n: 2, enough: false, instagramViews: 1000, linkedinViews: 690, diff: -31 },
    ],
    ...patch,
  });
  const lines = (o: ApiMirroring) => mirroringCsv(o).split("\r\n");

  it("is named after the month", () => {
    expect(mirroringCsvName(answer())).toBe("lilt-mirroring-2026-11.csv");
  });

  it("two blocks: the contents side by side as on screen, then the pattern per category in the chart's order", () => {
    expect(lines(answer())).toEqual([
      '"Period","Nov 2026"',
      '"Difference","LinkedIn vs Instagram"',
      "",
      '"Mirrored contents · side by side"',
      '"Date","Title","Category","Views IG","Views LI","Views diff (%)","Eng. IG","Eng. LI","Eng. diff (%)","ER IG (%)","ER LI (%)","Stronger on"',
      '"2026-11-20","EUDR, ""apa"" yang berubah","Geospatial Insight/Expertise",1240,2980,140,120,190,58,10.9,7.9,"LinkedIn"',
      `"2026-11-02","'=Belum tersinkron","Uncategorized",,500,,,0,,,,`,
      "",
      '"Pattern per category · Jan–Nov 2026"',
      '"Category","Contents (n)","Instagram views","LinkedIn views","Diff LinkedIn vs Instagram (%)","Enough data"',
      '"Product Features",6,1000,3400,240,"Yes"',
      '"Uncategorized",2,1000,690,-31,"No"',
      "",
    ]);
  });

  it("a period cut at the cap says so at the top", () => {
    expect(lines(answer({ cap: 2000 }))[2]).toBe('"Note","Based on the first 2,000 posts of Jan–Nov 2026"');
  });
});
