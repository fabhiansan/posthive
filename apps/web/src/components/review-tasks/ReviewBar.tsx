"use client";

import { useState } from "react";
import { Undo2Icon } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { barLine } from "@/lib/review-tasks";

const NOTE_MAX = 2000;

type Props = {
  /** Posts ticked. The bar is there only while something is ticked (an idle bar would cover the last rows for nothing). */
  count: number;
  /** Posts waiting for the approver in the whole workspace. */
  pending: number;
  busy: boolean;
  onClear: () => void;
  onApprove: () => void;
  /** Sends every ticked post back with this one note. May reject: the dialog then stays open for another try. */
  onReject: (note: string) => Promise<void>;
};

/**
 * What is ticked and what the approver does with it at once: Approve schedules each post at its own go-live date, Reject
 * sends them all back with one note (asked in a dialog: it is required, and a note that is lost by a slip is a rewrite).
 * `sticky` to the bottom of the page's scroll box, so the buttons are in reach however long the list is.
 */
export function ReviewBar({ count, pending, busy, onClear, onApprove, onReject }: Props) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");

  return (
    <>
      {/* The region is always here, empty until something is ticked: a live region added together with its text is often not read out */}
      <p role="status" aria-live="polite" className="sr-only">
        {count > 0 && `${count} ${count === 1 ? "post" : "posts"} selected`}
      </p>
      {count > 0 && (
        <div
          role="region"
          aria-label="Selected posts"
          className="sticky bottom-4 z-10 flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-2xl border border-border bg-surface px-4 py-3 shadow-lg animate-in fade-in slide-in-from-bottom-2 motion-reduce:animate-none"
        >
          <p className="min-w-0 type-body-r-s text-muted-foreground">
            {barLine(count, pending)}{" "}
            <button type="button" onClick={onClear} className="cursor-pointer text-brand-800 underline underline-offset-2">
              Clear
            </button>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="destructive-outline" disabled={busy} onClick={() => setRejecting(true)}>
              Reject
            </Button>
            <Button disabled={busy} onClick={onApprove}>
              Approve
            </Button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={rejecting}
        onOpenChange={(open) => {
          setRejecting(open);
          if (!open) setNote("");
        }}
        title={count === 1 ? "Reject this post?" : `Reject ${count} posts?`}
        description="They go back to Marketing with your note. Marketing edits them and sends them again."
        icon={<Undo2Icon />}
        confirmLabel="Reject and send back"
        pendingLabel="Sending back…"
        confirmDisabled={note.trim().length === 0}
        onConfirm={() => onReject(note.trim())}
      >
        <label className="mt-2 flex flex-col gap-1.5 type-body-m-xs text-neutral-950">
          What should be fixed?
          <Textarea value={note} maxLength={NOTE_MAX} rows={4} onChange={(e) => setNote(e.target.value)} placeholder="One note for every post you rejected" />
        </label>
      </ConfirmDialog>
    </>
  );
}
