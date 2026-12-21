// The Pillar & format tab, with no database: the period (year to date, a year, a month), what counts, the averages, the "not enough data"
// flag, the mix against the target, and the target a person may save.
import { describe, expect, it } from "vitest";
import { buildPillars, parsePillarQuestion, parseTargets, periodList, readTargets, type PillarContent } from "./analyticsPillars.js";
import type { Stat } from "./analyticsOverview.js";

const NOW = new Date("2026-12-18T05:00:00Z"); // 12:00 WIB, 18 Dec 2026

const stat = (patch: Partial<Stat> = {}): Stat => ({ likes: 0, reposts: 0, replies: 0, views: 100, reach: 100, saves: null, clicks: null, ...patch });
const ig = (publishedAt: string, s: Stat | null = stat()) => ({ platform: "instagram" as const, publishedAt: new Date(publishedAt), stats: s });
const li = (publishedAt: string, s: Stat | null = stat()) => ({ platform: "linkedin" as const, publishedAt: new Date(publishedAt), stats: s });
const post = (id: string, targets: PillarContent["targets"], content: Record<string, unknown> = {}): PillarContent => ({ id, content: { title: id, ...content }, targets });
const EDU = { pillar: "Educational", category: "Tips/How To" };

const ask = (q: { month?: string; platform?: string } = {}, now = NOW) => {
  const r = parsePillarQuestion(q, now);
  if (!r.ok) throw new Error("expected ok");
  return r;
};
const build = (contents: PillarContent[], over: { month?: string; platform?: string; targets?: Parameters<typeof buildPillars>[0]["targets"]; cap?: number | null; first?: Date | null } = {}) => {
  const q = ask({ month: over.month, platform: over.platform });
  return buildPillars({ period: q.period, platform: q.platform, now: NOW, contents, firstPublishedAt: over.first ?? null, targets: over.targets ?? null, cap: over.cap ?? null });
};

describe("the question", () => {
  it("no month = year to date: 1 Jan of this year to the end of this month, WIB", () => {
    const { period } = ask();
    expect(period).toMatchObject({ key: "ytd", label: "Jan–Dec 2026" });
    expect(period.from.toISOString()).toBe("2025-12-31T17:00:00.000Z"); // 1 Jan 00:00 WIB
    expect(period.to.toISOString()).toBe("2026-12-31T17:00:00.000Z"); // 1 Jan 2027 00:00 WIB
  });

  it("year to date in January is just that month", () => {
    expect(ask({}, new Date("2026-01-10T05:00:00Z")).period.label).toBe("Jan 2026");
  });

  it("a finished year is Jan–Dec of that year", () => {
    const { period } = ask({ month: "2025" });
    expect(period).toMatchObject({ key: "2025", label: "Jan–Dec 2025" });
    expect(period.from.toISOString()).toBe("2024-12-31T17:00:00.000Z");
    expect(period.to.toISOString()).toBe("2025-12-31T17:00:00.000Z");
  });

  it("this year by its number is year to date", () => {
    expect(ask({ month: "2026" }).period.key).toBe("ytd");
  });

  it("a month is that month", () => {
    const { period } = ask({ month: "2026-11" });
    expect(period).toMatchObject({ key: "2026-11", label: "Nov 2026" });
    expect(period.from.toISOString()).toBe("2026-10-31T17:00:00.000Z");
    expect(period.to.toISOString()).toBe("2026-11-30T17:00:00.000Z");
  });

  it("the platform defaults to all and is checked", () => {
    expect(ask().platform).toBe("all");
    expect(ask({ platform: "linkedin" }).platform).toBe("linkedin");
    expect(parsePillarQuestion({ platform: "bluesky" }, NOW)).toMatchObject({ ok: false, body: { code: "INVALID_PLATFORM" } });
  });

  it.each([["2027"], ["2026-13"], ["2027-01"], ["nov"], [""], ["1999"], ["ytd2"]])("month %j is a 400 INVALID_MONTH", (month) => {
    expect(parsePillarQuestion({ month }, NOW)).toMatchObject({ ok: false, body: { code: "INVALID_MONTH" } });
  });

  it("a bad platform is refused with a good month too", () => {
    expect(parsePillarQuestion({ month: "2025", platform: "x" }, NOW)).toMatchObject({ ok: false, body: { code: "INVALID_PLATFORM" } });
  });
});

