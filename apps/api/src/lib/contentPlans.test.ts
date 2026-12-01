import { describe, expect, it } from "vitest";
import { filterPlans, planFacets, publishStatusOf, type PlanRow } from "./contentPlans.js";

const NOW = new Date("2026-11-13T04:00:00Z");
const putri = { id: "u1", name: "Putri Anggraini", avatarUrl: null };
const dimas = { id: "u2", name: "Dimas Pratama", avatarUrl: null };
const plan = (id: string, patch: Partial<PlanRow> = {}): PlanRow => ({ id, name: `Plan ${id}`, fileName: `${id}.csv`, importedAt: new Date("2026-01-05T04:00:00Z"), importedBy: putri, count: 10, published: 10, ...patch });

const rows = [
  plan("a", { name: "Q4 2026 Content Plan", importedAt: new Date("2026-11-10T04:00:00Z"), count: 60, published: 6 }),
  plan("b", { name: "Harbolnas 12.12 Campaign", fileName: "Harbolnas_1212.xlsx", importedAt: new Date("2026-11-01T04:00:00Z"), importedBy: dimas, count: 24, published: 0 }),
  plan("c", { name: "Q1 2026 Content Plan", importedAt: new Date("2026-01-05T04:00:00Z") }),
  plan("d", { name: "Q4 2025 Content Plan", importedAt: new Date("2025-10-06T04:00:00Z"), importedBy: null }),
];
const ids = (list: PlanRow[]) => list.map((p) => p.id);

describe("publishStatusOf", () => {
  it("is full, none or partial by how many went out", () => {
    expect(publishStatusOf({ count: 10, published: 10 })).toBe("full");
    expect(publishStatusOf({ count: 10, published: 0 })).toBe("none");
    expect(publishStatusOf({ count: 10, published: 3 })).toBe("partial");
  });
});

describe("filterPlans", () => {
  it("with no filter keeps everything", () => {
    expect(ids(filterPlans(rows, {}, NOW))).toEqual(["a", "b", "c", "d"]);
    expect(ids(filterPlans(rows, { status: "all", on: "any" }, NOW))).toEqual(["a", "b", "c", "d"]);
  });

  it("searches the name and the file, ignoring case", () => {
    expect(ids(filterPlans(rows, { q: "harbolnas" }, NOW))).toEqual(["b"]);
    expect(ids(filterPlans(rows, { q: "1212.XLSX" }, NOW))).toEqual(["b"]);
    expect(ids(filterPlans(rows, { q: "  " }, NOW))).toHaveLength(4);
  });

  it("filters by how far a plan is published", () => {
    expect(ids(filterPlans(rows, { status: "full" }, NOW))).toEqual(["c", "d"]);
    expect(ids(filterPlans(rows, { status: "partial" }, NOW))).toEqual(["a"]);
    expect(ids(filterPlans(rows, { status: "none" }, NOW))).toEqual(["b"]);
  });

  it("filters by importer (several) and a plan with no importer matches none", () => {
    expect(ids(filterPlans(rows, { by: ["u2"] }, NOW))).toEqual(["b"]);
    expect(ids(filterPlans(rows, { by: ["u1", "u2"] }, NOW))).toEqual(["a", "b", "c"]);
  });

  it("filters by the year of the import day in WIB", () => {
    expect(ids(filterPlans(rows, { year: 2025 }, NOW))).toEqual(["d"]);
    // 17:00 UTC on 31 Dec is already the new year in Jakarta
    const edge = [plan("e", { importedAt: new Date("2025-12-31T17:00:00Z") })];
    expect(ids(filterPlans(edge, { year: 2026 }, NOW))).toEqual(["e"]);
  });

  it("imported on: last 30 days, last 3 months, this year", () => {
    expect(ids(filterPlans(rows, { on: "30d" }, NOW))).toEqual(["a", "b"]);
    expect(ids(filterPlans(rows, { on: "3m" }, NOW))).toEqual(["a", "b"]);
    expect(ids(filterPlans(rows, { on: "year" }, NOW))).toEqual(["a", "b", "c"]);
  });

  it("imported on: a custom range holds both of its days; a bad range is no filter", () => {
    expect(ids(filterPlans(rows, { on: "custom", from: "2026-11-01", to: "2026-11-01" }, NOW))).toEqual(["b"]);
    expect(ids(filterPlans(rows, { on: "custom", from: "2026-01-05", to: "2026-11-01" }, NOW))).toEqual(["b", "c"]);
    expect(ids(filterPlans(rows, { on: "custom", from: "2026-11-05", to: "2026-11-01" }, NOW))).toHaveLength(4);
    expect(ids(filterPlans(rows, { on: "custom", from: "nope", to: "2026-11-01" }, NOW))).toHaveLength(4);
  });

  it("filters combine", () => {
    expect(ids(filterPlans(rows, { status: "full", year: 2026 }, NOW))).toEqual(["c"]);
  });
});

describe("planFacets", () => {
  it("counts every plan, the importers (most plans first) and the years (newest first)", () => {
    expect(planFacets(rows)).toEqual({
      status: { all: 4, full: 2, partial: 1, none: 1 },
      by: [{ ...putri, count: 2 }, { ...dimas, count: 1 }],
      years: [{ year: 2026, count: 3 }, { year: 2025, count: 1 }],
    });
  });
});
