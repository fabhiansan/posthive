"use client";

import { useEffect, useId, useRef } from "react";
import { SparklesIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { COPY_FIELDS, DESIGN_DIRECTION_MAX, FIELD_BINDINGS, FIELD_LABELS, type CopyField } from "@/lib/copywriting";
import type { CopyMode, FieldResult, GenerateDesignResponse } from "@/lib/generateDesign";
import { TONE } from "@/lib/tone";
import type { GenerateDesignState } from "./useGenerateDesign";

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

/**
 * Generate Design, Marketing's Assistant tab (spec 6.1): the saved Copywriting against the template's layers, the photos note, how to
 * treat the copy, a direction and the number of variants; then the variants with Keep and Regenerate. Nothing here changes the design
 * until Keep. The shell draws this panel twice (beside the editor and in the narrow-screen sheet) from ONE state, so every id is unique.
 */
export function GenerateDesignPanel({ state }: { state: GenerateDesignState }) {
  const uid = useId();
  const { result, busy, readiness, activeSlide, linked } = state;
  const generating = busy === "generating";
  const keeping = busy === "keeping";
  const variant = result?.variants[state.picked];
  const slideView = readiness?.slides.find((s) => s.slide === activeSlide);
  const problems = readiness?.problems ?? [];
  const canGenerate = linked && busy === null && readiness !== null && problems.length === 0;
  const staleNow = result !== null && state.stale;
  // Why Generate is off, for the people who cannot see that it is greyed out: the notice beside it.
  const whyOff = !linked ? `${uid}-unlinked` : problems.length > 0 ? `${uid}-why` : state.postError ? `${uid}-load` : undefined;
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
        </div>

        <div className="flex flex-col gap-5 p-4">
          {!linked && <InlineAlert tone="info" id={`${uid}-unlinked`}>Open this design from a post’s Edit Content page to use it. Generate the design reads that post’s saved Copywriting.</InlineAlert>}

          <Section id={`${uid}-copy`} title={`Copywriting · Slide ${activeSlide} → template`}>
            {linked && !state.post && !state.postError && <p className="type-body-r-xs text-muted">Loading the post’s Copywriting…</p>}
            {state.postError && (
              <InlineAlert tone="danger" id={`${uid}-load`}>
                {state.postError}{" "}
                <button type="button" className="underline" onClick={state.reload}>
                  Try again
                </button>
              </InlineAlert>
            )}
            {problems.length > 0 && (
              <InlineAlert tone="warning" role="status" id={`${uid}-problems`} title="This design can’t be filled yet">
                <ul className="list-disc pl-4">
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </InlineAlert>
            )}
            {slideView && (
              <table className="w-full border-collapse type-body-r-s">
                <caption className="sr-only">Saved Copywriting for slide {activeSlide} and the template layer each field fills</caption>
                <tbody>
                  {COPY_FIELDS.map((name: CopyField) => {
                    const f = slideView.fields.find((x) => x.field === name);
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
            {linked && readiness && !slideView && <p className="type-body-r-xs text-muted">The saved Copywriting has no slide {activeSlide}.</p>}
            <p className="type-body-r-xs text-muted">Title and caption are used as context only.</p>
          </Section>

          <Section id={`${uid}-photos`} title="Photos · uploaded to this post">
            <div className="rounded-xl border border-dashed border-border bg-bg p-4 text-center type-body-r-xs text-muted">
              Photo selection isn’t available yet. Pictures stay as they are in the design.
            </div>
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
            </section>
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
        <div className="flex flex-wrap items-center gap-2">
          {result && variant ? (
            <>
              <Button type="button" variant={state.stale ? "default" : "secondary"} onClick={() => void state.generate()} disabled={!canGenerate} aria-busy={generating} aria-describedby={whyOff} className="flex-1">
                {generating ? <Spinner /> : null} {generating ? "Generating…" : "Regenerate"}
              </Button>
              <Button type="button" onClick={() => void state.keep()} disabled={busy !== null || state.stale} aria-busy={keeping} aria-describedby={state.stale ? `${uid}-stale` : undefined} className="flex-1">
                {keeping ? <Spinner /> : null} {keeping ? "Applying…" : `Keep variant ${variant.index}`}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => void state.generate()} disabled={!canGenerate} aria-busy={generating} aria-describedby={whyOff} className="w-full">
              {generating ? <Spinner /> : <SparklesIcon />} {generating ? "Generating…" : `Generate ${state.variants} ${state.variants === 1 ? "variant" : "variants"}`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
