"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import { PLATFORMS, PLATFORM_NAME, formatCount, type AnalyticsPlatform } from "@/lib/analytics-overview";
import { dayLabel, type AudienceDay } from "@/lib/analytics-audience";
import { PLATFORM_HEX, PlatformDot } from "./PlatformDot";

type Row = AudienceDay & { label: string };

function Tip({ active, payload }: { active?: boolean; payload?: Array<{ payload: Row }> }) {
  const row = active ? payload?.[0]?.payload : undefined;
  if (!row) return null;
  return (
    <div className="rounded-xl border border-border bg-surface px-3 py-2 shadow-sm">
      <p className="type-body-sb-xs text-fg">{row.label}</p>
      {PLATFORMS.map((p) => (
        <p key={p} className="mt-1 flex items-center gap-2 type-body-r-xs text-fg">
          <PlatformDot platform={p} />
          {PLATFORM_NAME[p]} <span className="tabular-nums">{formatCount(row[p])}</span>
        </p>
      ))}
    </div>
  );
}

const LEGEND: Record<AnalyticsPlatform, string> = { instagram: "Instagram followers", linkedin: "LinkedIn Company Page followers" };

/** "New followers per day": one stacked bar per day, Instagram under LinkedIn. A day with no number has no bar (never a 0). */
export function FollowersChart({ monthLabel, days }: { monthLabel: string; days: AudienceDay[] }) {
  const rows: Row[] = days.map((d) => ({ ...d, label: dayLabel(d.day) }));
  return (
    <section aria-label="New followers per day" className="rounded-2xl border border-border bg-surface p-5">
      <h2 className="type-head-sb-3 text-fg">New followers per day</h2>
      <p className="type-body-r-s text-muted">Daily follower gain by platform · {monthLabel}</p>

      <div className="mt-4 h-64 w-full" role="img" aria-label={`New followers per day, ${monthLabel}, Instagram and LinkedIn`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="20%">
            <CartesianGrid vertical={false} stroke="var(--color-neutral-100)" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={28} tick={{ fontSize: 12, fill: "var(--color-neutral-600)" }} />
            <YAxis width={36} tickLine={false} axisLine={false} allowDecimals={false} tickFormatter={(v: number) => formatCount(v)} tick={{ fontSize: 12, fill: "var(--color-neutral-600)" }} />
            <ChartTooltip cursor={{ fill: "var(--color-neutral-100)" }} content={<Tip />} />
            {/* a 2px gap between the two parts of a bar, in the card's colour, so each part reads on its own */}
            <Bar dataKey="instagram" stackId="followers" fill={PLATFORM_HEX.instagram} stroke="var(--color-surface)" strokeWidth={1} isAnimationActive={false} />
            <Bar dataKey="linkedin" stackId="followers" fill={PLATFORM_HEX.linkedin} stroke="var(--color-surface)" strokeWidth={1} radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      <ul className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1">
        {PLATFORMS.map((p) => (
          <li key={p} className="flex items-center gap-2 type-body-r-s text-fg">
            <PlatformDot platform={p} />
            {LEGEND[p]}
          </li>
        ))}
      </ul>
    </section>
  );
}
