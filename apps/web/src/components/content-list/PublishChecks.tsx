"use client";

import { useState } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import type { PublishCheck } from "@/lib/content-list";
import type { ReconcileBody } from "@/lib/jobActions";
import { platformLabel } from "@/lib/platforms";

type Props = {
  checks: PublishCheck[];
  /** "It was published": the post's author or an admin, also an approver with approval on. The server checks it too. */
  canMarkPublished: boolean;
  /** "Send again" is a write like Retry: the author, or an admin only when the workspace needs no approval. */
  canSendAgain: boolean;
  /** Sends the answer and reloads from the server; a rejection is shown under the card. */
  onResolve: (targetId: string, body: ReconcileBody) => Promise<void>;
};

/** One warning card per send whose outcome is unknown: the platform may have published it, so the person checks there first. */
export function PublishChecks({ checks, canMarkPublished, canSendAgain, onResolve }: Props) {
  return (
    <section aria-label="Posts to check" className="space-y-3">
      {checks.map((c) => (
        <CheckCard key={c.targetId} check={c} canMarkPublished={canMarkPublished} canSendAgain={canSendAgain} onResolve={onResolve} />
      ))}
    </section>
  );
}

function CheckCard({ check, canMarkPublished, canSendAgain, onResolve }: { check: PublishCheck; canMarkPublished: boolean; canSendAgain: boolean; onResolve: Props["onResolve"] }) {
  const [link, setLink] = useState("");
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const where = platformLabel(check.platform);
  const id = `check-${check.targetId}`;

  async function send(body: ReconcileBody) {
    setBusy(true);
    setError(null);
    try {
      await onResolve(check.targetId, body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="group" aria-labelledby={`${id}-title`} aria-busy={busy} className="space-y-3 rounded-2xl border border-brand-400 bg-brand-100 p-4 sm:p-5">
      <div className="flex items-start gap-2.5">
        <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-brand-800" />
        <div className="min-w-0">
          <h3 id={`${id}-title`} className="type-body-sb-m text-brand-800">
            Needs check · {where} · {check.account}
          </h3>
          <p className="mt-1 type-body-r-s text-fg">{where} may have published this post but did not confirm it. Check {where} before doing anything.</p>
          {check.error && <p className="mt-1 type-body-r-xs break-words text-muted">{check.error}</p>}
        </div>
      </div>

      {(canMarkPublished || canSendAgain) && (
        <div className={cn("grid gap-3", canMarkPublished && canSendAgain && "sm:grid-cols-2")}>
          {canMarkPublished && <div className="space-y-2 rounded-xl border border-brand-400 bg-surface p-3">
            <p className="type-body-sb-s text-fg">It was published</p>
            <label htmlFor={`${id}-link`} className="block type-body-r-xs text-muted">
              Paste the {where} post link
            </label>
            <Input id={`${id}-link`} value={link} disabled={busy} onChange={(e) => setLink(e.target.value)} placeholder={`${where} post link`} autoComplete="off" />
            <Button variant="secondary" size="sm" disabled={busy || link.trim() === ""} onClick={() => void send({ action: "published", externalId: link.trim() })}>
              Confirm it was published
            </Button>
          </div>}

          {canSendAgain && <div className="space-y-2 rounded-xl border border-red-200 bg-surface p-3">
            <p className="type-body-sb-s text-fg">It was not published, send again</p>
            <div className="flex items-start gap-2">
              <Checkbox id={`${id}-sure`} checked={sure} disabled={busy} onCheckedChange={(v) => setSure(v === true)} className="mt-0.5" />
              <label htmlFor={`${id}-sure`} className="type-body-r-xs text-fg">
                I checked {where} and did not find this post. I understand sending again may create a duplicate if it did appear.
              </label>
            </div>
            <Button variant="destructive-outline" size="sm" disabled={busy || !sure} onClick={() => void send({ action: "not_published", confirmDuplicateRisk: true })}>
              Confirm, send again
            </Button>
          </div>}
        </div>
      )}
      {!canMarkPublished && <p className="type-body-r-xs text-muted">The person who made this post, or an admin, has to answer this.</p>}
      {canMarkPublished && !canSendAgain && <p className="type-body-r-xs text-muted">An approver cannot send this again while approval is on.</p>}

      {error && (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}
