"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { COPYWRITING_FIELD_MAX, COPYWRITING_MAX_SLIDES, withAddedSlide, withCopyField, type CopyField, type PostCopywriting } from "@/lib/copywriting";
import type { PostFormat } from "@/lib/post-editor";

type Props = {
  copywriting: PostCopywriting;
  format: PostFormat | "";
  /** Read only: nothing here can be changed (the post is locked for this person). */
  locked: boolean;
  onChange: (next: PostCopywriting) => void;
};

const LABEL = "type-body-sb-xs text-muted";

const FIELDS: { field: CopyField; label: string; hint: string; rows?: number }[] = [
  { field: "headline", label: "Headline", hint: "The big title on the slide." },
  { field: "body", label: "Body", hint: "The main text on the slide.", rows: 4 },
  { field: "description", label: "Description", hint: "A smaller line, such as a note or a call to action.", rows: 2 },
];

/**
 * The text ON the design, one entry per slide: a single image has one slide, a carousel as many as it needs (up to 20). Saved with the
 * post; Studio places it into the template's bound layers. Slides are never removed here, and a slide a single image does not show is
 * kept for when the format goes back to Carousel.
 */
export function CopywritingCard({ copywriting, format, locked, onChange }: Props) {
  const [picked, setPicked] = useState(0);
  const carousel = format === "carousel";
  const shown = carousel ? copywriting.slides.length : 1;
  const at = Math.min(picked, shown - 1);
  const slide = copywriting.slides[at];
  const canAdd = carousel && !locked && copywriting.slides.length < COPYWRITING_MAX_SLIDES;
  const addTitle = !carousel ? (format === "single" ? "Single image has one slide" : "Choose the Carousel format to add slides") : copywriting.slides.length >= COPYWRITING_MAX_SLIDES ? `A carousel has at most ${COPYWRITING_MAX_SLIDES} slides` : undefined;

  return (
    <Card className="gap-4 border-0 p-5" role="region" aria-labelledby="copywriting-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="copywriting-heading" className="type-body-sb-m text-fg">Copywriting per slide</h2>
        <p className="type-body-r-xs text-muted">{carousel ? `${copywriting.slides.length} ${copywriting.slides.length === 1 ? "slide" : "slides"}` : "One slide"}</p>
      </div>
      <p className="type-body-r-xs text-muted">
        The text that goes on the design. Studio places this copy into the template as written and, in the default copy mode, only shortens text that doesn&apos;t fit.
      </p>

      <div role="group" aria-label="Slides" className="flex flex-wrap items-center gap-2">
        {copywriting.slides.slice(0, shown).map((_, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={i === at}
            onClick={() => setPicked(i)}
            className={cn("chip", i === at && "chip-active")}
          >
            Slide {i + 1}
          </button>
        ))}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!canAdd}
          title={addTitle}
          onClick={() => {
            onChange(withAddedSlide(copywriting));
            setPicked(copywriting.slides.length);
          }}
        >
          <PlusIcon /> Add Slide
        </Button>
      </div>

      <fieldset disabled={locked} aria-label={`Slide ${at + 1}`} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
        {FIELDS.map(({ field, label, hint, rows }) => {
          const value = slide[field];
          const id = `copywriting-${field}`;
          const Control = rows ? Textarea : Input;
          return (
            <div key={field}>
              <label htmlFor={id} className={LABEL}>{label}</label>
              <Control
                id={id}
                value={value}
                maxLength={COPYWRITING_FIELD_MAX}
                {...(rows ? { rows } : {})}
                onChange={(e) => onChange(withCopyField(copywriting, at, field, e.target.value))}
                className={cn("mt-1.5", rows && "resize-y")}
                aria-describedby={`${id}-note`}
              />
              <p id={`${id}-note`} className="mt-1.5 flex flex-wrap items-center justify-between gap-x-3 type-body-r-xs text-muted">
                <span>{hint}</span>
                <span>{value.length === 1 ? "1 character" : `${value.length.toLocaleString("en-US")} characters`}</span>
              </p>
            </div>
          );
        })}
      </fieldset>
    </Card>
  );
}
