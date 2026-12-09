import { Spinner } from "@/components/Spinner";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * "Saving…" while the import is written and the Studio opens. It cannot be dismissed (no close button, Escape and a click
 * outside are ignored): the request is already running and a closed modal would only hide it. `open` is the page's state.
 * The panel is white on purpose: the dialog is portaled outside the dashboard theme, where `bg-surface` is cream.
 */
export function SavingModal({ open }: { open: boolean }) {
  return (
    <AlertDialog open={open}>
      <AlertDialogContent
        onEscapeKeyDown={(e) => e.preventDefault()}
        className="gap-0 overflow-hidden rounded-2xl bg-white p-0 data-[size=default]:sm:max-w-120"
      >
        <div className="p-10">
          <Spinner size="lg" label="Saving" className="size-14 border-4 border-neutral-50 border-t-brand-500" />
          <div role="status" aria-live="polite" className="mt-4 flex flex-col gap-2">
            <AlertDialogTitle className="type-body-sb-xl">Saving…</AlertDialogTitle>
            <AlertDialogDescription className="type-body-r-s text-muted">Please wait while we save your design and changes.</AlertDialogDescription>
            <p className="type-body-r-xs text-muted">Keep this window open until saving is complete.</p>
          </div>
        </div>
        <div className="border-t border-border px-10 py-5">
          <Button disabled className="h-14 w-full bg-neutral-700 font-medium text-neutral-300 disabled:opacity-100">Saving…</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
