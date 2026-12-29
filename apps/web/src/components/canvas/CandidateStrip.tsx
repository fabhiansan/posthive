"use client";

import { useMemo, type CSSProperties } from "react";
import type { CanvasDocument } from "posthive-canvas";
import { editorFonts, ensureFonts, thumbBox } from "@/lib/canvas";
import { cn } from "@/lib/cn";
import type { CanvasEngine } from "./useCanvasBootstrap";

export interface CandidateThumb {
  /** The variant's own number (1-based). */
  index: number;
  /** The slide on the stage as this candidate would make it; null when the candidate cannot be drawn on this design. */
  doc: CanvasDocument | null;
}

/**
 * Generate Design, Step 7: one thumbnail per candidate under the stage, drawn from the composed candidate design (its text, its photo and
 * that photo's crop), never from the saved one. Choosing one only changes which candidate the panel describes: it saves and changes nothing.
 * Thumbnails are read-only mini stages with pointer events off, like the slide navigator's.
 */
export function CandidateStrip({ engine, candidates, picked, slide, images, onPick }: { engine: CanvasEngine; candidates: CandidateThumb[]; picked: number; slide: number; images: ReadonlyMap<string, HTMLImageElement>; onPick(i: number): void }) {
  const { CanvasStage } = engine;
  const fonts = useMemo(() => editorFonts(), []);
  return (
    <div className="flex shrink-0 items-center gap-3 border-t border-border bg-surface px-3 py-2" data-testid="candidate-strip">
      <p className="shrink-0 type-body-r-xs text-muted">Compare variants · slide {slide}</p>
      <div role="group" aria-label="Variants" className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
        {candidates.map((c, i) => (
          <button
            key={c.index}
            type="button"
            aria-label={`Variant ${c.index}`}
            aria-pressed={i === picked}
            onClick={() => onPick(i)}
            className={cn(
              "flex shrink-0 flex-col items-center gap-1 rounded-md border-2 bg-neutral-100 p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
              i === picked ? "border-brand-500 ring-1 ring-brand-500" : "border-border hover:border-neutral-300",
            )}
          >
            {c.doc ? (
              <span className="block h-(--th) w-(--tw)" style={{ "--tw": `${thumbBox(c.doc, engine.MIN_ZOOM).width}px`, "--th": `${thumbBox(c.doc, engine.MIN_ZOOM).height}px` } as CSSProperties}>
                <CanvasStage mode="readonly" doc={c.doc} selectedId={null} images={images} fonts={fonts} loadFonts={ensureFonts} onSelect={() => {}} onChange={() => {}} className="pointer-events-none size-full" />
              </span>
            ) : (
              <span className="flex size-12 items-center justify-center type-body-r-xs text-muted">No preview</span>
            )}
            <span className="type-body-sb-xs text-fg">Variant {c.index}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
