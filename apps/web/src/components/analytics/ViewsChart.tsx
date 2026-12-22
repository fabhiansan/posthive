"use client";

import { TrendingUpIcon } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import { PLATFORMS, PLATFORM_NAME, chartRows, formatCount, type AnalyticsPlatform, type ChartRow, type OverviewDay } from "@/lib/analytics-overview";
import { PLATFORM_HEX, PlatformDot } from "./PlatformDot";

type Props = {
  monthLabel: string;
  days: OverviewDay[];
  updatingFrom: string | null;
  platforms: readonly AnalyticsPlatform[];
};

// How strongly each area is filled (design 8.1): LinkedIn lies over Instagram, so Instagram shows through where it is higher
const FILL_OPACITY: Record<AnalyticsPlatform, number> = { instagram: 0.12, linkedin: 0.22 };

/** A day that stands alone has no line to show it, so it gets a dot (every other day is on the line). */
export function showsLoneDot(row: ChartRow | undefined, p: AnalyticsPlatform): boolean {
  return row?.[`${p}Lone`] === true;
}

function loneDot(p: AnalyticsPlatform) {
  return function LoneDot(props: { cx?: number; cy?: number; payload?: ChartRow }) {
    const { cx, cy, payload } = props;
    if (cx === undefined || cy === undefined || !showsLoneDot(payload, p)) return <g />;
    return <circle cx={cx} cy={cy} r={3} fill={PLATFORM_HEX[p]} />;
  };
}

function Tip({ active, payload, platforms }: { active?: boolean; payload?: Array<{ payload: ChartRow }>; platforms: readonly AnalyticsPlatform[] }) {
  const row = active ? payload?.[0]?.payload : undefined;
  if (!row) return null;
  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-2 shadow-sm">
      <p className="type-body-sb-xs text-fg">{row.label}</p>
      {platforms.map((p) => {
        const value = row[p] ?? row[`${p}Tail` as const] ?? null;
        return (
          <p key={p} className="mt-1 flex items-center gap-2 type-body-r-xs text-fg">
            <PlatformDot platform={p} />
            {PLATFORM_NAME[p]} <span className="tabular-nums">{formatCount(value)}</span>
          </p>
        );
      })}
      {row.updating && <p className="mt-1 type-body-r-xs text-muted">Still being updated</p>}
    </div>
  );
}

/** "Views per day": one filled area per platform from the account's own daily numbers. A day with no number is a gap; the last days are dashed (still being corrected). */
export function ViewsChart({ monthLabel, days, updatingFrom, platforms }: Props) {
  const rows = chartRows(days, updatingFrom, platforms);
  const dashed = updatingFrom !== null && rows.some((r) => r.updating);
  return (
    <section aria-label="Views per day" className="rounded-2xl border border-border bg-surface p-5">
      <header className="flex items-start gap-3">
        <TrendingUpIcon aria-hidden="true" className="mt-1 size-5 text-fg" />
        <div>
          <h2 className="type-head-sb-3 text-fg">Views per day</h2>
          <p className="type-body-r-s text-muted">Daily views by platform · {monthLabel}</p>
        </div>
      </header>

      <div className="mt-4 h-64 w-full" role="img" aria-label={`Daily views, ${monthLabel}, ${platforms.map((p) => PLATFORM_NAME[p]).join(" and ")}`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--color-neutral-100)" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={28} tick={{ fontSize: 12, fill: "var(--color-neutral-600)" }} />
            <YAxis width={44} tickLine={false} axisLine={false} tickFormatter={(v: number) => formatCount(v)} tick={{ fontSize: 12, fill: "var(--color-neutral-600)" }} />
            <ChartTooltip content={<Tip platforms={platforms} />} />
            {platforms.flatMap((p) => [
              <Area key={p} type="linear" dataKey={p} stroke={PLATFORM_HEX[p]} strokeWidth={2} fill={PLATFORM_HEX[p]} fillOpacity={FILL_OPACITY[p]} dot={loneDot(p)} connectNulls={false} isAnimationActive={false} />,
              <Area key={`${p}Tail`} type="linear" dataKey={`${p}Tail`} stroke={PLATFORM_HEX[p]} strokeWidth={2} strokeDasharray="4 4" fill={PLATFORM_HEX[p]} fillOpacity={FILL_OPACITY[p]} dot={loneDot(p)} connectNulls={false} isAnimationActive={false} legendType="none" />,
            ])}
          </AreaChart>
        </ResponsiveContainer>
      </div>

      <footer className="mt-3 space-y-1">
        <ul className="flex flex-wrap items-center gap-x-5 gap-y-1">
          {PLATFORMS.filter((p) => platforms.includes(p)).map((p) => (
            <li key={p} className="flex items-center gap-2 type-body-r-s text-fg">
              <PlatformDot platform={p} />
              {p === "instagram" ? "Instagram views" : "LinkedIn impressions"}
            </li>
          ))}
        </ul>
        <p className="type-body-r-xs text-muted">
          Whole-account views per day, including Stories and older posts, so this is not the sum of the posts below. Each day follows the platform&apos;s own time zone.
          {dashed && " Dashed days are still being updated by the platform."}
        </p>
      </footer>
    </section>
  );
}
