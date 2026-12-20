"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { TriangleAlertIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { PostEditor } from "./usePostEditor";

/** The bar under the form: what is unsaved or why a button is off on the left, Cancel, Save as Draft and the main action on the right. */
export function ActionBar({ editor }: { editor: PostEditor }) {
  const router = useRouter();
  const [discarding, setDiscarding] = useState(false);
  const { actions, busy, dirty, uploading, opening, problems, problemsOpen, readOnlyReason, lockedActionLabel, canvasSend } = editor;
  const working = busy !== null || uploading || opening || canvasSend !== null;
  const primary = actions.primary;

  // one line on the left: why the post is locked, else what is going on. A button is never off for a reason that needs explaining: pressing it
  // lists every reason in the box above the bar (`problems`), so the person always learns what to do, on a phone as well.
  const note = readOnlyReason ?? (canvasSend ? (canvasSend.action === "schedule" ? "Preparing the design to schedule…" : "Sending the design for review…") : uploading ? "Uploading…" : opening ? "Opening the Studio…" : dirty ? "Unsaved changes" : "All changes saved");
  const reason = Boolean(readOnlyReason);

  // Revision mode (from the Revision page) leaves for that page, not the Content List
  const home = editor.revision && editor.postId ? `/jobs/${editor.postId}/revision` : "/jobs";
  const leave = () => (dirty ? setDiscarding(true) : router.push(home));
  const saveOnly = primary?.kind === "save";

  return (
    <Card className="z-10 flex-row flex-wrap items-center gap-x-4 gap-y-3 border-0 px-5 py-4 shadow-sm lg:sticky lg:bottom-0">
      <p id="action-reason" role="status" className={reason ? "min-w-0 flex-1 basis-60 type-body-r-xs text-brand-800" : "min-w-0 flex-1 basis-60 type-body-r-xs text-muted"}>{note}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" onClick={leave}>Cancel</Button>
        {readOnlyReason && (
          // Locked: one disabled button that names the state, so a person sees WHY there is nothing to press (Step 5).
          <Button disabled aria-describedby="action-reason">{lockedActionLabel}</Button>
        )}
        {!readOnlyReason && editor.revision && (
          // One button: it keeps the Admin's rejection and returns to the Revision page; sending the post again is that page's Submit for Review
          <Button disabled={working} onClick={editor.pressRevision}>
            {busy === "primary" ? "Saving…" : "Save & Return to Revision"}
          </Button>
        )}
        {!readOnlyReason && !editor.revision && (
          <>
            {actions.secondary && (
              <Button variant="secondary" disabled={working} onClick={editor.pressDraft}>
                {busy === "draft" ? "Saving…" : actions.secondary}
              </Button>
            )}
            {primary && (
              <Button disabled={working || (saveOnly && !dirty)} onClick={editor.pressPrimary}>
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
        onConfirm={() => router.push(home)}
      />
      {/* Every reason a pressed button could not go on. However it is closed (Show me, X, Esc, a click outside) the page then goes to the
          first field that is still wrong, so the person is never left looking at the list instead of the form. */}
      <Dialog open={problemsOpen} onOpenChange={(next) => { if (!next) editor.closeProblems(); }}>
        {/* the pop-up gives focus back to the page itself once it is gone: that is where the person is taken (onCloseAutoFocus), not to the button */}
        <DialogContent className="sm:max-w-105" onCloseAutoFocus={(e) => { e.preventDefault(); editor.goToProblem(); }}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><TriangleAlertIcon aria-hidden="true" className="size-4 text-brand-800" />Finish these first</DialogTitle>
            <DialogDescription className="sr-only">What is still missing before this post can go on.</DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1.5 pl-5 type-body-r-s text-fg">
            {problems.map((p) => <li key={p.text}>{p.text}</li>)}
          </ul>
          <DialogFooter>
            <Button onClick={editor.closeProblems}>Show me</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
