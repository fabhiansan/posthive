"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { InfoIcon, ListChecksIcon, RefreshCwIcon } from "lucide-react";
import { useContentActions } from "@/components/content-list/useContentActions";
import { DesignStat } from "@/components/dashboard/designer/DesignStat";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { MyTaskTable } from "@/components/my-tasks/MyTaskTable";
import { Pager } from "@/components/Pager";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";
import { MY_TASK_TABS, myTaskBanner, myTaskFooter, myTaskSubtitle, rowHref, type MyTaskItem, type MyTaskTab } from "@/lib/my-tasks";
import { useMyTaskList } from "@/lib/useMyTasks";
import { usePermissions } from "@/lib/usePermissions";

const EMPTY: Record<MyTaskTab, string> = {
  todo: "Nothing needs you right now. A post sent back, a design that arrived, or a draft that is due shows up here.",
  waiting: "No post is waiting for an approver or a designer.",
  done: "No post of yours is scheduled or published yet.",
  all: "You haven't written a post yet. Start from the Content List or a template.",
};

/**
 * My Task for Marketing: the posts of this person, with what to do next. A post to fix, send or finish opens the editor; a
 * failed one, one that waits, and one that is done open the post's drawer. The approver's page and the design team's are
 * the other two pages under /tasks.
 */
export function MyTasksPage() {
  const router = useRouter();
  const [tab, setTab] = useState<MyTaskTab>("todo");
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useMyTaskList(tab, page);
  // The approval flow applies to Marketing exactly when it has to send a post for review: that is also what its next step says
  const { canSubmitOwn: approvalRequired } = usePermissions();
  const now = useMemo(() => new Date(), []);
  const counts = data?.counts;

  // The drawer reads a row as an id and where it stands
  const rows = useMemo(() => (data?.items ?? []).map((i) => ({ id: i.id, status: i.postStatus, approvalStatus: i.state === "in_review" ? "pending" : i.state === "sent_back" ? "rejected" : null })), [data]);
  const actions = useContentActions({ rows, reload, keepGone: false });

  const pick = (next: MyTaskTab) => {
    setTab(next);
    setPage(1);
  };
  const open = (item: MyTaskItem) => {
    const href = rowHref(item);
    if (href) router.push(href);
    else actions.open(item.id);
  };
  const banner = counts ? myTaskBanner(counts) : null;

  return (
    // The shell clips its content, so the page scrolls inside this box
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader
          crumbs={[{ label: "Content workspace" }, { label: "My task" }]}
          title="My tasks"
          subtitle={counts ? myTaskSubtitle(counts) : error ? "We couldn't load your posts." : "Loading your posts…"}
        />

        {error && (
          <InlineAlert tone="danger" title={data ? "Couldn't refresh your posts" : "Couldn't load your posts"}>
            {error}{" "}
            <Button variant="link" size="sm" className="inline-flex h-auto p-0" onClick={reload}>
              <RefreshCwIcon /> Try again
            </Button>
            {data && " Showing what was loaded before."}
          </InlineAlert>
        )}

        {!data && loading && (
          <div aria-busy="true" aria-label="Loading your posts" className="space-y-3">
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-24 rounded-2xl" />
              ))}
            </div>
            <Skeleton className="h-96 w-full rounded-2xl" />
          </div>
        )}

        {data && counts && (
          <>
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              <DesignStat value={counts.todo} label="To do" tone={counts.todo > 0 ? "warn" : "good"} />
              <DesignStat value={counts.sentBack} label="Sent back · revision" tone={counts.sentBack > 0 ? "bad" : undefined} />
              <DesignStat value={counts.designReady} label="Design ready" tone={counts.designReady > 0 ? "good" : undefined} />
              <DesignStat value={counts.waiting} label="Waiting" />
            </div>

            {banner && (
              <section role="status" className="flex items-start gap-3 rounded-2xl bg-brand-100 px-5 py-4">
                <InfoIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-brand-800" />
                <div className="min-w-0">
                  <h2 className="type-body-m-m text-brand-800">{banner.title}</h2>
                  <p className="mt-0.5 type-body-r-s text-brand-800">{banner.body}</p>
                </div>
              </section>
            )}

            <Card className="gap-4 p-4 sm:p-5">
              <Tabs value={tab} onValueChange={(v) => pick(v as MyTaskTab)} className="min-w-0 max-w-full">
                <TabsList aria-label="Your posts" className="max-w-full flex-wrap justify-start border-0 bg-transparent p-0">
                  {MY_TASK_TABS.map(({ id, label }) => (
                    <TabsTrigger key={id} value={id} className="group-data-[variant=default]/tabs-list:px-4 group-data-[variant=default]/tabs-list:py-2 group-data-[variant=default]/tabs-list:data-[state=active]:bg-neutral-50 group-data-[variant=default]/tabs-list:data-[state=active]:text-fg">
                      {label}
                      <span className={cn("min-w-5 rounded-full px-1.5 text-center type-body-sb-xxs tabular-nums", id === "todo" ? "bg-brand-500 text-neutral-950" : "bg-green-600/10 text-green-700")}>{counts[id]}</span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>

              {data.total === 0 ? (
                <EmptyState size="compact" icon={<ListChecksIcon />} title="No posts here" description={EMPTY[tab]} />
              ) : (
                <MyTaskTable items={data.items} now={now} approvalRequired={approvalRequired} firstNumber={(data.page - 1) * data.pageSize + 1} onOpen={open} />
              )}

              <div className={cn("flex flex-wrap items-center justify-between gap-3", loading && "opacity-60")} aria-live="polite">
                <p className="type-body-r-xs text-neutral-500">{myTaskFooter(data.items.length, data.total, tab)}</p>
                <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />
              </div>
            </Card>
          </>
        )}
      </div>
      {actions.layer}
    </div>
  );
}
