"use client";

import { useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { Button } from "@/components/ui/button";
import {
  applyRevision, conflictReason, conflictsFromError, errorCode, fieldLabel, formatFieldValue, formatPlanDate, getPlan, planQuarterErrorMessage, platformLabel, rejectRevision,
  FORMAT_LABEL, type PlanContext, type PlanDetail, type PlanItem, type RevisionConflict, type RevisionView,
} from "@/lib/planQuarter";
import { cn } from "@/lib/cn";

type Choice = "keep" | "accept_ai";

interface Props {
  planId: string;
  revision: RevisionView;
  /** The plan's items: the platform of an item tells how its account ids are named. */
  items: readonly PlanItem[];
  context: PlanContext;
  canManage: boolean;
  onPlan: (plan: PlanDetail) => void;
  /** Said once in the chat column after the proposal is applied or discarded. */
  onDone: (message: string) => void;
}

function Group({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5">
      <h4 className="type-body-sb-xs text-muted">{title} ({count})</h4>
      {count === 0 ? <p className="type-body-r-xs text-muted">None</p> : children}
    </section>
  );
}

/**
 * A proposed revision. The plan stays as it is until Apply Changes. Every conflict (a field Marketing edited by hand that the AI wants
 * to change) needs a choice, Keep my edit by default; changes without a conflict are applied either way.
 */
export function RevisionCard({ planId, revision, items, context, canManage, onPlan, onDone }: Props) {
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [busy, setBusy] = useState<"apply" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The conflicts a 409 answered with, used only when the plan could not be read again
  const [fallback, setFallback] = useState<{ id: string; list: RevisionConflict[] } | null>(null);

  const conflicts = fallback?.id === revision.id ? fallback.list : revision.conflicts;
  const { additions, updates, removals } = revision.summary;
  const choiceOf = (c: RevisionConflict): Choice => choices[c.key] ?? "keep";
  const platformOf = (itemId: string) => items.find((i) => i.id === itemId)?.platform;

  /** Another tab already applied or discarded this proposal: show the plan as it is now. */
  async function alreadyDecided(e: unknown): Promise<boolean> {
    if (errorCode(e) !== "REVISION_ALREADY_DECIDED") return false;
    try {
      onPlan(await getPlan(planId));
      onDone("This proposal was already applied or discarded. Your plan is shown as it is now.");
    } catch {
      setError(planQuarterErrorMessage(e));
    }
    return true;
  }

  async function apply() {
    setBusy("apply");
    setError(null);
    setNotice(null);
    try {
      const res = await applyRevision(planId, revision.id, conflicts.map((c) => ({ itemId: c.itemId, field: c.field, resolution: choiceOf(c) })));
      onPlan(res.plan);
      onDone("Changes applied to your plan.");
    } catch (e) {
      if (await alreadyDecided(e)) return;
      if (errorCode(e) === "REVISION_CONFLICTS") {
        // The plan changed since the proposal: read it again so the conflicts are the current ones (choices are kept per conflict)
        const fromError = conflictsFromError(e);
        try {
          onPlan(await getPlan(planId));
          setFallback(null);
        } catch {
          if (fromError) setFallback({ id: revision.id, list: fromError });
        }
        setNotice("The plan changed since this proposal was made, so the conflicts were checked again. Review them and apply once more.");
      } else {
        setError(planQuarterErrorMessage(e, "Couldn't apply the changes. Try again."));
      }
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    setBusy("reject");
    setError(null);
    try {
      const res = await rejectRevision(planId, revision.id);
      onPlan(res.plan);
      onDone("Proposal discarded. Your plan is unchanged.");
    } catch (e) {
      if (await alreadyDecided(e)) return;
      setError(planQuarterErrorMessage(e, "Couldn't discard the proposal. Try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Proposed changes" className="flex flex-col gap-3 rounded-2xl border border-brand-400 bg-surface p-4">
      <div>
        <p className="type-body-sb-s text-fg">Proposed changes</p>
        <p className="type-body-r-xs text-muted">“{revision.instruction}”. Your plan stays as it is until you apply these.</p>
      </div>

      <Group title="Additions" count={additions.length}>
        <ul className="flex flex-col gap-1.5">
          {additions.map((a) => (
            <li key={a.tempId} className="rounded-lg border border-border bg-bg px-3 py-2 type-body-r-s">
              <span className="type-body-sb-s text-fg">{a.title}</span>
              <span className="block type-body-r-xs text-muted">
                {platformLabel(context, a.platform)} · {formatPlanDate(a.plannedDate)} · {FORMAT_LABEL[a.format] ?? a.format}
                {a.category ? ` · ${a.category}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </Group>

      <Group title="Updates" count={updates.length}>
        <ul className="flex flex-col gap-1.5">
          {updates.map((u) => (
            <li key={u.itemId} className="rounded-lg border border-border bg-bg px-3 py-2 type-body-r-s">
              <span className="type-body-sb-s text-fg">{u.title}</span>
              <ul className="mt-1 flex flex-col gap-0.5">
                {u.changes.map((c) => (
                  <li key={c.field} className="type-body-r-xs text-muted">
                    <span className="type-body-sb-xs text-fg">{fieldLabel(c.field)}:</span> {formatFieldValue(c.field, c.from, context, platformOf(u.itemId))}{" "}
                    → {formatFieldValue(c.field, c.to, context, platformOf(u.itemId))}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </Group>

      <Group title="Removals" count={removals.length}>
        <ul className="flex flex-col gap-1.5">
          {removals.map((r) => (
            <li key={r.itemId} className="rounded-lg border border-border bg-bg px-3 py-2 type-body-sb-s text-fg">{r.title}</li>
          ))}
        </ul>
      </Group>

      {conflicts.length > 0 && (
        <section aria-label="Conflicts" className="flex flex-col gap-2">
          <InlineAlert tone="warning" title={`${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"} to review`}>
            Choose for each one. Changes without a conflict are applied either way.
          </InlineAlert>
          <ul className="flex flex-col gap-2">
            {conflicts.map((c) => {
              const name = c.kind === "remove" ? "Remove manually edited item" : fieldLabel(c.field);
              const platform = platformOf(c.itemId);
              return (
                <li key={c.key} className="rounded-lg border border-border bg-bg p-3">
                  <p className="type-body-sb-s text-fg">{c.itemTitle}</p>
                  <p className="type-body-r-xs text-muted">{name} — {conflictReason(c)}</p>
                  {c.kind === "field" && (
                    <p className="mt-1 type-body-r-xs text-muted">
                      Yours: {formatFieldValue(c.field, c.currentValue, context, platform)} · AI: {formatFieldValue(c.field, c.proposedValue, context, platform)}
                    </p>
                  )}
                  <div role="radiogroup" aria-label={`${c.itemTitle}: ${name}`} className="mt-2 flex flex-wrap gap-2">
                    {(["keep", "accept_ai"] as const).map((v) => (
                      <button
                        key={v}
                        type="button"
                        role="radio"
                        aria-checked={choiceOf(c) === v}
                        disabled={!canManage || busy !== null}
                        onClick={() => setChoices((cur) => ({ ...cur, [c.key]: v }))}
                        className={cn("chip", choiceOf(c) === v && "chip-active")}
                      >
                        {v === "keep" ? "Keep my edit" : "Accept AI change"}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {notice && <InlineAlert tone="warning" role="status">{notice}</InlineAlert>}
      {error && <InlineAlert tone="danger">{error}</InlineAlert>}

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={!canManage || busy !== null} onClick={() => void discard()}>
          {busy === "reject" ? "Discarding…" : "Discard"}
        </Button>
        <Button type="button" disabled={!canManage || busy !== null} onClick={() => void apply()}>
          {busy === "apply" && <LoaderCircleIcon className="animate-spin" aria-hidden />}
          {busy === "apply" ? "Applying…" : "Apply Changes"}
        </Button>
      </div>
    </section>
  );
}
