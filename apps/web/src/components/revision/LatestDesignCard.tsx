"use client";

import { SpatialReviewViewer } from "@/components/review/SpatialReviewViewer";
import { Card } from "@/components/ui/card";
import { latestDesignMeta, pathBadge, type RevisionComment, type RevisionData } from "@/lib/revision";
import { previewMeta, slideCaption, type ReviewSlide } from "@/lib/review";

/**
 * "Latest design": what it is right under the heading, then the design the Admin rejected at the Admin's preview size,
 * with the slide strip and read-only pins for the rejected submission's spatial comments. The selected slide is the
 * page's (the Design comments below follow it). Read-only, never a made-up size.
 */
export function LatestDesignCard({
  data, slides, selectedId, onSelect, comments, selectedCommentId, onSelectComment, replaced = false,
}: {
  data: RevisionData;
  slides: ReviewSlide[];
  selectedId: string | null;
  onSelect: (targetId: string) => void;
  comments: readonly RevisionComment[];
  selectedCommentId: string | null;
  onSelectComment: (commentId: string) => void;
  /** Marketing uploaded a new design (Change Design): `slides` are its files, with no pins; the rejected design is no longer shown. */
  replaced?: boolean;
}) {
  const { review, path } = data;
  const selected = slides.find((s) => s.targetId === selectedId) ?? slides[0] ?? null;
  const meta = replaced ? "Uploaded by you" : latestDesignMeta(data);
  const caption = selected ? slideCaption(selected, slides.length) : "";
  return (
    <Card className="gap-4 px-5">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="type-body-sb-m text-fg">Latest design</h2>
          {meta && <p className="type-body-r-xs text-muted">{meta}</p>}
        </div>
        {review && selected && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {!replaced && <p className="type-body-r-xs text-muted">{previewMeta(review)}</p>}
            {path && (
              <span className="rounded-md border border-green-200 bg-green-50 px-2 py-0.5 type-body-m-xs text-green-700">
                {pathBadge(path, data.directUpload)}
              </span>
            )}
          </div>
        )}
        {review && selected && (
          <p className="type-body-r-xs text-muted">
            {replaced ? "Your new design replaces the rejected one. It is still Revision Required until you submit for review." : "Reference only — comments apply to this rejected submission."}
          </p>
        )}
      </div>
      {review && selected ? (
        <>
          <div className="flex h-[26rem] items-center justify-center lg:h-[34rem]">
            <SpatialReviewViewer
              slides={slides}
              selectedId={selected.targetId}
              onSelect={onSelect}
              comments={comments}
              selectedCommentId={selectedCommentId}
              onSelectComment={onSelectComment}
            />
          </div>
          {caption && <p className="type-body-r-xs text-muted">{caption}</p>}
        </>
      ) : (
        <p className="type-body-r-s text-muted">No design was sent with the rejected submission.</p>
      )}
    </Card>
  );
}
