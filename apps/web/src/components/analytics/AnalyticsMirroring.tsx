"use client";

import Link from "next/link";
import type { CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { InlineAlert } from "@/components/InlineAlert";
import { cn } from "@/lib/cn";
import { formatCount, formatRate } from "@/lib/analytics-overview";
import { categoryLabel } from "@/lib/analytics-pillars";
import {
  diffText, emptyReason, missingAccounts, patternBar, patternSummary, strongerText,
  type ApiMirroring, type MirrorRow, type PatternRow,
} from "@/lib/analytics-mirroring";
import { canManageAccounts } from "@/lib/permissions";
import { Chip, Th } from "./AnalyticsPillars";
import { PLATFORM_DOT, PlatformDot } from "./PlatformDot";
import { SyncBanner } from "./SyncBanner";

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const Num = ({ children }: { children: string }) => <td className="px-4 py-4 text-right tabular-nums">{children}</td>;

function Row({ r }: { r: MirrorRow }) {
  return (
    <tr>
      <td className="max-w-80 px-4 py-4">
        <p title={r.title} className="truncate type-body-m-s text-fg">{r.title}</p>
        <div className="mt-1.5"><Chip quiet={r.category === null}>{categoryLabel(r.category)}</Chip></div>
      </td>
      <Num>{formatCount(r.instagram.views)}</Num>
      <Num>{formatCount(r.linkedin.views)}</Num>
      <Num>{diffText(r.viewsDiff)}</Num>
      <Num>{formatCount(r.instagram.engagement)}</Num>
      <Num>{formatCount(r.linkedin.engagement)}</Num>
      <Num>{diffText(r.engagementDiff)}</Num>
      <Num>{formatRate(r.instagram.rate)}</Num>
      <Num>{formatRate(r.linkedin.rate)}</Num>
      <td className="px-4 py-4">
        <span className="inline-flex items-center gap-2 type-body-sb-s text-fg">
          {(r.stronger === "instagram" || r.stronger === "linkedin") && <PlatformDot platform={r.stronger} />}
          {strongerText(r.stronger)}
        </span>
      </td>
    </tr>
  );
}

function ContentTable({ rows }: { rows: MirrorRow[] }) {
  return (
    <div className="mt-4 overflow-x-auto rounded-xl border border-border">
      <table aria-label="Mirrored contents side by side" className="w-full min-w-max border-collapse type-body-r-s text-fg">
        <thead className="bg-neutral-50">
          <tr>
            <Th>Content</Th>
            <Th right>Views IG</Th>
            <Th right>Views LI</Th>
            <Th right>Diff</Th>
            <Th right>Eng. IG</Th>
            <Th right>Eng. LI</Th>
            <Th right>Diff</Th>
            <Th right>ER IG</Th>
            <Th right>ER LI</Th>
            <Th>Stronger on</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => <Row key={r.id} r={r} />)}
        </tbody>
      </table>
    </div>
  );
}

const EmptyBox = ({ children }: { children: React.ReactNode }) => (
  <div className="mt-4 flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center type-body-r-s text-muted">{children}</div>
);

/** Why there are no rows, and (for the people who manage accounts) where to fix it. */
function NoContents({ data, canManage }: { data: ApiMirroring; canManage: boolean }) {
  const reason = emptyReason(data.setup);
  if (reason === "unreadable") {
    const { instagram, linkedin } = data.setup.readable;
    const label = !instagram && !linkedin ? "Connect accounts" : !linkedin ? "Connect a Company Page" : "Connect Instagram";
    return (
      <EmptyBox>
        <p>Connect {missingAccounts(data.setup.readable)} to compare mirrored content.</p>
        {canManage && <Button asChild variant="secondary" size="sm"><Link href="/settings?tab=platform">{label}</Link></Button>}
      </EmptyBox>
    );
  }
  if (reason === "no-group") {
    return (
      <EmptyBox>
        <p>No account group mirrors Instagram and LinkedIn yet.</p>
        {canManage && <Button asChild variant="secondary" size="sm"><Link href="/settings?tab=groups">Set up mirroring</Link></Button>}
      </EmptyBox>
    );
  }
  return <EmptyBox><p>No mirrored content in this period.</p></EmptyBox>;
}

