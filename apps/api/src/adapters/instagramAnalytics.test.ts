// What Instagram analytics asks Meta and what it does with the answers. Meta is a fake; the rules pinned here come from its docs:
// a metric a post type lacks fails the whole request, views/reach per account arrive as one total per request, follower_count is
// a series kept 30 days back, and "no data" is never turned into 0.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/prisma.js", () => ({ prisma: { account: { update: vi.fn() } } }));
beforeAll(() => { process.env.ENCRYPTION_KEY = "0".repeat(64); });

import { DEFAULT_IG_VERSION, dayOfEndTime, instagramApiVersion, instagramAdapter, probeMediaInsights, readAccountDaily, readAudience, readMediaMetrics } from "./instagram.js";
import { encrypt } from "../lib/encryption.js";

type Req = { path: string; params: Record<string, string> };
let calls: Req[];
let answer: (r: Req) => { status?: number; body: unknown };

const account = () => ({ id: "a1", platform: "instagram", credentials: encrypt(JSON.stringify({ accessToken: "tok-secret-1234", userId: "IG1" })) }) as never;
const SIX = "views,reach,likes,comments,shares,saved";
const metric = (name: string, value: number) => ({ name, values: [{ value }] });
const total = (name: string, value: number) => ({ name, total_value: { value } });

