// The Pillar & format tab's small rules, with no screen: the period the picker shows before the server answers, how wide a bar is, what
// the difference from the target is called and how it is coloured, and which target a person may save.
import { describe, expect, it } from "vitest";
import {
  barPercent, diffBadge, markerPercent, pillarLabel, categoryLabel, periodParam, pillarsCsv, pillarsCsvName, targetProblem, targetsFrom, targetTotal, ytdPeriod,
  type ApiPillars,
} from "./analytics-pillars";

describe("year to date", () => {
  it("names the period the way the server does: Jan to the month we are in (WIB)", () => {
    expect(ytdPeriod(new Date("2026-12-18T05:00:00Z"))).toEqual({ key: "ytd", label: "Jan–Dec 2026" });
    expect(ytdPeriod(new Date("2026-03-01T05:00:00Z"))).toEqual({ key: "ytd", label: "Jan–Mar 2026" });
  });

  it("in January it is that one month, and WIB decides the month", () => {
    expect(ytdPeriod(new Date("2026-01-10T05:00:00Z")).label).toBe("Jan 2026");
    expect(ytdPeriod(new Date("2026-12-31T17:30:00Z")).label).toBe("Jan 2027"); // already 1 Jan in Jakarta
  });
});

describe("the period in the address", () => {
  it("the Pillar tab takes year to date, a year and a month", () => {
    expect(periodParam("ytd", "pillars")).toBe("ytd");
    expect(periodParam("2025", "pillars")).toBe("2025");
    expect(periodParam("2026-11", "pillars")).toBe("2026-11");
  });

  it("the other tabs know only a month: a year or year to date is no choice there", () => {
    expect(periodParam("2026-11", "overview")).toBe("2026-11");
    expect(periodParam("ytd", "overview")).toBeNull();
    expect(periodParam("2025", "posts")).toBeNull();
  });

  it.each([[null], [""], ["nov"], ["2026-13"], ["20255"], ["ytd2"]])("%j is no period", (v) => {
    expect(periodParam(v, "pillars")).toBeNull();
  });
});

describe("a bar", () => {
  it("is as wide as its value is of the biggest in the table", () => {
    expect(barPercent(1980, 3120)).toBeCloseTo(63.46, 1);
    expect(barPercent(3120, 3120)).toBe(100);
  });

  it("no number, no biggest, or nothing to compare with is an empty bar, never NaN or over 100", () => {
    expect(barPercent(null, 3120)).toBe(0);
    expect(barPercent(100, null)).toBe(0);
    expect(barPercent(100, 0)).toBe(0);
    expect(barPercent(0, 100)).toBe(0);
    expect(barPercent(500, 100)).toBe(100);
  });

  it("a real, tiny value still shows a sliver so it is not mistaken for nothing", () => {
    expect(barPercent(1, 10_000)).toBe(2);
  });
});

describe("the mix marker", () => {
  it("the share is the bar's width and the target the marker's place, both out of 100", () => {
    expect(markerPercent(45)).toBe(45);
    expect(markerPercent(null)).toBe(0);
    expect(markerPercent(130)).toBe(100);
  });
});

describe("the difference from the target", () => {
  it("5 points or less either way is on plan (grey), more than +5 is over (blue), less than −5 is under (red)", () => {
    expect(diffBadge(10)).toEqual({ tone: "over", text: "+10 pts" });
    expect(diffBadge(6)).toEqual({ tone: "over", text: "+6 pts" });
    expect(diffBadge(5)).toEqual({ tone: "on", text: "+5 pts" });
    expect(diffBadge(0)).toEqual({ tone: "on", text: "0 pts" });
    expect(diffBadge(-5)).toEqual({ tone: "on", text: "−5 pts" });
    expect(diffBadge(-6)).toEqual({ tone: "under", text: "−6 pts" });
    expect(diffBadge(-12)).toEqual({ tone: "under", text: "−12 pts" });
  });

  it("no difference to show (no target, or no posts) is no badge", () => {
    expect(diffBadge(null)).toBeNull();
  });
});

describe("names", () => {
  it("a content with no pillar or with a category the app does not know is named, not left blank", () => {
    expect(pillarLabel("Educational")).toBe("Educational");
    expect(pillarLabel(null)).toBe("No pillar");
    expect(categoryLabel("Tips/How To")).toBe("Tips/How To");
    expect(categoryLabel(null)).toBe("Uncategorized");
  });
});

