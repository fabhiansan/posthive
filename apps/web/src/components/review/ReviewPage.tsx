"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckCircle2Icon, FileQuestionIcon, LockIcon, RefreshCwIcon, SearchXIcon } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import {
  PreviousRejectionCard, ReviewCategoryCard, ReviewCommentCard, ReviewContentCard, ReviewDesignCommentsCard, ReviewGeneralNoteCard,
  type CommentFocusRequest,
} from "@/components/review/ReviewSideCards";
import { ReviewPreviewCard, type PreviewTab } from "@/components/review/ReviewPreviewCard";
import { loadPreviousRejections, type PreviousRejectionRecord } from "@/lib/previousRejections";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  NOTE_DRAFT, REVIEW_CATEGORIES, approveReview, canonicalCategories, changedSuggestions, createReviewDraft, deleteReviewDraft, draftFromServer, draftNeedsSave, draftProblem, fetchReviewPage,
  generalProblem, isSpatialDraft, legacyNote, newDraft, updateReviewDraft, withSaved, rejectBody, rejectJobWithComments, rejectJobWithNote, rejectProblem, reviewCommentItems, reviewErrorCode, reviewSubtitle, slidesOf, takeReviewReturn,
  titleProblem, type CommentDraft, type ReviewCategory, type ReviewField, type ReviewPage as ReviewPageData, type ReviewProblem, type TextSuggestions,
} from "@/lib/review";
import { hasFiniteAnchor, isValidAnchor } from "@/lib/spatialReview";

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

const DESIGN_LOCKED_TEXT = "Design stays selected while pinned design comments are here. Remove the pins to change it.";

type Load =
  | { kind: "loading" }
  | { kind: "ready"; page: ReviewPageData }
  | { kind: "forbidden" | "notFound" | "notPending" }
  | { kind: "failed"; message: string };

const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/**
 * The Admin's full-page review (docs/comments, docs/comments/reference): the submission's design, its content, unsent
 * feedback drafts (drafts live here only) and the decision. Reject sends every non-empty draft in one request; Approve
 * sends none and discards the local drafts on success.
 */
