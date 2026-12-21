"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { InlineAlert } from "@/components/InlineAlert";
import { apiFetch } from "@/lib/api";
import { PILLARS, targetProblem, targetTotal, targetsFrom, type Targets, type TargetInput } from "@/lib/analytics-pillars";

type Props = {
  /** What is saved now (null = no target). */
  targets: Targets | null;
  onClose: () => void;
  /** Called after a save or a clear, before the dialog closes. */
  onSaved: () => void;
};

const startWith = (targets: Targets | null): TargetInput =>
  Object.fromEntries(PILLARS.map((p) => [p, targets ? String(targets[p]) : ""])) as TargetInput;

/** Edit target mix: one whole number per pillar, adding up to exactly 100. Save stays off until they do; a refusal stays in the dialog. */
export function PillarTargetDialog({ targets, onClose, onSaved }: Props) {
  const [input, setInput] = useState<TargetInput>(() => startWith(targets));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const problem = targetProblem(input);

  async function send(body: Targets | null) {
    setSaving(true);
    setFailure(null);
    try {
      await apiFetch("/analytics/pillar-targets", { method: "PUT", body: JSON.stringify({ targets: body }) });
      onSaved();
      onClose();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Something went wrong. Try again.");
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit target mix</DialogTitle>
          <DialogDescription>The share of posts you want for each pillar. It applies to every period and adds up to 100%.</DialogDescription>
        </DialogHeader>

        {/* a form (laid out as if it were not there), so Enter in a box saves like the button does */}
        <form className="contents" onSubmit={(e) => { e.preventDefault(); if (problem === null && !saving) send(targetsFrom(input)); }}>
        <div className="space-y-3">
          {PILLARS.map((pillar) => (
            <div key={pillar} className="flex items-center justify-between gap-3 rounded-xl border border-neutral-300 bg-surface px-4 py-2.5 type-body-r-s text-fg">
              <label htmlFor={`target-${pillar}`}>{pillar}</label>
              <span className="flex items-center gap-1.5 type-body-r-s text-muted">
                <Input
                  id={`target-${pillar}`}
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="0"
                  value={input[pillar]}
                  onChange={(e) => setInput((v) => ({ ...v, [pillar]: e.target.value.trim() }))}
                  className="h-9 w-20 text-right tabular-nums"
                />
                %
              </span>
            </div>
          ))}
        </div>

        <p aria-live="polite" className="flex items-center justify-between type-body-sb-s text-fg">
          <span>Total {targetTotal(input)}%</span>
          {problem && <span className="type-body-r-xs text-red-600">{problem}</span>}
        </p>

        {failure && <InlineAlert tone="danger">{failure}</InlineAlert>}

        <DialogFooter className="sm:items-center">
          {targets && (
            <Button type="button" variant="ghost" className="sm:mr-auto" onClick={() => send(null)} disabled={saving}>Clear target</Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={problem !== null || saving}>{saving ? "Saving…" : "Save target"}</Button>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
