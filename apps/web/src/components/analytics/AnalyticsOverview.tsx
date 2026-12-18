"use client";

import { RefreshCwIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { canManageAccounts } from "@/lib/permissions";
import { PLATFORMS, isEmptyOverview, type ApiOverview, type PlatformFilter } from "@/lib/analytics-overview";
import { KpiCards } from "./KpiCards";
import { SyncBanner } from "./SyncBanner";
import { TopBottomList } from "./TopBottomLists";
import { ViewsChart } from "./ViewsChart";

type Props = {
  data: ApiOverview;
  platform: PlatformFilter;
  role: Parameters<typeof canManageAccounts>[0];
  allGroups: Parameters<typeof canManageAccounts>[1];
};

/** The Overview tab: banner, five cards, views per day, and the best and weakest contents of the month. */
export function AnalyticsOverview({ data, platform, role, allGroups }: Props) {
  const shown = platform === "all" ? PLATFORMS : [platform];

  return (
    <>
      <SyncBanner lastSyncedAt={data.sync.lastSyncedAt} platforms={data.sync.platforms} canManage={canManageAccounts(role, allGroups)} />

      {isEmptyOverview(data) ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface px-6 py-16 text-center">
          <RefreshCwIcon aria-hidden="true" className="mx-auto size-6 text-muted" />
          <h2 className="mt-3 type-head-sb-3 text-fg">No numbers for {data.month.label} yet</h2>
          <p className="mx-auto mt-1 max-w-xl type-body-r-s text-muted">
            {data.sync.lastSyncedAt
              ? "Nothing was published in this period, or the platforms have not given their numbers for it yet. Numbers arrive after each sync, up to 48 hours after a post goes out."
              : "The first numbers arrive after the next sync. Once a post has been published on Instagram or LinkedIn, it shows up here."}
          </p>
        </div>
      ) : (
        <>
          {data.noDataPosts > 0 && (
            <InlineAlert tone="info" title={`${data.noDataPosts} ${data.noDataPosts === 1 ? "post has" : "posts have"} no numbers yet`}>
              They are counted as published, but add nothing to the totals until the platform gives their numbers. The totals will rise as they arrive.
            </InlineAlert>
          )}
          <KpiCards data={data} />
          <ViewsChart monthLabel={data.month.label} days={data.daily.days} updatingFrom={data.daily.updatingFrom} platforms={shown} />
          <div className="grid gap-4 xl:grid-cols-2">
            <TopBottomList kind="top" items={data.top} />
            {data.bottom.length > 0 && <TopBottomList kind="bottom" items={data.bottom} />}
          </div>
          <p className="type-body-r-xs text-muted">Totals are lifetime numbers of the posts published in {data.month.label}. They keep growing for up to 30 days after a post goes out.</p>
        </>
      )}
    </>
  );
}