/** One category: its name and sample, a bar to the left (Instagram) or the right (LinkedIn) of the centre line, and the difference. */
function PatternItem({ row, rows }: { row: PatternRow; rows: PatternRow[] }) {
  const side = row.diff !== null && row.diff < 0 ? "instagram" : "linkedin";
  const bar = <span style={{ "--bar": `${patternBar(row.diff, rows)}%` } as CSSProperties} className={cn("block h-4 w-(--bar)", PLATFORM_DOT[side], side === "instagram" ? "rounded-l-sm" : "rounded-r-sm", !row.enough && "opacity-40")} />;
  return (
    <li
      title={`Instagram ${row.instagramViews.toLocaleString("en-US")} views · LinkedIn ${row.linkedinViews.toLocaleString("en-US")} views`}
      className="grid grid-cols-[minmax(8rem,1fr)_minmax(10rem,1.4fr)_4.5rem] items-center gap-4"
    >
      <div className="min-w-0">
        <p className="truncate type-body-m-m text-fg">{categoryLabel(row.category)}</p>
        <p className={cn("type-body-r-xs", row.enough ? "text-muted" : "text-red-600")}>n = {row.n.toLocaleString("en-US")}{!row.enough && " · not enough data"}</p>
      </div>
      <div aria-hidden="true" className="grid grid-cols-2">
        <span className="flex justify-end">{side === "instagram" && bar}</span>
        <span className="flex border-l border-neutral-300">{side === "linkedin" && bar}</span>
      </div>
      <p className="text-right type-body-sb-s tabular-nums text-fg">{diffText(row.diff)}</p>
    </li>
  );
}

type Props = {
  data: ApiMirroring;
  role: Parameters<typeof canManageAccounts>[0];
  allGroups: Parameters<typeof canManageAccounts>[1];
};

/** The Mirroring tab: the contents an account group mirrored between Instagram and LinkedIn, side by side, and the pattern per category. */
export function AnalyticsMirroring({ data, role, allGroups }: Props) {
  const canManage = canManageAccounts(role, allGroups);
  const summary = patternSummary(data.categories);
  return (
    <>
      <SyncBanner lastSyncedAt={data.sync.lastSyncedAt} platforms={data.sync.platforms} canManage={canManage} />

      {data.cap !== null && (
        <InlineAlert tone="info" title={`Based on the first ${data.cap.toLocaleString("en-US")} posts of ${data.patternPeriod.label}`}>
          Some mirrored contents of this period may be missing.
        </InlineAlert>
      )}

      <section aria-labelledby="mirror-table" className="rounded-2xl border border-border bg-surface p-5">
        <h2 id="mirror-table" className="type-head-sb-3 text-fg">Mirrored contents · side by side</h2>
        <p className="mt-1 type-body-r-xs text-muted">
          {plural(data.contents.length, "mirrored content", "mirrored contents")} · {data.month.label}. Difference = LinkedIn vs Instagram.
        </p>
        {data.contents.length ? <ContentTable rows={data.contents} /> : <NoContents data={data} canManage={canManage} />}
        {data.contents.length > 0 && (
          <p className="mt-4 type-body-r-xs text-muted">ER is not compared across platforms. It is shown for reference only, because Instagram and LinkedIn count audience differently.</p>
        )}
      </section>

      <section aria-labelledby="mirror-pattern" className="rounded-2xl border border-border bg-surface p-5">
        <h2 id="mirror-pattern" className="type-head-sb-3 text-fg">Pattern per category</h2>
        <p className="mt-1 type-body-r-xs text-muted">Average difference in views, LinkedIn vs Instagram · all mirrored contents {data.patternPeriod.label}</p>
        <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 type-body-r-s text-muted">
          <span className="flex items-center gap-2"><PlatformDot platform="instagram" />Stronger on Instagram</span>
          <span className="flex items-center gap-2"><PlatformDot platform="linkedin" />Stronger on LinkedIn</span>
        </div>
        {data.categories.length ? (
          <ul aria-label="Difference per category" className="mt-5 space-y-5">
            {data.categories.map((row) => <PatternItem key={row.category ?? "none"} row={row} rows={data.categories} />)}
          </ul>
        ) : (
          <EmptyBox><p>No mirrored content with views on both platforms in {data.patternPeriod.label}.</p></EmptyBox>
        )}
        {summary && <p className="mt-6 rounded-xl bg-brand-50 px-4 py-3 type-body-r-s text-fg">{summary}</p>}
      </section>
    </>
  );
}
