"use client";

import { cn } from "@/lib/cn";
import type { ReviewSlide } from "@/lib/review";

/** The numbered squares under the stage (1..N, the active one outlined). Not drawn for a single target. */
export function SlideStrip({ slides, selectedId, onSelect }: { slides: readonly ReviewSlide[]; selectedId: string; onSelect: (targetId: string) => void }) {
  if (slides.length < 2) return null;
  return (
    <div role="group" aria-label="Slides" className="flex flex-wrap justify-center gap-3">
      {slides.map((s, i) => (
        <button
          key={s.targetId}
          type="button"
          aria-label={`${s.kind === "pdf_page" ? "Page" : "Slide"} ${i + 1}`}
          aria-current={s.targetId === selectedId}
          onClick={() => onSelect(s.targetId)}
          className={cn(
            "flex size-11 cursor-pointer items-center justify-center rounded-lg border-2 bg-neutral-950 type-body-sb-s text-white outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            s.targetId === selectedId ? "border-brand-500" : "border-transparent"
          )}
        >
          {i + 1}
        </button>
      ))}
    </div>
  );
}
