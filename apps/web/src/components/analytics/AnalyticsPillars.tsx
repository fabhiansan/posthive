"use client";

import { useState, type CSSProperties } from "react";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/InlineAlert";
import { formatCount, formatRate } from "@/lib/analytics-overview";
import {
  barPercent, categoryLabel, diffBadge, markerPercent, pillarLabel,
  type ApiPillars, type CategoryRow, type DiffBadge, type MixRow, type PillarRow,
} from "@/lib/analytics-pillars";
import { PillarTargetDialog } from "./PillarTargetDialog";

const NOTHING = "No published posts in this period";
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

const BADGE: Record<DiffBadge["tone"], string> = {
  over: "bg-blue-50 text-blue-700",
  on: "bg-neutral-100 text-muted",
  under: "bg-red-50 text-red-600",
};

/** One thin bar, drawn from a CSS variable (no inline width). A thin sample is grey: the number beside it still says what it is. */
function Bar({ percent, muted }: { percent: number; muted: boolean }) {
  return (
    <span aria-hidden="true" className="block h-2 min-w-20 flex-1 rounded-full bg-neutral-100">
      <span style={{ "--bar": `${percent}%` } as CSSProperties} className={cn("block h-full w-(--bar) rounded-full", muted ? "bg-neutral-400" : "bg-accent")} />
    </span>
  );
}

export const Chip = ({ children, quiet }: { children: string; quiet?: boolean }) => (
  <span className={cn("inline-block rounded-md px-2.5 py-1 type-body-r-s text-fg", quiet ? "bg-neutral-100 text-muted" : "bg-brand-100")}>{children}</span>
);

export const Th = ({ children, right }: { children: string; right?: boolean }) => (
  <th scope="col" className={cn("px-4 py-3 type-body-sb-xs text-muted", right ? "text-right" : "text-left")}>{children}</th>
);

const maxViews = (rows: Array<{ avgViews: number | null }>): number | null => {
  const given = rows.map((r) => r.avgViews).filter((v): v is number => v !== null);
  return given.length ? Math.max(...given) : null;
};

function ViewsCell({ views, max, muted }: { views: number | null; max: number | null; muted: boolean }) {
  return (
    <td className="px-4 py-4">
      <div className="flex items-center gap-3">
        <Bar percent={barPercent(views, max)} muted={muted} />
        <span className="w-14 text-right tabular-nums">{formatCount(views)}</span>
      </div>
    </td>
  );
}

const Empty = () => (
  <div className="mt-4 rounded-xl border border-dashed border-border px-6 py-10 text-center type-body-r-s text-muted">{NOTHING}</div>
);

