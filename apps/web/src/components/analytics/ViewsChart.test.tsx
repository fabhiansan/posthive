// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ChartRow } from "@/lib/analytics-overview";

vi.mock("recharts", () => ({ ResponsiveContainer: () => null, LineChart: () => null, Line: () => null, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null }));

import { showsLoneDot } from "./ViewsChart";

const row = (patch: Partial<ChartRow>): ChartRow => ({ day: "2026-12-02", label: "2 Dec", updating: false, ...patch });

describe("the dot of a day that stands alone", () => {
  it("is drawn for the platform whose day is alone, and for no other day or platform", () => {
    expect(showsLoneDot(row({ instagramLone: true, linkedinLone: false }), "instagram")).toBe(true);
    expect(showsLoneDot(row({ instagramLone: true, linkedinLone: false }), "linkedin")).toBe(false);
    expect(showsLoneDot(row({ instagramLone: false }), "instagram")).toBe(false);
    expect(showsLoneDot(row({}), "instagram")).toBe(false);
    expect(showsLoneDot(undefined, "instagram")).toBe(false);
  });
});
