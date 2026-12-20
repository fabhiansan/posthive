"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import { fetchJob } from "@/lib/jobActions";
import { revisionCategories, revisionGeneralNote, revisionSuggestions } from "@/lib/revision";
import { canonicalCategories, fetchSubmissionReview, type ReviewCategory, type ReviewComment } from "@/lib/review";

/** What the Studio shows of the Admin's last "changes requested" answer on a post. Read only. */
export type StudioFeedback =
  | { state: "loading" }
  | { state: "error" }
  | { state: "none" }
  | { state: "ready"; note: string | null; comments: StudioComment[] };

/** A comment with the verified Canvas slide of its review target (null: legacy, backfilled or not yet verified). */
export type StudioComment = ReviewComment & { slideId: string | null };

export interface CommentGroup {
  key: string;
  label: string;
  /** The slide it opens (0-based, in the deck as it is now); null for a removed slide and for a legacy group (nothing to open). */
  index: number | null;
  comments: StudioComment[];
}

/**
 * Groups the comments by the slide they belong to NOW. A comment whose target has a verified `slideId` is placed by that id, so a
 * reordered deck still shows it on the right slide; the target's old position is not used for it. A slide id that is no longer
 * in the deck was deleted: its comments stay in their own group under their old position, marked removed, and open nothing. A
 * target with no slide id (older submissions) is NEVER placed on a current slide: the deck's order when it was written cannot be
 * proven from an immutable snapshot, so its position may name a different slide now. Those comments stay visible in a read-only
 * "legacy" group of their own (never merged with a live or removed group, never active, opens nothing). Current slides come
 * first, in order; the others after, by position.
 */
export function groupComments(comments: readonly StudioComment[], slideIds: readonly string[]): CommentGroup[] {
  const live = new Map<number, CommentGroup>();
  const other = new Map<string, CommentGroup>();
  for (const c of comments) {
    const index = c.slideId === null ? -1 : slideIds.indexOf(c.slideId);
    if (index >= 0) {
      const group = live.get(index) ?? { key: `slide:${index}`, label: `Slide ${index + 1}`, index, comments: [] };
      group.comments.push(c);
      live.set(index, group);
    } else {
      const key = c.slideId === null ? `legacy:${c.position}` : `removed:${c.slideId}:${c.position}`;
      const label = c.slideId === null ? `Slide ${c.position} (legacy mapping unavailable)` : `Slide ${c.position} (removed)`;
      const group = other.get(key) ?? { key, label, index: null, comments: [] };
      group.comments.push(c);
      other.set(key, group);
    }
  }
  return [...[...live.values()].sort((a, b) => a.index! - b.index!), ...[...other.values()].sort((a, b) => a.comments[0].position - b.comments[0].position || Number(a.key.startsWith("legacy")) - Number(b.key.startsWith("legacy")))];
}

/** The Comments tab shows only for an actual Admin design comment (a note or suggestions alone do not count). */
export const hasDesignComments = (feedback: StudioFeedback) => feedback.state === "ready" && feedback.comments.length > 0;

const LABEL: Record<ReviewCategory, string> = { text_data: "Text / data", design: "Design" };

const missing = (err: unknown) => [403, 404].includes((err as { status?: number } | null)?.status ?? 0);

/**
 * Loads the newest changes-requested submission's comments of `postId` (nothing at all without a post). A 403/404 (not allowed,
 * gone) is "no feedback", quietly; any other failure is an error the tab can retry.
 */
