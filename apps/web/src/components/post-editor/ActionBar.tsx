"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { InlineAlert } from "@/components/InlineAlert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { PostEditor } from "./usePostEditor";

/** The bar under the form: what is unsaved or why a button is off on the left, Cancel, Save as Draft and the main action on the right. */
export function ActionBar({ editor }: { editor: PostEditor }) {
  const router = useRouter();
  const [discarding, setDiscarding] = useState(false);
  const { actions, busy, dirty, uploading, opening, problems, readOnlyReason, lockedActionLabel, canvasSend } = editor;
  const working = busy !== null || uploading || opening || canvasSend !== null;
  const primary = actions.primary;

  // one line on the left: why the post is locked, else what is going on. A button is never off for a reason that needs explaining: pressing it
  // lists every reason in the box above the bar (`problems`), so the person always learns what to do, on a phone as well.
  const note = readOnlyReason ?? (canvasSend ? (canvasSend.action === "schedule" ? "Preparing the design to schedule…" : "Sending the design for review…") : uploading ? "Uploading…" : opening ? "Opening the Studio…" : dirty ? "Unsaved changes" : "All changes saved");
  const reason = Boolean(readOnlyReason);

  const leave = () => (dirty ? setDiscarding(true) : router.push("/jobs"));
  const saveOnly = primary?.kind === "save";

  return (
    <div className="z-10 flex flex-col gap-3 lg:sticky lg:bottom-0">
      {problems.length > 0 && (
        <InlineAlert tone="warning" title="Finish these first" id="action-problems">
          <ul className="list-disc space-y-1 pl-4">
            {problems.map((p) => <li key={p.text}>{p.text}</li>)}
          </ul>
        </InlineAlert>
      )}
    <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-3 border-0 px-5 py-4 shadow-sm">
      <p id="action-reason" role="status" className={reason ? "min-w-0 flex-1 basis-60 type-body-r-xs text-brand-800" : "min-w-0 flex-1 basis-60 type-body-r-xs text-muted"}>{note}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={leave}>Cancel</Button>
        {readOnlyReason && (
          // Locked: one disabled button that names the state, so a person sees WHY there is nothing to press (Step 5).
          <Button disabled aria-describedby="action-reason">{lockedActionLabel}</Button>
        )}
        {!readOnlyReason && (
          <>
            {actions.secondary && (
              <Button variant="secondary" disabled={working} onClick={editor.pressDraft}>
                {busy === "draft" ? "Saving…" : actions.secondary}
              </Button>
            )}
            {primary && (
              <Button disabled={working || (saveOnly && !dirty)} aria-describedby={problems.length > 0 ? "action-problems" : undefined} onClick={editor.pressPrimary}>
                {busy === "primary" || canvasSend ? "Working…" : primary.label}
              </Button>
            )}
          </>
        )}
      </div>
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        tone="danger"
        title="Discard your changes?"
        description="What you changed on this page is not saved. If you leave now it is lost."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={() => router.push("/jobs")}
      />
    </Card>
    </div>
  );
}
