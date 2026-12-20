"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FileQuestionIcon, InfoIcon, LockIcon, RefreshCwIcon, SearchXIcon } from "lucide-react";
import { CanvasSubmitter, type SubmitOutcome } from "@/components/canvas/CanvasSubmitter";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { DesignCommentsCard, GeneralNoteCard, SuggestionsCard } from "@/components/revision/AdminCommentCard";
import { LatestDesignCard } from "@/components/revision/LatestDesignCard";
import { RevisionOptionsCard } from "@/components/revision/RevisionOptionsCard";
import { useRevision } from "@/components/revision/useRevision";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { submitForReview } from "@/lib/jobActions";
import { SENT_FOR_APPROVAL } from "@/lib/post-editor";
import { bannerLine, pathName, replacementSlides } from "@/lib/revision";
import { slidesOf } from "@/lib/review";

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");

/**
 * Marketing's Revision page (docs/comments/reference): what the Admin sent back, the design as it stands and what to revise. Choosing is
 * all it does; the only button that sends the post back to the Admin is Submit for Review (Save as Draft just leaves).
 */
export function RevisionPage({ jobId }: { jobId: string }) {
  const router = useRouter();
  const { success } = useToast();
  const { load, reload } = useRevision(jobId);
  const [submitting, setSubmitting] = useState(false);
  const [canvasSend, setCanvasSend] = useState<string | null>(null);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);

  const data = load.kind === "ready" ? load.data : null;
  // the slide shown in Latest design; the Design comments below follow it
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [commentFocus, setCommentFocus] = useState<{ commentId: string | null; tick: number }>({ commentId: null, tick: 0 });
  // after Change Design the uploaded file is the current design: it replaces the rejected one (and its pins) in Latest design
  const replacement = useMemo(() => (data ? replacementSlides(data) : null), [data]);
  const slides = useMemo(() => replacement ?? (data?.review ? slidesOf(data.review.targets) : []), [data, replacement]);
  const current = slides.find((s) => s.targetId === selectedId) ?? slides[0] ?? null;

  function selectSlide(targetId: string) {
    setSelectedId(targetId);
    setSelectedCommentId(null);
  }

  function selectComment(commentId: string) {
    setSelectedCommentId(commentId);
    const comment = data?.comments.find((c) => c.id === commentId);
    if (comment && comment.targetId !== current?.targetId) setSelectedId(comment.targetId);
    setCommentFocus((f) => ({ commentId, tick: f.tick + 1 }));
  }

  function sent() {
    success(SENT_FOR_APPROVAL);
    router.push("/jobs");
  }

  async function submit() {
    if (!data || submitting) return;
    setSubmitting(true);
    setError(null);
    // A Canvas design is drawn and sent from this page (the same background send as the editor's Submit)
    if (data.path === "A" && data.canvasInstanceId) {
      setCanvasSend(data.canvasInstanceId);
      return;
    }
    try {
      await submitForReview(jobId);
      sent();
    } catch (e) {
      setError({ title: "Couldn't send it for review", message: messageOf(e) });
      setSubmitting(false);
    }
  }

  function canvasDone(outcome: SubmitOutcome) {
    setCanvasSend(null);
    if (outcome.ok) return sent();
    setError({ title: "Couldn't send it for review", message: outcome.message });
    setSubmitting(false);
  }

  const withDesigner = data?.job.designRequest?.status === "sent";
  const subtitle = data?.active ? "Revision required — Admin rejected this post. Choose what to revise." : "";

  return (
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader crumbs={[{ label: "Content workspace" }, { label: "Content detail" }]} title="Content Preview" subtitle={subtitle} />

        {load.kind === "loading" ? (
          <div aria-busy="true" aria-label="Loading the revision" className="grid gap-4 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
            <Skeleton className="h-[38rem] rounded-2xl" />
            <Skeleton className="h-72 rounded-2xl" />
          </div>
        ) : load.kind === "forbidden" ? (
          <Card><EmptyState size="compact" icon={<LockIcon />} title="You can't open this revision" description="Only the Marketing person who works on this post can revise it." action={<Button asChild variant="secondary"><Link href="/jobs">Open the Content List</Link></Button>} /></Card>
        ) : load.kind === "notFound" ? (
          <Card><EmptyState size="compact" icon={<SearchXIcon />} title="Post not found" description="It may have been deleted, or it is not in this workspace." action={<Button asChild variant="secondary"><Link href="/jobs">Open the Content List</Link></Button>} /></Card>
        ) : load.kind === "failed" ? (
          <InlineAlert tone="danger" title="Couldn't load the revision">
            {load.message}{" "}
            <Button variant="link" size="sm" className="inline-flex h-auto p-0" onClick={reload}><RefreshCwIcon /> Try again</Button>
          </InlineAlert>
        ) : data && !data.active ? (
          <Card><EmptyState size="compact" icon={<FileQuestionIcon />} title="This post is not waiting for a revision" description="The Admin has not sent it back, or it was already sent again." action={<Button asChild variant="secondary"><Link href={`/jobs?open=${encodeURIComponent(jobId)}`}>Open the post</Link></Button>} /></Card>
        ) : data ? (
          <>
            <InlineAlert tone="warning" role="status" icon={<InfoIcon />} title={`Revision required${data.path ? ` · ${pathName(data.path, data.directUpload)}` : ""}`} className="border-0">
              {bannerLine(data.rejectedAt)}
            </InlineAlert>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] lg:items-start">
              <div className="flex min-w-0 flex-col gap-4">
                <SuggestionsCard suggestions={data.suggestions} />
                <LatestDesignCard
                  data={data}
                  slides={slides}
                  selectedId={current?.targetId ?? null}
                  onSelect={selectSlide}
                  comments={replacement ? [] : data.comments}
                  selectedCommentId={selectedCommentId}
                  onSelectComment={selectComment}
                  replaced={Boolean(replacement)}
                />
                {replacement && data.comments.length > 0 && (
                  <Card className="gap-3 px-5">
                    <h2 className="type-body-sb-m text-fg">Admin comments on the previous design</h2>
                    <p className="type-body-r-xs text-muted">Reference only — they were written on the rejected design, not on your new one.</p>
                    <ul className="flex flex-col gap-2">
                      {data.comments.map((c) => (
                        <li key={c.id} className="rounded-lg border border-border bg-bg p-3 type-body-r-s text-fg">
                          <span className="type-body-r-xs text-muted">{c.slide} · {c.authorName} · Admin</span>
                          <p className="whitespace-pre-wrap wrap-break-word">“{c.body}”</p>
                        </li>
                      ))}
                    </ul>
                  </Card>
                )}
                {!replacement && current && (
                  <DesignCommentsCard
                    comments={data.comments}
                    targetId={current.targetId}
                    slideLabel={slides.length > 1 ? `${current.kind === "pdf_page" ? "Page" : "Slide"} ${slides.indexOf(current) + 1} of ${slides.length}` : ""}
                    selectedCommentId={selectedCommentId}
                    onSelectComment={selectComment}
                    focusRequest={commentFocus}
                  />
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-4">
                <RevisionOptionsCard data={data} onAssigned={reload} />
                <GeneralNoteCard note={data.generalNote} />
              </div>
            </div>
            {error && <InlineAlert tone="danger" role="alert" title={error.title}>{error.message}</InlineAlert>}
            <Card className="flex-row flex-wrap items-center justify-between gap-3 px-5 py-4">
              <p className="type-body-r-s text-muted">After revising, send this post to Admin again.</p>
              <div className="flex items-center gap-3">
                <Button type="button" variant="secondary" disabled={submitting} onClick={() => router.push(`/jobs?open=${encodeURIComponent(jobId)}`)}>Save as Draft</Button>
                <Button type="button" disabled={submitting || withDesigner} onClick={submit}>{submitting ? "Sending…" : "Submit for Review"}</Button>
              </div>
            </Card>
            {canvasSend && <CanvasSubmitter instanceId={canvasSend} postId={jobId} action="submit" onDone={canvasDone} />}
          </>
        ) : null}
      </div>
    </div>
  );
}
