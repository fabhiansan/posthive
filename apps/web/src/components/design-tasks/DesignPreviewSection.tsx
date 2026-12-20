"use client";

import { useMemo, useState } from "react";
import { DesignCommentsCard } from "@/components/revision/AdminCommentCard";
import { SpatialReviewViewer } from "@/components/review/SpatialReviewViewer";
import type { TaskPreview } from "@/lib/design-tasks";
import { revisionComments } from "@/lib/revision";
import { slideCaption, slidesOf } from "@/lib/review";

/**
 * "Preview Design": the design the Admin sent back (exact submission and targets), read-only for the designer: pins are
 * selectable and synced with the list of the comments on the current slide. Nothing here creates, moves or edits a pin.
 */
export function DesignPreviewSection({ preview }: { preview: TaskPreview | null | undefined }) {
  const slides = useMemo(() => slidesOf(preview?.targets ?? []), [preview]);
  const comments = useMemo(() => revisionComments(preview ?? null), [preview]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ commentId: string | null; tick: number }>({ commentId: null, tick: 0 });
  const current = slides.find((s) => s.targetId === selectedId) ?? slides[0] ?? null;

  function selectSlide(targetId: string) {
    setSelectedId(targetId);
    setSelectedCommentId(null);
  }

  function selectComment(commentId: string) {
    setSelectedCommentId(commentId);
    const comment = comments.find((c) => c.id === commentId);
    if (comment && comment.targetId !== current?.targetId) setSelectedId(comment.targetId);
    setFocus((f) => ({ commentId, tick: f.tick + 1 }));
  }

  return (
    <section aria-labelledby="design-preview-heading" className="flex flex-col gap-3">
      <h3 id="design-preview-heading" className="type-body-sb-s text-fg">Preview Design</h3>
      {preview && current ? (
        <>
          <p className="type-body-r-xs text-muted">Reference only — the design Marketing sent for review (submission #{preview.number}). Pins are the Admin’s comments.</p>
          <div className="flex h-[22rem] items-center justify-center lg:h-[28rem]">
            <SpatialReviewViewer
              slides={slides}
              selectedId={current.targetId}
              onSelect={selectSlide}
              comments={comments}
              selectedCommentId={selectedCommentId}
              onSelectComment={selectComment}
            />
          </div>
          {slideCaption(current, slides.length) && <p className="type-body-r-xs text-muted">{slideCaption(current, slides.length)}</p>}
          <DesignCommentsCard
            comments={comments}
            targetId={current.targetId}
            slideLabel={slides.length > 1 ? `${current.kind === "pdf_page" ? "Page" : "Slide"} ${slides.indexOf(current) + 1} of ${slides.length}` : ""}
            selectedCommentId={selectedCommentId}
            onSelectComment={selectComment}
            focusRequest={focus}
          />
        </>
      ) : (
        <p className="rounded-xl bg-bg px-4 py-3 type-body-r-s text-muted">No submitted design preview yet.</p>
      )}
    </section>
  );
}
