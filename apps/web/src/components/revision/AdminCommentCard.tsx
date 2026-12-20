"use client";

import { useEffect, useRef } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { CATEGORY_LABEL, SUGGESTION_LABEL, type RevisionComment, type RevisionData } from "@/lib/revision";
import type { TextSuggestions } from "@/lib/review";
import { numberedPins } from "@/lib/spatialReview";

/** "Comment General / Note": the Admin's note for the whole post (the older note when the rejection has no general note). */
export function GeneralNoteCard({ note }: { note: RevisionData["generalNote"] }) {
  return (
    <Card className="gap-3 px-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="type-body-sb-m text-fg">Comment General / Note</h2>
        {note && <p className="type-body-r-xs text-muted">{note.authorName} · Admin</p>}
      </div>
      {note ? (
        <p className="whitespace-pre-wrap wrap-break-word type-body-r-m text-fg">“{note.body}”</p>
      ) : (
        <p className="type-body-r-s text-muted">The Admin did not leave a general note.</p>
      )}
    </Card>
  );
}

/** "Text / data suggestions": the title and caption the Admin proposed, in full. Only on a rejection that has some. */
export function SuggestionsCard({ suggestions }: { suggestions: TextSuggestions }) {
  const keys = (["title", "text"] as const).filter((k) => suggestions[k] !== undefined);
  if (keys.length === 0) return null;
  return (
    <Card className="gap-4 px-5">
      <h2 className="type-body-sb-m text-fg">Text / data suggestions</h2>
      <dl className="flex flex-col gap-3">
        {keys.map((key) => (
          <div key={key} className="rounded-lg border border-border bg-bg px-3 py-2">
            <dt className="type-body-r-xxs text-muted">{SUGGESTION_LABEL[key]}</dt>
            <dd className="whitespace-pre-wrap wrap-break-word type-body-r-m text-fg">{suggestions[key]}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

/** "Design comments": the Admin's comments on the slide that is selected above, read-only with pin selection. */
export function DesignCommentsCard({
  comments, targetId, slideLabel, selectedCommentId, onSelectComment, focusRequest,
}: {
  comments: readonly RevisionComment[];
  targetId: string | null;
  slideLabel: string;
  selectedCommentId: string | null;
  onSelectComment: (commentId: string) => void;
  focusRequest?: { commentId: string | null; tick: number } | null;
}) {
  const here = comments.filter((c) => c.targetId === targetId);
  const pinOf = new Map(numberedPins(comments, targetId ?? "").map(({ comment, pin }) => [comment.id, pin]));
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusTick = focusRequest?.tick ?? 0;
  useEffect(() => {
    if (!focusTick || !focusRequest?.commentId) return;
    const el = itemRefs.current.get(focusRequest.commentId);
    if (!el) return;
    el.focus();
    el.scrollIntoView?.({ block: "nearest" });
  }, [focusTick, focusRequest?.commentId]);
  return (
    <Card className="gap-4 px-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="type-body-sb-m text-fg">Design comments</h2>
        {slideLabel && <p className="type-body-r-xs text-muted">{slideLabel}</p>}
      </div>
      {comments.length === 0 ? (
        <p className="type-body-r-s text-muted">The Admin left no Design comments.</p>
      ) : here.length === 0 ? (
        <p className="type-body-r-s text-muted">No comments on this slide.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {here.map((c) => {
            const pin = pinOf.get(c.id);
            const selected = c.id === selectedCommentId;
            const itemLabel = pin ? `Pin ${pin}, comment by ${c.authorName}: ${c.body}` : `Comment by ${c.authorName}: ${c.body}`;
            return (
              <li
                key={c.id}
                aria-current={selected ? "true" : undefined}
                className={cn(
                  "rounded-lg border p-3",
                  selected ? "border-brand-700 bg-brand-100 ring-2 ring-brand-700 ring-offset-1 ring-offset-surface" : "border-border bg-bg",
                )}
              >
                <button
                  type="button"
                  ref={(el) => {
                    if (el) itemRefs.current.set(c.id, el);
                    else itemRefs.current.delete(c.id);
                  }}
                  aria-label={itemLabel}
                  aria-pressed={selected}
                  onClick={() => onSelectComment(c.id)}
                  className="flex w-full flex-col gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                >
                  <span className="flex flex-wrap items-center justify-between gap-3 type-body-r-xs text-muted">
                    <span className="flex items-center gap-2">
                      {pin ? (
                        <span aria-hidden="true" className={cn("inline-flex size-6 items-center justify-center rounded-full type-body-sb-xxs", selected ? "bg-brand-500 text-neutral-950" : "bg-neutral-900 text-white")}>
                          {pin}
                        </span>
                      ) : null}
                      <span>{pin ? `Pin ${pin}` : "Comment"}</span>
                      <span>{c.slide}</span>
                    </span>
                    <span>{c.authorName} · Admin</span>
                  </span>
                  <span className="whitespace-pre-wrap wrap-break-word type-body-r-m text-fg">“{c.body}”</span>
                </button>
                <ul aria-label="Revision category" className="mt-2 flex flex-wrap gap-2">
                  {(c.categories.length > 0 ? c.categories : (["design"] as const)).map((category) => (
                    <li key={category} className="rounded-md border border-red-200 bg-red-50 px-2 py-0.5 type-body-m-xs text-red-600">{CATEGORY_LABEL[category]}</li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