describe("the periods a person can pick", () => {
  it("year to date first, then each earlier year with data, then the months", () => {
    const list = periodList(NOW, new Date("2025-03-10T00:00:00Z"));
    expect(list.slice(0, 2)).toEqual([{ key: "ytd", label: "Jan–Dec 2026" }, { key: "2025", label: "Jan–Dec 2025" }]);
    expect(list[2]).toEqual({ key: "2026-12", label: "Dec 2026" });
    expect(list.at(-1)).toEqual({ key: "2025-03", label: "Mar 2025" });
  });

  it("in January year to date IS the month: it is offered once, not twice under the same label", () => {
    const list = periodList(new Date("2026-01-10T05:00:00Z"), new Date("2025-03-10T00:00:00Z"));
    expect(list.filter((p) => p.label === "Jan 2026")).toEqual([{ key: "ytd", label: "Jan 2026" }]);
    expect(list.slice(0, 3).map((p) => p.key)).toEqual(["ytd", "2025", "2025-12"]);
  });

  it("no year is offered when the first post is this year; none at all when nothing is published", () => {
    expect(periodList(NOW, new Date("2026-02-10T00:00:00Z")).map((p) => p.key).slice(0, 2)).toEqual(["ytd", "2026-12"]);
    expect(periodList(NOW, null).map((p) => p.key)).toEqual(["ytd", "2026-12"]);
  });
});

describe("what counts", () => {
  it("a content is in the period of its FIRST channel, mirrored once, whatever platform is asked", () => {
    const m = post("m", [ig("2025-12-31T10:00:00Z"), li("2026-01-03T03:00:00Z")], EDU); // IG 31 Dec 2025 (WIB), LinkedIn Jan
    expect(build([m], { month: "2025" }).pillars.map((p) => p.posts)).toEqual([1]);
    expect(build([m]).pillars).toEqual([]);
    expect(build([m], { month: "2025", platform: "linkedin" }).pillars.map((p) => p.posts)).toEqual([1]);
  });

  it("the platform filter keeps the contents that went there and counts that platform's numbers only", () => {
    const c = post("c", [ig("2026-11-05T03:00:00Z", stat({ views: 1000, reach: 800 })), li("2026-11-05T03:05:00Z", stat({ views: 3000, reach: 2000 }))], EDU);
    expect(build([c]).pillars[0]).toMatchObject({ avgViews: 4000, avgReach: 2800 });
    expect(build([c], { platform: "instagram" }).pillars[0]).toMatchObject({ avgViews: 1000, avgReach: 800 });
    expect(build([post("only-li", [li("2026-11-05T03:00:00Z")], EDU)], { platform: "instagram" }).pillars).toEqual([]);
  });

  it("year to date covers January to now and leaves last year out", () => {
    const rows = [post("a", [ig("2026-01-02T03:00:00Z")], EDU), post("b", [ig("2025-12-30T03:00:00Z")], EDU), post("c", [ig("2026-12-17T03:00:00Z")], EDU)];
    expect(build(rows).pillars[0]!.posts).toBe(2);
  });
});

