"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { CloudUploadIcon, FileTextIcon, PlusIcon } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { Pager } from "@/components/Pager";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { filtersActive, fetchPlans, NO_FILTERS, plansLine, showingLine, type PlanFilters, type PlanItem, type PlansAnswer } from "@/lib/plan-quartal";
import { usePermissions } from "@/lib/usePermissions";
import { PlanFilterRow } from "./PlanFilterRow";
import { PlansTable } from "./PlansTable";

/** Plan Quartal: every plan that was imported, with its filters. A plan opens its Content List (/jobs?plan=). */
function Plans() {
  const router = useRouter();
  const viewing = useSearchParams().get("viewing");
  const { canEditContent } = usePermissions();
  const [filters, setFilters] = useState<PlanFilters>(NO_FILTERS);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PlansAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);

  // Typing in the search box asks again after a short pause, not on every key
  const [asked, setAsked] = useState(filters);
  useEffect(() => {
    const t = setTimeout(() => setAsked(filters), filters.q === asked.q ? 0 : 250);
    return () => clearTimeout(t);
  }, [filters, asked.q]);

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    fetchPlans(asked, page)
      .then((answer) => {
        if (request.current !== id) return;
        setData(answer);
        setError(null);
      })
      .catch((e) => request.current === id && setError(e instanceof Error ? e.message : "Something went wrong. Try again."))
      .finally(() => request.current === id && setLoading(false));
    return () => {
      request.current += 1;
    };
  }, [asked, page]);

  const change = (next: PlanFilters) => {
    setFilters(next);
    setPage(1);
  };
  const open = (plan: PlanItem) => router.push(`/jobs?plan=${encodeURIComponent(plan.id)}`);
  const nothingYet = data !== null && data.facets.status.all === 0;

  return (
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader crumbs={[{ label: "Content workspace" }, { label: "Import Plan Quartal" }]} title="Plan Quartal" subtitle="Every content plan you have imported. Open a plan to see the status of its content." />

        {error && (
          <InlineAlert tone="danger" title="We couldn't load the plans">
            {error}
          </InlineAlert>
        )}

        <Card className="gap-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="type-head-sb-5 text-fg">Imported plans</h2>
              <p className="mt-0.5 type-body-r-s text-muted-foreground" aria-live="polite">
                {data ? plansLine(data.total) : "Loading the plans…"}
              </p>
            </div>
            {canEditContent && (
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="olive">
                  <Link href="/jobs/import">
                    <CloudUploadIcon />
                    Import plan
                  </Link>
                </Button>
                <Button asChild>
                  <Link href="/compose">
                    <PlusIcon />
                    Add content
                  </Link>
                </Button>
              </div>
            )}
          </div>

          {!nothingYet && <PlanFilterRow filters={filters} onChange={change} facets={data?.facets ?? null} />}

          {!data && loading && <Skeleton className="h-96 rounded-xl" aria-busy="true" aria-label="Loading the plans" />}

          {nothingYet && (
            <EmptyState
              icon={<FileTextIcon />}
              title="No plan imported yet"
              description="Import a quarter plan to see it here, with how far its content is published."
              action={
                canEditContent && (
                  <Button asChild variant="olive">
                    <Link href="/jobs/import">
                      <CloudUploadIcon />
                      Import plan
                    </Link>
                  </Button>
                )
              }
            />
          )}

          {data && !nothingYet && (
            <>
              <div className="overflow-hidden rounded-xl border border-border" aria-busy={loading}>
                <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
                  <PlansTable items={data.items} viewing={viewing} onOpen={open} />
                </div>
                {data.items.length === 0 && (
                  <div className="px-4 py-10 text-center type-body-r-s text-muted-foreground">
                    <p>No plan matches these filters.</p>
                    {filtersActive(filters) && (
                      <Button variant="ghost" className="mt-2" onClick={() => change(NO_FILTERS)}>
                        Reset filters
                      </Button>
                    )}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 type-body-r-xs text-muted-foreground">
                <p>{showingLine(data.page, data.pageSize, data.items.length, data.total)}</p>
                <Pager page={data.page} pageCount={data.pageCount} onPage={setPage} />
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

export function PlansPage() {
  // useSearchParams needs a Suspense boundary under Next 16
  return (
    <Suspense fallback={null}>
      <Plans />
    </Suspense>
  );
}
