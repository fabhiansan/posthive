import { useEffect, useMemo, useRef, useState } from "react";
import { LockIcon } from "lucide-react";
import { ContentTypeSelects, SelectChevron, type ContentType } from "@/components/ContentTypeSelects";
import { PlatformIcon } from "@/components/PlatformIcon";
import { Button } from "@/components/ui/button";
import type { Category } from "@/lib/contentTypes";
import { cn } from "@/lib/cn";
import { figmaLinkError } from "@/lib/figmaLink";
import { platformLabel } from "@/lib/platforms";
import { FORMATS, MAX_SLIDES, MIN_SLIDES, PLATFORMS } from "@/lib/template-library";
import { type TemplatePlatform } from "@/lib/templates";
import { CAPTION_MAX, mb } from "@/lib/template-upload";

export interface Info {
  type: ContentType;
  format: string;
  slides: string;
  platforms: TemplatePlatform[];
  cover: File | null;
  caption: string;
  link: string;
}

/**
 * The template information step: category (the name follows it), format, platforms, cover image, caption guideline and an
 * optional Figma link. A linked deck is a carousel with its own slide count. Everything is locked once the template exists.
 */
export function TemplateInfoStep({ info, onChange, taken, deckSlides, coverError, locked, onCoverFile, autoFormat = null }: {
  info: Info;
  onChange(next: Info): void;
  taken: Set<Category>;
  deckSlides: number | null;
  coverError: string | null;
  locked: boolean;
  onCoverFile(file: File | undefined): void;
  /** Figma imports only: the Content Format from the selected frame count (single: one frame, carousel: two or more); read-only. */
  autoFormat?: "single" | "carousel" | null;
}) {
  const [touched, setTouched] = useState(false);
  const coverRef = useRef<HTMLInputElement>(null);
  const objectUrl = useMemo(() => (info.cover ? URL.createObjectURL(info.cover) : null), [info.cover]);
  useEffect(() => () => { if (objectUrl) URL.revokeObjectURL(objectUrl); }, [objectUrl]);
  const linkProblem = info.link.trim() ? figmaLinkError(info.link) : null;
  const set = (patch: Partial<Info>) => onChange({ ...info, ...patch });
  const toggle = (p: TemplatePlatform) => set({ platforms: info.platforms.includes(p) ? info.platforms.filter((x) => x !== p) : [...info.platforms, p] });
  const format = autoFormat ?? (deckSlides !== null ? "carousel" : info.format);

  return (
    <fieldset disabled={locked} className="card flex min-w-0 flex-col gap-6 p-5">
      <legend className="sr-only">Template information</legend>
      <div className="flex items-baseline justify-between gap-3" aria-hidden>
        <h2 className="type-body-sb-m text-fg">A · Template information</h2>
        <p className="type-body-r-xs text-muted">Content category is required</p>
      </div>

      <section>
        <ContentTypeSelects idPrefix="upload" chevron pillar={info.type.pillar} category={info.type.category} onChange={(type) => set({ type })} takenCategories={taken} />
        <p className="mt-1.5 type-body-r-xs text-muted">The template is named after its category. Each category has one template.</p>
      </section>

      <section className="grid gap-3 sm:grid-cols-2">
        <label className="block" htmlFor="upload-format">
          <span className="type-body-sb-xs text-muted">Content format {autoFormat === null && <span className="type-body-r-xs">Optional</span>}</span>
          <SelectChevron>
            <select id="upload-format" value={format} disabled={deckSlides !== null || autoFormat !== null} onChange={(e) => set({ format: e.target.value })} className="field appearance-none pr-9">
              <option value="">No format yet</option>
              {FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
            </select>
          </SelectChevron>
          {autoFormat !== null && <p className="mt-1.5 type-body-r-xs text-muted">Set automatically from the selected Figma frames.</p>}
        </label>
        {deckSlides !== null ? (
          <div>
            <span className="type-body-sb-xs text-muted">Slides</span>
            <p className="field mt-1.5 flex items-center gap-2 bg-neutral-50" aria-label="Slides">{deckSlides}</p>
          </div>
        ) : format === "carousel" ? (
          <label className="block" htmlFor="upload-slides">
            <span className="type-body-sb-xs text-muted">Slides <span className="type-body-r-xs">{MIN_SLIDES} to {MAX_SLIDES}</span></span>
            <input id="upload-slides" type="number" inputMode="numeric" min={MIN_SLIDES} max={MAX_SLIDES} value={info.slides} onChange={(e) => set({ slides: e.target.value })} className="field mt-1.5" />
          </label>
        ) : null}
        {deckSlides !== null && (
          <p className="flex items-start gap-1.5 type-body-r-xs text-muted sm:col-span-2">
            <LockIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            The format is a carousel because the design has {deckSlides} slides. Its slide count follows the design.
          </p>
        )}
      </section>

      <section>
        <h2 className="type-body-sb-s text-fg">Publishing platforms <span className="type-body-r-xs text-muted">Optional</span></h2>
        <div className="mt-2 grid gap-3 sm:grid-cols-2" role="group" aria-label="Publishing platforms">
          {PLATFORMS.map((p) => {
            const on = info.platforms.includes(p);
            return (
              <label key={p} className={cn("flex cursor-pointer items-center gap-3 rounded-xl border bg-surface px-3.5 py-3 has-focus-visible:ring-2 has-focus-visible:ring-ring/40", on ? "border-brand-500 bg-brand-100" : "border-border")}>
                <input type="checkbox" checked={on} onChange={() => toggle(p)} className="size-4 accent-brand-600" />
                <PlatformIcon platform={p} size={24} />
                <span className="type-body-m-s text-fg">{platformLabel(p)}</span>
              </label>
            );
          })}
        </div>
      </section>

      <section>
        <h2 className="type-body-sb-s text-fg">Cover image <span className="type-body-r-xs text-muted">Optional, up to 10 MB</span></h2>
        <p className="mt-0.5 type-body-r-xs text-muted">Shown in the library and in Compose so Marketing recognises the layout. It is uploaded when you save.</p>
        <div className="mt-2 flex aspect-video w-full max-w-xs items-center justify-center overflow-hidden rounded-xl border border-border bg-neutral-50">
          {objectUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={objectUrl} alt="Cover preview" className="size-full object-contain" />
          ) : (
            <span className="type-body-r-xs text-muted">No cover image yet</span>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => coverRef.current?.click()}>{info.cover ? "Replace" : "Choose image"}</Button>
          {info.cover && (
            <>
              <span className="min-w-0 truncate type-body-r-xs text-fg">{info.cover.name} · {mb(info.cover.size)}</span>
              <Button variant="ghost" size="sm" onClick={() => set({ cover: null })}>Remove</Button>
            </>
          )}
        </div>
        <input ref={coverRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden aria-label="Cover image" onChange={(e) => { onCoverFile(e.target.files?.[0]); e.target.value = ""; }} />
        {coverError && <p role="alert" className="mt-1.5 type-body-r-xs text-red-600">{coverError}</p>}
      </section>

      <section>
        <label htmlFor="upload-caption" className="type-body-sb-s text-fg">Caption guideline <span className="type-body-r-xs text-muted">Optional</span></label>
        <p id="upload-caption-hint" className="mt-0.5 type-body-r-xs text-muted">How a caption for this kind of post should read. Marketing sees it next to the design; it is never copied into a post.</p>
        <textarea id="upload-caption" value={info.caption} maxLength={CAPTION_MAX} rows={4} onChange={(e) => set({ caption: e.target.value })} aria-describedby="upload-caption-hint upload-caption-count" className="field mt-1.5 resize-y" />
        <p id="upload-caption-count" className="mt-1 text-right type-body-r-xs text-muted">{info.caption.length} / {CAPTION_MAX}</p>
      </section>

      <section>
        <label htmlFor="upload-link" className="type-body-sb-s text-fg">Figma link <span className="type-body-r-xs text-muted">Optional</span></label>
        <p id="upload-link-hint" className="mt-0.5 type-body-r-xs text-muted">Link to the design in Figma, like figma.com/design/…</p>
        <input
          id="upload-link"
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://www.figma.com/design/…"
          value={info.link}
          onChange={(e) => set({ link: e.target.value.slice(0, 2048) })}
          onBlur={() => setTouched(true)}
          aria-invalid={touched && !!linkProblem}
          aria-describedby={touched && linkProblem ? "upload-link-error" : "upload-link-hint"}
          className={cn("field mt-1.5", touched && linkProblem && "border-red-200 bg-red-50")}
        />
        {touched && linkProblem && <p id="upload-link-error" className="mt-1.5 type-body-r-xs text-red-600">{linkProblem}</p>}
      </section>
    </fieldset>
  );
}
