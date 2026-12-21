// What the Overview and the Posts tab ask the same way: the question (month, platform), the accounts whose numbers can be read, and the
// published channels that count. One place, so the two tabs can never disagree on it.
import { describe, expect, it, vi } from "vitest";

vi.mock("../adapters/index.js", () => ({
  adapters: [{
    name: "linkedin",
    canReadAnalytics: (a: { credentials: string }) => { if (a.credentials === "broken") throw new Error("cannot open"); return a.credentials === "page"; },
    reconnectBy: (a: { refreshBy?: Date }) => a.refreshBy ?? null,
  }],
}));

import { inspectAccount, parseQuestion, publishedTarget } from "./analyticsQuery.js";

const NOW = new Date("2026-12-18T05:00:00Z"); // 12:00 WIB

describe("the question", () => {
  it("defaults to this month (WIB) and all platforms", () => {
    expect(parseQuestion({}, NOW)).toEqual({ ok: true, month: "2026-12", platform: "all" });
  });

  it("takes a month and a platform", () => {
    expect(parseQuestion({ month: "2026-10", platform: "linkedin" }, NOW)).toEqual({ ok: true, month: "2026-10", platform: "linkedin" });
  });

  it("the month is this one in WIB, even when it is already tomorrow in UTC terms", () => {
    expect(parseQuestion({}, new Date("2026-12-31T17:30:00Z"))).toMatchObject({ month: "2027-01" }); // 00:30 WIB on 1 Jan
    expect(parseQuestion({ month: "2027-01" }, new Date("2026-12-31T17:30:00Z"))).toMatchObject({ ok: true });
  });

  it.each([["2026-13"], ["nov"], ["2026-1"], [""]])("month %j is a 400 INVALID_MONTH", (month) => {
    expect(parseQuestion({ month }, NOW)).toMatchObject({ ok: false, body: { code: "INVALID_MONTH" } });
  });

  it("a month that has not started is a 400 INVALID_MONTH", () => {
    expect(parseQuestion({ month: "2027-01" }, NOW)).toMatchObject({ ok: false, body: { code: "INVALID_MONTH" } });
  });

  it.each([["bluesky"], ["all,instagram"], [""]])("platform %j is a 400 INVALID_PLATFORM", (platform) => {
    expect(parseQuestion({ platform }, NOW)).toMatchObject({ ok: false, body: { code: "INVALID_PLATFORM" } });
  });
});

describe("an account", () => {
  it("a LinkedIn Company Page can be read, a personal profile cannot", () => {
    expect(inspectAccount({ platform: "linkedin", credentials: "page" }).canRead).toBe(true);
    expect(inspectAccount({ platform: "linkedin", credentials: "me" }).canRead).toBe(false);
  });

  it("a personal profile is told apart from an account that does not open: only the adapter's own no is 'personal'", () => {
    expect(inspectAccount({ platform: "linkedin", credentials: "me" }).personal).toBe(true);
    expect(inspectAccount({ platform: "linkedin", credentials: "page" }).personal).toBe(false);
    expect(inspectAccount({ platform: "linkedin", credentials: "broken" }).personal).toBe(false);
    expect(inspectAccount({ platform: "instagram", credentials: "any" }).personal).toBe(false);
  });

  it("an account whose credentials do not open is not readable, and is not a crash", () => {
    expect(inspectAccount({ platform: "linkedin", credentials: "broken" })).toEqual({ canRead: false, personal: false, reconnectBy: null });
  });

  it("a platform whose adapter says nothing about it is readable; the date to reconnect by is passed on", () => {
    expect(inspectAccount({ platform: "instagram", credentials: "any" })).toEqual({ canRead: true, personal: false, reconnectBy: null });
    const by = new Date("2027-03-01T00:00:00Z");
    expect(inspectAccount({ platform: "linkedin", credentials: "page", refreshBy: by } as never).reconnectBy).toBe(by);
  });
});

describe("the channels that count", () => {
  it("really went out (a state the platform took, with its post id) on a readable account", () => {
    expect(publishedTarget(["a1", "a2"])).toEqual({
      status: { in: ["post_done", "comment_done", "comment_failed"] },
      platformPostId: { not: null },
      accountId: { in: ["a1", "a2"] },
    });
  });
});
