import { describe, expect, it } from "vitest";
import { aiUsagePeriod } from "./usagePeriod.js";

const iso = (s: string) => {
  const p = aiUsagePeriod(new Date(s));
  return [p.period, p.periodStart.toISOString(), p.periodEnd.toISOString()];
};

describe("aiUsagePeriod: the WIB (UTC+7) calendar month", () => {
  it("a month starts at 00:00 WIB, which is 17:00Z of the day before", () => {
    expect(iso("2026-12-29T05:00:00Z")).toEqual(["2026-12", "2026-11-30T17:00:00.000Z", "2026-12-31T17:00:00.000Z"]);
    expect(iso("2026-11-30T16:59:59.999Z")).toEqual(["2026-11", "2026-10-31T17:00:00.000Z", "2026-11-30T17:00:00.000Z"]);
    expect(iso("2026-11-30T17:00:00.000Z")[0]).toBe("2026-12"); // already 1 December in WIB
  });

  it("wraps the year and handles leap February", () => {
    expect(iso("2026-12-31T17:00:00Z")).toEqual(["2027-01", "2026-12-31T17:00:00.000Z", "2027-01-31T17:00:00.000Z"]);
    expect(iso("2026-12-31T16:59:59Z")[0]).toBe("2026-12");
    expect(iso("2028-02-15T00:00:00Z")).toEqual(["2028-02", "2028-01-31T17:00:00.000Z", "2028-02-29T17:00:00.000Z"]);
    expect(iso("2027-02-15T00:00:00Z")[2]).toBe("2027-02-28T17:00:00.000Z");
  });
});