beforeEach(() => {
  calls = [];
  answer = () => ({ body: { data: [] } });
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    const req = { path: url.pathname.replace(/^\/v[\d.]+/, ""), params: Object.fromEntries(url.searchParams) };
    calls.push(req);
    const { status = 200, body } = answer(req);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe("the API version", () => {
  it("defaults to a current one (not the v21.0 that Meta retires on 21 Jan 2027)", () => {
    expect(DEFAULT_IG_VERSION).not.toBe("v21.0");
    expect(DEFAULT_IG_VERSION).toMatch(/^v\d+\.\d+$/);
  });
  it("INSTAGRAM_API_VERSION changes it; a value that is not vN.N is ignored so a typo cannot stop posting", () => {
    expect(instagramApiVersion("v27.0")).toBe("v27.0");
    expect(instagramApiVersion(" v27.0 ")).toBe("v27.0");
    for (const bad of ["", "27.0", "v27", "v27.0.1", "latest", "../v1.0", undefined]) expect(instagramApiVersion(bad)).toBe(DEFAULT_IG_VERSION);
  });
  it("calls go to the configured version", async () => {
    let seen = "";
    vi.stubGlobal("fetch", vi.fn(async (input: string) => { seen = input; return new Response(JSON.stringify({ data: [metric("views", 1)] }), { status: 200 }); }));
    await instagramAdapter.getAnalytics!(account(), "M1");
    expect(seen).toContain(`graph.instagram.com/${DEFAULT_IG_VERSION}/M1/insights`);
  });
});

describe("a post's numbers", () => {
  it("asks for the six at once (and profile visits and follows in a second request) and keeps every one, saves included", async () => {
    answer = (r) => ({ body: { data: r.params.metric === "profile_visits,follows"
      ? [metric("profile_visits", 31), metric("follows", 5)]
      : [metric("views", 900), metric("reach", 700), metric("likes", 50), metric("comments", 4), metric("shares", 6), metric("saved", 12)] } });
    const r = await instagramAdapter.getAnalytics!(account(), "M1");
    expect(calls).toHaveLength(2);
    expect(calls[0]!.params.metric).toBe("views,reach,likes,comments,shares,saved");
    expect(calls[1]!.params.metric).toBe("profile_visits,follows");
    expect(r).toMatchObject({ profileVisits: 31, follows: 5 });
    expect(r).toMatchObject({ views: 900, reach: 700, likes: 50, replies: 4, reposts: 6, saves: 12 });
    expect(r.clicks).toBeUndefined(); // Instagram gives no clicks per post: never a 0
  });

  it("a real zero stays a zero, a metric Meta left out stays undefined", async () => {
    answer = () => ({ body: { data: [metric("views", 0), metric("likes", 0)] } });
    const r = await instagramAdapter.getAnalytics!(account(), "M1");
    expect(r.views).toBe(0);
    expect(r.likes).toBe(0);
    expect(r.saves).toBeUndefined();
    expect(r.reach).toBeUndefined();
  });

  it("when one metric makes the whole request fail, the others are asked alone and the failing one is named in notes, not zeroed", async () => {
    answer = (r) => {
      if (r.params.metric === SIX) return { status: 400, body: { error: { message: "metric reach is not supported for this media" } } };
      if (r.params.metric === "reach") return { status: 400, body: { error: { message: "reach not supported" } } };
      return { body: { data: r.params.metric!.split(",").map((m) => metric(m, 5)) } }; // one row per metric asked
    };
    const { values, notes } = await readMediaMetrics("tok", "M1");
    expect([...values.keys()].sort()).toEqual(["comments", "follows", "likes", "profile_visits", "saved", "shares", "views"]);
    expect(values.has("reach")).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^reach: /);
  });

  it("a metric that only works with period=lifetime is retried that way", async () => {
    answer = (r) => {
      if (r.params.metric === SIX) return { status: 400, body: { error: { message: "x" } } };
      if (r.params.metric === "saved" && !r.params.period) return { status: 400, body: { error: { message: "needs period" } } };
      return { body: { data: [metric(r.params.metric!, 3)] } };
    };
    const { values, notes } = await readMediaMetrics("tok", "M1");
    expect(values.get("saved")).toBe(3);
    expect(notes).toEqual([]);
    expect(calls.some((c) => c.params.metric === "saved" && c.params.period === "lifetime")).toBe(true);
  });

  it("profile visits and follows are their own request, so a post type that lacks them (a Reel) keeps its six numbers", async () => {
    answer = (r) => (r.params.metric === "views,reach,likes,comments,shares,saved"
      ? { body: { data: [metric("views", 10), metric("reach", 8), metric("likes", 2), metric("comments", 0), metric("shares", 1), metric("saved", 0)] } }
      : { status: 400, body: { error: { message: "metric follows is not supported for this media" } } });
    const r = await instagramAdapter.getAnalytics!(account(), "M1");
    expect(r).toMatchObject({ views: 10, reach: 8, saves: 0 });
    expect(r.profileVisits).toBeUndefined(); // never a 0
    expect(r.follows).toBeUndefined();
  });

  it("when the pair fails (a Reel) both stay empty after ONE request, the six keep their numbers, and the refusal is named in notes", async () => {
    answer = (r) => {
      const m = r.params.metric!;
      if (m === "views,reach,likes,comments,shares,saved") return { body: { data: [metric("views", 1)] } };
      return { status: 400, body: { error: { message: "follows not supported for this media" } } };
    };
    const { values, notes } = await readMediaMetrics("tok", "M1");
    expect(values.get("views")).toBe(1);
    expect(values.has("profile_visits")).toBe(false);
    expect(values.has("follows")).toBe(false);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^profile_visits,follows: .*not supported/);
    expect(calls.filter((c) => c.params.metric !== "views,reach,likes,comments,shares,saved")).toHaveLength(1); // no one-by-one retries
  });

  it("a real zero for follows stays 0", async () => {
    answer = (r) => ({ body: { data: r.params.metric === "profile_visits,follows" ? [metric("profile_visits", 0), metric("follows", 0)] : [metric("views", 1)] } });
    const r = await instagramAdapter.getAnalytics!(account(), "M1");
    expect(r.profileVisits).toBe(0);
    expect(r.follows).toBe(0);
  });

  it("when the six gave nothing the post is gone: the two extras are not even asked", async () => {
    answer = () => ({ status: 400, body: { error: { message: "media not found" } } });
    await readMediaMetrics("tok", "M1");
    expect(calls.some((c) => c.params.metric === "profile_visits,follows" || c.params.metric === "follows")).toBe(false);
  });

  it("a post for which Meta gives nothing at all is an error, not a row of zeros", async () => {
    answer = () => ({ status: 400, body: { error: { message: "media not found" } } });
    await expect(instagramAdapter.getAnalytics!(account(), "M1")).rejects.toThrow(/views|media not found/i);
  });

  it("the probe tries every metric alone and reports each refusal without the token", async () => {
    answer = (r) => (r.params.metric === "views" ? { body: { data: [metric("views", 77)] } } : { status: 400, body: { error: { message: `bad ${r.params.metric} tok-secret-1234` } } });
    const out = await probeMediaInsights(account(), "M1");
    expect(out.views).toEqual({ ok: true, value: 77 });
    expect(Object.keys(out)).toEqual(expect.arrayContaining(["profile_visits", "follows"])); // the two this page shows are probed too
    expect(out.reach).toMatchObject({ ok: false });
    expect(JSON.stringify(out)).not.toContain("tok-secret-1234");
  });
});

