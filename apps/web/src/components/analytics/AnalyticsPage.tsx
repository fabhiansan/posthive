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
import { periodParam, pillarsCsv, pillarsCsvName, ytdPeriod, type ApiPillars } from "@/lib/analytics-pillars";
import { mirroringCsv, mirroringCsvName, type ApiMirroring } from "@/lib/analytics-mirroring";
import { audienceCsv, audienceCsvName, isEmptyAudience, type ApiAudience } from "@/lib/analytics-audience";
import { isAdminRole } from "@/lib/permissions";
import { useAnalytics } from "@/lib/useAnalyticsOverview";
import { AnalyticsAudience } from "./AnalyticsAudience";
import { AnalyticsControls, type AnalyticsTab } from "./AnalyticsControls";
import { AnalyticsMirroring } from "./AnalyticsMirroring";
import { AnalyticsOverview } from "./AnalyticsOverview";
import { AnalyticsPillars } from "./AnalyticsPillars";
import { AnalyticsPosts } from "./AnalyticsPosts";

const TITLE: Record<AnalyticsTab, { h1: string; subtitle: string }> = {
  overview: { h1: "Analytics", subtitle: "Performance of Instagram and LinkedIn content for the selected period." }, // with the workspace's name: see `subtitle`
  posts: { h1: "Post performance", subtitle: "One row per content. Open a row to see the numbers per platform." },
  pillars: { h1: "Pillar & category", subtitle: "Which pillars and categories work best, and whether the mix follows the plan." },
  mirroring: { h1: "Mirroring comparison", subtitle: "Content mirrored between Instagram and LinkedIn, compared side by side." },
  audience: { h1: "Audience", subtitle: "Follower growth and who your followers are." },
};

const TABS: readonly AnalyticsTab[] = ["overview", "posts", "pillars", "mirroring", "audience"];
type Answer = ApiOverview | ApiPosts | ApiPillars | ApiMirroring | ApiAudience;

const PLATFORM_PARAM = (v: string | null): PlatformFilter => (v === "instagram" || v === "linkedin" ? v : "all");

/**
 * /analytics: the title, the tab group, the platform switch and the period, and the tab that is open. The tab, the platform and the month
 * live here (and in the address, so a link or a reload comes back to the same view), so changing tab never changes them.
 */
export function AnalyticsPage() {
  const { user } = useAuth();
  const { activeWorkspace } = useWorkspace();
  const search = useSearchParams();
  const [tab, setTab] = useState<AnalyticsTab>(() => TABS.find((t) => t === search.get("tab")) ?? "overview");
  const [platform, setPlatform] = useState<PlatformFilter>(() => PLATFORM_PARAM(search.get("platform")));
  // The period: a month on every tab, and on the Pillar tab also year to date ("ytd") and a year. null = the tab's own default
  // (this month; year to date on the Pillar tab).
  const [month, setMonth] = useState<string | null>(() => periodParam(search.get("month"), TABS.find((t) => t === search.get("tab")) ?? "overview"));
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

  // Another tab does not know year to date or a whole year: it takes this month instead (what a month it was never asked for means)
  const changeTab = (next: AnalyticsTab) => {
    setTab(next);
    setMonth((m) => periodParam(m, next));
  };

  const { data, loading, error, reload } = useAnalytics<Answer>(tab, month, platform);
  // What the picker offers, from the last answer: a request that fails empties `data`, but the person must still be able to pick another one
  const pickList = (d: Answer): Array<{ key: string; label: string }> => ("periods" in d ? d.periods : d.months);
  const [known, setKnown] = useState<{ tab: AnalyticsTab; list: Array<{ key: string; label: string }> } | null>(null);
  useEffect(() => {
    if (data) setKnown({ tab, list: pickList(data) });
  }, [data, tab]);
  const knownList = known && (known.tab === "pillars") === (tab === "pillars") ? known.list : null;
  const thisMonth = currentMonth(today);
  const fallback = tab === "pillars" ? ytdPeriod(today) : thisMonth;
  // The period on screen. A month from the address may be outside the list (an old link, a month before the first post): it is still what
  // is on screen, so the picker must name it instead of showing another one
  const onScreen = data ? ("period" in data ? data.period : data.month) : null;
  const shownMonth = month ?? onScreen?.key ?? fallback.key;
  const pickable = knownList ?? [fallback];
  const months = onScreen && !pickable.some((m) => m.key === onScreen.key) ? [{ key: onScreen.key, label: onScreen.label }, ...pickable] : pickable;

  const overview = tab === "overview" ? (data as ApiOverview | null) : null;
  const posts = tab === "posts" ? (data as ApiPosts | null) : null;
  const pillars = tab === "pillars" ? (data as ApiPillars | null) : null;
  const mirroring = tab === "mirroring" ? (data as ApiMirroring | null) : null;
  const audience = tab === "audience" ? (data as ApiAudience | null) : null;
  // What the Posts table shows now (after its filters and sort): Export saves exactly this.
  const [shown, setShown] = useState<readonly PostRow[]>([]);
  const onShown = useCallback((rows: readonly PostRow[]) => setShown(rows), []);
  const canExportOverview = overview !== null && !loading && !isEmptyOverview(overview);
  // "Performance of Braga's Instagram and LinkedIn content …" (design 8.1); without a name the plain sentence
  const name = activeWorkspace?.name?.trim();
  const subtitle = tab === "overview" && name ? `Performance of ${name}'s Instagram and LinkedIn content for the selected period.` : TITLE[tab].subtitle;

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
            <p className="mt-1 max-w-4xl type-body-r-m text-fg">{subtitle}</p>
          </div>
          <TopbarActions fullName={user?.name ?? ""} avatarUrl={user?.avatarUrl} today={today} />
        </header>

        <AnalyticsControls
          tab={tab}
          onTab={changeTab}
          platform={platform}
          onPlatform={setPlatform}
          month={shownMonth}
          months={months}
          canPickMonth={knownList !== null}
          onMonth={setMonth}
          onExport={
            overview ? () => downloadCsv(overviewCsvName(overview), overviewCsv(overview))
            : posts ? () => downloadCsv(postsCsvName(posts), postsCsv(shown))
            : pillars ? () => downloadCsv(pillarsCsvName(pillars), pillarsCsv(pillars))
            : mirroring ? () => downloadCsv(mirroringCsvName(mirroring), mirroringCsv(mirroring))
            : audience ? () => downloadCsv(audienceCsvName(audience), audienceCsv(audience))
            : undefined
          }
          canExport={
            overview ? canExportOverview
            : pillars ? !loading && pillars.mix.total > 0
            : audience ? !loading && !isEmptyAudience(audience)
            : mirroring ? !loading && (mirroring.contents.length > 0 || mirroring.categories.length > 0)
            : posts !== null && !loading && shown.length > 0
          }
          showPlatform={tab !== "mirroring" && tab !== "audience"}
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
            {pillars && <AnalyticsPillars data={pillars} canEditTarget={isAdminRole(activeWorkspace?.role)} onTargetSaved={reload} />}
            {mirroring && <AnalyticsMirroring data={mirroring} role={activeWorkspace?.role} allGroups={activeWorkspace?.allGroups} />}
            {audience && <AnalyticsAudience data={audience} role={activeWorkspace?.role} allGroups={activeWorkspace?.allGroups} canEditTarget={isAdminRole(activeWorkspace?.role)} onTargetSaved={reload} />}
          </div>
        )}
      </div>
    </div>
  );
}