describe("the pillar rows", () => {
  const six = (pillar: string, category: string, n: number, s: Stat, prefix = pillar) =>
    Array.from({ length: n }, (_, i) => post(`${prefix}${i}`, [ig("2026-11-05T03:00:00Z", s)], { pillar, category }));

  it("posts, sample, and averages: total over the posts that have numbers", () => {
    const out = build([
      post("a", [ig("2026-11-05T03:00:00Z", stat({ views: 1000, reach: 500, likes: 50 }))], EDU),
      post("b", [ig("2026-11-06T03:00:00Z", stat({ views: 2000, reach: 1500, likes: 100 }))], EDU),
      post("c", [ig("2026-11-07T03:00:00Z", null)], EDU), // not read yet
    ]);
    expect(out.pillars).toEqual([{ pillar: "Educational", posts: 3, sample: 2, enough: false, avgViews: 1500, avgReach: 1000, avgRate: 7.5 }]);
  });

  it("the rate is total engagement over total reach, not the mean of the posts' rates", () => {
    const out = build([
      post("a", [ig("2026-11-05T03:00:00Z", stat({ reach: 100, likes: 50 }))], EDU), // 50 %
      post("b", [ig("2026-11-06T03:00:00Z", stat({ reach: 900, likes: 90 }))], EDU), // 10 %
    ]);
    expect(out.pillars[0]!.avgRate).toBe(14); // 140 / 1000, not 30
  });

  it("engagement is the platform's own: Instagram adds saves, LinkedIn clicks", () => {
    const out = build([post("a", [ig("2026-11-05T03:00:00Z", stat({ reach: 100, likes: 1, saves: 9 })), li("2026-11-05T03:00:00Z", stat({ reach: 100, likes: 1, clicks: 4 }))], EDU)]);
    expect(out.pillars[0]!.avgRate).toBe(7.5); // (10 + 5) / 200
  });

  it("no reach to divide by is null, never 0 or NaN; zero is a real zero", () => {
    const none = build([post("a", [ig("2026-11-05T03:00:00Z", stat({ reach: null, views: null }))], EDU)]);
    expect(none.pillars[0]).toMatchObject({ sample: 1, avgViews: null, avgReach: null, avgRate: null });
    const zero = build([post("a", [ig("2026-11-05T03:00:00Z", stat({ reach: 0, views: 0 }))], EDU)]);
    expect(zero.pillars[0]).toMatchObject({ avgViews: 0, avgReach: 0, avgRate: null });
  });

  it("a content with no numbers anywhere has posts but no sample and no averages", () => {
    expect(build([post("a", [ig("2026-11-05T03:00:00Z", null)], EDU)]).pillars[0]).toEqual({ pillar: "Educational", posts: 1, sample: 0, enough: false, avgViews: null, avgReach: null, avgRate: null });
  });

  it("fewer than 5 in the sample is not enough data; 5 is", () => {
    expect(build(six("Educational", "Tips/How To", 4, stat())).pillars[0]).toMatchObject({ sample: 4, enough: false });
    expect(build(six("Educational", "Tips/How To", 5, stat())).pillars[0]).toMatchObject({ sample: 5, enough: true });
    // posts without numbers do not make a sample
    expect(build([...six("Educational", "Tips/How To", 4, stat()), post("x", [ig("2026-11-05T03:00:00Z", null)], EDU)]).pillars[0]).toMatchObject({ posts: 5, sample: 4, enough: false });
  });

  it("ordered by posts, most first; a tie by name; a pillar nobody used has no row", () => {
    const out = build([
      ...six("Promotional", "Product Features", 2, stat()),
      ...six("Educational", "Tips/How To", 3, stat()),
      ...six("Conversational", "Internal Event", 2, stat()),
    ]);
    expect(out.pillars.map((p) => [p.pillar, p.posts])).toEqual([["Educational", 3], ["Conversational", 2], ["Promotional", 2]]);
  });

  it("the pillar is the content's own (any case), else its category's; no pillar goes last", () => {
    const out = build([
      post("a", [ig("2026-11-05T03:00:00Z")], { pillar: "educational", category: "Case Study" }), // its own wins over the category's
      post("b", [ig("2026-11-05T03:00:00Z")], { category: "Case Study" }), // from the category: Promotional
      post("c", [ig("2026-11-05T03:00:00Z")], { category: "Ask Me Anything" }), // outside the four
      post("d", [ig("2026-11-05T03:00:00Z")], { pillar: "Whatever", category: "Tips/How To" }), // text that is no pillar: the category's
      post("e", [ig("2026-11-05T03:00:00Z")], {}),
    ]);
    expect(out.pillars.map((p) => [p.pillar, p.posts])).toEqual([["Educational", 2], ["Promotional", 1], [null, 2]]);
  });
});