export function ReviewPage({ jobId }: { jobId: string | null }) {
  const router = useRouter();
  const { success, error: toastError } = useToast();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<PreviewTab>("design");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // All feedback is client state only (gone on leave or reload) and travels in one request on Reject.
  // Every unsent Design comment (and the legacy note under NOTE_DRAFT), in creation order: the single source for pins and list.
  const [drafts, setDrafts] = useState<CommentDraft[]>([]);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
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
  const [commentFocus, setCommentFocus] = useState<CommentFocusRequest>({ commentId: null, tick: 0 });
  const draftSeq = useRef(0);
  const busy = drafts.some((d) => d.save === "saving");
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
      (page) => {
        if (!live) return;
        // the comments the reviewers already saved on this submission come back with the page
        const saved = (page.drafts ?? []).map(draftFromServer);
        setDrafts(saved);
        if (saved.length > 0) setCategories((now) => canonicalCategories([...now, "design"]));
        setLoad({ kind: "ready", page });
      },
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
  const persisted = useMemo(() => page?.comments ?? [], [page]);
  const allComments = useMemo(() => reviewCommentItems(persisted, drafts), [persisted, drafts]);
  const current = slides.find((s) => s.targetId === selectedId) ?? slides[0] ?? null;
  const canDecide = Boolean(page?.canDecide);
  const locked = !canDecide || saving !== null;
  const content = page?.content ?? {};
  const feedback = { categories, drafts, general, edits };
  const legacy = slides.length === 0;
  const textOn = categories.includes("text_data");
  const designOn = categories.includes("design");
  const hasSpatial = drafts.some(isSpatialDraft) || persisted.some((c) => hasFiniteAnchor(c.anchorX, c.anchorY));

  // Pinned design comments (persisted or newly placed) keep Design selected; a pending page normally has none.
  useEffect(() => {
    if (!hasSpatial) return;
    setCategories((now) => (now.includes("design") ? now : canonicalCategories([...now, "design"])));
  }, [hasSpatial]);

  const touch = () => { setProblem(null); setDecisionError(null); };

  const newDraftId = () => `draft-${++draftSeq.current}`;

  const toggleCategory = (category: ReviewCategory) => {
    if (category === "design" && hasSpatial) return; // pinned design comments keep Design selected
    setCategories((now) => REVIEW_CATEGORIES.filter((c) => (c === category ? !now.includes(c) : now.includes(c))));
    touch();
  };

  const select = useCallback((targetId: string) => {
    setSelectedId(targetId);
    setPlacing(false);
    setSelectedCommentId(null);
    setProblem(null);
  }, []);

  const selectComment = useCallback((commentId: string) => {
    setSelectedCommentId(commentId);
    setCommentFocus((f) => ({ commentId, tick: f.tick + 1 }));
  }, []);

  // Escape cancels placement; switching to Platform Preview, non-image target or read-only also disarms it
  useEffect(() => {
    if (!placing) return;
    function onKey(e: KeyboardEvent) { if (e.key === "Escape" && !e.defaultPrevented) setPlacing(false); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [placing]);
  useEffect(() => {
    if (placing && (locked || tab !== "design" || !current || current.kind !== "image")) setPlacing(false);
  }, [placing, locked, tab, current]);

  function togglePlacing() {
    if (locked || tab !== "design" || !current || current.kind !== "image") return;
    setPlacing((p) => !p);
    setProblem(null);
  }

  function changeTab(next: PreviewTab) {
    setTab(next);
    if (next !== "design") setPlacing(false);
  }

  function addDraft(targetId: string, anchorX: number | null, anchorY: number | null) {
    const id = newDraftId();
    setDrafts((ds) => [...ds, newDraft(id, targetId, anchorX, anchorY)]);
    if (hasFiniteAnchor(anchorX, anchorY)) setCategories((now) => canonicalCategories([...now, "design"]));
    setSelectedCommentId(id);
    setCommentFocus((f) => ({ commentId: id, tick: f.tick + 1 }));
    touch();
  }

  function addPlainDraft() {
    if (locked || !current) return;
    addDraft(current.targetId, null, null);
  }

  function placeComment(targetId: string, anchorX: number, anchorY: number) {
    if (locked || !current || current.targetId !== targetId || current.kind !== "image" || !isValidAnchor(anchorX, anchorY)) return;
    addDraft(targetId, anchorX, anchorY);
    setPlacing(false);
  }

  function changeDraftBody(draftId: string, body: string) {
    // typing after a failed save is a new unsaved change: the failure is stale
    setDrafts((ds) => ds.map((d) => (d.id === draftId ? (d.save === "failed" ? { ...d, body, save: undefined, error: undefined } : { ...d, body }) : d)));
    touch();
  }

  const patchDraft = (draftId: string, patch: Partial<CommentDraft>) => setDrafts((ds) => ds.map((d) => (d.id === draftId ? { ...d, ...patch } : d)));

  // One request per comment at a time: a second click (or Reject) while one runs shares its result.
  const inFlight = useRef(new Map<string, Promise<CommentDraft>>());

  /** Stores one comment on the server (a new one, or a change with the version it was read at). Throws after marking it failed with the server's words. */
  function saveDraft(d: CommentDraft): Promise<CommentDraft> {
    if (!page) return Promise.resolve(d);
    const running = inFlight.current.get(d.id);
    if (running) return running;
    const send = async () => {
      patchDraft(d.id, { save: "saving", error: undefined });
      const text = { body: d.body.trim(), anchorX: d.anchorX, anchorY: d.anchorY };
      try {
        const { draft } = d.serverId
          ? await updateReviewDraft(page.post.id, d.serverId, { submissionId: page.submission.id, version: d.version ?? 1, ...text })
          : await createReviewDraft(page.post.id, { submissionId: page.submission.id, targetId: d.targetId, clientKey: d.clientKey ?? d.id, ...text });
        setDrafts((ds) => ds.map((x) => (x.id === d.id ? withSaved(x, draft) : x)));
        return withSaved(d, draft);
      } catch (e) {
        patchDraft(d.id, { save: "failed", error: messageOf(e) });
        throw e;
      }
    };
    const run = send().finally(() => inFlight.current.delete(d.id)); // finally runs after the set below, even if send fails at once
    inFlight.current.set(d.id, run);
    return run;
  }

  /** Deletes a saved comment on the server; one that is already gone (404) counts as deleted. */
  async function dropSaved(d: CommentDraft): Promise<void> {
    if (!page || !d.serverId) return;
    patchDraft(d.id, { save: "saving", error: undefined });
    try {
      await deleteReviewDraft(page.post.id, d.serverId, page.submission.id);
    } catch (e) {
      if ((e as { status?: number } | null)?.status !== 404) {
        patchDraft(d.id, { save: "failed", error: messageOf(e) });
        throw e;
      }
    }
    // the server no longer holds it: back to a plain unsaved comment (matters when a later Reject step fails and it stays)
    patchDraft(d.id, { save: undefined, error: undefined, serverId: undefined, version: undefined, saved: undefined });
  }

  async function removeDraft(draftId: string) {
    const gone = drafts.find((d) => d.id === draftId);
    if (gone?.serverId) {
      try { await dropSaved(gone); } catch { return; } // it stays, marked failed
    }
    const targetIdOf = gone?.targetId ?? null;
    const onTarget = targetIdOf ? drafts.filter((d) => d.targetId === targetIdOf) : [];
    const at = onTarget.findIndex((d) => d.id === draftId);
    const nextDraft = at >= 0 ? onTarget.slice(at + 1)[0] ?? null : null;
    setDrafts((ds) => ds.filter((d) => d.id !== draftId));
    setSelectedCommentId((sel) => (sel === draftId ? null : sel));
    setCommentFocus((f) => ({
      commentId: nextDraft?.id ?? null,
      tick: f.tick + 1,
      ...(nextDraft ? {} : { fallback: "add" as const }),
    }));
    touch();
  }

  function changeLegacyNote(value: string) {
    const id = newDraftId();
    setDrafts((ds) => {
      const found = ds.find((d) => d.targetId === NOTE_DRAFT);
      if (found) return ds.map((d) => (d.id === found.id ? { ...d, body: value } : d));
      return [...ds, { ...newDraft(id, NOTE_DRAFT, null, null), body: value }];
    });
    touch();
  }

  // jump to the first field at fault (the slide itself is already selected by then); the Design comments card handles its own focus
  const fieldRefs = { categories: categoryRef, title: titleRef, text: textRef, general: generalRef };
  useEffect(() => {
    if (focus.tick === 0) return;
    if (focus.field === "comment") {
      if (legacy) commentRef.current?.focus();
      return;
    }
    fieldRefs[focus.field].current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new request to focus should move the focus
  }, [focus.tick]);

  const show = (next: ReviewProblem) => {
    if (next.targetId) setSelectedId(next.targetId);
    setProblem(next);
    setFocus((f) => ({ field: next.field, tick: f.tick + 1 }));
    if (next.field === "comment" && !legacy) {
      const onTarget = drafts.filter((d) => d.targetId === (next.targetId ?? current?.targetId ?? ""));
      const selectedDraft = selectedCommentId && onTarget.some((d) => d.id === selectedCommentId) ? selectedCommentId : null;
      setCommentFocus((f) => ({ commentId: next.draftId ?? selectedDraft ?? null, tick: f.tick + 1 }));
    }
  };

  function finish(result: "approved" | "rejected") {
    setDrafts([]);
    setSelectedCommentId(null);
    setSelectedId(null);
    setPlacing(false);
    setCommentFocus({ commentId: null, tick: 0 });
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
    if (code === "INVALID_TEXT") return show({ field: legacy || drafts.some((d) => isSpatialDraft(d) || d.body.trim() !== "") ? "comment" : "general", message: messageOf(e), targetId: null });
    if (code && FIELD_OF_CODE[code]) return show({ field: FIELD_OF_CODE[code], message: messageOf(e), targetId: null });
    if (code && DECISION_CODES.has(code)) return setDecisionError(messageOf(e));
    toastError(messageOf(e));
  }

  async function approve() {
    if (!page || !canDecide || saving) return;
    setSaving("approve");
    setDecisionError(null);
    try {
      await approveReview(page);
      success("Approved: the post is scheduled.");
      window.dispatchEvent(new CustomEvent("ph:post-scheduled"));
      finish("approved"); // Approve discards all local, unsubmitted feedback drafts.
    } catch (e) {
      refused(e); // unsent drafts stay on a failed approval, like a failed Reject
    } finally {
      setSaving(null);
    }
  }

  async function reject() {
    if (!page || !canDecide || saving || busy) return;
    const found = rejectProblem(slides, content, feedback);
    if (found) return show(found);
    setSaving("reject");
    setDecisionError(null);
    try {
      let sending = drafts;
      if (!legacy) {
        // Every comment is stored first (each shows its own result); one that fails stops the Reject and nothing typed is lost.
        const results = await Promise.allSettled(drafts.map(async (d): Promise<CommentDraft | null> => {
          if (d.serverId && d.targetId !== NOTE_DRAFT && d.body.trim() === "") { await dropSaved(d); return null; } // cleared: nothing to send
          return draftNeedsSave(d) ? saveDraft(d) : d;
        }));
        if (results.some((r) => r.status === "rejected")) return setDecisionError("Some comments could not be saved. Fix them and try again; nothing was rejected.");
        sending = results.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
        setDrafts((ds) => ds.filter((d) => !(d.serverId && d.targetId !== NOTE_DRAFT && d.body.trim() === "")));
      }
      if (legacy) await rejectJobWithNote(page.post.id, legacyNote(drafts));
      else await rejectJobWithComments(page.post.id, rejectBody(page.submission.id, slides, content, { ...feedback, drafts: sending }));
      success("Rejected: sent back to the creator with your feedback.");
      finish("rejected");
    } catch (e) {
      refused(e); // the drafts stay: they can be sent again
    } finally {
      setSaving(null);
    }
  }

  const subtitle = page ? reviewSubtitle(page) : load.kind === "loading" && jobId ? "Loading the review…" : "";
  const legacyDraft = drafts.find((d) => d.targetId === NOTE_DRAFT);
  const legacyRaw = legacyDraft?.body ?? "";
  const legacyError = problem?.field === "comment" ? problem.message : draftProblem(legacyRaw);
  const targetId = current?.targetId ?? null;
  const targetDrafts = targetId ? drafts.filter((d) => d.targetId === targetId) : [];
  const liveLong = targetDrafts.map((d) => ({ d, message: draftProblem(d.body) })).find((x) => x.message) ?? null;
  const commentError = problem?.field === "comment" ? problem.message : liveLong?.message ?? null;
  const selectedOnTarget = selectedCommentId && targetDrafts.some((d) => d.id === selectedCommentId) ? selectedCommentId : null;
  const errorCommentId =
    problem?.field === "comment"
      ? problem.draftId ?? selectedOnTarget ?? targetDrafts[0]?.id ?? null
      : liveLong?.d.id ?? null;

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
                <ReviewPreviewCard
                  page={page}
                  slides={slides}
                  selectedId={current?.targetId ?? null}
                  onSelect={select}
                  tab={tab}
                  onTab={changeTab}
                  comments={allComments}
                  selectedCommentId={selectedCommentId}
                  onSelectComment={selectComment}
                  placing={placing}
                  onTogglePlacing={togglePlacing}
                  onPlace={placeComment}
                  placementDisabled={locked}
                  onImageError={() => setPlacing(false)}
                />
                {current && designOn && (
                  <ReviewDesignCommentsCard
                    targetId={current.targetId}
                    comments={allComments}
                    selectedCommentId={selectedCommentId}
                    onSelectComment={selectComment}
                    onDraftChange={changeDraftBody}
                    onRemoveDraft={removeDraft}
                    onSaveDraft={(draftId) => { const d = drafts.find((x) => x.id === draftId); if (d) saveDraft(d).catch(() => {}); }}
                    onAddPlain={addPlainDraft}
                    error={commentError}
                    errorCommentId={errorCommentId}
                    disabled={locked}
                    slideLabel={slides.length > 1 ? `${current.kind === "pdf_page" ? "Page" : "Slide"} ${slides.indexOf(current) + 1} of ${slides.length}` : undefined}
                    focusRequest={commentFocus}
                  />
                )}
              </div>
              <div className="flex min-w-0 flex-col gap-4">
                {!legacy && (
                  <ReviewCategoryCard
                    picked={categories}
                    onToggle={toggleCategory}
                    error={problem?.field === "categories" ? problem.message : null}
                    disabled={locked}
                    firstRef={categoryRef}
                    lockedReasons={hasSpatial ? { design: DESIGN_LOCKED_TEXT } : undefined}
                  />
                )}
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
                  <ReviewCommentCard value={legacyRaw} error={legacyError} disabled={locked} textareaRef={commentRef} onChange={changeLegacyNote} />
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
                <Button type="button" variant="destructive-outline" disabled={!canDecide || saving !== null || busy} onClick={reject}>
                  {saving === "reject" ? "Rejecting…" : "Reject"}
                </Button>
                <Button type="button" disabled={!canDecide || saving !== null} onClick={approve}>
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
