"use client";

import { useMemo, useState } from "react";
import { InfoIcon, ListChecksIcon, RefreshCwIcon } from "lucide-react";
import { useContentActions } from "@/components/content-list/useContentActions";
import { DesignStat } from "@/components/dashboard/designer/DesignStat";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { Pager } from "@/components/Pager";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { ReviewBar } from "@/components/review-tasks/ReviewBar";
import { ReviewTable } from "@/components/review-tasks/ReviewTable";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/cn";
import { REVIEW_TABS, bulkResultText, reviewBanner, reviewBulk, reviewFooter, reviewSubtitle, type ReviewItem, type ReviewTab } from "@/lib/review-tasks";
import { useReviewList } from "@/lib/useReviewTasks";

const EMPTY: Record<ReviewTab, string> = {
  pending: "Nothing is waiting for your approval. When Marketing sends a post for review it appears here.",
  approved: "You haven't approved a post yet.",
  rejected: "No post is waiting for Marketing's changes.",
  all: "No post has been sent for review yet.",
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/**
 * My Task for the approver (docs/design/My Task · Admin (Approve - Reject).png): the posts Marketing sent for review. A
 * pending row opens the review (what was sent, Approve & schedule, Reject & send back); the others open the post's drawer.
 * Ticked pending rows are approved or rejected at once.
 */
export function ReviewTasksPage() {
  const [tab, setTab] = useState<ReviewTab>("pending");
  const [page, setPage] = useState(1);
  const { data, loading, error, reload } = useReviewList(tab, page);
  const { success, error: toastError } = useToast();
  const [busy, setBusy] = useState(false);
  const now = useMemo(() => new Date(), []);
  const counts = data?.counts;

  // The shared actions (the drawer, the review dialog, the ticks) read a row as an id and where it stands
  const rows = useMemo(() => (data?.items ?? []).map((i) => ({ id: i.id, status: i.postStatus, approvalStatus: i.review })), [data]);
  const actions = useContentActions({ rows, reload, keepGone: false });

  const pick = (next: ReviewTab) => {
    setTab(next);
    setPage(1);
    actions.clear();
  };
  const turn = (next: number) => {
    setPage(next);
    actions.clear();
  };
  const open = (item: ReviewItem) => (item.review === "pending" ? void actions.review(item.id) : actions.open(item.id));
  const banner = counts ? reviewBanner(counts) : null;

  /** Answer every ticked post. The server skips the ones that cannot be answered and says why: that is reported, not hidden. */
  async function answer(action: "approve" | "reject", note?: string) {
    const result = await reviewBulk([...actions.selected], action, note);
    const text = bulkResultText(result, action);
    if (text.done) success(text.done);
    if (text.skipped) toastError(text.skipped);
    if (action === "approve" && result.done.length > 0) window.dispatchEvent(new CustomEvent("ph:post-scheduled"));
    actions.clear();
    reload();
  }

  const approve = async () => {
    setBusy(true);
    try {
      await answer("approve");
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const reject = async (note: string) => {
    setBusy(true);
    try {
      await answer("reject", note);
    } catch (e) {
      toastError(errorText(e));
      throw e; // the dialog stays open, with the note still in it
    } finally {
      setBusy(false);
    }
  };

  return (
    // The shell clips its content, so the page scrolls inside this box
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader
          crumbs={[{ label: "Content workspace" }, { label: "My task" }]}
          title="My tasks"
          subtitle={counts ? reviewSubtitle(counts) : error ? "We couldn't load the posts." : "Loading the posts…"}
        />

        {error && (
          <InlineAlert tone="danger" title={data ? "Couldn't refresh the posts" : "Couldn't load the posts"}>
            {error}{" "}
            <Button variant="link" size="sm" className="inline-flex h-auto p-0" onClick={reload}>
              <RefreshCwIcon /> Try again
            </Button>
            {data && " Showing what was loaded before."}
          </InlineAlert>
        )}

        {!data && loading && (
          <div aria-busy="true" aria-label="Loading the posts" className="space-y-3">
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
              <DesignStat value={counts.pending} label="Pending approval" />
              <DesignStat value={counts.approvedThisWeek} label="Approved this week" tone="warn" />
              <DesignStat value={counts.rejected} label="Rejected · revision" tone="bad" />
              <DesignStat value={counts.urgent} label="Needs attention" tone={counts.urgent > 0 ? "bad" : "good"} />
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
              <Tabs value={tab} onValueChange={(v) => pick(v as ReviewTab)} className="min-w-0 max-w-full">
                <TabsList aria-label="Approval status" className="max-w-full flex-wrap justify-start border-0 bg-transparent p-0">
                  {REVIEW_TABS.map(({ id, label }) => (
                    <TabsTrigger key={id} value={id} className="group-data-[variant=default]/tabs-list:px-4 group-data-[variant=default]/tabs-list:py-2 group-data-[variant=default]/tabs-list:data-[state=active]:bg-neutral-50 group-data-[variant=default]/tabs-list:data-[state=active]:text-fg">
                      {label}
                      <span className={cn("min-w-5 rounded-full px-1.5 text-center type-body-sb-xxs tabular-nums", id === "pending" ? "bg-brand-500 text-neutral-950" : "bg-green-600/10 text-green-700")}>{counts[id]}</span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>

              {data.total === 0 ? (
                <EmptyState size="compact" icon={<ListChecksIcon />} title="No posts here" description={EMPTY[tab]} />
              ) : (
                <ReviewTable
                  items={data.items}
                  selected={actions.selected}
                  now={now}
                  firstNumber={(data.page - 1) * data.pageSize + 1}
                  onToggle={actions.toggle}
                  onToggleAll={actions.toggleAll}
                  onOpen={open}
                />
              )}

              <div className={cn("flex flex-wrap items-center justify-between gap-3", loading && "opacity-60")} aria-live="polite">
                <p className="type-body-r-xs text-neutral-500">{reviewFooter(data.items.length, data.total, tab)}</p>
                <Pager page={data.page} pageCount={data.pageCount} onPage={turn} />
              </div>
            </Card>

            <ReviewBar count={actions.count} pending={counts.pending} busy={busy || actions.busy} onClear={actions.clear} onApprove={approve} onReject={reject} />
          </>
        )}
      </div>
      {actions.layer}
    </div>
  );
}
