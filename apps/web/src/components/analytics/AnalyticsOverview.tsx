"use client";

import { useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Skeleton } from "@/components/ui/skeleton";
import { InlineAlert } from "@/components/InlineAlert";
import { TopbarActions } from "@/components/dashboard/Topbar";
import { useAuth } from "@/context/AuthContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import { cn } from "@/lib/cn";
import { canManageAccounts } from "@/lib/permissions";
import { downloadCsv } from "@/lib/csv";
import { PLATFORMS, isEmptyOverview, overviewCsv, overviewCsvName, type PlatformFilter } from "@/lib/analytics-overview";
import { useAnalyticsOverview } from "@/lib/useAnalyticsOverview";
import { AnalyticsControls } from "./AnalyticsControls";
import { KpiCards } from "./KpiCards";
import { SyncBanner } from "./SyncBanner";
import { TopBottomList } from "./TopBottomLists";
import { ViewsChart } from "./ViewsChart";

const SUBTITLE = "Performance of Instagram and LinkedIn content for the selected period.";

/** The Analytics Overview tab: banner, five cards, views per day, and the best and weakest contents of the month. */
export function AnalyticsOverview() {
  const { user } = useAuth();
  const { activeWorkspace } = useWorkspace();
  const [platform, setPlatform] = useState<PlatformFilter>("all");
  const [month, setMonth] = useState<string | null>(null);
  const { data, loading, error, reload } = useAnalyticsOverview(month, platform);
  const [today] = useState(() => new Date());

  const shown = platform === "all" ? PLATFORMS : [platform];

  return (
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <header className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between xl:gap-6">
          <div className="min-w-0">
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>Content workspace</BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>Analytics</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
            <h1 className="mt-3 type-display-m-6 text-fg">Analytics</h1>
            <p className="mt-1 max-w-4xl type-body-r-m text-fg">{SUBTITLE}</p>
          </div>
          <TopbarActions fullName={user?.name ?? ""} avatarUrl={user?.avatarUrl} today={today} />
        </header>

        <AnalyticsControls platform={platform} onPlatform={setPlatform} month={month ?? data?.month.key ?? ""} months={data?.months ?? []} onMonth={setMonth} onExport={() => data && downloadCsv(overviewCsvName(data), overviewCsv(data))} canExport={data !== null && !loading && !isEmptyOverview(data)} />

        {error && (
          <InlineAlert tone="danger" title="We couldn't load your analytics">
            {error}{" "}
            <button type="button" onClick={reload} className="cursor-pointer underline underline-offset-2">
              Try again
            </button>
          </InlineAlert>
        )}

        {!data && loading && (
          <div aria-busy="true" aria-label="Loading analytics" className="space-y-4">
            <Skeleton className="h-16 w-full rounded-2xl" />
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
              {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-56 rounded-2xl" />)}
            </div>
            <Skeleton className="h-96 w-full rounded-2xl" />
          </div>
        )}

        {data && (
          <div aria-busy={loading} className={cn("flex flex-col gap-4 transition-opacity", loading && "opacity-60")}>
            <SyncBanner lastSyncedAt={data.sync.lastSyncedAt} platforms={data.sync.platforms} canManage={canManageAccounts(activeWorkspace?.role, activeWorkspace?.allGroups)} />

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
          </div>
        )}
      </div>
    </div>
  );
}