function PillarTable({ rows }: { rows: PillarRow[] }) {
  const max = maxViews(rows);
  return (
    <div className="mt-4 overflow-x-auto rounded-xl border border-border">
      <table aria-label="Average performance by pillar" className="w-full min-w-max border-collapse type-body-r-s text-fg">
        <thead className="bg-neutral-50">
          <tr>
            <Th>Pillar</Th>
            <Th right>Posts</Th>
            <Th>Avg views</Th>
            <Th right>Avg reach</Th>
            <Th right>Avg ER</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.pillar ?? "none"}>
              <td className="px-4 py-4">
                <Chip quiet={r.pillar === null}>{pillarLabel(r.pillar)}</Chip>
                {!r.enough && <p className="mt-1 type-body-r-xs text-red-600">Not enough data</p>}
              </td>
              <td className="px-4 py-4 text-right tabular-nums">
                {r.posts.toLocaleString("en-US")}
                {r.sample !== r.posts && <span className="block type-body-r-xs text-muted">n = {r.sample.toLocaleString("en-US")}</span>}
              </td>
              <ViewsCell views={r.avgViews} max={max} muted={!r.enough} />
              <td className="px-4 py-4 text-right tabular-nums">{formatCount(r.avgReach)}</td>
              <td className="px-4 py-4 text-right tabular-nums">{formatRate(r.avgRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CategoryTable({ rows }: { rows: CategoryRow[] }) {
  const max = maxViews(rows);
  return (
    <div className="mt-4 overflow-x-auto rounded-xl border border-border">
      <table aria-label="Average performance by category" className="w-full min-w-max border-collapse type-body-r-s text-fg">
        <thead className="bg-neutral-50">
          <tr>
            <Th>Category</Th>
            <Th>Pillar</Th>
            <Th right>Posts</Th>
            <Th>Avg views</Th>
            <Th right>Avg reach</Th>
            <Th right>Avg ER</Th>
            <Th>Sample</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.category ?? "none"}>
              <td className="px-4 py-4 type-body-m-s">{categoryLabel(r.category)}</td>
              <td className="px-4 py-4"><Chip quiet>{pillarLabel(r.pillar)}</Chip></td>
              <td className="px-4 py-4 text-right tabular-nums">{r.posts.toLocaleString("en-US")}</td>
              <ViewsCell views={r.avgViews} max={max} muted={!r.enough} />
              <td className="px-4 py-4 text-right tabular-nums">{formatCount(r.avgReach)}</td>
              <td className="px-4 py-4 text-right tabular-nums">{formatRate(r.avgRate)}</td>
              <td className="px-4 py-4">
                {r.enough ? (
                  <span className="type-body-r-xs text-muted">n = {r.sample.toLocaleString("en-US")}</span>
                ) : (
                  <span className="rounded-md bg-brand-100 px-2 py-1 type-body-r-xs text-brand-800">Not enough data</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A share bar with the target marked on it. The numbers are written beside it, so the bar never carries them alone. */
function MixItem({ row }: { row: MixRow }) {
  const badge = diffBadge(row.diff);
  return (
    <li aria-label={row.pillar} className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="type-body-sb-s text-fg">{row.pillar}</span>
        {badge && <span className={cn("rounded-full px-2.5 py-0.5 type-body-sb-xxs", BADGE[badge.tone])}>{badge.text}</span>}
      </div>
      <span aria-hidden="true" className="relative block h-2.5 rounded-full bg-neutral-100">
        <span style={{ "--share": `${markerPercent(row.actual)}%` } as CSSProperties} className="block h-full w-(--share) rounded-full bg-accent" />
        {row.target !== null && (
          <span style={{ "--target": `${markerPercent(row.target)}%` } as CSSProperties} className="absolute -inset-y-0.5 left-(--target) w-0.5 -translate-x-1/2 rounded-full bg-green-500" />
        )}
      </span>
      <p className="flex flex-wrap gap-x-4 type-body-r-xs text-muted">
        <span>Actual <span className="type-body-sb-xs text-fg">{row.actual === null ? "–" : `${row.actual}%`}</span></span>
        {row.target !== null && <span>Target {row.target}%</span>}
      </p>
    </li>
  );
}

type Props = {
  data: ApiPillars;
  /** Owner and admin set the target; everyone else reads it. */
  canEditTarget: boolean;
  /** Asks the page for the answer again (after the target was saved). */
  onTargetSaved: () => void;
};

/** The Pillar & format tab: averages by pillar, the posting mix against the target, and averages by category. */
export function AnalyticsPillars({ data, canEditTarget, onTargetSaved }: Props) {
  const [editing, setEditing] = useState(false);
  const none = data.mix.total === 0;

  return (
    <>
      {data.cap !== null && (
        <InlineAlert tone="info" title={`Based on the first ${data.cap.toLocaleString("en-US")} posts of this period`}>
          Pick a shorter period for the whole picture.
        </InlineAlert>
      )}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <section aria-labelledby="pillar-avg" className="rounded-2xl border border-border bg-surface p-5">
          <h2 id="pillar-avg" className="type-head-sb-3 text-fg">Average performance by pillar</h2>
          <p className="mt-1 type-body-r-xs text-muted">Averages per post · {data.period.label} · sample size shown beside every row</p>
          {none ? <Empty /> : <PillarTable rows={data.pillars} />}
          {!none && <p className="mt-4 type-body-r-xs text-muted">Averages from fewer than 5 posts are flagged and should not be used to change the plan.</p>}
        </section>

        <section aria-label="Posting mix vs target" className="rounded-2xl border border-border bg-surface p-5">
          <h2 className="type-head-sb-3 text-fg">Posting mix vs target</h2>
          <p className="mt-1 type-body-r-xs text-muted">Share of posts per pillar · {data.period.label} ({plural(data.mix.total, "post", "posts")})</p>
          {!data.mix.hasTarget && <p className="mt-2 type-body-sb-xs text-muted">No target yet</p>}
          {none && <p className="mt-2 type-body-r-s text-muted">{NOTHING}</p>}
          <ul className="mt-4 space-y-4">
            {data.mix.rows.map((row) => <MixItem key={row.pillar} row={row} />)}
          </ul>
          {data.mix.noPillar > 0 && (
            <p className="mt-4 type-body-r-xs text-muted">
              {data.mix.noPillar === 1 ? "1 post has" : `${data.mix.noPillar.toLocaleString("en-US")} posts have`} no pillar and {data.mix.noPillar === 1 ? "is" : "are"} not in these shares.
            </p>
          )}
          {canEditTarget && (
            <Button variant="secondary" className="mt-5 w-full" onClick={() => setEditing(true)}>Edit target mix</Button>
          )}
        </section>
      </div>

      <section aria-labelledby="category-avg" className="rounded-2xl border border-border bg-surface p-5">
        <h2 id="category-avg" className="type-head-sb-3 text-fg">Average performance by category</h2>
        <p className="mt-1 type-body-r-xs text-muted">Categories come from locked options in the content plan, so wording never splits one category into two.</p>
        {none ? <Empty /> : <CategoryTable rows={data.categories} />}
      </section>

      {editing && <PillarTargetDialog targets={data.targets} onClose={() => setEditing(false)} onSaved={onTargetSaved} />}
    </>
  );
}
