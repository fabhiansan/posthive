import { describe, expect, it } from "vitest";
import { defaultPlanName, isPastQuarter, isQuarterKey, pastQuarterMessage, quarterCounts, quarterKey, quarterRange, quarterWhere } from "./quarter.js";

const NOW = new Date("2026-11-13T04:00:00Z"); // Q4 2026

describe("quarterKey", () => {
  it("is the quarter of the WIB day, not the UTC day", () => {
    expect(quarterKey(new Date("2026-03-31T16:59:00Z"))).toBe("2026-Q1");
    // 17:00 UTC on 31 Mar is midnight on 1 Apr in Jakarta
    expect(quarterKey(new Date("2026-03-31T17:00:00Z"))).toBe("2026-Q2");
    expect(quarterKey(new Date("2026-12-31T16:59:00Z"))).toBe("2026-Q4");
    expect(quarterKey(new Date("2026-12-31T17:00:00Z"))).toBe("2027-Q1");
  });
});

describe("quarterRange", () => {
  it("runs from the first WIB midnight of the quarter to the first one after it", () => {
    expect(quarterRange("2026-Q1")).toEqual({ from: new Date("2025-12-31T17:00:00Z"), to: new Date("2026-03-31T17:00:00Z") });
    expect(quarterRange("2026-Q4")).toEqual({ from: new Date("2026-09-30T17:00:00Z"), to: new Date("2026-12-31T17:00:00Z") });
  });
});

describe("isQuarterKey", () => {
  it("accepts 2026-Q1 and nothing else", () => {
    expect(isQuarterKey("2026-Q1")).toBe(true);
    for (const bad of ["2026-Q5", "2026-Q0", "Q1 2026", "2026-q1", "1999-Q1", "", undefined, 3]) expect(isQuarterKey(bad), String(bad)).toBe(false);
  });
});

describe("isPastQuarter", () => {
  it("is true only for a date in a quarter before this one", () => {
    expect(isPastQuarter(new Date("2026-03-07T01:00:00Z"), NOW)).toBe(true);
    expect(isPastQuarter(new Date("2026-09-30T16:59:00Z"), NOW)).toBe(true);
    expect(isPastQuarter(new Date("2026-09-30T17:00:00Z"), NOW)).toBe(false); // 1 Oct in WIB
    expect(isPastQuarter(new Date("2027-01-10T01:00:00Z"), NOW)).toBe(false);
  });

  it("never locks a post with no date, or the epoch the API saves for no date", () => {
    expect(isPastQuarter(null, NOW)).toBe(false);
    expect(isPastQuarter(undefined, NOW)).toBe(false);
    expect(isPastQuarter(new Date(0), NOW)).toBe(false);
  });

  it("names the quarter in the message", () => {
    expect(pastQuarterMessage(new Date("2026-03-07T01:00:00Z"))).toContain("Q1 2026");
  });
});

describe("quarterWhere", () => {
  it("takes the undated posts into the quarter we are in, and into no other", () => {
    expect(JSON.stringify(quarterWhere("2026-Q4", NOW))).toContain('"scheduledFor":null');
    expect(JSON.stringify(quarterWhere("2026-Q1", NOW))).not.toContain('"scheduledFor":null');
  });
});

describe("quarterCounts", () => {
  it("counts per quarter, newest first, keeps the current one when empty and reads an undated post as the current quarter", () => {
    expect(quarterCounts([], NOW)).toEqual([{ key: "2026-Q4", count: 0 }]);
    expect(quarterCounts([new Date("2026-03-07T01:00:00Z"), new Date("2026-03-09T01:00:00Z"), new Date(0), null, new Date("2025-12-01T01:00:00Z")], NOW)).toEqual([
      { key: "2026-Q4", count: 2 },
      { key: "2026-Q1", count: 2 },
      { key: "2025-Q4", count: 1 },
    ]);
  });
});

describe("defaultPlanName", () => {
  it("is named after the quarter most of the dates fall in; the earlier one on a tie", () => {
    const d = (s: string) => new Date(`${s}T02:00:00Z`);
    expect(defaultPlanName([d("2026-01-05"), d("2026-02-05"), d("2026-04-05")])).toBe("Q1 2026 Content Plan");
    expect(defaultPlanName([d("2026-04-05"), d("2026-01-05")])).toBe("Q1 2026 Content Plan");
  });

  it("has no name without a date", () => {
    expect(defaultPlanName([])).toBeNull();
    expect(defaultPlanName([null, undefined, new Date(0)])).toBeNull();
  });
});
