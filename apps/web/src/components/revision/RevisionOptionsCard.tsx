"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleHelpIcon, ExternalLinkIcon } from "lucide-react";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { ReplaceDesignDialog } from "@/components/revision/ReplaceDesignDialog";
import { cn } from "@/lib/cn";
import { shortName } from "@/lib/dashboard-format";
import { isFigmaDesignUrl } from "@/lib/figmaLink";
import { listDesigners, type Designer } from "@/lib/jobActions";
import { IMAGE_TYPES, imageProblem, wibWhen } from "@/lib/post-editor";
import { assignAgain, assignBlock, changeDesign, editRevisionHref, openRevisionStudio, studioHref, type RevisionData } from "@/lib/revision";

const NOTE_MAX = 2000;
const ON = "border-2 border-brand-400 bg-brand-100";
const OFF = "border border-border bg-neutral-50";
const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : "Could not assign the design again. Try again.");

/** "What needs revision?": the text/data editor, and the design (Studio for Path A, the designer for Path B). Nothing is submitted here. */
export function RevisionOptionsCard({ data, onAssigned }: { data: RevisionData; onAssigned: () => void }) {
  const { job, path, canvasInstanceId, categories } = data;
  // The Admin's picks are the highlight: yellow when asked for, grey when not. An older rejection that picked nothing keeps the old look.
  const textOn = categories.length > 0 ? categories.includes("text_data") : true;
  const designOn = categories.length > 0 ? categories.includes("design") : true;
  const { success } = useToast();
  const noteId = useId();
  const picId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const request = job.designRequest ?? null;
  // The designer answered Marketing's revision request: two choices first, the notes form only after Revise Again
  const resubmitted = request?.status === "revision_submitted";
  const [reviseOpen, setReviseOpen] = useState(false);
  const showForm = !resubmitted || reviseOpen;
  const [note, setNote] = useState("");
  const [pic, setPic] = useState(request?.assignee?.active ? request.assignee.id : "");
  const [designers, setDesigners] = useState<Designer[] | null>(null);
  const [designersFailed, setDesignersFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [openingStudio, setOpeningStudio] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);
  const router = useRouter();
  const block = path === "B" ? assignBlock(job) : null;

  useEffect(() => setPic(request?.assignee?.active ? request.assignee.id : ""), [request?.assignee?.id, request?.assignee?.active]);

  useEffect(() => {
    if (path !== "B" || !showForm || block) return;
    let live = true;
    listDesigners().then((d) => live && setDesigners(d)).catch(() => live && setDesignersFailed(true));
    return () => {
      live = false;
    };
  }, [path, showForm, block]);

  async function assign() {
    if (busy || block || !note.trim() || !pic) return;
    setBusy(true);
    setError(null);
    try {
      await assignAgain(job.id, note, pic);
      success("Sent to the designer again.");
      setNote("");
      setReviseOpen(false);
      onAssigned();
    } catch (e) {
      setError(errorText(e)); // the notes stay: they can be sent again
    } finally {
      setBusy(false);
    }
  }

  async function openStudio() {
    if (openingStudio) return;
    setOpeningStudio(true);
    setStudioError(null);
    try {
      router.push(studioHref(await openRevisionStudio(job.id), job.id));
    } catch (e) {
      setStudioError(e instanceof Error && e.message ? e.message : "The Studio could not be opened. Try again.");
      setOpeningStudio(false); // on success the page navigates away: the button stays disabled meanwhile
    }
  }

  async function pickFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // the same file can be chosen again after an error
    if (!file || changing) return;
    const problem = imageProblem(file);
    if (problem) {
      setChangeError(problem);
      return;
    }
    setChanging(true);
    setChangeError(null);
    try {
      await changeDesign(job.id, file);
      success("Design changed. The post is still Revision Required.");
      onAssigned();
    } catch (err) {
      setChangeError(err instanceof Error && err.message ? err.message : "Could not change the design. Try again.");
    } finally {
      setChanging(false);
    }
  }

  const options = designers ?? (request?.assignee?.active ? [{ id: request.assignee.id, name: request.assignee.name }] : []);
  const leftTeam = Boolean(request?.assignee && !request.assignee.active);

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
          ) : data.directUpload ? (
            designOn ? (
              <>
                <p className="type-body-r-xs text-muted">Upload the revised design. It replaces the rejected one; the post stays Revision Required until you submit it.</p>
                <p className="type-body-r-xs text-muted">Or open the uploaded images in Studio to mark up and export them again.</p>
                {studioError && <p role="alert" className="type-body-r-xs text-red-600">{studioError}</p>}
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => setUploadOpen(true)}>Upload design</Button>
                  <Button variant="secondary" disabled={openingStudio} onClick={openStudio}>{openingStudio ? "Opening…" : "Open Studio"}</Button>
                </div>
              </>
            ) : (
              <p className="type-body-r-xs text-muted">The Admin did not ask for a design revision.</p>
            )
          ) : (
            <p className="type-body-r-xs text-muted">This design was uploaded directly, so there is no Studio design to reopen.</p>
          )}
        </section>
      )}

      {path === "B" && (
        <section data-selected={designOn} className={cn("flex flex-col items-start gap-3 rounded-xl p-4", designOn ? ON : OFF)}>
          <h3 className="type-body-sb-s text-fg">Design · Path B</h3>

          {resubmitted && request && (
            <div className="w-full rounded-lg border border-border bg-bg px-3 py-2">
              <p className="type-body-sb-xs text-fg">
                Revised design from {request.assignee ? shortName(request.assignee.name) : "the designer"}
                {request.updatedAt ? ` · ${wibWhen(new Date(request.updatedAt))}` : ""}
              </p>
              {request.figmaUrl && isFigmaDesignUrl(request.figmaUrl) && (
                <a href={request.figmaUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex max-w-full items-center gap-1.5 type-body-r-xs text-brand-800 underline underline-offset-2">
                  <span className="truncate">{request.figmaUrl}</span>
                  <ExternalLinkIcon aria-hidden="true" className="size-3.5 shrink-0" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              )}
              <p className="mt-1 whitespace-pre-wrap wrap-break-word type-body-r-xs text-muted">{request.designerNote || "No note"}</p>
            </div>
          )}

          {resubmitted && !reviseOpen ? (
            <>
              <p className="type-body-r-xs text-muted">Change the design yourself with a new image, or ask the designer to revise it again. The post stays Revision Required until you submit it.</p>
              {(block || leftTeam) && <p role="status" className="type-body-r-xs text-brand-800">{block ?? "The previous designer is no longer on the design team. Choose another designer under Revise Again."}</p>}
              {changeError && <p role="alert" className="type-body-r-xs text-red-600">{changeError}</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" disabled={changing} onClick={() => fileInput.current?.click()}>{changing ? "Uploading…" : "Change Design"}</Button>
                <Button disabled={Boolean(block) || changing} onClick={() => setReviseOpen(true)}>Revise Again</Button>
              </div>
              <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(",")} hidden aria-label="Choose the new design image" onChange={pickFile} />
            </>
          ) : (
            <>
              <p className="type-body-r-xs text-muted">Assign again to the designer with improvement notes. The Admin comment is included.</p>
              {(block || leftTeam) && <p role="status" className="type-body-r-xs text-brand-800">{block ?? "The previous designer is no longer on the design team. Choose another designer."}</p>}
              <div className="w-full">
                <div className="rounded-lg border border-border bg-bg px-3 pt-2 focus-within:ring-2 focus-within:ring-ring/30">
                  <label htmlFor={noteId} className="block type-body-r-xs text-muted">Improvement notes *</label>
                  <Textarea id={noteId} rows={5} maxLength={NOTE_MAX} value={note} disabled={Boolean(block) || busy} onChange={(e) => { setNote(e.target.value); setError(null); }} className="resize-none border-0 bg-transparent px-0 py-1 type-body-r-m focus:border-0 focus:ring-0" />
                </div>
                <p className="mt-2 flex items-center gap-1.5 type-body-r-xs text-muted"><CircleHelpIcon aria-hidden="true" className="size-4 shrink-0" />Required</p>
              </div>
              <div className="w-full rounded-lg border border-border bg-bg px-3 py-2">
                <label htmlFor={picId} className="block type-body-r-xxs text-muted">Designer (PIC) *</label>
                <NativeSelect id={picId} value={pic} onChange={(e) => { setPic(e.target.value); setError(null); }} disabled={Boolean(block) || busy} containerClassName="mt-1" aria-required="true">
                  <NativeSelectOption value="">{designers === null && !designersFailed ? "Loading designers…" : "Choose a designer"}</NativeSelectOption>
                  {options.map((d) => <NativeSelectOption key={d.id} value={d.id}>{shortName(d.name)} · Design Team</NativeSelectOption>)}
                </NativeSelect>
                {designersFailed && <p role="alert" className="mt-1 type-body-r-xs text-red-600">We couldn&apos;t load the designers. Reload the page to try again.</p>}
              </div>
              {error && <p role="alert" className="type-body-r-xs text-red-600">{error}</p>}
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy || Boolean(block) || !note.trim() || !pic} onClick={assign}>{busy ? "Assigning…" : "Assign to Designer again"}</Button>
                {resubmitted && <Button variant="secondary" disabled={busy} onClick={() => { setReviseOpen(false); setError(null); }}>Cancel</Button>}
              </div>
            </>
          )}
        </section>
      )}
      {uploadOpen && <ReplaceDesignDialog job={job} onClose={() => setUploadOpen(false)} onSaved={onAssigned} />}
    </Card>
  );
}
