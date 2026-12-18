import { describe, expect, it } from "vitest";
import { addDays, columnOfDay, dayStartMs, eachDay, isDay, utcDay } from "./analyticsDays.js";

describe("analytics days", () => {
  it("accepts only real calendar days", () => {
    expect(isDay("2026-12-18")).toBe(true);
    expect(isDay("2028-02-29")).toBe(true);
    for (const bad of ["2026-02-29", "2026-13-01", "2026-00-10", "2026-12-32", "2026-1-1", "26-12-18", "", "2026-12-18T00:00"]) expect(isDay(bad)).toBe(false);
  });

  it("a moment belongs to its UTC day, so late evening UTC is still that day", () => {
    expect(utcDay(Date.parse("2026-12-18T23:59:59.999Z"))).toBe("2026-12-18");
    expect(utcDay(new Date("2026-12-19T00:00:00.000Z"))).toBe("2026-12-19");
  });

  it("adds days across month and year ends and back", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-18", 0)).toBe("2026-12-18");
  });

  it("lists every day from and to, both included, and nothing when the range is backwards", () => {
    expect(eachDay("2026-02-27", "2026-03-02")).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(eachDay("2026-12-18", "2026-12-18")).toEqual(["2026-12-18"]);
    expect(eachDay("2026-12-19", "2026-12-18")).toEqual([]);
  });

  it("refuses a value that is not a day instead of guessing", () => {
    expect(() => dayStartMs("2026-02-30")).toThrow(/Not a day/);
  });

  it("a DATE column round-trips to the same day", () => {
    expect(utcDay(columnOfDay("2026-11-30"))).toBe("2026-11-30");
    expect(columnOfDay("2026-11-30").toISOString()).toBe("2026-11-30T00:00:00.000Z");
  });
});
