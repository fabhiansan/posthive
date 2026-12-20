"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2Icon, FileQuestionIcon, LockIcon, RefreshCwIcon, SearchXIcon } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import {
  PreviousRejectionCard, ReviewCategoryCard, ReviewCommentCard, ReviewContentCard, ReviewDesignCommentCard, ReviewGeneralNoteCard,
} from "@/components/review/ReviewSideCards";
import { ReviewPreviewCard, type PreviewTab } from "@/components/review/ReviewPreviewCard";
import { loadPreviousRejections, type PreviousRejectionRecord } from "@/lib/previousRejections";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  NOTE_DRAFT, REVIEW_CATEGORIES, approveReview, changedSuggestions, draftProblem, fetchReviewPage, generalProblem, hasReviewDraft, legacyNote, rejectBody,
  rejectJobWithComments, rejectJobWithNote, rejectProblem, reviewErrorCode, reviewSubtitle, slidesOf, takeReviewReturn, titleProblem,
  type ReviewCategory, type ReviewField, type ReviewPage as ReviewPageData, type ReviewProblem, type TextSuggestions,
} from "@/lib/review";

/** Server refusals shown on the field they are about (the drafts stay), not as a toast. */
const FIELD_OF_CODE: Record<string, ReviewField> = {
  CATEGORY_REQUIRED: "categories",
  INVALID_CATEGORY: "categories",
  TEXT_DATA_REQUIRED: "title",
  INVALID_SUGGESTION: "title",
  NOTE_TOO_LONG: "general",
  COMMENT_REQUIRED: "comment",
  COMMENT_TOO_LONG: "comment",
  INVALID_TARGET: "comment",
};
/** Refusals about the submission itself (already decided, changed since, malformed): shown by the buttons, the drafts stay. */
const DECISION_CODES = new Set(["NOT_PENDING", "STALE_SUBMISSION", "ALREADY_ANSWERED", "SUBMISSION_REQUIRED", "INVALID_REQUEST"]);

type Load =
  | { kind: "loading" }
  | { kind: "ready"; page: ReviewPageData }
  | { kind: "forbidden" | "notFound" | "notPending" }
  | { kind: "failed"; message: string };

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/**
 * The Admin's full-page review (docs/comments, docs/comments/reference): the submission's design, its content, one comment per
 * slide (drafts live here only) and the decision. Reject sends every non-empty draft in one request; Approve sends none.
 */
