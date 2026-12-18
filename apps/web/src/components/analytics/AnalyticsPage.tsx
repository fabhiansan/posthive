"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { Skeleton } from "@/components/ui/skeleton";
import { InlineAlert } from "@/components/InlineAlert";
import { TopbarActions } from "@/components/dashboard/Topbar";
import { useAuth } from "@/context/AuthContext";
import { useWorkspace } from "@/context/WorkspaceContext";
import { cn } from "@/lib/cn";
import { downloadCsv } from "@/lib/csv";
import { currentMonth, isEmptyOverview, overviewCsv, overviewCsvName, type ApiOverview, type PlatformFilter } from "@/lib/analytics-overview";
import { postsCsv, postsCsvName, type ApiPosts, type PostRow } from "@/lib/analytics-posts";
import { useAnalytics } from "@/lib/useAnalyticsOverview";
import { AnalyticsControls, type AnalyticsTab } from "./AnalyticsControls";
import { AnalyticsOverview } from "./AnalyticsOverview";
import { AnalyticsPosts } from "./AnalyticsPosts";

const TITLE: Record<AnalyticsTab, { h1: string; subtitle: string }> = {
  overview: { h1: "Analytics", subtitle: "Performance of Instagram and LinkedIn content for the selected period." },
  posts: { h1: "Post performance", subtitle: "One row per content. Open a row to see the numbers per platform." },
};

const PLATFORM_PARAM = (v: string | null): PlatformFilter => (v === "instagram" || v === "linkedin" ? v : "all");
const MONTH_PARAM = (v: string | null): string | null => (v && /^\d{4}-(0[1-9]|1[0-2])$/.test(v) ? v : null);

/**
 * /analytics: the title, the tab group, the platform switch and the period, and the tab that is open. The tab, the platform and the month
 * live here (and in the address, so a link or a reload comes back to the same view), so changing tab never changes them.
 */
export function AnalyticsPage() {
  const { user } = useAuth();
  const { activeWorkspace } = useWorkspace();
  const search = useSearchParams();
  const [tab, setTab] = useState<AnalyticsTab>(() => (search.get("tab") === "posts" ? "posts" : "overview"));
  const [platform, setPlatform] = useState<PlatformFilter>(() => PLATFORM_PARAM(search.get("platform")));
  const [month, setMonth] = useState<string | null>(() => MONTH_PARAM(search.get("month")));
  const [today] = useState(() => new Date());

  // The address follows the view (replace, not push: the Back button should leave the page, not step through filters)
  useEffect(() => {
    const q = new URLSearchParams();
    if (tab !== "overview") q.set("tab", tab);
    if (platform !== "all") q.set("platform", platform);
    if (month) q.set("month", month);
    const url = `${window.location.pathname}${q.size ? `?${q}` : ""}`;
    if (url !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(window.history.state, "", url);
  }, [tab, platform, month]);

  const { data, loading, error, reload } = useAnalytics<ApiOverview | ApiPosts>(tab, month, platform);
  // The months of the last answer: a request that fails empties `data`, but the person must still be able to pick another month
  const [knownMonths, setKnownMonths] = useState<Array<{ key: string; label: string }> | null>(null);
  useEffect(() => {
    if (data) setKnownMonths(data.months);
  }, [data]);
  const thisMonth = currentMonth(today);
  // A month from the address may be outside the list (an old link, a month before the first post): it is still the month on screen, so the
  // picker must name it instead of showing another one
  const shownMonth = month ?? data?.month.key ?? thisMonth.key;
  const pickable = knownMonths ?? [thisMonth];
  const months = data && !pickable.some((m) => m.key === data.month.key) ? [data.month, ...pickable] : pickable;

  const overview = tab === "overview" ? (data as ApiOverview | null) : null;
  const posts = tab === "posts" ? (data as ApiPosts | null) : null;
  // What the Posts table shows now (after its filters and sort): Export saves exactly this.
  const [shown, setShown] = useState<readonly PostRow[]>([]);
  const onShown = useCallback((rows: readonly PostRow[]) => setShown(rows), []);
  const canExportOverview = overview !== null && !loading && !isEmptyOverview(overview);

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
            <h1 className="mt-3 type-display-m-6 text-fg">{TITLE[tab].h1}</h1>
            <p className="mt-1 max-w-4xl type-body-r-m text-fg">{TITLE[tab].subtitle}</p>
          </div>
          <TopbarActions fullName={user?.name ?? ""} avatarUrl={user?.avatarUrl} today={today} />
        </header>

        <AnalyticsControls
          tab={tab}
          onTab={setTab}
          platform={platform}
          onPlatform={setPlatform}
          month={shownMonth}
          months={months}
          canPickMonth={knownMonths !== null}
          onMonth={setMonth}
          onExport={overview ? () => downloadCsv(overviewCsvName(overview), overviewCsv(overview)) : posts ? () => downloadCsv(postsCsvName(posts), postsCsv(shown)) : undefined}
          canExport={overview ? canExportOverview : posts !== null && !loading && shown.length > 0}
        />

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
            {overview && <AnalyticsOverview data={overview} platform={platform} role={activeWorkspace?.role} allGroups={activeWorkspace?.allGroups} />}
            {posts && user && activeWorkspace && <AnalyticsPosts key={`${month ?? ""}|${platform}`} data={posts} userId={user.id} workspaceId={activeWorkspace.id} onShown={onShown} />}
          </div>
        )}
      </div>
    </div>
  );
}