describe("the mix against the target", () => {
  const spread = () => [
    ...Array.from({ length: 4 }, (_, i) => post(`e${i}`, [ig("2026-11-05T03:00:00Z")], EDU)),
    ...Array.from({ length: 3 }, (_, i) => post(`c${i}`, [ig("2026-11-05T03:00:00Z")], { pillar: "Conversational", category: "Internal Event" })),
    ...Array.from({ length: 2 }, (_, i) => post(`p${i}`, [ig("2026-11-05T03:00:00Z")], { pillar: "Promotional", category: "Case Study" })),
    post("n", [ig("2026-11-05T03:00:00Z")], {}),
  ];
  const T = { Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 };

  it("all four pillars always, in the order of the pillar table (posts, then name), with actual share of ALL contents (a content with no pillar counts in the whole)", () => {
    const { mix } = build(spread());
    expect(mix.total).toBe(10);
    expect(mix.noPillar).toBe(1);
    expect(mix.rows.map((r) => [r.pillar, r.posts, r.actual])).toEqual([["Educational", 4, 40], ["Conversational", 3, 30], ["Promotional", 2, 20], ["Entertainment", 0, 0]]);
  });

  it("with no target there is no target and no difference", () => {
    const { mix } = build(spread());
    expect(mix.hasTarget).toBe(false);
    expect(mix.rows.every((r) => r.target === null && r.diff === null)).toBe(true);
  });

  it("the difference is the shown actual minus the target, in points", () => {
    const { mix } = build(spread(), { targets: T });
    expect(mix.hasTarget).toBe(true);
    expect(mix.rows.map((r) => [r.pillar, r.target, r.diff])).toEqual([["Educational", 35, 5], ["Conversational", 25, 5], ["Promotional", 25, -5], ["Entertainment", 15, -15]]);
  });

  it("the actual share is rounded to a whole number", () => {
    const three = [post("a", [ig("2026-11-05T03:00:00Z")], EDU), post("b", [ig("2026-11-05T03:00:00Z")], EDU), post("c", [ig("2026-11-05T03:00:00Z")], { pillar: "Promotional", category: "Case Study" })];
    expect(build(three).mix.rows.find((r) => r.pillar === "Educational")!.actual).toBe(67);
  });

  it("an empty period still shows the target, with no actual", () => {
    const { mix, pillars, categories } = build([], { targets: T });
    expect(mix.total).toBe(0);
    expect(mix.rows.map((r) => r.actual)).toEqual([null, null, null, null]);
    expect(mix.rows.map((r) => r.diff)).toEqual([null, null, null, null]);
    expect(mix.rows.map((r) => [r.pillar, r.target])).toEqual([["Conversational", 25], ["Educational", 35], ["Entertainment", 15], ["Promotional", 25]]); // nobody has posts: by name
    expect([pillars, categories]).toEqual([[], []]);
  });
});

describe("the category rows", () => {
  it("the official pillar of the category, real names, grouped in the pillar table's order, posts first inside a group", () => {
    const mk = (id: string, category: string, n: number) => Array.from({ length: n }, (_, i) => post(`${id}${i}`, [ig("2026-11-05T03:00:00Z")], { category }));
    const out = build([...mk("tips", "Tips/How To", 2), ...mk("blog", "Blog Post", 3), ...mk("case", "Case Study", 1), ...mk("prod", "Product Features", 4)]);
    // Promotional has 5 posts, Educational 5: a tie, so by name: Educational first
    expect(out.pillars.map((p) => p.pillar)).toEqual(["Educational", "Promotional"]);
    expect(out.categories.map((c) => [c.category, c.pillar, c.posts])).toEqual([["Blog Post", "Educational", 3], ["Tips/How To", "Educational", 2], ["Product Features", "Promotional", 4], ["Case Study", "Promotional", 1]]);
  });

  it("a category in other case or AMA is read as the app's; a stranger is Uncategorized, last, with no pillar", () => {
    const out = build([
      post("a", [ig("2026-11-05T03:00:00Z")], { category: "tips/how to" }),
      post("b", [ig("2026-11-05T03:00:00Z")], { category: "AMA" }),
      post("c", [ig("2026-11-05T03:00:00Z")], { category: "Some import text", pillar: "Educational" }),
      post("d", [ig("2026-11-05T03:00:00Z")], {}),
    ]);
    expect(out.categories.map((c) => [c.category, c.pillar, c.posts])).toEqual([["Tips/How To", "Educational", 1], ["Ask Me Anything", null, 1], [null, null, 2]]);
  });

  it("the same sample rule and averages as the pillar rows", () => {
    const out = build([post("a", [ig("2026-11-05T03:00:00Z", stat({ views: 1000, reach: 400, likes: 40 }))], EDU)]);
    expect(out.categories[0]).toEqual({ category: "Tips/How To", pillar: "Educational", posts: 1, sample: 1, enough: false, avgViews: 1000, avgReach: 400, avgRate: 10 });
  });
});

