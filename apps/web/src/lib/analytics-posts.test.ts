import { describe, expect, it } from "vitest";
import {
  COLUMN_GROUPS, DEFAULT_COLUMNS, DEFAULT_SORT, NATIVE, NO_FILTERS, PAGE_SIZE, dateParts, filterOptions, filterRows, hasMetric, isFiltered, nextSort, onlyLabel, pageOf,
  postsCsv, postsCsvName, sanitizeColumns, sortRows, type ColumnKey, type Numbers, type PostRow,
} from "./analytics-posts";

const nums = (patch: Partial<Numbers> = {}): Numbers => ({ views: null, reach: null, likes: null, comments: null, shares: null, saves: null, clicks: null, profileVisits: null, follows: null, engagement: null, rate: null, ...patch });
const row = (id: string, patch: Partial<PostRow> = {}, total: Partial<Numbers> = {}): PostRow => ({
  id, title: `Title ${id}`, date: "2026-11-05", pillar: "Educational", category: "Tips/How To", format: "Single", kind: "single", slides: null, channels: "Instagram",
  designPic: null, designFigmaUrl: null, synced: true, total: nums(total), platforms: [], only: {}, ...patch,
});

describe("the columns", () => {
  it("the design's defaults: context (pillar and category, format, platform) and the nine numbers shown, the rest off", () => {
    expect(DEFAULT_COLUMNS).toEqual(["pillar", "format", "platform", "views", "reach", "likes", "comments", "shares", "saves", "clicks", "engagement", "rate"]);
  });

  it("the picker has two groups, in the design's order, and every column once", () => {
    expect(COLUMN_GROUPS.map((g) => g.title)).toEqual(["Content context (from content plan)", "Metrics (from platforms)"]);
    expect(COLUMN_GROUPS[0]!.columns.map((c) => c.label)).toEqual(["Pillar & category", "Format & slide count", "Platform", "Design PIC", "Design file link"]);
    expect(COLUMN_GROUPS[1]!.columns.map((c) => c.label)).toEqual(["Views", "Unique reach", "Likes / reactions", "Comments", "Shares", "Saves", "Clicks", "Eng.", "Engagement rate", "Profile visits", "Followers from post"]);
    const keys = COLUMN_GROUPS.flatMap((g) => g.columns.map((c) => c.key));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("a stored choice is read back; what is not a column is dropped; the order is the picker's, not the stored one", () => {
    expect(sanitizeColumns(["rate", "views", "nonsense", 5, "pillar"])).toEqual(["pillar", "views", "rate"]);
  });

  it("a choice with no metric (or not a list at all) is the default again: a table of only titles says nothing", () => {
    expect(sanitizeColumns(["pillar", "format"])).toEqual(DEFAULT_COLUMNS);
    expect(sanitizeColumns([])).toEqual(DEFAULT_COLUMNS);
    for (const bad of [null, undefined, "views", 7, { views: true }]) expect(sanitizeColumns(bad)).toEqual(DEFAULT_COLUMNS);
  });

  it("a duplicated key counts once", () => {
    expect(sanitizeColumns(["views", "views"])).toEqual(["views"]);
  });

  it("hasMetric tells a metric from a context column", () => {
    expect(hasMetric(["pillar", "platform"])).toBe(false);
    expect(hasMetric(["pillar", "profileVisits"])).toBe(true);
  });
});

describe("the filters", () => {
  const rows = [
    row("a", { title: "Apa yang berubah", pillar: "Educational", category: "Geospatial Insight", kind: "carousel", slides: 4, format: "Carousel · 4 slides" }),
    row("b", { title: "Smart Dewatering", pillar: "Promotional", category: "Product Features", kind: "carousel", slides: 5, format: "Carousel · 5 slides" }),
    row("c", { title: "Hari Pahlawan", pillar: "Conversational", category: "Commemoration", kind: "single" }),
    row("d", { title: "Isi tas tim survei", pillar: "Entertainment", category: "Behind the Scene", kind: "reels", format: "Reels" }),
    row("e", { title: "No plan", pillar: null, category: null, kind: "single" }),
  ];
  const ids = (f: Partial<typeof NO_FILTERS>) => filterRows(rows, { ...NO_FILTERS, ...f }).map((r) => r.id);

  it("no filter keeps everything", () => {
    expect(ids({})).toEqual(["a", "b", "c", "d", "e"]);
    expect(isFiltered(NO_FILTERS)).toBe(false);
  });

  it("the title search ignores case and the spaces around it", () => {
    expect(ids({ search: "  dewatering " })).toEqual(["b"]);
    expect(ids({ search: "HARI" })).toEqual(["c"]);
    expect(ids({ search: "zzz" })).toEqual([]);
  });

  it("pillar and category are exact; a content with none is never matched by a pick", () => {
    expect(ids({ pillar: "Educational" })).toEqual(["a"]);
    expect(ids({ category: "Product Features" })).toEqual(["b"]);
    expect(ids({ pillar: "Educational", category: "Product Features" })).toEqual([]); // both must hold
  });

  it("format: single, carousel, reels", () => {
    expect(ids({ format: "carousel" })).toEqual(["a", "b"]);
    expect(ids({ format: "single" })).toEqual(["c", "e"]);
    expect(ids({ format: "reels" })).toEqual(["d"]);
  });

  it("slides: a count keeps carousels with that many slides, and nothing else", () => {
    expect(ids({ slides: 4 })).toEqual(["a"]);
    expect(ids({ slides: 5 })).toEqual(["b"]);
    expect(ids({ slides: 9 })).toEqual([]);
  });

  it("the options are what the month holds: pillars and categories that exist (sorted), the slide counts of its carousels", () => {
    expect(filterOptions(rows)).toEqual({
      pillars: ["Conversational", "Educational", "Entertainment", "Promotional"],
      categories: ["Behind the Scene", "Commemoration", "Geospatial Insight", "Product Features"],
      slides: [4, 5],
    });
    expect(filterOptions([])).toEqual({ pillars: [], categories: [], slides: [] });
  });

  it("isFiltered is true for any one filter, a search of only spaces is none", () => {
    expect(isFiltered({ ...NO_FILTERS, pillar: "Educational" })).toBe(true);
    expect(isFiltered({ ...NO_FILTERS, slides: 4 })).toBe(true);
    expect(isFiltered({ ...NO_FILTERS, search: "   " })).toBe(false);
  });
});

describe("the sort", () => {
  const rows = [
    row("a", { date: "2026-11-05" }, { views: 100, rate: 8.8 }),
    row("b", { date: "2026-11-10" }, { views: null, rate: null }),
    row("c", { date: "2026-11-03" }, { views: 300, rate: 9.1 }),
    row("d", { date: "2026-11-03" }, { views: 0, rate: 0 }),
  ];
  const ids = (key: Parameters<typeof nextSort>[1], dir: "asc" | "desc") => sortRows(rows, { key, dir }).map((r) => r.id);

  it("starts oldest first", () => {
    expect(DEFAULT_SORT).toEqual({ key: "date", dir: "asc" });
    expect(ids("date", "asc")).toEqual(["c", "d", "a", "b"]); // the same day by id
    expect(ids("date", "desc")).toEqual(["b", "a", "c", "d"]); // newest first; the same day still by id
  });

  it("a number sorts by size, and a dash is always last, whichever way", () => {
    expect(ids("views", "desc")).toEqual(["c", "a", "d", "b"]);
    expect(ids("views", "asc")).toEqual(["d", "a", "c", "b"]);
    expect(ids("rate", "desc")).toEqual(["c", "a", "d", "b"]);
  });

  it("a real 0 is a number: it sorts with the numbers, ahead of a dash", () => {
    expect(ids("views", "asc").indexOf("d")).toBeLessThan(ids("views", "asc").indexOf("b"));
  });

  it("equal numbers keep a steady order (date, then id), so the table does not shuffle", () => {
    const tie = [row("z", { date: "2026-11-02" }, { views: 5 }), row("y", { date: "2026-11-09" }, { views: 5 }), row("x", { date: "2026-11-09" }, { views: 5 })];
    expect(sortRows(tie, { key: "views", dir: "desc" }).map((r) => r.id)).toEqual(["z", "x", "y"]);
    expect(sortRows(tie, { key: "views", dir: "asc" }).map((r) => r.id)).toEqual(["z", "x", "y"]);
  });

  it("does not change the list it is given", () => {
    const copy = rows.map((r) => r.id);
    sortRows(rows, { key: "views", dir: "desc" });
    expect(rows.map((r) => r.id)).toEqual(copy);
  });

  it("a click on a new column sorts a number biggest first and a date oldest first; a second click turns it round", () => {
    expect(nextSort(DEFAULT_SORT, "views")).toEqual({ key: "views", dir: "desc" });
    expect(nextSort({ key: "views", dir: "desc" }, "views")).toEqual({ key: "views", dir: "asc" });
    expect(nextSort({ key: "views", dir: "asc" }, "views")).toEqual({ key: "views", dir: "desc" });
    expect(nextSort({ key: "views", dir: "desc" }, "date")).toEqual({ key: "date", dir: "asc" });
    expect(nextSort(DEFAULT_SORT, "date")).toEqual({ key: "date", dir: "desc" });
  });
});

describe("the pages", () => {
  const rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`));

  it("25 a page, with the numbers 'Showing 1–25 of 60' needs", () => {
    expect(PAGE_SIZE).toBe(25);
    const p1 = pageOf(rows, 1);
    expect(p1).toMatchObject({ page: 1, pages: 3, from: 1, to: 25, total: 60 });
    expect(p1.rows).toHaveLength(25);
    expect(pageOf(rows, 3)).toMatchObject({ page: 3, from: 51, to: 60 });
    expect(pageOf(rows, 3).rows.map((r) => r.id)).toEqual(rows.slice(50).map((r) => r.id));
  });

  it("a page past the end (the filter got narrower) is the last page; one before the first is the first", () => {
    expect(pageOf(rows, 9).page).toBe(3);
    expect(pageOf(rows, 0).page).toBe(1);
    expect(pageOf(rows, -4).page).toBe(1);
  });

  it("no rows is zero of zero, on page 1", () => {
    expect(pageOf([], 1)).toMatchObject({ page: 1, pages: 1, from: 0, to: 0, total: 0, rows: [] });
  });

  it("exactly one full page is one page", () => {
    expect(pageOf(rows.slice(0, 25), 1)).toMatchObject({ pages: 1, from: 1, to: 25 });
    expect(pageOf(rows.slice(0, 26), 1)).toMatchObject({ pages: 2 });
  });
});

describe("what a cell says", () => {
  it("the day number and the weekday of a WIB date", () => {
    expect(dateParts("2026-11-05")).toEqual({ day: 5, weekday: "Thu" });
    expect(dateParts("2026-11-10")).toEqual({ day: 10, weekday: "Tue" });
    expect(dateParts("2026-12-01")).toEqual({ day: 1, weekday: "Tue" });
  });

  it("each platform's own names for the numbers, as the design shows", () => {
    expect(NATIVE.instagram).toMatchObject({ views: "views", reach: "reach", likes: "likes", saves: "saved", profileVisits: "profile visits", follows: "follows" });
    expect(NATIVE.linkedin).toMatchObject({ views: "impressions", reach: "unique impr.", likes: "reactions", clicks: "clicks" });
  });

  it("the note under a number only one platform gives", () => {
    expect(onlyLabel("instagram")).toBe("IG only");
    expect(onlyLabel("linkedin")).toBe("LinkedIn only");
  });
});

describe("the export", () => {
  const ig = (patch: Partial<Numbers> = {}) => ({ platform: "instagram" as const, synced: true, ...nums({ views: 1240, reach: 1105, likes: 68, comments: 4, shares: 11, saves: 37, engagement: 120, rate: 10.9, profileVisits: 20, follows: 3 }), ...patch });
  const li = (patch: Partial<Numbers> = {}) => ({ platform: "linkedin" as const, synced: true, ...nums({ views: 2980, reach: 2410, likes: 94, comments: 12, shares: 21, clicks: 63, engagement: 190, rate: 7.9 }), ...patch });
  const mirrored = row("a", {
    title: "Apa yang berubah", date: "2026-11-05", pillar: "Educational", category: "Geospatial Insight", format: "Carousel · 4 slides", kind: "carousel", slides: 4, channels: "Both",
    designPic: "Dewi", designFigmaUrl: "https://figma.com/f/1", platforms: [ig(), li()],
  }, { views: 4220, reach: 3515, likes: 162, comments: 16, shares: 32, saves: 37, clicks: 63, engagement: 310, rate: 8.8, profileVisits: 20, follows: 3 });
  const lines = (rows: PostRow[]) => postsCsv(rows).split("\r\n");

  it("is named after the month", () => {
    expect(postsCsvName({ month: { key: "2026-11", label: "Nov 2026", running: false }, platform: "all", months: [], contents: [] })).toBe("lilt-posts-2026-11.csv");
  });

  it("one heading line with every column, whatever the table shows", () => {
    expect(lines([])[0]).toBe('"Level","Date","Title","Pillar","Category","Format","Slides","Channels","Design PIC","Design file link","Views","Unique reach","Likes / reactions","Comments","Shares","Saves","Clicks","Eng.","Engagement rate (%)","Profile visits","Followers from post"');
    expect(lines([])).toHaveLength(2); // the heading and the closing line break
  });

  it("a content is one combined row (All) and then one row per platform, each saying whose content it is", () => {
    const out = lines([mirrored]);
    expect(out).toHaveLength(5); // heading, All, Instagram, LinkedIn, end
    expect(out[1]).toBe('"All","2026-11-05","Apa yang berubah","Educational","Geospatial Insight","Carousel · 4 slides",4,"Both","Dewi","https://figma.com/f/1",4220,3515,162,16,32,37,63,310,8.8,20,3');
    expect(out[2]).toBe('"Instagram","2026-11-05","Apa yang berubah","Educational","Geospatial Insight","Carousel · 4 slides",4,"Both","Dewi","https://figma.com/f/1",1240,1105,68,4,11,37,,120,10.9,20,3');
    expect(out[3]).toBe('"LinkedIn","2026-11-05","Apa yang berubah","Educational","Geospatial Insight","Carousel · 4 slides",4,"Both","Dewi","https://figma.com/f/1",2980,2410,94,12,21,,63,190,7.9,,');
  });

  it("a number the platform does not give is an empty cell, a real 0 is 0", () => {
    const r = row("z", { platforms: [ig({ saves: 0, profileVisits: null, follows: 0 })] }, { saves: 0, profileVisits: null, follows: 0 });
    const cells = lines([r])[1]!.split(",");
    const at = (name: string) => cells[[ "Level","Date","Title","Pillar","Category","Format","Slides","Channels","Design PIC","Design file link","Views","Unique reach","Likes / reactions","Comments","Shares","Saves","Clicks","Eng.","Engagement rate (%)","Profile visits","Followers from post" ].indexOf(name)];
    expect(at("Saves")).toBe("0");
    expect(at("Profile visits")).toBe("");
    expect(at("Followers from post")).toBe("0");
  });

  it("a content with nothing read yet is its rows with empty numbers, never zeroes", () => {
    const none = nums();
    const r = row("n", { synced: false, platforms: [{ ...ig(), ...none, synced: false }] }, {});
    const out = lines([r]);
    expect(out[1]!.endsWith(",,,,,,,,,,,")).toBe(true);
    expect(out[2]!.endsWith(",,,,,,,,,,,")).toBe(true);
  });

  it("a content with no pillar, category, designer or file has empty cells; a carousel of one slide has no slide count", () => {
    const r = row("e", { pillar: null, category: null, designPic: null, designFigmaUrl: null, kind: "single", slides: null, format: "Single", platforms: [] });
    expect(lines([r])[1]!.startsWith('"All","2026-11-05","Title e",,,"Single",,"Instagram",,,')).toBe(true);
  });

  it("text a spreadsheet would run as a formula is made safe, a quote inside a title is doubled", () => {
    const r = row("f", { title: '=HYPERLINK("http://x") and "quote"', designPic: "+1 555", platforms: [] });
    const first = lines([r])[1]!;
    expect(first).toContain('"\x27=HYPERLINK(""http://x"") and ""quote"""');
    expect(first).toContain('"\x27+1 555"');
  });

  it("the rows come in the order given (the order on screen)", () => {
    const out = lines([row("b", { title: "Second" }), row("a", { title: "First" })]).filter((l) => l.startsWith('"All"'));
    expect(out[0]).toContain("Second");
    expect(out[1]).toContain("First");
  });
});

// keep the type import honest: a column key is one of the picker's
const _check: ColumnKey = "views";
void _check;
