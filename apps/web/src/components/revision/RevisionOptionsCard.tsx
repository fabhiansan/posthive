"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { CircleHelpIcon } from "lucide-react";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { shortName } from "@/lib/dashboard-format";
import { assignAgain, assignBlock, editRevisionHref, studioHref, type RevisionData } from "@/lib/revision";

const NOTE_MAX = 2000;
const ON = "border-2 border-brand-400 bg-brand-100";
const OFF = "border border-border bg-neutral-50";
const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : "Could not assign the design again. Try again.");

/** "What needs revision?": the text/data editor, and the design (Studio for Path A, the designer for Path B). Nothing is submitted here. */
export function RevisionOptionsCard({ data, onAssigned }: { data: RevisionData; onAssigned: () => void }) {
  const { job, path, canvasInstanceId, designer, categories } = data;
  // The Admin's picks are the highlight: yellow when asked for, grey when not. An older rejection that picked nothing keeps the old look.
  const textOn = categories.length > 0 ? categories.includes("text_data") : true;
  const designOn = categories.length > 0 ? categories.includes("design") : true;
  const { success } = useToast();
  const noteId = useId();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const block = path === "B" ? assignBlock(job) : null;

  async function assign() {
    if (busy || block || !note.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await assignAgain(job.id, note);
      success("Sent to the designer again.");
      setNote("");
      onAssigned();
    } catch (e) {
      setError(errorText(e)); // the notes stay: they can be sent again
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="gap-4 px-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="type-body-sb-m text-fg">What needs revision?</h2>
        <p className="type-body-r-xs text-muted">Choose one or both</p>
      </div>

      <section data-selected={textOn} className={cn("flex flex-col items-start gap-2 rounded-xl p-4", textOn ? ON : OFF)}>
        <h3 className="type-body-sb-s text-fg">Text or data</h3>
        <p className="type-body-r-xs text-muted">Edit caption, title, platforms or schedule in the content editor.</p>
        <Button asChild variant="secondary"><Link href={editRevisionHref(job.id)}>Edit text / data</Link></Button>
      </section>

      {path === "A" && (
        <section data-selected={designOn} className={cn("flex flex-col items-start gap-2 rounded-xl p-4", designOn ? ON : OFF)}>
          <h3 className="type-body-sb-s text-fg">Design · Path A</h3>
          {canvasInstanceId ? (
            <>
              <p className="type-body-r-xs text-muted">Reopen the latest design in Studio, edit and Save — it is exported again automatically.</p>
              <Button asChild><Link href={studioHref(canvasInstanceId, job.id)}>Reopen in Studio</Link></Button>
            </>
          ) : (
            <p className="type-body-r-xs text-muted">This design was uploaded directly, so there is no Studio design to reopen.</p>
          )}
        </section>
      )}

      {path === "B" && (
        <section data-selected={designOn} className={cn("flex flex-col items-start gap-3 rounded-xl p-4", designOn ? ON : OFF)}>
          <h3 className="type-body-sb-s text-fg">Design · Path B</h3>
          <p className="type-body-r-xs text-muted">Assign again to the designer with improvement notes. The Admin comment is included.</p>
          {block && <p role="status" className="type-body-r-xs text-brand-800">{block}</p>}
          <div className="w-full">
            <div className="rounded-lg border border-border bg-bg px-3 pt-2 focus-within:ring-2 focus-within:ring-ring/30">
              <label htmlFor={noteId} className="block type-body-r-xs text-muted">Improvement notes *</label>
              <Textarea id={noteId} rows={5} maxLength={NOTE_MAX} value={note} disabled={Boolean(block) || busy} onChange={(e) => { setNote(e.target.value); setError(null); }} className="resize-none border-0 bg-transparent px-0 py-1 type-body-r-m focus:border-0 focus:ring-0" />
            </div>
            <p className="mt-2 flex items-center gap-1.5 type-body-r-xs text-muted"><CircleHelpIcon aria-hidden="true" className="size-4 shrink-0" />Required</p>
          </div>
          <div className="w-full rounded-lg border border-border bg-bg px-3 py-2">
            <p className="type-body-r-xxs text-muted">Designer (PIC)</p>
            <p className="type-body-r-m text-fg">{designer ? `${shortName(designer)} · Design Team` : "—"}</p>
          </div>
          {error && <p role="alert" className="type-body-r-xs text-red-600">{error}</p>}
          <Button disabled={busy || Boolean(block) || !note.trim()} onClick={assign}>{busy ? "Assigning…" : "Assign to Designer again"}</Button>
        </section>
      )}
    </Card>
  );
}
