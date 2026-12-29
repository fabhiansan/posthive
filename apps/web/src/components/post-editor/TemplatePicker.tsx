"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { CheckIcon, CircleHelpIcon, SearchIcon } from "lucide-react";
import { FilterChips } from "@/components/FilterChips";
import { TemplateCover } from "@/components/templates/TemplateCover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/cn";
import { PILLARS, normalizeCategory } from "@/lib/contentTypes";
import { FORMATS, NO_FILTERS, filterTemplates, subLine, type LibraryFilters } from "@/lib/template-library";
import type { DesignExport, DesignExportFormat } from "@/lib/designExport";
import type { DesignTemplate } from "@/lib/templates";
import { StudioButton } from "./StudioButton";

type Props = {
  /** The published templates (Marketing is sent nothing else). */
  templates: DesignTemplate[];
  loading: boolean;
  /** The category the post has, which is the picked template. */
  category: string | null;
  onPick: (template: DesignTemplate) => void;
  /** The template of the post's category, for the Studio button. */
  picked: DesignTemplate | null;
  canvasInstanceId: string | null;
  canvasTemplateId: string | null;
  /**
   * The design saved for each template the draft has made one from, by template id (the page reads the draft's
   * `canvasPreviews`). A card shows its own saved design whatever template is picked; a template without one shows its
   * own picture.
   */
  savedPreviews: Record<string, string>;
  /** The Studio's saved export of THIS post's design (the instance the post holds), or null while none was saved. */
  savedExport: DesignExport | null;
  /** What the post already holds for the Studio: slides with written copy and uploaded photos (lib/post-editor studioReadiness). */
  readiness: { slides: number; photos: number };
  /** Saves the form, creating the draft in Add mode, before the Studio opens. */
  save: () => Promise<string>;
  onOpened: (ids: { canvasInstanceId: string; canvasTemplateId: string }, postId: string) => Promise<void>;
  /** The Studio is being opened (true) or is open (false). */
  onBusy: (busy: boolean) => void;
  disabled?: boolean;
};

const ALL = "all";
const FORMAT_NAME: Record<DesignExportFormat, string> = { png: "PNG", jpeg: "JPG", pdf: "PDF" };
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What the saved design was exported as, from the files the server stored (no size: none is stored). */
function exportLine(e: DesignExport): string {
  const kinds = [...new Set(e.files.map((f) => FORMAT_NAME[f.format]))].join(" / ");
  return `${e.format === "carousel" ? `${count(e.slides, "slide", "slides")} · ` : ""}${kinds} exported`;
}

