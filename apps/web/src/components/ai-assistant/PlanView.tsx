"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { ExternalLinkIcon, LoaderCircleIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  accountNames, createDrafts, DRAFT_BATCH_SIZE, FORMAT_LABEL, formatPlanDate, groupByMonth, LIFECYCLE_LABEL, lifecycleCounts, planQuarterErrorMessage, platformLabel,
  quarterText, type DraftCreationResult, type Lifecycle, type PlanContext, type PlanDetail, type PlanItem,
} from "@/lib/planQuarter";
import { ItemSheet } from "./ItemSheet";

const LIFECYCLE_VARIANT = { planned: "plain", draft_created: "success", draft_creation_failed: "danger" } as const satisfies Record<Lifecycle, string>;
const editHref = (id: string) => `/jobs/${id}/edit`;

interface Props {
  plan: PlanDetail;
  context: PlanContext;
  canManage: boolean;
  onPlan: (plan: PlanDetail) => void;
}

/** The proposed plan: header, the table (the main view), the draft toolbar, the result of the last draft run and the detail panel. */
export function PlanView({ plan, context, canManage, onPlan }: Props) {
  // Selection is only what Create drafts will be asked for: it never changes an item's status
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<DraftCreationResult[] | null>(null);

  const groups = useMemo(() => groupByMonth(plan.items), [plan.items]);
  const counts = lifecycleCounts(plan.items);
  const eligible = plan.items.filter((i) => i.lifecycleStatus !== "draft_created");
  const chosen = [...selected].filter((id) => eligible.some((i) => i.id === id));
  const allChosen = eligible.length > 0 && chosen.length === eligible.length;
  const open = plan.items.find((i) => i.id === openId) ?? null;
  const title = (id: string) => plan.items.find((i) => i.id === id)?.title ?? "Plan item";

  const toggle = (id: string, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function run(ids: string[]) {
    setBusy(true);
    setError(null);
    // The server takes at most DRAFT_BATCH_SIZE items a call: a bigger selection goes one chunk after another, each chunk's plan shown as it lands
    const all: DraftCreationResult[] = [];
    try {
      for (let i = 0; i < ids.length; i += DRAFT_BATCH_SIZE) {
        const res = await createDrafts(plan.id, ids.slice(i, i + DRAFT_BATCH_SIZE));
        onPlan(res.plan);
        all.push(...res.results);
        setResults([...all]);
        // What became a draft leaves the selection; what failed stays ticked for a retry
        const done = new Set(res.results.filter((r) => r.status !== "failed").map((r) => r.itemId));
        setSelected((cur) => new Set([...cur].filter((id) => !done.has(id))));
      }
    } catch (e) {
      // A failed chunk stops the run: the chunks after it were never sent and stay ticked
      setError(planQuarterErrorMessage(e, "Couldn't create the drafts. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const failed = results?.filter((r) => r.status === "failed") ?? [];
  const made = results?.filter((r) => r.status !== "failed").length ?? 0;
  const s = plan.confirmedSettings;

  return (
    <section aria-label="Proposed plan" className="flex min-w-0 flex-col gap-4">
      <div className="card flex flex-col gap-3 p-4 md:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="type-head-sb-3 text-fg">Proposed plan · {quarterText(plan.quarter ?? s?.quarter)}</h2>
            {(s?.objective ?? plan.draftSettings.objective) && <p className="mt-1 type-body-r-s text-muted">Objective: {s?.objective ?? plan.draftSettings.objective}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Status counts">
            {(Object.keys(LIFECYCLE_LABEL) as Lifecycle[]).map((k) => (
              <Badge key={k} variant={LIFECYCLE_VARIANT[k]}>{LIFECYCLE_LABEL[k]} {counts[k]}</Badge>
            ))}
          </div>
        </div>
        {plan.distributionExplanation && <InlineAlert tone="info" title="How the dates were chosen">{plan.distributionExplanation}</InlineAlert>}
        <p className="type-body-r-xs text-muted">The plan is separate from your content. Create drafts only saves drafts — nothing is published or scheduled, and a planned date is not a publishing time.</p>
      </div>

      <div className="card flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <p className="type-body-sb-s text-fg" aria-live="polite">{chosen.length} selected</p>
          <Button type="button" disabled={!canManage || busy || chosen.length === 0} onClick={() => void run(chosen)}>
            {busy && <LoaderCircleIcon className="animate-spin" aria-hidden />}
            {busy ? "Creating drafts…" : `Create drafts (${chosen.length})`}
          </Button>
        </div>

        {error && <InlineAlert tone="danger" className="m-3">{error}</InlineAlert>}

        {plan.items.length === 0 ? (
          <InlineAlert tone="warning" title="This plan has no content items" className="m-3">
            The plan did not produce any items (or every item was removed), so there is nothing to review or turn into drafts. Reload the page to check; if it is still empty, ask the AI Assistant in the chat to add items.
          </InlineAlert>
        ) : (
          <Table aria-label="Proposed plan items">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    aria-label="Select all items"
                    disabled={!canManage || busy || eligible.length === 0}
                    checked={allChosen ? true : chosen.length > 0 ? "indeterminate" : false}
                    onCheckedChange={(on) => setSelected(on === true ? new Set(eligible.map((i) => i.id)) : new Set())}
                  />
                </TableHead>
                <TableHead>Date (WIB)</TableHead>
                <TableHead>Platform</TableHead>
                <TableHead>Title / topic</TableHead>
                <TableHead>Pillar</TableHead>
                <TableHead>Format</TableHead>
                <TableHead>Suggested template</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((g) => (
                <Fragment key={g.key || "none"}>
                  <TableRow className="bg-bg hover:bg-bg">
                    <TableCell colSpan={8} className="type-body-sb-xs text-muted">{g.label}</TableCell>
                  </TableRow>
                  {g.items.map((item) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      context={context}
                      checked={selected.has(item.id)}
                      canSelect={canManage && !busy && item.lifecycleStatus !== "draft_created"}
                      onCheck={(on) => toggle(item.id, on)}
                      onOpen={() => setOpenId(item.id)}
                    />
                  ))}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      {results && (
        <section aria-label="Draft creation results" className="card flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="type-body-sb-s text-fg">{made} draft{made === 1 ? "" : "s"} created, {failed.length} failed</p>
            {failed.length > 0 && canManage && (
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void run(failed.map((r) => r.itemId))}>Retry failed ({failed.length})</Button>
            )}
          </div>
          <ul className="flex flex-col divide-y divide-border">
            {results.map((r) => (
              <li key={r.itemId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <div className="min-w-0">
                  <p className="truncate type-body-sb-s text-fg">{title(r.itemId)}</p>
                  {r.status === "failed" ? (
                    <p className="type-body-r-xs text-red-600">{r.error?.message ?? "The draft couldn't be created."}{r.error?.code && <span className="text-muted"> ({r.error.code})</span>}</p>
                  ) : (
                    <p className="type-body-r-xs text-green-700">{r.status === "already_created" ? "Draft was already created" : "Draft created"}</p>
                  )}
                </div>
                {r.status === "failed" ? (
                  canManage && <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void run([r.itemId])}>Retry</Button>
                ) : (
                  r.draft && (
                    <Button asChild variant="secondary" size="sm">
                      <Link href={r.draft.editUrl || editHref(r.draft.id)}>Open draft<ExternalLinkIcon /></Link>
                    </Button>
                  )
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <ItemSheet item={open} plan={plan} context={context} canManage={canManage} onClose={() => setOpenId(null)} onPlan={onPlan} />
    </section>
  );
}

function ItemRow({ item, context, checked, canSelect, onCheck, onOpen }: {
  item: PlanItem; context: PlanContext; checked: boolean; canSelect: boolean; onCheck: (on: boolean) => void; onOpen: () => void;
}) {
  const accounts = accountNames(context, item.platform, item.accountIds);
  return (
    <TableRow className="cursor-pointer" data-state={checked ? "selected" : undefined} onClick={onOpen}>
      <TableCell onClick={(e) => e.stopPropagation()}>
        <Checkbox aria-label={`Select ${item.title}`} disabled={!canSelect} checked={checked} onCheckedChange={(on) => onCheck(on === true)} />
      </TableCell>
      <TableCell className="whitespace-nowrap">{formatPlanDate(item.plannedDate)}</TableCell>
      <TableCell>
        <span className="type-body-sb-s">{platformLabel(context, item.platform)}</span>
        {accounts.length > 0 && <span className="block type-body-r-xs text-muted">{accounts.join(", ")}</span>}
      </TableCell>
      <TableCell className="max-w-72">
        <button
          type="button"
          className="text-left type-body-sb-s text-fg underline-offset-2 hover:underline focus-visible:underline"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        >
          {item.title}
        </button>
      </TableCell>
      <TableCell>{item.pillar || "—"}</TableCell>
      <TableCell>{FORMAT_LABEL[item.format] ?? item.format}</TableCell>
      <TableCell>{item.suggestedTemplate?.name ?? <span className="text-muted">No template</span>}</TableCell>
      <TableCell>
        <Badge variant={LIFECYCLE_VARIANT[item.lifecycleStatus]}>{LIFECYCLE_LABEL[item.lifecycleStatus]}</Badge>
        {item.lifecycleStatus === "draft_created" && item.draftPostJobId && (
          <Link href={editHref(item.draftPostJobId)} onClick={(e) => e.stopPropagation()} className="mt-1 block type-body-sb-xs text-brand-800 underline">Open draft</Link>
        )}
        {item.lifecycleStatus === "draft_creation_failed" && item.draftError && <span className="mt-1 block max-w-48 type-body-r-xs text-red-600">{item.draftError.message}</span>}
      </TableCell>
    </TableRow>
  );
}
