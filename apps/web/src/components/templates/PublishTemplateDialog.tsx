"use client";

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/cn";
import { PUBLISH_STEPS } from "@/lib/template-publish";

type Props = {
  /** null: closed. "confirm" asks; "publishing" shows the real steps and cannot be closed. One dialog, so focus never leaves it. */
  phase: "confirm" | "publishing" | null;
  /** How many of the three steps have finished. */
  done: number;
  onCancel: () => void;
  onConfirm: () => void;
};

/** The two dialogs of Publish Template (references 6 and 8): "Publish this template?", then the progress of the publish itself. */
export function PublishTemplateDialog({ phase, done, onCancel, onConfirm }: Props) {
  const publishing = phase === "publishing";
  return (
    <AlertDialog open={phase !== null} onOpenChange={(open) => { if (!open && phase === "confirm") onCancel(); }}>
      {/* No outside click closes an alert dialog (Radix); Escape closes the question and is refused while publishing.
          The dialog is portaled outside the dashboard theme, so it carries `theme-dashboard` itself: white surface, brand-500 accent. */}
      <AlertDialogContent className="theme-dashboard gap-0 bg-surface p-0 data-[size=default]:sm:max-w-120" onEscapeKeyDown={(e) => publishing && e.preventDefault()}>
        {publishing ? (
          <>
            <div className="flex flex-col gap-4 p-10">
              <span aria-hidden="true" className="size-14 animate-spin rounded-full border-4 border-neutral-50 border-t-brand-500 motion-reduce:animate-none" />
              <div className="flex flex-col gap-2">
                <AlertDialogTitle className="type-body-sb-xl">Publishing your template…</AlertDialogTitle>
                <AlertDialogDescription>Please wait while we publish this template to the shared library.</AlertDialogDescription>
              </div>
              <div role="status" aria-live="polite" className="flex flex-col gap-4">
                <Progress value={(done / PUBLISH_STEPS.length) * 100} indicatorClassName="bg-accent" aria-label="Publishing progress" aria-valuetext={`${done} of ${PUBLISH_STEPS.length} steps done`} />
                <ol className="flex flex-col gap-2.5">
                  {PUBLISH_STEPS.map((label, i) => {
                    const state = i < done ? "done" : i === done ? "active" : "waiting";
                    return (
                      <li key={label} className={cn("flex items-center gap-3 type-body-r-xs", state === "waiting" ? "text-muted" : "text-fg")}>
                        <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", state === "done" ? "bg-green-600" : state === "active" ? "bg-accent" : "bg-neutral-100")} />
                        {label}
                        <span className="sr-only">{state === "done" ? " done" : state === "active" ? " in progress" : " waiting"}</span>
                      </li>
                    );
                  })}
                </ol>
              </div>
              <p className="type-body-r-xs text-muted">
                You&apos;ll be notified once publishing finishes.
                <br />
                Keep this window open until then.
              </p>
            </div>
            <div className="flex h-24 items-center border-t border-border px-10">
              <Button disabled className="h-14 w-full bg-neutral-700 font-medium text-neutral-300 opacity-100 disabled:opacity-100">Publishing…</Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-2 px-10 pt-20 pb-10">
              <AlertDialogTitle className="type-body-sb-xl">Publish this template?</AlertDialogTitle>
              <AlertDialogDescription>Marketing will see and use it right away. You can unpublish it later.</AlertDialogDescription>
            </div>
            <AlertDialogFooter className="h-24 flex-row items-center gap-5 border-t border-border px-10 *:h-14 *:flex-1">
              <AlertDialogCancel variant="outline-brand" className="border-brand-400 bg-surface">Cancel</AlertDialogCancel>
              {/* preventDefault: Radix would close the dialog; the page moves it on to the progress instead */}
              <AlertDialogAction onClick={(e) => { e.preventDefault(); onConfirm(); }}>Yes, publish</AlertDialogAction>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