describe("the answer", () => {
  it("names the period, the platform and the periods to pick from", () => {
    const out = build([], { first: new Date("2025-06-01T00:00:00Z") });
    expect(out.period).toEqual({ key: "ytd", label: "Jan–Dec 2026" });
    expect(out.platform).toBe("all");
    expect(out.periods[0]).toEqual({ key: "ytd", label: "Jan–Dec 2026" });
    expect(out.periods.some((p) => p.key === "2025")).toBe(true);
  });

  it("says when the contents were cut at the cap", () => {
    expect(build([]).cap).toBeNull();
    expect(build([], { cap: 2000 }).cap).toBe(2000); // the number the page quotes comes from here, never from a copy in the page
  });

  it("carries the target as saved", () => {
    expect(build([], { targets: { Educational: 40, Conversational: 20, Promotional: 20, Entertainment: 20 } }).targets).toEqual({ Educational: 40, Conversational: 20, Promotional: 20, Entertainment: 20 });
    expect(build([]).targets).toBeNull();
  });
});

describe("the target stored", () => {
  const ok = { Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 };

  it("a valid target is read back; anything else is no target", () => {
    expect(readTargets(ok)).toEqual(ok);
    expect(readTargets(null)).toBeNull();
    expect(readTargets({ ...ok, Educational: 36 })).toBeNull(); // 101
    expect(readTargets({ Educational: 100 })).toBeNull();
    expect(readTargets("x")).toBeNull();
    expect(readTargets([35, 25, 25, 15])).toBeNull();
  });
});

describe("the target a person saves", () => {
  const ok = { Educational: 35, Conversational: 25, Promotional: 25, Entertainment: 15 };

  it("four whole numbers adding to exactly 100", () => {
    expect(parseTargets({ targets: ok })).toEqual({ ok: true, targets: ok });
    expect(parseTargets({ targets: { Educational: 100, Conversational: 0, Promotional: 0, Entertainment: 0 } })).toMatchObject({ ok: true });
  });

  it("null clears it", () => {
    expect(parseTargets({ targets: null })).toEqual({ ok: true, targets: null });
  });

  it.each([
    ["99 in total", { ...ok, Educational: 34 }],
    ["101 in total", { ...ok, Educational: 36 }],
    ["a decimal", { Educational: 35.5, Conversational: 24.5, Promotional: 25, Entertainment: 15 }],
    ["a negative", { Educational: 110, Conversational: -10, Promotional: 0, Entertainment: 0 }],
    ["a pillar missing", { Educational: 50, Conversational: 25, Promotional: 25 }],
    ["an extra key", { ...ok, Extra: 0 }],
    ["a string", { ...ok, Educational: "35" }],
    ["over 100", { Educational: 101, Conversational: 0, Promotional: -1, Entertainment: 0 }],
  ])("%s is a 400 INVALID_TARGETS", (_name, targets) => {
    expect(parseTargets({ targets })).toMatchObject({ ok: false, body: { code: "INVALID_TARGETS" } });
  });

  it.each([[undefined], [null], ["x"], [{}], [{ targets: undefined }], [{ targets: "x" }], [{ targets: [] }]])("a body of %j is a 400", (body) => {
    expect(parseTargets(body)).toMatchObject({ ok: false, body: { code: "INVALID_TARGETS" } });
  });
});

describe("a post that gave no reach", () => {
  it("adds nothing to the rate, neither its reach nor its engagement", () => {
    const out = build([
      post("a", [ig("2026-11-05T03:00:00Z", stat({ reach: 100, likes: 10 }))], EDU),
      post("b", [ig("2026-11-06T03:00:00Z", stat({ reach: null, likes: 500 }))], EDU), // 500 likes but no reach to divide them by
    ]);
    expect(out.pillars[0]).toMatchObject({ sample: 2, avgReach: 100, avgRate: 10 });
  });
});