describe("an account's days", () => {
  const TODAY = "2026-12-18";

  it("one request per day for views and reach (Meta answers a total for the range), never today, and stores each day on its own date", async () => {
    answer = (r) => ({ body: { data: [total(r.params.metric!, r.params.metric === "views" ? 100 : 80)] } });
    const { days } = await readAccountDaily("tok", "IG1", "2026-12-14", "2026-12-18", TODAY);
    expect(days.map((d) => d.day)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"]);
    expect(days.every((d) => d.views === 100 && d.reach === 80)).toBe(true);
    const viewCalls = calls.filter((c) => c.params.metric === "views");
    expect(viewCalls).toHaveLength(4);
    expect(viewCalls[0]!.params).toMatchObject({ metric_type: "total_value", period: "day", since: String(Date.parse("2026-12-14T00:00:00Z") / 1000), until: String(Date.parse("2026-12-15T00:00:00Z") / 1000) });
  });

  it("follower_count is one series, 30 days back at most, each value placed on the day its end_time closes", async () => {
    answer = (r) => {
      if (r.params.metric === "follower_count") {
        return { body: { data: [{ name: "follower_count", values: [{ value: 7, end_time: "2026-12-16T08:00:00+0000" }, { value: 0, end_time: "2026-12-17T08:00:00+0000" }] }] } };
      }
      return { body: { data: [] } };
    };
    const { days } = await readAccountDaily("tok", "IG1", "2026-09-01", "2026-12-18", TODAY);
    const f = calls.find((c) => c.params.metric === "follower_count")!;
    expect(f.params.since).toBe(String(Date.parse("2026-11-19T00:00:00Z") / 1000)); // today minus 29 days, not September
    expect(days.find((d) => d.day === "2026-12-15")?.followersGained).toBe(7);
    expect(days.find((d) => d.day === "2026-12-16")?.followersGained).toBe(0); // a real zero
  });

  it("a part that fails leaves its days out and says why; the other parts are still read", async () => {
    answer = (r) => (r.params.metric === "views"
      ? { status: 400, body: { error: { message: "views refused" } } }
      : r.params.metric === "reach"
        ? { body: { data: [total("reach", 9)] } }
        : { body: { data: [] } });
    const { days, notes } = await readAccountDaily("tok", "IG1", "2026-12-16", "2026-12-17", TODAY);
    expect(days.map((d) => ({ day: d.day, views: d.views, reach: d.reach }))).toEqual([
      { day: "2026-12-16", views: undefined, reach: 9 },
      { day: "2026-12-17", views: undefined, reach: 9 },
    ]);
    expect(notes.some((n) => n.includes("views refused"))).toBe(true);
  });

  it("the same refusal twice in a row stops the per-day requests for that metric", async () => {
    answer = () => ({ status: 400, body: { error: { message: "nope" } } });
    await readAccountDaily("tok", "IG1", "2026-12-01", "2026-12-17", TODAY);
    expect(calls.filter((c) => c.params.metric === "views")).toHaveLength(2);
  });

  it("asks for nothing when the range is only today or later", async () => {
    const r = await readAccountDaily("tok", "IG1", "2026-12-18", "2026-12-18", TODAY);
    expect(r.days).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("an end_time reads as the day BEFORE it, and a value that is not a time reads as nothing", () => {
    expect(dayOfEndTime("2026-12-16T08:00:00+0000")).toBe("2026-12-15");
    expect(dayOfEndTime("nonsense")).toBeNull();
  });
});

describe("an account's followers and who they are", () => {
  const breakdown = (dim: string, results: Array<[string, unknown]>) => ({
    data: [{ name: "follower_demographics", period: "lifetime", total_value: { breakdowns: [{ dimension_keys: [dim], results: results.map(([v, value]) => ({ dimension_values: [v], value })) }] } }],
  });
  const ANSWERS: Record<string, Array<[string, unknown]>> = {
    city: [["Jakarta, Jakarta Special Capital Region", 310], ["Bandung, West Java", 120]],
    age: [["25-34", 460], ["55-64", 20], ["65+", 10], ["18-24", "x"]],
    gender: [["M", 640], ["F", 350], ["U", 10]],
    country: [["ID", 920], ["MY", 20], ["ZZ", 1]],
  };
  const meta = (r: Req) => {
    if (r.path === "/IG1") return { body: { followers_count: 3532, id: "IG1" } };
    if (r.params.metric === "follower_demographics") return { body: breakdown(r.params.breakdown!, ANSWERS[r.params.breakdown!] ?? []) };
    return { body: { data: [] } };
  };

  it("the total comes from followers_count; without demographics nothing else is asked", async () => {
    answer = meta;
    expect(await readAudience("tok", "IG1", false)).toEqual({ followers: 3532, notes: [] });
    expect(calls).toEqual([{ path: "/IG1", params: { access_token: "tok", fields: "followers_count" } }]);
  });

  it("one lifetime request per breakdown, with no timeframe (the dev account showed Meta takes it that way)", async () => {
    answer = meta;
    await readAudience("tok", "IG1", true);
    const asked = calls.filter((c) => c.params.metric === "follower_demographics");
    expect(asked.map((c) => c.params.breakdown)).toEqual(["city", "age", "gender", "country"]);
    for (const c of asked) {
      expect(c.path).toBe("/IG1/insights");
      expect(c.params).toMatchObject({ period: "lifetime", metric_type: "total_value" });
      expect(c.params.timeframe).toBeUndefined();
    }
  });

  it("names a city without its region, a country by its English name, a gender in words; 55–64 and 65+ become one 55+; a count that is not a number is left out", async () => {
    answer = meta;
    const { demographics } = await readAudience("tok", "IG1", true);
    expect(demographics!.city).toEqual([
      { key: "Jakarta, Jakarta Special Capital Region", label: "Jakarta", count: 310 },
      { key: "Bandung, West Java", label: "Bandung", count: 120 },
    ]);
    expect(demographics!.age).toEqual([{ key: "25-34", label: "25–34", count: 460 }, { key: "55+", label: "55+", count: 30 }]);
    expect(demographics!.gender).toEqual([{ key: "M", label: "Men", count: 640 }, { key: "F", label: "Women", count: 350 }, { key: "U", label: "Not specified", count: 10 }]);
    expect(demographics!.country).toEqual([{ key: "ID", label: "Indonesia", count: 920 }, { key: "MY", label: "Malaysia", count: 20 }, { key: "ZZ", label: "ZZ", count: 1 }]);
  });

  it("an account under 100 followers gets nothing from Meta: no breakdowns, and the note says why", async () => {
    answer = (r) => (r.path === "/IG1" ? { body: { followers_count: 40 } } : { body: { data: [] } });
    const got = await readAudience("tok", "IG1", true);
    expect(got.followers).toBe(40);
    expect(got.demographics).toEqual({});
    expect(got.notes).toEqual(["Instagram gives follower demographics from 100 followers"]);
  });

  it("a breakdown Meta refuses is left out and named; the others and the total are kept; the token never shows", async () => {
    answer = (r) => (r.params.breakdown === "city" ? { status: 400, body: { error: { message: "city refused for tok-secret-1234" } } } : meta(r));
    const got = await readAudience("tok-secret-1234", "IG1", true);
    expect(got.demographics!.city).toBeUndefined();
    expect(got.demographics!.age).toHaveLength(2);
    expect(got.followers).toBe(3532);
    expect(got.notes).toHaveLength(1);
    expect(got.notes[0]).toContain("follower_demographics city");
    expect(got.notes.join(" ")).not.toContain("tok-secret-1234");
  });

  it("a total Meta does not give stays undefined (never 0) and says why", async () => {
    answer = (r) => (r.path === "/IG1" ? { status: 500, body: { error: { message: "down" } } } : { body: { data: [] } });
    const got = await readAudience("tok", "IG1", false);
    expect(got.followers).toBeUndefined();
    expect(got.notes[0]).toContain("followers_count");
    answer = () => ({ body: { id: "IG1" } });
    expect((await readAudience("tok", "IG1", false)).followers).toBeUndefined();
    answer = () => ({ body: { followers_count: "12" } });
    expect((await readAudience("tok", "IG1", false)).followers).toBeUndefined();
  });

  it("when Meta refuses every breakdown, the refusals are the notes, not the 100-followers explanation", async () => {
    answer = (r) => (r.path === "/IG1" ? meta(r) : { status: 400, body: { error: { message: "refused" } } });
    const got = await readAudience("tok", "IG1", true);
    expect(got.notes).toHaveLength(4);
    expect(got.notes.some((n) => n.includes("100 followers"))).toBe(false);
  });

  it("the adapter reads the account's own user id and token", async () => {
    answer = meta;
    expect((await instagramAdapter.getAudience!(account(), false)).followers).toBe(3532);
    expect(calls[0]).toMatchObject({ path: "/IG1", params: { access_token: "tok-secret-1234" } });
  });
});
