"use client";

import { useEffect, useId, useRef } from "react";
import { CheckIcon, SparklesIcon, TriangleAlertIcon } from "lucide-react";
import { assetUrl } from "@/lib/api";
import { InlineAlert } from "@/components/InlineAlert";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { COPY_FIELDS, DESIGN_DIRECTION_MAX, FIELD_BINDINGS, FIELD_LABELS, type CopyField } from "@/lib/copywriting";
import { SUPPORTING_ASSET_UPLOAD_TYPES } from "@/lib/post-editor";
import { REGENERATE_INSTRUCTION_MAX, textFits, variantNotes, type CopyMode, type FieldResult, type GenerateDesignResponse } from "@/lib/generateDesign";
import { TONE } from "@/lib/tone";
import type { GenerateDesignState, GenerateProgress } from "./useGenerateDesign";

/** What the editor measured on the selected candidate's composed design (never a sample value): its locked layers and its size. */
export interface StudioChecks {
  lockedTotal: number;
  lockedUnchanged: number;
  width: number;
  height: number;
}

const chars = (n: number) => (n === 1 ? "1 character" : `${n.toLocaleString("en-US")} characters`);

const MODES: { value: CopyMode; label: string; hint: string }[] = [
  { value: "as_written", label: "Use copy as written", hint: "Only shorten text that doesn’t fit. Recommended." },
  { value: "rewrite", label: "Let the AI rewrite", hint: "For rough copy. Every variant gets new wording." },
];

const ACTION: Record<FieldResult["action"], { label: string; tone: string }> = {
  kept: { label: "Kept", tone: TONE.success },
  shortened: { label: "Shortened", tone: TONE.warning },
  rewritten: { label: "Rewritten", tone: TONE.info },
  empty: { label: "Empty", tone: "border-border bg-bg text-muted" },
};

/** The count of a candidate field, before and after: what happened to the text, in numbers. */
function countLine(f: FieldResult): string {
  const limit = f.limit !== null ? ` (limit ${f.limit.toLocaleString("en-US")})` : "";
  if (f.action === "shortened" || f.action === "rewritten") return `from ${chars(f.originalLength)} to ${chars(f.length)}${limit}`;
  if (f.action === "empty") return "the layer is cleared";
  return f.limit !== null ? `${f.length.toLocaleString("en-US")} / ${f.limit.toLocaleString("en-US")}` : chars(f.length);
}

/** Every variant says the same on every field (all the text fits, so nothing was changed). */
function allSame(res: GenerateDesignResponse): boolean {
  if (res.variants.length < 2) return false;
  const key = (v: GenerateDesignResponse["variants"][number]) => JSON.stringify(v.slides.map((s) => [s.slide, COPY_FIELDS.map((f) => s.fields[f].value)]));
  const first = key(res.variants[0]);
  return res.variants.every((v) => key(v) === first);
}

/** Nothing was changed in any variant (every field is kept as written or empty): they are the same because all the text fits. */
const allUntouched = (res: GenerateDesignResponse) => res.variants.every((v) => v.slides.every((s) => COPY_FIELDS.every((f) => s.fields[f].action === "kept" || s.fields[f].action === "empty")));

function Section({ id, title, children }: { id: string; title: React.ReactNode; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="section-label">{title}</h3>
      {children}
    </section>
  );
}

/** Step 6: the real stages of a running Generate (done, now, not yet). The wording is the mockup's; the counts are the design's and the request's. */
function GeneratingSteps({ progress }: { progress: GenerateProgress }) {
  const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const steps = ["Reading title, caption and photos", `Writing text for ${n(progress.fields, "field", "fields")}`, "Fitting text into each field", `Rendering ${n(progress.variants, "variant", "variants")}`];
  return (
    <section aria-label="Generating" aria-live="polite" className="flex flex-col gap-3" data-testid="generate-progress">
      <h3 className="section-label">Generating</h3>
      <ol className="flex flex-col gap-2">
        {steps.map((label, i) => {
          const done = i < progress.stage;
          const now = i === progress.stage;
          return (
            <li key={label} aria-current={now ? "step" : undefined} data-state={done ? "done" : now ? "now" : "todo"} className={cn("flex items-center gap-2 type-body-r-s", now ? "text-fg" : done ? "text-fg" : "text-muted")}>
              <span aria-hidden className="flex size-4 shrink-0 items-center justify-center">
                {done ? <CheckIcon className="size-3.5 text-green-700" /> : now ? <Spinner /> : <span className="size-2 rounded-full bg-neutral-300" />}
              </span>
              <span className={cn(now && "type-body-sb-s")}>{label}</span>
              <span className="sr-only">{done ? " (done)" : now ? " (in progress)" : ""}</span>
            </li>
          );
        })}
      </ol>
      <p className="type-body-r-xs text-muted">Locked layers, fonts and colours stay as the design team set them.</p>
    </section>
  );
}

