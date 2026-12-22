"use client";

import Link from "next/link";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { formatCount, type AnalyticsPlatform } from "@/lib/analytics-overview";
import { INSTAGRAM_CARDS, LINKEDIN_CARDS, asOfText, fitSentence, gainedText, type ApiAudience, type CardRow } from "@/lib/analytics-audience";
import { canManageAccounts } from "@/lib/permissions";
import { AudienceTargetDialog } from "./AudienceTargetDialog";
import { FollowersChart } from "./FollowersChart";
import { PlatformDot } from "./PlatformDot";
import { SyncBanner } from "./SyncBanner";

const EmptyBox = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-surface px-6 py-10 text-center type-body-r-s text-muted">{children}</div>
);

function FollowerCard({ platform, now, gained }: { platform: AnalyticsPlatform; now: number | null; gained: number | null }) {
  const name = platform === "instagram" ? "Instagram followers" : "LinkedIn followers";
  const chip = gainedText(gained);
  return (
    <section aria-label={name} className="rounded-2xl border border-border bg-surface p-5">
      <p className="flex items-center gap-2 type-body-r-s text-muted"><PlatformDot platform={platform} />{name}</p>
      <p className="mt-3 flex flex-wrap items-center gap-3">
        <span className="type-display-m-6 tabular-nums text-fg">{formatCount(now)}</span>
        {chip && <span className="rounded-md bg-green-50 px-2 py-0.5 type-body-sb-xs text-green-700">{chip}</span>}
      </p>
    </section>
  );
}

function TargetCard({ data, canEdit, onEdit }: { data: ApiAudience; canEdit: boolean; onEdit: () => void }) {
  const fit = data.linkedin.targetFit;
  const noChoices = data.targetChoices.industries.length === 0 && data.targetChoices.seniorities.length === 0;
  return (
    <section aria-label="Target-market fit" className="rounded-2xl border border-brand-200 bg-brand-50 p-5">
      <p className="type-body-r-s text-fg">Target-market fit · LinkedIn</p>
      {fit === null ? (
        <p className="mt-3 type-body-sb-s text-muted">No target market yet</p>
      ) : fit.share === null ? (
        <p className="mt-3 type-body-r-s text-muted">Shown after the first LinkedIn sync.</p>
      ) : (
        <p className="mt-3 flex items-center gap-4">
          <span className="type-display-m-6 tabular-nums text-fg">{fit.share}%</span>
          <span className="type-body-r-s text-fg">{fitSentence(fit.industries, data.targets?.industries.length ?? 0)}</span>
        </p>
      )}
      {canEdit && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button variant="link" size="sm" className="h-auto p-0 text-brand-800" disabled={noChoices} onClick={onEdit}>Edit target market</Button>
          {noChoices && <span className="type-body-r-xs text-muted">Available after the first LinkedIn sync</span>}
        </div>
      )}
    </section>
  );
}

/** One breakdown: its rows with a bar each (a target's in the brand yellow, with a chip). */
function DemoCard({ title, rows, empty }: { title: string; rows: CardRow[]; empty: string }) {
  return (
    <section aria-label={title} className="rounded-2xl border border-border bg-surface p-5">
      <h3 className="type-head-sb-3 text-fg">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-4 type-body-r-s text-muted">{empty}</p>
      ) : (
        <ul className="mt-4 space-y-4">
          {rows.map((r) => (
            <li key={r.key}>
              <div className="flex items-center justify-between gap-2 type-body-r-s text-fg">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate" title={r.label}>{r.label}</span>
                  {r.target && <span className="shrink-0 rounded-md bg-brand-100 px-1.5 py-0.5 type-body-r-xs text-brand-800">Target</span>}
                </span>
                <span className="tabular-nums">{r.share}%</span>
              </div>
              <div aria-hidden="true" className="mt-1.5 h-1.5 rounded-full bg-neutral-100">
                <div style={{ "--w": `${r.share}%` } as CSSProperties} className={cn("h-full w-(--w) rounded-full", r.target ? "bg-brand-400" : "bg-neutral-400")} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Breakdowns({ platform, title, note, asOf, children }: { platform: AnalyticsPlatform; title: string; note: string; asOf: string | null; children: ReactNode }) {
  return (
    <section aria-label={`${title} demographics`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-2 type-head-sb-4 text-fg"><PlatformDot platform={platform} className="size-2.5" />{title}</h2>
        <p className="type-body-r-s text-muted">{note}{asOf && ` Shown ${asOfText(asOf)}.`}</p>
      </div>
      {children}
    </section>
  );
}

type Props = {
  data: ApiAudience;
  role: Parameters<typeof canManageAccounts>[0];
  allGroups: Parameters<typeof canManageAccounts>[1];
  /** Owner and admin set the target market; everyone else reads it. */
  canEditTarget: boolean;
  /** Asks the page for the answer again (after the target was saved). */
  onTargetSaved: () => void;
};

/** The Audience tab: new followers per day, each platform's followers now, the target-market fit, and who the followers are. */
export function AnalyticsAudience({ data, role, allGroups, canEditTarget, onTargetSaved }: Props) {
  const canManage = canManageAccounts(role, allGroups);
  const [editing, setEditing] = useState(false);
  const empty = data.sync.lastSyncedAt ? "Not available yet" : "Not synced yet";
  const connect = (label: string) => canManage && <Button asChild variant="secondary" size="sm"><Link href="/settings?tab=platform">{label}</Link></Button>;

  return (
    <>
      <SyncBanner lastSyncedAt={data.sync.lastSyncedAt} platforms={data.sync.platforms} canManage={canManage} />

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <FollowersChart monthLabel={data.month.label} days={data.daily.days} />
        <div className="flex flex-col gap-4">
          <FollowerCard platform="instagram" {...data.followers.instagram} />
          <FollowerCard platform="linkedin" {...data.followers.linkedin} />
          <TargetCard data={data} canEdit={canEditTarget} onEdit={() => setEditing(true)} />
        </div>
      </div>

      <Breakdowns platform="linkedin" title="LinkedIn followers" note="Demographics cover all followers, not the viewers of one post." asOf={data.linkedin.asOf}>
        {data.readable.linkedin ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {LINKEDIN_CARDS.map(([facet, title]) => <DemoCard key={facet} title={title} rows={data.linkedin.facets[facet]} empty={empty} />)}
          </div>
        ) : (
          <EmptyBox>
            <p>LinkedIn shares who your followers are for a Company Page only.</p>
            {connect("Connect a Company Page")}
          </EmptyBox>
        )}
      </Breakdowns>

      <Breakdowns platform="instagram" title="Instagram followers" note="Demographics are available once the account has at least 100 followers." asOf={data.instagram.asOf}>
        {data.readable.instagram ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {INSTAGRAM_CARDS.map(([facet, title]) => <DemoCard key={facet} title={title} rows={data.instagram.facets[facet]} empty={empty} />)}
          </div>
        ) : (
          <EmptyBox>
            <p>Connect an Instagram professional account to see who your followers are.</p>
            {connect("Connect Instagram")}
          </EmptyBox>
        )}
      </Breakdowns>

      {editing && <AudienceTargetDialog targets={data.targets} choices={data.targetChoices} onClose={() => setEditing(false)} onSaved={onTargetSaved} />}
    </>
  );
}
