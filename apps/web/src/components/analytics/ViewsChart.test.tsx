// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ChartRow } from "@/lib/analytics-overview";

// Each area is drawn as an item that carries what recharts was told, so the test reads the chart's shape without a screen to measure
vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <ol aria-label="areas">{children}</ol>;
  const Area = (p: { dataKey: string; type: string; stroke: string; fill: string; fillOpacity: number; strokeDasharray?: string; stackId?: string }) => (
    <li data-key={p.dataKey} data-type={p.type} data-stroke={p.stroke} data-fill={p.fill} data-opacity={p.fillOpacity} data-dash={p.strokeDasharray ?? ""} data-stack={p.stackId ?? ""} />
  );
  return { ResponsiveContainer: Pass, AreaChart: Pass, Area, XAxis: () => null, YAxis: () => null, CartesianGrid: () => null, Tooltip: () => null };
});

import { showsLoneDot, ViewsChart } from "./ViewsChart";

afterEach(cleanup);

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

describe("the views per day chart (design 8.1)", () => {
  const days = [{ day: "2026-12-01", instagram: 100, linkedin: 50 }, { day: "2026-12-02", instagram: 120, linkedin: 60 }, { day: "2026-12-03", instagram: 90, linkedin: 70 }];
  const areas = () => Array.from(screen.getAllByRole("list", { name: "areas" }).at(-1)!.querySelectorAll("li"));

  it("is one straight-edged area per platform in its own colour, lightly filled and not stacked, Instagram first so LinkedIn lies over it", () => {
    render(<ViewsChart monthLabel="Dec 2026" days={days} updatingFrom={null} platforms={["instagram", "linkedin"]} />);
    const main = areas().filter((a) => !a.dataset.key!.endsWith("Tail"));
    expect(main.map((a) => a.dataset.key)).toEqual(["instagram", "linkedin"]);
    for (const a of main) {
      expect(a.dataset.type).toBe("linear");
      expect(a.dataset.fill).toBe(a.dataset.stroke);
      expect(Number(a.dataset.opacity)).toBeGreaterThan(0);
      expect(Number(a.dataset.opacity)).toBeLessThan(0.5);
      expect(a.dataset.stack).toBe("");
      expect(a.dataset.dash).toBe("");
    }
    expect(main[0]!.dataset.stroke).toBe("#e1306c");
    expect(main[1]!.dataset.stroke).toBe("#0077b5");
  });

  it("the days still being updated are a dashed area of the same platform", () => {
    render(<ViewsChart monthLabel="Dec 2026" days={days} updatingFrom="2026-12-02" platforms={["instagram"]} />);
    const tail = areas().find((a) => a.dataset.key === "instagramTail")!;
    expect(tail.dataset.dash).not.toBe("");
    expect(tail.dataset.type).toBe("linear");
    expect(tail.dataset.stroke).toBe("#e1306c");
    expect(tail.dataset.fill).toBe("#e1306c");
    expect(areas().map((a) => a.dataset.key)).toEqual(["instagram", "instagramTail"]);
  });
});