/**
 * Generate Design, Marketing's Assistant tab (spec 6.1): the saved Copywriting against the template's layers, the photos note, how to
 * treat the copy, a direction and the number of variants; then the variants with Keep and Regenerate. Nothing here changes the design
 * until Keep. The shell draws this panel twice (beside the editor and in the narrow-screen sheet) from ONE state, so every id is unique.
 */
export function GenerateDesignPanel({ state, studio, onChat }: { state: GenerateDesignState; studio?: StudioChecks | null; /** Back to the design chat (the Assistant tab's idle view). */ onChat?: () => void }) {
  const uid = useId();
  const { result, busy, readiness, activeSlide, linked, usage } = state;
  const upload = useRef<HTMLInputElement>(null);
  const generating = busy === "generating";
  const keeping = busy === "keeping";
  const variant = result?.variants[state.picked];
  // The selected candidate's checks, from real values only: its own text against the limits, and what the editor measured on the composed design.
  const checks: Array<{ text: string; ok: boolean }> = [];
  if (variant) {
    const fits = textFits(variant);
    checks.push({ text: fits ? "Text fits every field" : "Some text is over a field's limit", ok: fits });
    if (studio) {
      const same = studio.lockedUnchanged === studio.lockedTotal;
      checks.push({ text: same ? `${studio.lockedTotal} locked ${studio.lockedTotal === 1 ? "layer" : "layers"} unchanged` : `${studio.lockedTotal - studio.lockedUnchanged} of ${studio.lockedTotal} locked layers changed`, ok: same });
      checks.push({ text: `Canvas size ${studio.width} × ${studio.height} px`, ok: true });
    }
  }
  // Every active slide, in order (before the post is read, or when no slide can be drawn, one empty section stands in for the active slide).
  const slideViews = readiness && readiness.slides.length > 0 ? readiness.slides : [{ slide: activeSlide, fields: null }];
  const problems = readiness?.problems ?? [];
  const exhausted = usage !== null && usage.used >= usage.limit;
  const canGenerate = linked && busy === null && readiness !== null && problems.length === 0 && !exhausted;
  const staleNow = result !== null && state.stale;
  // Why Generate is off, for the people who cannot see that it is greyed out: the notice beside it.
  const whyOff = !linked ? `${uid}-unlinked` : problems.length > 0 ? `${uid}-why` : exhausted ? `${uid}-quota` : state.postError ? `${uid}-load` : undefined;
  const results = useRef<HTMLElement>(null);
  const shown = result !== null;
  useEffect(() => {
    if (shown) results.current?.scrollIntoView?.({ block: "nearest" });
  }, [shown]);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="generate-design">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex items-start gap-3 border-b border-border px-4 py-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand-100 text-brand-800">
            <SparklesIcon className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="type-body-sb-s text-fg">Generate the design</h2>
            <p className="type-body-r-xs text-muted">The AI places this post’s copy and photos into the template. The layout stays the same.</p>
          </div>
          {onChat && !generating && (
            <button type="button" className="shrink-0 type-body-r-xs text-muted underline hover:text-fg" onClick={onChat}>
              Chat about this design
            </button>
          )}
        </div>

        <div className="flex flex-col gap-5 p-4">
          {generating ? (
            <GeneratingSteps progress={state.progress ?? { stage: 0, fields: 0, variants: state.variants }} />
          ) : (
            <>
          {!linked && <InlineAlert tone="info" id={`${uid}-unlinked`}>Open this design from a post’s Edit Content page to use it. Generate the design reads that post’s saved Copywriting.</InlineAlert>}

          {slideViews.map((s, at) => (
            <Section key={s.slide} id={`${uid}-copy-${s.slide}`} title={`Copywriting · Slide ${s.slide} → template`}>
              {at === 0 && linked && !state.post && !state.postError && <p className="type-body-r-xs text-muted">Loading the post’s Copywriting…</p>}
              {at === 0 && state.postError && (
                <InlineAlert tone="danger" id={`${uid}-load`}>
                  {state.postError}{" "}
                  <button type="button" className="underline" onClick={state.reload}>
                    Try again
                  </button>
                </InlineAlert>
              )}
              {at === 0 && problems.length > 0 && (
                <InlineAlert tone="warning" role="status" id={`${uid}-problems`} title="This design can’t be filled yet">
                  <ul className="list-disc pl-4">
                    {problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </InlineAlert>
              )}
              {s.fields && (
                <table className="w-full border-collapse type-body-r-s">
                  <caption className="sr-only">Saved Copywriting for slide {s.slide} and the template layer each field fills</caption>
                  <tbody>
                    {COPY_FIELDS.map((name: CopyField) => {
                      const f = s.fields!.find((x) => x.field === name);
                      const binding = FIELD_BINDINGS[name];
                      return (
                        <tr key={name} className="border-b border-border last:border-0">
                          <th scope="row" className="py-2 pr-2 text-left align-top font-normal">
                            <span className="block type-body-sb-s text-fg">{FIELD_LABELS[name]}</span>
                            <code className="mt-0.5 inline-block rounded-md border border-border bg-bg px-1.5 py-0.5 type-mono-r-xs text-muted">{binding}</code>
                          </th>
                          <td className="py-2 text-right align-top">
                            {!f || f.layers.length === 0 ? (
                              <span className="text-muted">No layer{f && f.length > 0 ? ` · ${chars(f.length)}` : ""}</span>
                            ) : f.over ? (
                              <span className={cn("inline-block rounded-md border px-1.5 py-0.5", TONE.warning)}>
                                {f.length.toLocaleString("en-US")} / {f.limit!.toLocaleString("en-US")} · shorten
                              </span>
                            ) : f.limit !== null ? (
                              <span className="text-fg">
                                {f.length.toLocaleString("en-US")} / {f.limit.toLocaleString("en-US")}
                              </span>
                            ) : (
                              <span className="text-fg">{chars(f.length)}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
              {linked && readiness && !s.fields && <p className="type-body-r-xs text-muted">The saved Copywriting has no slide {s.slide}.</p>}
              {at === slideViews.length - 1 && <p className="type-body-r-xs text-muted">Title and caption are used as context only.</p>}
            </Section>
          ))}

          <Section id={`${uid}-photos`} title="Photos · uploaded to this post">
            {state.post && state.post.supportingAssets.length > 0 && (
              <ul aria-label="Photos uploaded to this post" className="flex flex-wrap gap-2">
                {state.post.supportingAssets.map((a) => (
                  <li key={a.url} className="size-14 overflow-hidden rounded-lg border border-border bg-neutral-50">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={assetUrl(a.url)} alt={a.name} loading="lazy" className="size-full object-cover" />
                  </li>
                ))}
              </ul>
            )}
            <div>
              <Button type="button" variant="secondary" size="sm" disabled={!linked || !state.post || state.photosBusy} aria-busy={state.photosBusy} onClick={() => upload.current?.click()}>
                {state.photosBusy ? <Spinner /> : null} {state.photosBusy ? "Uploading…" : "+ Upload"}
              </Button>
              <input
                ref={upload}
                type="file"
                accept={SUPPORTING_ASSET_UPLOAD_TYPES.join(",")}
                multiple
                hidden
                aria-label="Choose photos to upload"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = ""; // the same file can be chosen again after a failure
                  void state.uploadPhotos(files);
                }}
              />
            </div>
            {state.photoProblems.length > 0 && (
              <ul role="alert" className="space-y-1 type-body-r-xs text-red-600">
                {state.photoProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            <p className="type-body-r-xs text-muted">The AI picks one for field_photo. New uploads are saved to the post too.</p>
          </Section>

          <fieldset disabled={!linked || busy !== null} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="section-label mb-2">How to treat the copy</legend>
            <div className="flex flex-col gap-2">
              {MODES.map((m) => (
                <label
                  key={m.value}
                  className={cn("flex cursor-pointer items-start gap-2.5 rounded-xl border border-border bg-surface p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-400", state.mode === m.value && "border-brand-400 bg-brand-100")}
                >
                  <input
                    type="radio"
                    name={`${uid}-mode`}
                    value={m.value}
                    checked={state.mode === m.value}
                    onChange={() => state.setMode(m.value)}
                    aria-describedby={`${uid}-${m.value}-hint`}
                    className="mt-1 accent-brand-600"
                  />
                  <span className="min-w-0">
                    <span className="block type-body-sb-s text-fg">{m.label}</span>
                    <span id={`${uid}-${m.value}-hint`} className="block type-body-r-xs text-muted">{m.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <fieldset disabled={!linked || busy !== null} className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
            <label htmlFor={`${uid}-direction`} className="section-label">Direction (optional)</label>
            <Textarea
              id={`${uid}-direction`}
              rows={2}
              maxLength={DESIGN_DIRECTION_MAX}
              value={state.direction}
              onChange={(e) => state.setDirection(e.target.value)}
              placeholder="e.g. Pick a photo with people in it."
              aria-describedby={`${uid}-direction-count`}
            />
            <p id={`${uid}-direction-count`} className="type-body-r-xs text-muted">{state.direction.length}/{DESIGN_DIRECTION_MAX}</p>
          </fieldset>

          <fieldset disabled={!linked || busy !== null} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="section-label mb-2">Variants</legend>
            <div className="flex gap-2">
              {[1, 2, 3].map((n) => (
                <button key={n} type="button" aria-pressed={state.variants === n} onClick={() => state.setVariants(n)} className={cn("chip min-w-10 justify-center", state.variants === n && "chip-active")}>
                  {n}
                </button>
              ))}
            </div>
          </fieldset>

          {result && variant && (
            <section ref={results} aria-labelledby={`${uid}-variant`} className="flex flex-col gap-3">
              <h3 id={`${uid}-variant`} className="section-label">
                Variant {variant.index} of {result.variants.length}
              </h3>
              {result.variants.length > 1 && (
                <div role="group" aria-label="Choose a variant" className="flex flex-wrap gap-2">
                  {result.variants.map((v, i) => (
                    <button key={v.index} type="button" aria-pressed={i === state.picked} onClick={() => state.setPicked(i)} className={cn("chip", i === state.picked && "chip-active")}>
                      Variant {v.index}
                    </button>
                  ))}
                </div>
              )}
              {allSame(result) && <InlineAlert tone="info">{`These variants are the same${allUntouched(result) ? " because all your text fits" : ""}.`}</InlineAlert>}
              {variant.slides.map((s) => (
                <div key={s.slide} className="rounded-xl border border-border p-3">
                  <h4 className="type-body-sb-xs text-muted">Slide {s.slide}</h4>
                  <dl className="mt-1.5 flex flex-col gap-3">
                    {COPY_FIELDS.map((name) => {
                      const f = s.fields[name];
                      if (f.layers.length === 0) return null; // no layer of this slide is bound to it: nothing to place
                      const a = ACTION[f.action];
                      return (
                        <div key={name} className="min-w-0">
                          <dt className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 type-body-sb-xs text-fg">
                            <span>
                              {FIELD_LABELS[name]} <span className={cn("ml-1 rounded-full border px-2 py-0.5", a.tone)}>{a.label}</span>
                            </span>
                            <span className="type-body-r-xs text-muted">{countLine(f)}</span>
                          </dt>
                          <dd className="mt-1 type-body-r-s break-words whitespace-pre-wrap text-fg">{f.value === "" ? <span className="text-muted">Empty (the layer is cleared)</span> : f.value}</dd>
                          {(f.action === "shortened" || f.action === "rewritten") && (
                            <details className="mt-1 type-body-r-xs text-muted">
                              <summary className="cursor-pointer">Original</summary>
                              <p className="mt-1 break-words whitespace-pre-wrap">{f.original}</p>
                            </details>
                          )}
                        </div>
                      );
                    })}
                  </dl>
                </div>
              ))}
              <div className="rounded-xl border border-border p-3" data-testid="variant-notes">
                <h4 className="type-body-sb-xs text-muted">What the AI did</h4>
                <ul className="mt-1.5 flex flex-col gap-1.5 type-body-r-xs text-fg">
                  {variantNotes(variant).map((n) => (
                    <li key={n.text} className={cn("flex items-start gap-1.5", n.human && "text-brand-800")}>
                      {n.human ? <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" /> : <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-neutral-400" />}
                      <span>{n.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl border border-border p-3" data-testid="variant-checks">
                <h4 className="type-body-sb-xs text-muted">Studio checks</h4>
                <ul className="mt-1.5 flex flex-col gap-1.5 type-body-r-xs text-fg">
                  {checks.map((c) => (
                    <li key={c.text} data-ok={c.ok} className={cn("flex items-start gap-1.5", !c.ok && "text-brand-800")}>
                      {c.ok ? <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-green-700" /> : <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />}
                      <span>{c.text}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-1.5 type-body-r-xs text-muted">Platform sizes are not validated here.</p>
              </div>
            </section>
          )}
            </>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-border bg-surface p-3">
        {/* What just happened sits right above the buttons, so it is seen without scrolling the panel. */}
        {(state.error || state.notice || staleNow || problems.length > 0) && (
          <div className="flex max-h-40 flex-col gap-2 overflow-y-auto">
            {state.error && <InlineAlert tone="danger">{state.error}</InlineAlert>}
            {state.notice && <InlineAlert tone="info">{state.notice}</InlineAlert>}
            {staleNow && (
              <InlineAlert tone="warning" role="status" id={`${uid}-stale`}>
                The design or the saved Copywriting changed after these variants were made. Regenerate to get variants for what they are now.
              </InlineAlert>
            )}
            {problems.length > 0 && <p id={`${uid}-why`} className="type-body-r-xs text-muted">Fix the items above to generate.</p>}
          </div>
        )}
        {usage && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 type-body-r-xs text-muted" data-testid="ai-usage">
            <span>Uses 1 of your {usage.limit.toLocaleString("en-US")} AI requests this month</span>
            <span>{usage.used.toLocaleString("en-US")} used</span>
          </div>
        )}
        {usage && exhausted && (
          <InlineAlert tone="warning" role="status" id={`${uid}-quota`}>
            You’ve used all {usage.limit.toLocaleString("en-US")} AI requests for this month. The limit resets next month. You can still fill the fields manually.
          </InlineAlert>
        )}
        {result && variant && !generating && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${uid}-regen`} className="section-label">Regenerate instruction (optional)</label>
            <Textarea
              id={`${uid}-regen`}
              rows={2}
              maxLength={REGENERATE_INSTRUCTION_MAX}
              value={state.regenerateInstruction}
              onChange={(e) => state.setRegenerateInstruction(e.target.value)}
              disabled={busy !== null}
              placeholder="Tell the AI what to change, then regenerate."
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {generating ? (
            <Button type="button" variant="secondary" size="sm" onClick={state.cancel} className="w-full">
              Cancel
            </Button>
          ) : result && variant ? (
            <>
              <Button type="button" variant={state.stale ? "default" : "secondary"} onClick={() => void state.generate()} disabled={!canGenerate} aria-describedby={whyOff} className="flex-1">
                Regenerate
              </Button>
              <Button type="button" onClick={() => void state.keep()} disabled={busy !== null || state.stale} aria-busy={keeping} aria-describedby={state.stale ? `${uid}-stale` : undefined} className="flex-1">
                {keeping ? <Spinner /> : null} {keeping ? "Applying…" : `Keep variant ${variant.index}`}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => void state.generate()} disabled={!canGenerate} aria-describedby={whyOff} className="w-full">
              <SparklesIcon /> {`Generate ${state.variants} ${state.variants === 1 ? "variant" : "variants"}`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}