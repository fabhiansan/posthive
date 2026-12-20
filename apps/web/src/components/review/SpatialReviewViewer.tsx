"use client";

// The shared spatial review viewer (docs/comments/03): displays one review submission target (image, video or PDF page)
// with pins for anchored comments and optional authoring placement. Callers supply the layout/card wrapper; the viewer
// knows nothing about Canvas or where the image came from.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ImageOffIcon } from "lucide-react";
import { SlideStage } from "@/components/review/SlideStage";
import { SlideStrip } from "@/components/review/SlideStrip";
import { assetUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { ReviewSlide } from "@/lib/review";
import {
  clamp01, clientPointToAnchor, containFitPercent, numberedPins, spatialPositionLabel, type SpatialSize,
} from "@/lib/spatialReview";

/** The minimal comment shape pins read: existing comments, drafts and revision comments all fit. */
export interface SpatialViewerComment {
  id: string;
  targetId: string;
  anchorX?: number | null;
  anchorY?: number | null;
  body?: string;
  authorName?: string | null;
}

export interface SpatialReviewViewerProps {
  slides: readonly ReviewSlide[];
  selectedId: string | null;
  onSelect: (targetId: string) => void;
  comments: readonly SpatialViewerComment[];
  selectedCommentId?: string | null;
  onSelectComment?: (commentId: string) => void;
  /** Authoring placement mode: armed by the caller; a click inside image content places a pin and leaves the caller to disarm it. */
  placing?: boolean;
  onPlace?: (targetId: string, anchorX: number, anchorY: number) => void;
  /** The current image failed to load (lets the caller disarm placement/help). */
  onImageError?: () => void;
}

function ImageStage({ slide, total, pins, selectedCommentId, onSelectComment, placing, onPlace, onImageError }: {
  slide: ReviewSlide;
  total: number;
  pins: Array<{ comment: SpatialViewerComment; pin: number }>;
  selectedCommentId: string | null | undefined;
  onSelectComment?: (commentId: string) => void;
  placing: boolean;
  onPlace?: (targetId: string, anchorX: number, anchorY: number) => void;
  onImageError?: () => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<SpatialSize>({ width: 0, height: 0 });
  const [natural, setNatural] = useState<SpatialSize | null>(null);
  const [failed, setFailed] = useState(false);
  const [cursor, setCursor] = useState({ anchorX: 0.5, anchorY: 0.5 });

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setStageSize((prev) => (prev.width === rect.width && prev.height === rect.height ? prev : { width: rect.width, height: rect.height }));
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const intrinsic: SpatialSize | null =
    natural && natural.width > 0 && natural.height > 0
      ? natural
      : slide.width && slide.height && slide.width > 0 && slide.height > 0
        ? { width: slide.width, height: slide.height }
        : null;
  const content = containFitPercent(stageSize, intrinsic);
  const position = spatialPositionLabel(slide, total);
  const overlay = (pins.length > 0 || placing) && content.width > 0 && content.height > 0;

  useEffect(() => {
    if (placing) setCursor({ anchorX: 0.5, anchorY: 0.5 });
  }, [placing]);

  // When placement is armed, focus the placement surface so arrow keys / Enter work immediately.
  useEffect(() => {
    if (placing && overlay && !failed) overlayRef.current?.focus();
  }, [placing, overlay, failed]);

  function onClick(e: React.MouseEvent<HTMLDivElement>) {
    if (!placing || !onPlace) return;
    const anchor = clientPointToAnchor({ x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect());
    if (!anchor) return;
    onPlace(slide.targetId, anchor.anchorX, anchor.anchorY);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!placing || !onPlace) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const step = 0.05;
      setCursor((prev) => ({
        anchorX: clamp01(prev.anchorX + (e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0)),
        anchorY: clamp01(prev.anchorY + (e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0)),
      }));
      return;
    }
    if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      onPlace(slide.targetId, cursor.anchorX, cursor.anchorY);
    }
  }

  if (failed) {
    return (
      <div role="img" aria-label="This image could not be loaded" className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-2 text-muted">
        <ImageOffIcon aria-hidden="true" className="size-8" />
        <p className="type-body-r-s">This image could not be loaded.</p>
      </div>
    );
  }

  return (
    <div ref={stageRef} data-spatial-stage="" className="relative flex min-h-0 w-full flex-1 items-center justify-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={assetUrl(slide.mediaUrl)}
        alt={total > 1 ? `Slide ${slide.position} of ${total}` : "Design"}
        draggable={false}
        onLoad={(e) => {
          const img = e.currentTarget;
          if (img.naturalWidth > 0 && img.naturalHeight > 0) setNatural({ width: img.naturalWidth, height: img.naturalHeight });
        }}
        onError={() => {
          if (!failed) setFailed(true);
          onImageError?.();
        }}
        className="h-full w-full select-none object-contain"
      />
      {overlay && (
        <div
          ref={overlayRef}
          role="group"
          tabIndex={placing ? 0 : undefined}
          aria-label={
            placing
              ? `Place a pin on ${position}: click the image, or use arrow keys and Enter to place a pin; Escape cancels.`
              : `Pins on ${position}`
          }
          data-spatial-overlay=""
          onClick={placing ? onClick : undefined}
          onKeyDown={placing ? onKeyDown : undefined}
          style={{
            "--content-left": `${content.left}%`,
            "--content-top": `${content.top}%`,
            "--content-width": `${content.width}%`,
            "--content-height": `${content.height}%`,
          } as React.CSSProperties}
          className={cn(
            "absolute left-(--content-left) top-(--content-top) h-(--content-height) w-(--content-width) outline-none",
            placing && "cursor-crosshair focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface",
          )}
        >
          {pins.map(({ comment, pin }) => {
            const selected = comment.id === selectedCommentId;
            const ax = clamp01(comment.anchorX as number);
            const ay = clamp01(comment.anchorY as number);
            const snippet = (comment.body ?? "").trim().slice(0, 60);
            const author = comment.authorName ? `, ${comment.authorName}` : "";
            const label = `Pin ${pin} of ${pins.length} on ${position}${author}: ${snippet || "New comment"}`;
            return (
              <button
                key={comment.id}
                type="button"
                aria-pressed={selected}
                aria-label={label}
                data-pin-number={pin}
                style={{ "--pin-x": `${ax * 100}%`, "--pin-y": `${ay * 100}%` } as React.CSSProperties}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectComment?.(comment.id);
                }}
                className={cn(
                  "absolute left-(--pin-x) top-(--pin-y) flex size-10 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 outline-none transition-transform focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface type-body-sb-xs",
                  selected
                    ? "z-20 scale-110 border-neutral-950 bg-brand-500 text-neutral-950"
                    : "z-10 border-white bg-neutral-900 text-white hover:bg-neutral-800",
                )}
              >
                {pin}
              </button>
            );
          })}
          {placing && (
            <div
              aria-hidden="true"
              data-placement-cursor=""
              style={{ "--cursor-x": `${cursor.anchorX * 100}%`, "--cursor-y": `${cursor.anchorY * 100}%` } as React.CSSProperties}
              className="pointer-events-none absolute left-(--cursor-x) top-(--cursor-y) z-30 size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-neutral-950 bg-brand-500 ring-2 ring-white"
            />
          )}
        </div>
      )}
    </div>
  );
}