describe("the target a person types", () => {
  const typed = { Educational: "35", Conversational: "25", Promotional: "25", Entertainment: "15" };

  it("adds up what is typed; an empty box is 0", () => {
    expect(targetTotal(typed)).toBe(100);
    expect(targetTotal({ ...typed, Entertainment: "" })).toBe(85);
  });

  it("a total of exactly 100 and four whole numbers is no problem, and becomes the numbers to save", () => {
    expect(targetProblem(typed)).toBeNull();
    expect(targetsFrom(typed)).toEqual({ Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 });
  });

  it("says how far from 100 it is, either way", () => {
    expect(targetProblem({ ...typed, Entertainment: "5" })).toBe("10 left to assign");
    expect(targetProblem({ ...typed, Entertainment: "20" })).toBe("5 over 100");
    expect(targetProblem({ Educational: "", Conversational: "", Promotional: "", Entertainment: "" })).toBe("100 left to assign");
  });

  it.each([["3.5"], ["-5"], ["abc"], ["101"], ["1e2"], [" 5"]])("%j is not a whole number from 0 to 100", (bad) => {
    expect(targetProblem({ ...typed, Educational: bad })).toBe("Use whole numbers from 0 to 100");
  });
});

describe("the export", () => {
  const avg = (posts: number, sample: number, avgViews: number | null, avgReach: number | null, avgRate: number | null) => ({ posts, sample, enough: sample >= 5, avgViews, avgReach, avgRate });
  const answer = (patch: Partial<ApiPillars> = {}): ApiPillars => ({
    period: { key: "ytd", label: "Jan–Nov 2026" },
    platform: "all",
    periods: [],
    cap: null,
    targets: { Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 },
    pillars: [{ pillar: "Educational", ...avg(29, 29, 1980, 1650, 9.1) }, { pillar: null, ...avg(3, 2, 800, null, null) }],
    mix: {
      total: 32, noPillar: 3, hasTarget: true,
      rows: [
        { pillar: "Educational", posts: 29, actual: 91, target: 35, diff: 56 },
        { pillar: "Entertainment", posts: 0, actual: 0, target: 15, diff: -15 },
      ],
    },
    categories: [{ category: "Tips/How To", pillar: "Educational", ...avg(9, 9, 2260, 1890, 10.4) }, { category: null, pillar: null, ...avg(3, 2, 800, null, null) }],
    ...patch,
  });
  const lines = (o: ApiPillars) => pillarsCsv(o).split("\r\n");

  it("is named after the period; year to date says the month it ends with", () => {
    expect(pillarsCsvName(answer())).toBe("lilt-pillars-ytd-2026-11.csv");
    expect(pillarsCsvName(answer({ period: { key: "ytd", label: "Jan 2027" } }))).toBe("lilt-pillars-ytd-2027-01.csv");
    expect(pillarsCsvName(answer({ period: { key: "ytd", label: "?" } }))).toBe("lilt-pillars-ytd.csv");
    expect(pillarsCsvName(answer({ period: { key: "2025", label: "Jan–Dec 2025" } }))).toBe("lilt-pillars-2025.csv");
    expect(pillarsCsvName(answer({ period: { key: "2026-10", label: "Oct 2026" } }))).toBe("lilt-pillars-2026-10.csv");
  });

  it("three blocks in the screen's order: pillars, the mix against the target, categories", () => {
    expect(lines(answer())).toEqual([
      '"Period","Jan–Nov 2026"',
      '"Platform","All platforms"',
      "",
      '"Average performance by pillar"',
      '"Pillar","Posts","Sample (n)","Avg views","Avg reach","Avg ER (%)","Enough data"',
      '"Educational",29,29,1980,1650,9.1,"Yes"',
      '"No pillar",3,2,800,,,"No"',
      "",
      '"Posting mix vs target"',
      '"Pillar","Posts","Actual (%)","Target (%)","Diff (pts)"',
      '"Educational",29,91,35,56',
      '"Entertainment",0,0,15,-15',
      '"Posts with no pillar (not in the shares)",3',
      "",
      '"Average performance by category"',
      '"Category","Pillar","Posts","Sample (n)","Avg views","Avg reach","Avg ER (%)","Enough data"',
      '"Tips/How To","Educational",9,9,2260,1890,10.4,"Yes"',
      '"Uncategorized","No pillar",3,2,800,,,"No"',
      "",
    ]);
  });

  it("names the platform picked, says when the period was cut, and leaves out the no-pillar line when every post has one", () => {
    const csv = lines(answer({ platform: "linkedin", cap: 2000, mix: { total: 29, noPillar: 0, hasTarget: false, rows: [{ pillar: "Educational", posts: 29, actual: 100, target: null, diff: null }] } }));
    expect(csv[1]).toBe('"Platform","LinkedIn"');
    expect(csv[2]).toBe('"Note","Based on the first 2,000 posts of this period"');
    expect(csv).toContain('"Educational",29,100,,');
    expect(csv.some((l) => l.startsWith('"Posts with no pillar'))).toBe(false);
  });
});