export function useStudioFeedback(postId: string | null): { feedback: StudioFeedback; retry(): void } {
  const [feedback, setFeedback] = useState<StudioFeedback>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!postId) return;
    let live = true;
    setFeedback({ state: "loading" });
    (async () => {
      const job = await fetchJob(postId);
      const sent = job.submissions?.find((s) => s.status === "changes_requested"); // newest first
      if (!sent) {
        // An older rejection has no submission to read: its one note is all there is.
        return job.approvalStatus === "rejected" && job.reviewNote?.trim() ? { state: "ready", note: job.reviewNote, comments: [] } : { state: "none" };
      }
      const page = await fetchSubmissionReview(postId, sent.id);
      // The slide identity lives on the target, not the comment: look it up (a missing or unknown target is "unverified").
      const slideOf = new Map((page.targets ?? []).map((t) => [t.id, t.slideId ?? null]));
      // The same note rule as the Revision page: a structured rejection shows only its general note, a legacy generated roll-up none.
      const note = revisionGeneralNote(job, page, { comments: page.comments.length, suggestions: Object.keys(revisionSuggestions(page)).length, categories: revisionCategories(page).length });
      return { state: "ready", note: note?.body ?? null, comments: page.comments.map((c) => ({ ...c, slideId: slideOf.get(c.targetId) ?? null })) };
    })().then(
      (next) => live && setFeedback(next as StudioFeedback),
      (err: unknown) => live && setFeedback(missing(err) ? { state: "none" } : { state: "error" }),
    );
    return () => {
      live = false;
    };
  }, [postId, attempt]);
  return { feedback, retry: () => setAttempt((n) => n + 1) };
}

/**
 * The Studio's Comments tab: ALL of the Admin's comments, grouped under `Slide N` (see `groupComments` for how a comment finds its
 * slide); the group of the slide on screen is marked, and a click on a group opens that slide. `slideIds` are the deck's slide
 * ids as they are now. Read only: no reply, edit, delete or pin.
 */
export function StudioComments({ feedback, slideIds, activeSlide, onSelectSlide, onRetry }: { feedback: StudioFeedback; slideIds: readonly string[]; activeSlide: number; onSelectSlide(index: number): void; onRetry(): void }) {
  if (feedback.state === "loading") return <p className="p-4 type-body-r-s text-muted">Loading comments…</p>;
  if (feedback.state === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-4">
        <p className="type-body-r-s text-red-600">The comments could not be loaded.</p>
        <button type="button" className="btn-secondary" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  if (feedback.state === "none") return <p className="p-4 type-body-r-s text-muted">No feedback from the Admin on this post.</p>;
  const groups = groupComments(feedback.comments, slideIds);
  // The panel (the shell's tab content) scrolls vertically; nothing here may be wider than it.
  return (
    <div className="flex min-w-0 flex-col gap-3 p-4">
      {feedback.note && (
        <section aria-label="Admin note" className="rounded-xl border border-border bg-bg p-3">
          <p className="type-body-sb-xs text-muted">Admin note</p>
          <p className="mt-1 whitespace-pre-wrap break-words type-body-r-s text-fg">{feedback.note}</p>
        </section>
      )}
      {groups.length === 0 ? (
        <p className="type-body-r-s text-muted">No comments on any slide.</p>
      ) : (
        groups.map((group) => {
          const { index } = group;
          const active = index !== null && index === activeSlide;
          return (
            // A slide still in the design: the heading button is the keyboard way in, and a click anywhere in the group bubbles up
            // to here. A removed slide has nothing to open: it is plain text and never moves the Studio.
            <section
              key={group.key}
              aria-label={group.label}
              aria-current={active ? "true" : undefined}
              onClick={index === null ? undefined : () => onSelectSlide(index)}
              className={cn("min-w-0 rounded-xl border p-3", index !== null && "cursor-pointer", active ? "border-brand-400 bg-brand-100" : index === null ? "border-border bg-neutral-50" : "border-border bg-surface hover:bg-neutral-100")}
            >
              {index === null ? (
                <p className="type-body-sb-s text-muted">{group.label}</p>
              ) : (
                <button type="button" className="type-body-sb-s text-fg outline-none focus-visible:ring-2 focus-visible:ring-ring/40">
                  {group.label}
                </button>
              )}
              <ul className="mt-2 flex flex-col gap-2">
                {group.comments.map((c) => (
                    <li key={c.id} className="min-w-0 rounded-lg border border-border bg-surface p-2.5">
                      <p className="type-body-sb-xs text-fg">{c.authorName}</p>
                      <p className="mt-1 whitespace-pre-wrap break-words type-body-r-s text-fg">{c.body}</p>
                      {canonicalCategories(c.categories).length > 0 && (
                        <ul aria-label="Categories" className="mt-2 flex flex-wrap gap-1.5">
                          {canonicalCategories(c.categories).map((cat) => (
                            <li key={cat} className="rounded-full border border-red-200 bg-red-50 px-2 py-0.5 type-body-sb-xxs text-red-600">
                              {LABEL[cat]}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
