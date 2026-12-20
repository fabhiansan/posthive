"use client";

// Read-only Admin review pins over the current Canvas slide (docs/comments/03 §6): positions come from normalized
// anchors mapped through the live CanvasStage view to the artboard's CSS-pixel bounds. Nothing here edits or creates data.
import type { CSSProperties } from "react";
import type { CanvasStageView } from "posthive-canvas";
import { cn } from "@/lib/cn";
import type { StudioComment } from "./StudioComments";
import { anchorPointInCanvasView, slidePins } from "./studioSpatial";

export interface StudioCommentPinsProps {
  comments: readonly StudioComment[];
  /** The active slide's verified identity (null: unknown, never map by position). */
  slideId: string | null;
  doc: { width: number; height: number };
  slideNumber: number;
  view: CanvasStageView | null;
  selectedCommentId: string | null;
  onSelect(commentId: string): void;
  /** Hide only removes the overlay; the Comments list stays mounted and usable. */
  hidden?: boolean;
}

export function StudioCommentPins({ comments, slideId, doc, slideNumber, view, selectedCommentId, onSelect, hidden = false }: StudioCommentPinsProps) {
  if (hidden || !view || slideId === null) return null;
  const pins = slidePins(comments, slideId, doc);
  if (pins.length === 0) return null;

  return (
    <div data-studio-spatial-overlay="" className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
      {pins.map(({ comment, pin }) => {
        const point = anchorPointInCanvasView({ anchorX: comment.anchorX as number, anchorY: comment.anchorY as number }, doc, view);
        if (!point) return null;
        const selected = comment.id === selectedCommentId;
        const raw = comment.body.trim();
        const snippet = raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
        const label = `Pin ${pin} of ${pins.length} on Slide ${slideNumber}, ${comment.authorName}${snippet ? `: ${snippet}` : ""}`;
        return (
          <button
            key={comment.id}
            type="button"
            data-pin-number={pin}
            aria-pressed={selected}
            aria-label={label}
            style={{ "--pin-x": `${point.x}px`, "--pin-y": `${point.y}px` } as CSSProperties}
            onClick={() => onSelect(comment.id)}
            className={cn(
              "pointer-events-auto absolute left-(--pin-x) top-(--pin-y) flex size-10 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 outline-none transition-[transform,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface type-body-sb-xs",
              selected
                ? "z-30 scale-110 border-neutral-950 bg-brand-500 text-neutral-950"
                : "z-10 border-white bg-neutral-900 text-white hover:z-20 hover:scale-105 hover:bg-neutral-700 focus-visible:z-20",
            )}
          >
            {pin}
          </button>
        );
      })}
    </div>
  );
}
