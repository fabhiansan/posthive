"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InlineAlert } from "@/components/InlineAlert";
import { apiFetch } from "@/lib/api";
import { toggle, type AudienceTargets, type Choice } from "@/lib/analytics-audience";

type Props = {
  /** What is saved now (null = no target). */
  targets: AudienceTargets | null;
  choices: { industries: Choice[]; seniorities: Choice[] };
  onClose: () => void;
  /** Called after a save or a clear, before the dialog closes. */
  onSaved: () => void;
};

function Group({ legend, choices, picked, onPick }: { legend: string; choices: Choice[]; picked: string[]; onPick: (key: string) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="section-label">{legend}</legend>
      <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto pr-1">
        {choices.map((c) => (
          <li key={c.key}>
            <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 type-body-r-s text-fg hover:bg-neutral-50">
              <Checkbox checked={picked.includes(c.key)} onCheckedChange={() => onPick(c.key)} />
              {c.label}
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

/**
 * Edit target market: the LinkedIn industries and seniorities the workspace wants to reach, picked from the ones its followers have. The
 * industries make the target card's number; both mark their rows "Target". A refusal stays in the dialog.
 */
export function AudienceTargetDialog({ targets, choices, onClose, onSaved }: Props) {
  const [industries, setIndustries] = useState<string[]>(() => targets?.industries ?? []);
  const [seniorities, setSeniorities] = useState<string[]>(() => targets?.seniorities ?? []);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function send(body: AudienceTargets | null) {
    setSaving(true);
    setFailure(null);
    try {
      await apiFetch("/analytics/audience-targets", { method: "PUT", body: JSON.stringify({ targets: body }) });
      onSaved();
      onClose();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Something went wrong. Try again.");
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit target market</DialogTitle>
          <DialogDescription>The LinkedIn industries and seniorities you want to reach. Only the ones your followers have can be picked.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 sm:grid-cols-2">
          <Group legend="Industries" choices={choices.industries} picked={industries} onPick={(k) => setIndustries((l) => toggle(l, k))} />
          <Group legend="Seniority" choices={choices.seniorities} picked={seniorities} onPick={(k) => setSeniorities((l) => toggle(l, k))} />
        </div>

        {failure && <InlineAlert tone="danger">{failure}</InlineAlert>}

        <DialogFooter className="sm:items-center">
          {targets && (
            <Button type="button" variant="ghost" className="sm:mr-auto" onClick={() => send(null)} disabled={saving}>Clear target</Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="button" disabled={saving} onClick={() => send({ industries, seniorities })}>{saving ? "Saving…" : "Save target"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
