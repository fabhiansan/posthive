"use client";

import { useMemo, type CSSProperties } from "react";
import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, Trash2Icon } from "lucide-react";
import type { CanvasDocument } from "posthive-canvas";
import { Button } from "@/components/ui/button";
import { editorFonts, ensureFonts, thumbBox } from "@/lib/canvas";
import { cn } from "@/lib/cn";
import type { CanvasEngine } from "./useCanvasBootstrap";

interface SlideNavigatorProps {
  engine: CanvasEngine;
  /** The composed document of every slide, in order. */
  slides: CanvasDocument[];
  active: number;
  images: ReadonlyMap<string, HTMLImageElement>;
  max: number;
  onSelect(index: number): void;
  onAdd(): void;
  /** A designer's deck: delete the active slide (never below 2) and move it one place. Marketing's editor omits both. */
  onDelete?(): void;
  onMove?(by: -1 | 1): void;
}

/**
 * The bottom slide strip of a Carousel instance: position, ordered thumbnails and Add Slide. It is the only new
 * layout element; the toolbar, sidebars and stage stay exactly as they are. Thumbnails are read-only mini stages
 * with pointer events off, so a click selects the slide rather than starting a selection/pan on the thumbnail.
 */
export function SlideNavigator({ engine, slides, active, images, max, onSelect, onAdd, onDelete, onMove }: SlideNavigatorProps) {
  const { CanvasStage } = engine;
  const fonts = useMemo(() => editorFonts(), []);
  return (
    <div className="flex shrink-0 items-center gap-3 border-t border-border bg-surface px-3 py-2">
      <p className="shrink-0 type-body-r-xs text-muted" aria-live="polite">
        Slide <span className="type-body-sb-xs text-fg">{active + 1}</span> / {slides.length}
      </p>
      <ol className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto" aria-label="Slides">
        {slides.map((doc, i) => (
          <li key={i} className="shrink-0">
            <button
              type="button"
              aria-label={`Slide ${i + 1}`}
              aria-pressed={i === active}
              onClick={() => onSelect(i)}
              className={cn(
                "block overflow-hidden rounded-md border-2 bg-neutral-100 outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                i === active ? "border-brand-500 ring-1 ring-brand-500" : "border-border hover:border-neutral-300",
              )}
            >
              {/* The border sits on the button, so this host's content box is exactly the artboard at minimum zoom: nothing is cropped, any aspect keeps its ratio. */}
              <span
                className="block h-(--th) w-(--tw)"
                style={{ "--tw": `${thumbBox(doc, engine.MIN_ZOOM).width}px`, "--th": `${thumbBox(doc, engine.MIN_ZOOM).height}px` } as CSSProperties}
              >
                <CanvasStage
                  mode="readonly"
                  doc={doc}
                  selectedId={null}
                  images={images}
                  fonts={fonts}
                  loadFonts={ensureFonts}
                  onSelect={() => {}}
                  onChange={() => {}}
                  className="pointer-events-none size-full"
                />
              </span>
            </button>
          </li>
        ))}
      </ol>
      {onMove && (
        <>
          <Button variant="secondary" size="sm" onClick={() => onMove(-1)} disabled={active === 0} aria-label="Move slide left" title="Move this slide one place left">
            <ChevronLeftIcon />
          </Button>
          <Button variant="secondary" size="sm" onClick={() => onMove(1)} disabled={active === slides.length - 1} aria-label="Move slide right" title="Move this slide one place right">
            <ChevronRightIcon />
          </Button>
        </>
      )}
      {onDelete && (
        <Button variant="secondary" size="sm" onClick={onDelete} disabled={slides.length <= 2} aria-label="Delete slide" title={slides.length <= 2 ? "A carousel needs at least 2 slides." : "Delete this slide"}>
          <Trash2Icon />
        </Button>
      )}
      <Button variant="secondary" size="sm" onClick={onAdd} disabled={slides.length >= max} title={slides.length >= max ? `A carousel has at most ${max} slides.` : "Append a slide"}>
        <PlusIcon /> Add slide
      </Button>
    </div>
  );
}