export function ReviewPage({ jobId }: { jobId: string | null }) {
  const router = useRouter();
  const { success, error: toastError } = useToast();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<PreviewTab>("design");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // All feedback is client state only (gone on leave or reload) and travels in one request on Reject.
  // targetId -> the slide's unsent Design comment
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // the picked areas, for the whole submission
  const [categories, setCategories] = useState<ReviewCategory[]>([]);
  const [general, setGeneral] = useState("");
  // the Content title / Caption the Admin typed (a key exists once the field is touched)
  const [edits, setEdits] = useState<TextSuggestions>({});
  const [problem, setProblem] = useState<ReviewProblem | null>(null);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [saving, setSaving] = useState<"approve" | "reject" | null>(null);
  const [done, setDone] = useState<"approved" | "rejected" | null>(null);
  const [focus, setFocus] = useState<{ field: ReviewField; tick: number }>({ field: "comment", tick: 0 });
  const categoryRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const generalRef = useRef<HTMLTextAreaElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!jobId) return;
    let live = true;
    setLoad({ kind: "loading" });
    fetchReviewPage(jobId).then(
      (page) => { if (live) setLoad({ kind: "ready", page }); },
      (e: unknown) => {
        if (!live) return;
        const status = (e as { status?: number } | null)?.status;
        setLoad(status === 403 ? { kind: "forbidden" } : status === 404 ? { kind: "notFound" } : status === 409 ? { kind: "notPending" } : { kind: "failed", message: messageOf(e) });
      },
    );
    return () => { live = false; };
  }, [jobId, attempt]);

  const page = load.kind === "ready" ? load.page : null;

  // A resubmission also reads what the earlier rejected submissions said (read-only); a failure keeps the plain note of the card
  const [history, setHistory] = useState<PreviousRejectionRecord[] | null>(null);
  useEffect(() => {
    setHistory(null);
    if (!page?.submission.isResubmission) return;
    let live = true;
    loadPreviousRejections(page.post.id, page.submission.number).then((records) => { if (live) setHistory(records); }, () => {});
    return () => { live = false; };
  }, [page]);
  const slides = useMemo(() => (page ? slidesOf(page.targets) : []), [page]);
  const current = slides.find((s) => s.targetId === selectedId) ?? slides[0] ?? null;
  const draftKey = current?.targetId ?? NOTE_DRAFT;
  const text = drafts[draftKey] ?? "";
  const canDecide = Boolean(page?.canDecide);
  const content = page?.content ?? {};
  const feedback = { categories, drafts, general, edits };
  // Approve sends no feedback, so it is off while anything unsent is written, picked or changed (on any slide, hidden or not)
  const hasDraft = hasReviewDraft(feedback, content);
  const legacy = slides.length === 0;
  const textOn = categories.includes("text_data");
  const designOn = categories.includes("design");

  const touch = () => { setProblem(null); setDecisionError(null); };
  const toggleCategory = (category: ReviewCategory) => {
    setCategories((now) => REVIEW_CATEGORIES.filter((c) => (c === category ? !now.includes(c) : now.includes(c))));
    touch();
  };

  const select = useCallback((targetId: string) => { setSelectedId(targetId); setProblem(null); }, []);

  // ArrowLeft / ArrowRight walk the slides of the Design preview (never while typing)
  useEffect(() => {
    if (tab !== "design" || slides.length < 2 || !current) return;
    const at = slides.indexOf(current);
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
      if (e.key === "ArrowRight") select(slides[(at + 1) % slides.length].targetId);
      if (e.key === "ArrowLeft") select(slides[(at - 1 + slides.length) % slides.length].targetId);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab, slides, current, select]);

  // jump to the first field at fault (the slide itself is already selected by then)
  const fieldRefs = { categories: categoryRef, title: titleRef, text: textRef, general: generalRef, comment: commentRef };
  useEffect(() => {
    if (focus.tick > 0) fieldRefs[focus.field].current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request to focus should move the focus
  }, [focus.tick]);

  const show = (next: ReviewProblem) => {
    if (next.targetId) setSelectedId(next.targetId);
    setProblem(next);
    setFocus((f) => ({ field: next.field, tick: f.tick + 1 }));
  };

  function finish(result: "approved" | "rejected") {
    setDrafts({});
    setCategories([]);
    setGeneral("");
    setEdits({});
    setProblem(null);
    setDecisionError(null);
    setDone(result);
    router.push(takeReviewReturn(jobId ?? ""));
  }

  /** A refusal of the server: on its field when it has one, by the buttons when it is about the submission, else a toast. Drafts always stay. */
  function refused(e: unknown) {
    const code = reviewErrorCode(e);
    if (code === "INVALID_SUGGESTION") {
      const changed = changedSuggestions(content, edits);
      return show({ field: changed.title !== undefined || changed.text === undefined ? "title" : "text", message: messageOf(e), targetId: null });
    }
    if (code === "INVALID_TEXT") return show({ field: legacy || Object.values(drafts).some((d) => d.trim()) ? "comment" : "general", message: messageOf(e), targetId: null });
    if (code && FIELD_OF_CODE[code]) return show({ field: FIELD_OF_CODE[code], message: messageOf(e), targetId: null });
    if (code && DECISION_CODES.has(code)) return setDecisionError(messageOf(e));
    toastError(messageOf(e));
  }

  async function approve() {
    if (!page || !canDecide || saving || hasDraft) return;
    setSaving("approve");
    setDecisionError(null);
    try {
      await approveReview(page);
      success("Approved: the post is scheduled.");
      window.dispatchEvent(new CustomEvent("ph:post-scheduled"));
      finish("approved");
    } catch (e) {
      refused(e);
    } finally {
      setSaving(null);
    }
  }

  async function reject() {
    if (!page || !canDecide || saving) return;
    const found = rejectProblem(slides, content, feedback);
    if (found) return show(found);
    setSaving("reject");
    setDecisionError(null);
    try {
      if (legacy) await rejectJobWithNote(page.post.id, legacyNote(drafts));
      else await rejectJobWithComments(page.post.id, rejectBody(page.submission.id, slides, content, feedback));
      success("Rejected: sent back to the creator with your feedback.");
      finish("rejected");
    } catch (e) {
      refused(e); // the drafts stay: they can be sent again
    } finally {
      setSaving(null);
    }
  }

  const subtitle = page ? reviewSubtitle(page) : load.kind === "loading" && jobId ? "Loading the review…" : "";
  const locked = !canDecide || saving !== null;
  const commentError = problem?.field === "comment" ? problem.message : draftProblem(text);
  const onComment = (value: string) => { setDrafts((d) => ({ ...d, [draftKey]: value })); touch(); };

  return (
    // The shell clips its content, so the page scrolls inside this box
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader crumbs={[{ label: "Content workspace" }, { label: "Review" }]} title="Review" subtitle={subtitle} />

        {done ? (
          <Card><EmptyState size="compact" icon={<CheckCircle2Icon />} title={done === "approved" ? "Approved" : "Sent back to Marketing"} description="Taking you back…" /></Card>
        ) : !jobId ? (
          <Card><EmptyState size="compact" icon={<FileQuestionIcon />} title="No post to review" description="Open a post from My Task or the Content List." action={<Button asChild variant="secondary"><Link href="/tasks">Go to My Task</Link></Button>} /></Card>
        ) : load.kind === "loading" ? (
          <div aria-busy="true" aria-label="Loading the review" className="grid gap-4 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
            <Skeleton className="h-[38rem] rounded-2xl" />
            <div className="space-y-4">
              <Skeleton className="h-72 rounded-2xl" />
              <Skeleton className="h-60 rounded-2xl" />
            </div>
          </div>
        ) : load.kind === "forbidden" ? (
          <Card><EmptyState size="compact" icon={<LockIcon />} title="Only owners and admins can review posts" description="Ask an owner or an admin to approve or reject this post." action={<Button asChild variant="secondary"><Link href="/tasks">Go to My Task</Link></Button>} /></Card>
        ) : load.kind === "notFound" ? (
          <Card><EmptyState size="compact" icon={<SearchXIcon />} title="Post not found" description="It may have been deleted, or it is not in this workspace." action={<Button asChild variant="secondary"><Link href="/jobs">Open the Content List</Link></Button>} /></Card>
        ) : load.kind === "notPending" ? (
          <Card><EmptyState size="compact" icon={<CheckCircle2Icon />} title="This post is not waiting for review" description="It was already approved or sent back, or it was changed since." action={<Button asChild variant="secondary"><Link href={`/jobs?open=${encodeURIComponent(jobId)}`}>Open the post</Link></Button>} /></Card>
        ) : load.kind === "failed" ? (
          <InlineAlert tone="danger" title="Couldn't load the review">
            {load.message}{" "}
            <Button variant="link" size="sm" className="inline-flex h-auto p-0" onClick={() => setAttempt((n) => n + 1)}>
              <RefreshCwIcon /> Try again
            </Button>
          </InlineAlert>
        ) : page ? (
          <>
            {!canDecide && (
              <InlineAlert tone="warning" role="status">This review is read-only here: it can't be approved or rejected. Reload the page to try again.</InlineAlert>
            )}
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] lg:items-start">
              <div className="flex min-w-0 flex-col gap-4">
                <ReviewPreviewCard page={page} slides={slides} selectedId={current?.targetId ?? null} onSelect={select} tab={tab} onTab={setTab} />
                {current && designOn && (
                  <ReviewDesignCommentCard
                    value={text}
                    error={commentError}
                    disabled={locked}
                    slideLabel={slides.length > 1 ? `${current.kind === "pdf_page" ? "Page" : "Slide"} ${slides.indexOf(current) + 1} of ${slides.length}` : undefined}
                    textareaRef={commentRef}
                    onChange={onComment}
                  />
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-4">
                {!legacy && <ReviewCategoryCard picked={categories} onToggle={toggleCategory} error={problem?.field === "categories" ? problem.message : null} disabled={locked} firstRef={categoryRef} />}
                <ReviewContentCard
                  page={page}
                  editable={textOn}
                  title={edits.title ?? page.content.title ?? ""}
                  text={edits.text ?? page.content.text ?? ""}
                  onTitle={(title) => { setEdits((e) => ({ ...e, title })); touch(); }}
                  onText={(value) => { setEdits((e) => ({ ...e, text: value })); touch(); }}
                  titleError={problem?.field === "title" ? problem.message : titleProblem(edits.title ?? "")}
                  textError={problem?.field === "text" ? problem.message : null}
                  disabled={locked}
                  titleRef={titleRef}
                  textRef={textRef}
                />
                {page.submission.isResubmission && (page.previousRejection || history?.length) ? (
                  <PreviousRejectionCard text={page.previousRejection?.text ?? null} records={history} />
                ) : null}
                {legacy ? (
                  <ReviewCommentCard value={text} error={commentError} disabled={locked} textareaRef={commentRef} onChange={onComment} />
                ) : (
                  <ReviewGeneralNoteCard
                    value={general}
                    error={problem?.field === "general" ? problem.message : generalProblem(general)}
                    disabled={locked}
                    textareaRef={generalRef}
                    onChange={(value) => { setGeneral(value); touch(); }}
                  />
                )}
              </div>
            </div>
            <Card className="flex-row flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <p className="type-body-r-s text-muted">Only Admin can approve or reject</p>
                {decisionError && <p role="alert" className="mt-1 type-body-r-xs text-red-600">{decisionError}</p>}
              </div>
              <div className="flex items-center gap-3">
                <Button type="button" variant="destructive-outline" disabled={!canDecide || saving !== null} onClick={reject}>
                  {saving === "reject" ? "Rejecting…" : "Reject"}
                </Button>
                <Button type="button" disabled={!canDecide || saving !== null || hasDraft} onClick={approve}>
                  {saving === "approve" ? "Approving…" : "Approve"}
                </Button>
              </div>
            </Card>
          </>
        ) : null}
      </div>
    </div>
  );
}
