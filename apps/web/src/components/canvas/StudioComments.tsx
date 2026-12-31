"use client";

import { useEffect, useRef, useState } from "react";
import type { RevisionStudioLink } from "@/lib/canvas";
import { cn } from "@/lib/cn";
import { fetchJob } from "@/lib/jobActions";
import { revisionCategories, revisionGeneralNote, revisionSuggestions } from "@/lib/revision";
import { canonicalCategories, fetchSubmissionReview, type ReviewCategory, type ReviewComment, type ReviewTargetKind } from "@/lib/review";
import type { SpatialSize } from "@/lib/spatialReview";
import { pinUnavailableLabel, slidePins } from "./studioSpatial";

/** What the Studio shows of the Admin's last "changes requested" answer on a post. Read only. */
export type StudioFeedback =
  | { state: "loading" }
  | { state: "error" }
  | { state: "none" }
  | { state: "ready"; note: string | null; comments: StudioComment[] };

/** A comment with the verified Canvas slide and image metadata of its review target (slideId null: legacy or unverified). */
export type StudioComment = ReviewComment & {
  slideId: string | null;
  targetKind?: ReviewTargetKind | null;
  targetWidth?: number | null;
  targetHeight?: number | null;
};

/** A comment is shown once whatever the page repeats (its id is the identity; the first one wins). */
const uniqueById = <T extends { id: string }>(items: readonly T[]): T[] => {
  const seen = new Set<string>();
  return items.filter((i) => !seen.has(i.id) && !!seen.add(i.id));
};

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
  for (const c of uniqueById(comments)) {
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
export function useStudioFeedback(postId: string | null, revisionStudio?: RevisionStudioLink | null): { feedback: StudioFeedback; retry(): void } {
  const [feedback, setFeedback] = useState<StudioFeedback>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  // A revision Studio (direct upload) is tied to ONE submission and maps its targets itself; metadata of another post is ignored.
  const link = postId && revisionStudio?.postJobId === postId ? revisionStudio : null;
  const linkRef = useRef(link);
  linkRef.current = link;
  const linkKey = link ? JSON.stringify([link.submissionId, link.slideByTargetId]) : "";
  useEffect(() => {
    if (!postId) return;
    let live = true;
    const pinned = linkRef.current;
    setFeedback({ state: "loading" });
    (async () => {
      const job = await fetchJob(postId);
      const sent = pinned ? { id: pinned.submissionId } : job.submissions?.find((s) => s.status === "changes_requested"); // newest first
      if (!sent) {
        // An older rejection has no submission to read: its one note is all there is.
        return job.approvalStatus === "rejected" && job.reviewNote?.trim() ? { state: "ready", note: job.reviewNote, comments: [] } : { state: "none" };
      }
      const page = await fetchSubmissionReview(postId, sent.id);
      // The slide identity and image metadata live on the target, not the comment (a missing or unknown target is "unverified").
      const targetOf = new Map((page.targets ?? []).map((t) => [t.id, t]));
      // The same note rule as the Revision page: a structured rejection shows only its general note, a legacy generated roll-up none.
      const note = revisionGeneralNote(job, page, { comments: uniqueById(page.comments).length, suggestions: Object.keys(revisionSuggestions(page)).length, categories: revisionCategories(page).length });
      return {
        state: "ready",
        note: note?.body ?? null,
        comments: uniqueById(page.comments).map((c) => {
          const target = targetOf.get(c.targetId);
          return { ...c, slideId: (pinned ? pinned.slideByTargetId[c.targetId] : target?.slideId) ?? null, targetKind: target?.kind ?? null, targetWidth: target?.width ?? null, targetHeight: target?.height ?? null };
        }),
      };
    })().then(
      (next) => live && setFeedback(next as StudioFeedback),
      (err: unknown) => live && setFeedback(missing(err) ? { state: "none" } : { state: "error" }),
    );
    return () => {
      live = false;
    };
  }, [postId, attempt, linkKey]);
  return { feedback, retry: () => setAttempt((n) => n + 1) };
}

/**
 * The Studio's Comments tab: ALL of the Admin's comments, grouped under `Slide N` (see `groupComments` for how a comment finds its
 * slide); the group of the slide on screen is marked, and a click on a group opens that slide. `slideIds` are the deck's slide
 * ids as they are now, `slideSizes` the current composed slide documents (for the pin/dimension check). Read only: no reply,
 * edit, delete or pin authoring; each comment is a button that selects it (and its pin when mapped).
 */
export function StudioComments({
  feedback,
  slideIds,
  slideSizes,
  activeSlide,
  onSelectSlide,
  onRetry,
  selectedCommentId = null,
  onSelectComment,
  focusCommentSignal = 0,
  handledFocusSignal = 0,
  onFocusHandled,
}: {
  feedback: StudioFeedback;
  slideIds: readonly string[];
  slideSizes?: readonly SpatialSize[];
  activeSlide: number;
  onSelectSlide(index: number): void;
  onRetry(): void;
  selectedCommentId?: string | null;
  onSelectComment?(commentId: string): void;
  focusCommentSignal?: number;
  /** The last pin-focus signal already handled by the host; avoids stealing focus when Comments is reopened manually. */
  handledFocusSignal?: number;
  onFocusHandled?(signal: number): void;
}) {
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());

  // Pin selection advances the signal: bring its comment into view and focus it (including after the narrow sheet mounts).
  useEffect(() => {
    if (!selectedCommentId || focusCommentSignal === handledFocusSignal) return;
    const el = itemRefs.current.get(selectedCommentId);
    if (!el) return;
    const focus = () => {
      el.scrollIntoView?.({ block: "nearest" });
      el.focus({ preventScroll: true });
    };
    focus();
    // A newly mounted dialog focuses its first control after child effects; re-assert focus once those settle.
    let live = true;
    const timer = setTimeout(() => {
      if (!live) return;
      focus();
      onFocusHandled?.(focusCommentSignal);
    }, 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [selectedCommentId, focusCommentSignal, handledFocusSignal, onFocusHandled]);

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
          const pinsById = index === null ? null : new Map(slidePins(group.comments, slideIds[index] ?? "", slideSizes?.[index]).map((p) => [p.comment.id, p.pin]));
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
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectSlide(index);
                  }}
                  className="cursor-pointer type-body-sb-s text-fg outline-none hover:text-brand-800 focus-visible:ring-2 focus-visible:ring-brand-800 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  {group.label}
                </button>
              )}
              <ul className="mt-2 flex flex-col gap-2">
                {group.comments.map((c) => {
                  const pin = pinsById?.get(c.id) ?? null;
                  const unavailable = index === null ? null : pinUnavailableLabel(c, slideSizes?.[index]);
                  const selected = c.id === selectedCommentId;
                  const categoryNames = canonicalCategories(c.categories).map((cat) => LABEL[cat]);
                  const label = [
                    pin !== null ? `Pin ${pin}, comment by ${c.authorName}: ${c.body}` : `Comment by ${c.authorName}: ${c.body}`,
                    unavailable,
                    categoryNames.length > 0 ? `Categories: ${categoryNames.join(", ")}` : null,
                  ]
                    .filter(Boolean)
                    .join("; ");
                  return (
                    <li key={c.id} className={cn("min-w-0 rounded-lg border bg-surface p-2.5 transition-colors", selected ? "border-brand-700 ring-1 ring-brand-700" : "border-border hover:border-neutral-300")}>
                      <button
                        type="button"
                        aria-pressed={selected}
                        aria-label={label}
                        ref={(el) => {
                          if (el) itemRefs.current.set(c.id, el);
                          else itemRefs.current.delete(c.id);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onSelectComment) onSelectComment(c.id);
                          else if (index !== null) onSelectSlide(index);
                        }}
                        className="block w-full min-w-0 cursor-pointer rounded-md text-left outline-none transition-colors hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                      >
                        <span className="flex flex-wrap items-center gap-1.5">
                          {pin !== null && (
                            <span className="rounded-full border border-neutral-900 bg-neutral-900 px-1.5 py-0.5 type-body-sb-xxs text-white">Pin {pin}</span>
                          )}
                          <span className="type-body-sb-xs text-fg">{c.authorName}</span>
                        </span>
                        <span className="mt-1 block whitespace-pre-wrap break-words type-body-r-s text-fg">{c.body}</span>
                        {unavailable && <span className="mt-1.5 block type-body-r-xs text-muted">{unavailable}</span>}
                        {categoryNames.length > 0 && (
                          <span role="list" aria-label="Categories" className="mt-2 flex flex-wrap gap-1.5">
                            {canonicalCategories(c.categories).map((cat) => (
                              <span key={cat} role="listitem" className="rounded-full border border-red-200 bg-red-50 px-2 py-0.5 type-body-sb-xxs text-red-600">
                                {LABEL[cat]}
                              </span>
                            ))}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