/** Path A: pick one of the published templates, then open it in the Studio. Picking only fills the pillar and the category. */
export function TemplatePicker({ templates, loading, category, onPick, picked, canvasInstanceId, canvasTemplateId, savedPreviews, savedExport, readiness, save, onOpened, onBusy, disabled }: Props) {
  const [filters, setFilters] = useState<LibraryFilters>(NO_FILTERS);
  const [chip, setChip] = useState(ALL);

  // the chips are the categories of the templates that pass the other filters
  const passing = useMemo(() => filterTemplates(templates, filters), [templates, filters]);
  const categories = useMemo(() => [...new Set(passing.map((t) => t.category))], [passing]);
  const shown = chip === ALL ? passing : passing.filter((t) => t.category === chip);
  const current = normalizeCategory(category);
  // The post already has its design from this template: show that design, not the choice of templates again (a person who
  // left and came back, or logged in again, finds their work). "Change template" opens the grid.
  const [changing, setChanging] = useState(false);
  const hasDesign = Boolean(picked && canvasInstanceId && canvasTemplateId === picked.id);

  if (picked && !changing) {
    const saved = hasDesign ? savedExport : null;
    return (
      <div className="flex flex-col gap-4 rounded-xl bg-brand-100/50 p-4">
        <div>
          <h3 className="type-body-sb-m text-fg">Path A · Your design</h3>
          <p className="type-body-r-xs text-muted">
            {saved
              ? `Saved from the Studio. Version ${saved.version} of your design.`
              : hasDesign
                ? `This post has a design from the ${picked.category} template. Continue where you left off.`
                : `This post uses the ${picked.category} template. Fields are still empty.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <div className="w-32 shrink-0 rounded-xl border border-border bg-surface p-2">
            <TemplateCover template={picked} previewImage={savedPreviews[picked.id]} className="aspect-4/5" />
          </div>
          <div className="min-w-0 flex-1 basis-60">
            <p className="truncate type-body-sb-s text-fg">{picked.category}</p>
            <p className="truncate type-body-r-xs text-muted">{subLine(picked)}</p>
            {saved ? (
              <p className="type-body-r-xs text-muted">{exportLine(saved)}</p>
            ) : !hasDesign && (
              <p className="type-body-r-xs text-muted">
                {readiness.slides + readiness.photos === 0
                  ? "Not ready for AI yet: add copy per slide or photos above."
                  : `Ready for AI: copy for ${count(readiness.slides, "slide", "slides")} and ${count(readiness.photos, "photo", "photos")}. The Studio can fill the template from them.`}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" disabled={disabled} onClick={() => setChanging(true)}>Change template</Button>
            <StudioButton template={picked} label="Continue in Studio" canvasInstanceId={canvasInstanceId} canvasTemplateId={canvasTemplateId} save={save} onOpened={onOpened} onBusy={onBusy} disabled={disabled} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 rounded-xl bg-brand-100/50 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="type-body-sb-m text-fg">Path A · Choose a template</h3>
          <p className="type-body-r-xs text-muted">Choose a design template to get started, or explore more in the template library.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {picked && <button type="button" className="type-body-sb-xs text-brand-800 underline-offset-2 hover:underline" onClick={() => setChanging(false)}>{hasDesign ? "Back to my design" : "Back"}</button>}
          <Link href="/templates" className="type-body-sb-xs text-brand-800 underline-offset-2 hover:underline">View all templates</Link>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_1.4fr]">
        <label className="block rounded-xl bg-surface px-3 py-2">
          <span className="block type-body-r-xxs text-muted">Content pillar</span>
          <NativeSelect value={filters.pillar} onChange={(e) => { setFilters({ ...filters, pillar: e.target.value as LibraryFilters["pillar"] }); setChip(ALL); }} className="border-0 bg-transparent p-0 pr-7" aria-label="Content pillar">
            <NativeSelectOption value={ALL}>All pillars</NativeSelectOption>
            {PILLARS.map((p) => <NativeSelectOption key={p} value={p}>{p}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label className="block rounded-xl bg-surface px-3 py-2">
          <span className="block type-body-r-xxs text-muted">Content format</span>
          <NativeSelect value={filters.format} onChange={(e) => { setFilters({ ...filters, format: e.target.value as LibraryFilters["format"] }); setChip(ALL); }} className="border-0 bg-transparent p-0 pr-7" aria-label="Content format">
            <NativeSelectOption value={ALL}>All formats</NativeSelectOption>
            {FORMATS.map((f) => <NativeSelectOption key={f.value} value={f.value}>{f.label}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label className="flex items-center gap-2 rounded-xl bg-surface px-3 py-2">
          <SearchIcon aria-hidden="true" className="size-4 shrink-0 text-neutral-500" />
          <Input type="search" value={filters.q} onChange={(e) => { setFilters({ ...filters, q: e.target.value }); setChip(ALL); }} placeholder="Search template…" aria-label="Search template" className="h-auto rounded-none border-0 bg-transparent p-0 focus:ring-0" />
        </label>
      </div>

      {categories.length > 1 && (
        <FilterChips
          label="Category"
          value={chip}
          onChange={setChip}
          options={[{ value: ALL, label: "All" }, ...categories.map((c) => ({ value: c, label: c }))]}
          className="flex-wrap"
          itemClassName="rounded-full px-3 py-1"
        />
      )}

      {loading && templates.length === 0 ? (
        <p role="status" className="type-body-r-s text-muted">Loading templates…</p>
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center type-body-r-s text-muted">
          {templates.length === 0 ? "The design team has not published a template yet. Ask a designer for this post instead (Path B)." : "No template matches. Clear a filter to see more."}
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {shown.map((t) => {
            const on = current !== null && normalizeCategory(t.category) === current;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  disabled={disabled}
                  onClick={() => { onPick(t); setChanging(false); }}
                  className={cn("relative flex h-full w-full cursor-pointer flex-col gap-2 rounded-xl border bg-surface p-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60", on ? "border-brand-500 ring-1 ring-brand-500" : "border-border hover:bg-neutral-50")}
                >
                  <TemplateCover template={t} previewImage={savedPreviews[t.id]} className="aspect-4/5" />
                  {on && (
                    <span className="absolute top-3 right-3 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground" aria-hidden="true">
                      <CheckIcon className="size-3.5" />
                    </span>
                  )}
                  <span className="min-w-0 px-1 pb-1">
                    <span className="block truncate type-body-sb-xs text-fg">{t.category}</span>
                    <span className="block truncate type-body-r-xxs text-muted">{subLine(t)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="flex min-w-0 flex-1 basis-60 items-start gap-2 type-body-r-xs text-muted">
          <CircleHelpIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          The selected template opens in the design Studio, where you can customize its text and images. Saving there returns the finished design to this draft.
        </p>
        {!picked && <p className="type-body-r-xs text-muted">Pick a template to open it in the Studio.</p>}
      </div>
    </div>
  );
}
