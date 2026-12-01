import { describe, expect, it } from "vitest";
import { isPastQuarter, pastQuarterReason, quarterLabel, quarterOfDay, quarterSpan } from "./quarter";

const NOW = new Date("2026-11-13T04:00:00Z"); // Q4 2026

describe("quarter helpers", () => {
  it("name a quarter", () => {
    expect(quarterOfDay("2026-03-31")).toBe("2026-Q1");
    expect(quarterOfDay("2026-04-01")).toBe("2026-Q2");
    expect(quarterLabel("2026-Q1")).toBe("Q1 2026");
    expect(quarterSpan("2026-Q1")).toBe("Jan – Mar 2026");
    expect(quarterSpan("2026-Q4")).toBe("Oct – Dec 2026");
  });

  it("a post is locked once its quarter is over, by the WIB day", () => {
    expect(isPastQuarter("2026-03-07T01:00:00.000Z", NOW)).toBe(true);
    expect(isPastQuarter("2026-09-30T16:59:00.000Z", NOW)).toBe(true);
    // 17:00 UTC on 30 Sep is 1 Oct in Jakarta: this quarter
    expect(isPastQuarter("2026-09-30T17:00:00.000Z", NOW)).toBe(false);
    expect(isPastQuarter("2027-01-05T01:00:00.000Z", NOW)).toBe(false);
  });

  it("a post with no date, or an unreadable one, is never locked", () => {
    expect(isPastQuarter(null, NOW)).toBe(false);
    expect(isPastQuarter(undefined, NOW)).toBe(false);
    expect(isPastQuarter("nope", NOW)).toBe(false);
    expect(isPastQuarter("1970-01-01T00:00:00.000Z", NOW)).toBe(false);
  });

  it("the reason names the quarter", () => {
    expect(pastQuarterReason("2026-03-07T01:00:00.000Z")).toContain("Q1 2026");
  });
});