/** The shared read-only/authoring spatial viewer: one current target with its image, pins, position and slide navigation. */
export function SpatialReviewViewer({
  slides, selectedId, onSelect, comments, selectedCommentId = null, onSelectComment, placing = false, onPlace, onImageError,
}: SpatialReviewViewerProps) {
  const current = slides.find((s) => s.targetId === selectedId) ?? slides[0] ?? null;

  // ArrowLeft / ArrowRight walk the targets (never while typing or on an interactive control)
  useEffect(() => {
    if (slides.length < 2 || !current) return;
    const at = slides.findIndex((s) => s.targetId === current.targetId);
    function onKey(e: KeyboardEvent) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest("input, textarea, select, button, a, [contenteditable='true'], [role='textbox']")) return;
      e.preventDefault();
      const step = e.key === "ArrowRight" ? 1 : -1;
      onSelect(slides[(at + step + slides.length) % slides.length].targetId);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [slides, current, onSelect]);

  const handleSelectComment = useCallback((commentId: string) => onSelectComment?.(commentId), [onSelectComment]);

  if (!current) return null;
  const imageTarget = current.kind === "image";
  const pins = imageTarget ? numberedPins(comments, current.targetId) : [];
  const canPlace = Boolean(placing && onPlace && imageTarget);

  return (
    <div className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-2">
      {imageTarget ? (
        <ImageStage
          key={current.targetId}
          slide={current}
          total={slides.length}
          pins={pins}
          selectedCommentId={selectedCommentId}
          onSelectComment={handleSelectComment}
          placing={canPlace}
          onPlace={canPlace ? onPlace : undefined}
          onImageError={onImageError}
        />
      ) : (
        <div className="flex min-h-0 w-full flex-1 items-center justify-center">
          <SlideStage key={current.targetId} slide={current} total={slides.length} />
        </div>
      )}
      {imageTarget && <p aria-live="polite" className="type-body-r-xs text-muted">{spatialPositionLabel(current, slides.length)}</p>}
      <SlideStrip slides={slides} selectedId={current.targetId} onSelect={onSelect} />
    </div>
  );
}
