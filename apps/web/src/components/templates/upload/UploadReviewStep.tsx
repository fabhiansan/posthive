import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { MAX_FRAMES, firstMismatch, isOverCap, sizeLabel } from "@/lib/template-upload";
import { FigImportPreview } from "./FigImportPreview";
import { FramePickStep } from "./FramePickStep";
import type { useFigPreview } from "./useFigPreview";

const n = (v: number) => v.toLocaleString();
const sentence = (code: string) => { const s = code.replace(/[_-]/g, " ").toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
const EXAMPLES = 2;

/** One card per warning code: how many, and the first distinct messages as examples (never one card per occurrence). */
function groupWarnings(warnings: readonly { code: string; message: string }[]) {
  const byCode = new Map<string, { code: string; count: number; examples: string[] }>();
  for (const w of warnings) {
    const g = byCode.get(w.code) ?? { code: w.code, count: 0, examples: [] };
    g.count += 1;
    if (g.examples.length < EXAMPLES && !g.examples.includes(w.message)) g.examples.push(w.message);
    byCode.set(w.code, g);
  }
  return [...byCode.values()];
}

/**
 * The review step: the REAL render of the chosen frames from the preview endpoint (the Studio engine drawing the imported
 * document), the counts and warnings of that same conversion, and the frame picker. Nothing here is drawn from guesses:
 * while the render is on its way the area says so.
 */
export function UploadReviewStep({ fileName, importId, pick, preview }: {
  fileName: string;
  importId: string;
  pick: ComponentProps<typeof FramePickStep>;
  preview: ReturnType<typeof useFigPreview>;
}) {
  const { frames, picked } = pick;
  const byId = new Map(frames.map((f) => [f.id, f]));
  const first = byId.get(picked[0]);
  const invalid = picked.length === 0 || isOverCap(picked) || firstMismatch(frames, picked) !== null;
  // The exact imported document drawn by the Studio engine. While the answer is on its way the engine preview stays mounted to
  // keep its images; only an invalid pick or an error replaces it.
  const useArt = !invalid && !preview.error;
  const counts = preview.data?.counts;
  const assets = preview.data?.assets;
  const warnings = preview.data?.warnings ?? [];
  const groups = groupWarnings(warnings);

  const details: [string, string][] = [
    ["Pages", `${picked.length} / ${frames.length} selected`],
    ...(first ? [["Dimensions", `${sizeLabel(first)} px`] as [string, string]] : []),
    ...(counts ? [
      ["Text elements", n(counts.textNodes)] as [string, string],
      ["Image layers", n(counts.imageNodes)] as [string, string],
      ["Image files saved", `${n(assets?.saved ?? 0)}${assets && assets.failed > 0 ? ` (${n(assets.failed)} failed)` : ""}`] as [string, string],
      ...(counts.unsupportedNodes > 0 ? [["Not imported", n(counts.unsupportedNodes)] as [string, string]] : []),
    ] : []),
  ];

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_23rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <section aria-labelledby="design-preview" className="card flex flex-col gap-4 p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="design-preview" className="type-body-sb-m text-fg">Design preview</h2>
            <p className="min-w-0 truncate type-body-r-xs text-muted">{fileName}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-green-50 px-2 py-0.5 type-body-m-xs text-green-700">{picked.length} of {frames.length} frames selected</span>
            {first && <span className="type-body-r-xs text-muted">{sizeLabel(first)} px</span>}
            {picked.length > MAX_FRAMES && <span className="type-body-r-xs text-red-600">A carousel has at most {MAX_FRAMES} slides</span>}
          </div>

          {useArt ? (
            <FigImportPreview importId={importId} art={preview.data?.art ?? null} frameIds={preview.data?.frameIds} nameOf={(id) => byId.get(id)?.name} />
          ) : (
            <div aria-live="polite" className="flex min-h-80 items-center justify-center rounded-xl bg-neutral-50 p-4">
              {invalid ? (
                <p className="type-body-r-s text-muted">Choose frames of one size below to see the preview.</p>
              ) : (
                <div role="alert" className="flex flex-col items-center gap-2 text-center type-body-r-s text-red-600">
                  {preview.error}
                  <Button variant="secondary" size="sm" onClick={preview.retry}>Try again</Button>
                </div>
              )}
            </div>
          )}
          <p className="type-body-r-xs text-muted">Slide order is the order of the chosen frames. Change it below.</p>
        </section>

        <FramePickStep {...pick} />
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <section aria-labelledby="import-details" className="card flex flex-col gap-3 p-5">
          <h2 id="import-details" className="type-body-sb-m text-fg">Import details</h2>
          <dl className="flex flex-col gap-3">
            {details.map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-4">
                <dt className="type-body-r-s text-muted">{label}</dt>
                <dd className="text-right type-body-m-s text-fg">{value}</dd>
              </div>
            ))}
          </dl>
          {counts && (
            <dl className="flex items-baseline justify-between gap-4 border-t border-border pt-3">
              <dt className="type-body-r-s text-muted">Total layers</dt>
              <dd className="text-right type-body-sb-s text-fg">{n(counts.convertedNodes)} elements</dd>
            </dl>
          )}
        </section>

        <section aria-labelledby="import-warnings" className="card flex flex-col gap-3 p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="import-warnings" className="type-body-sb-m text-fg">Import warnings</h2>
            {preview.data && <p className="type-body-r-xs text-muted">{warnings.length === 1 ? "1 notice" : `${n(warnings.length)} notices`}</p>}
          </div>
          {!preview.data ? (
            <p className="type-body-r-s text-muted">Warnings appear with the preview.</p>
          ) : warnings.length === 0 ? (
            <p className="type-body-r-s text-muted">No warnings. Everything in these frames can be imported.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {groups.map((g) => (
                <li key={g.code} className="rounded-xl bg-brand-100 px-3.5 py-3">
                  <p className="type-body-sb-s text-fg">{sentence(g.code)} · {g.count === 1 ? "1 notice" : `${n(g.count)} notices`}</p>
                  {g.examples.map((m) => <p key={m} className="type-body-r-xs text-muted">{m}</p>)}
                  {g.count > g.examples.length && <p className="mt-1 type-body-r-xs text-muted">and {n(g.count - g.examples.length)} more</p>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
