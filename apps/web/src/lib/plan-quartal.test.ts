import { describe, expect, it } from "vitest";
import { NO_FILTERS, byValue, filtersActive, importedOnText, onValue, plansLine, plansQuery, showingLine, statusValue, yearValue } from "./plan-quartal";

describe("plansQuery", () => {
  it("is only the page when no filter is set", () => {
    expect(plansQuery(NO_FILTERS, 1)).toBe("page=1");
  });

  it("carries each filter that is set, and a custom range with both of its days", () => {
    expect(plansQuery({ ...NO_FILTERS, q: "  harbolnas ", status: "full", by: ["u1", "u2"], year: 2026, on: "30d" }, 2)).toBe("page=2&q=harbolnas&status=full&by=u1%2Cu2&year=2026&on=30d");
    expect(plansQuery({ ...NO_FILTERS, on: "custom", from: "2026-01-05", to: "2026-02-09" }, 1)).toBe("page=1&on=custom&from=2026-01-05&to=2026-02-09");
  });
});

describe("filtersActive", () => {
  it("is false for no filter and for a search of spaces, true for any other", () => {
    expect(filtersActive(NO_FILTERS)).toBe(false);
    expect(filtersActive({ ...NO_FILTERS, q: "  " })).toBe(false);
    expect(filtersActive({ ...NO_FILTERS, q: "x" })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, status: "none" })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, by: ["u1"] })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, year: 2025 })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, on: "year" })).toBe(true);
  });
});

describe("what a dropdown shows after its label", () => {
  it("publish status, year and imported on", () => {
    expect(statusValue("all")).toBe("All");
    expect(statusValue("partial")).toBe("Partially published");
    expect(yearValue(null)).toBe("All");
    expect(yearValue(2026)).toBe("2026");
    expect(onValue({ on: "any", from: "", to: "" })).toBe("Any date");
    expect(onValue({ on: "3m", from: "", to: "" })).toBe("Last 3 months");
    expect(onValue({ on: "custom", from: "2026-01-05", to: "2026-02-09" })).toBe("05 Jan – 09 Feb");
  });

  it("imported by: everyone, one person, or the first and how many more", () => {
    const people = [{ id: "u1", name: "Putri Anggraini" }, { id: "u2", name: "Dimas Pratama" }];
    expect(byValue([], people)).toBe("All");
    expect(byValue(["u1"], people)).toBe("Putri A.");
    expect(byValue(["u1", "u2"], people)).toBe("Putri A. +1");
    // a person who is no longer in the list is not a blank
    expect(byValue(["gone"], people)).toBe("1 person");
  });
});

describe("the lines of the page", () => {
  it("when and by whom, in WIB", () => {
    expect(importedOnText("2026-01-05T04:05:00.000Z")).toBe("05 Jan 2026 · 11:05");
  });

  it("how many plans, and which ones are on screen", () => {
    expect(plansLine(12)).toBe("12 plans · select a plan to open its content list");
    expect(plansLine(1)).toBe("1 plan · select a plan to open its content list");
    expect(showingLine(1, 10, 10, 12)).toBe("Showing 1–10 of 12 plans");
    expect(showingLine(2, 10, 2, 12)).toBe("Showing 11–12 of 12 plans");
    expect(showingLine(1, 10, 1, 1)).toBe("Showing 1–1 of 1 plan");
    expect(showingLine(1, 10, 0, 0)).toBe("No plans to show");
  });
});
