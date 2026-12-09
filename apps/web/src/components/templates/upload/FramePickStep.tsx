import { ArrowDownIcon, ArrowUpIcon, InfoIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { Button } from "@/components/ui/button";
import type { FigFrameSummary, FigImportPage } from "@/lib/canvas";
import { cn } from "@/lib/cn";
import { MAX_FRAMES, disabledReason, firstMismatch, isOverCap, sizeLabel } from "@/lib/template-upload";

const count = (n: number) => n.toLocaleString();

/** Fits the frame's proportions into a 64 x 48 px box. Not a render: only width and height are known. */
function outline(width: number, height: number) {
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const h = Number.isFinite(height) && height > 0 ? height : 1;
  const scale = Math.min(64 / w, 48 / h);
  return { w: Math.max(4, Math.round(w * scale)), h: Math.max(4, Math.round(h * scale)) };
}

/**
 * Step 3 of the .fig path: choose the frames. The frames are slides in the order they are chosen (the arrows below change
 * it); the first chosen frame sets the size. `multi` false (deck writes are off) allows one frame only.
 */
export function FramePickStep({ frames, pages, pageId, picked, multi, busy, onPage, onToggle, onSelectAll, onClear, onMove, onKeepFirst }: {
  frames: FigFrameSummary[];
  pages: FigImportPage[];
  pageId: string | null;
  picked: string[];
  multi: boolean;
  busy: boolean;
  onPage(id: string): void;
  onToggle(id: string): void;
  onSelectAll(): void;
  onClear(): void;
  onMove(index: number, by: -1 | 1): void;
  onKeepFirst(): void;
}) {
  const mismatch = firstMismatch(frames, picked);
  const over = isOverCap(picked);
  const byId = new Map(frames.map((f) => [f.id, f]));

  return (
    <div className="flex flex-col gap-4">
      {pages.length > 1 && (
        <label className="block" htmlFor="fig-page">
          <span className="type-body-sb-xs text-muted">Page</span>
          <select id="fig-page" value={pageId ?? ""} disabled={busy} onChange={(e) => onPage(e.target.value)} className="field mt-1.5">
            {!pageId && <option value="" disabled>Choose a page</option>}
            {pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
      )}

      {mismatch && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">
          Every slide must be the same size as the first selected frame ({sizeLabel(byId.get(picked[0])!)}). “{mismatch.name}” is {sizeLabel(mismatch)}. Remove it to continue.
        </div>
      )}
      {over && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">
          <span className="min-w-0 flex-1">A carousel has at most {MAX_FRAMES} slides. You chose {picked.length}.</span>
          <Button variant="secondary" size="sm" onClick={onKeepFirst}>Keep first {MAX_FRAMES}</Button>
        </div>
      )}
      {picked.length === 1 && !over && !mismatch && (
        <InlineAlert tone="info" role="status" icon={<InfoIcon />}>One frame becomes a single design. Choose more frames to make a carousel.</InlineAlert>
      )}

      <section aria-label="Frames" className="card flex flex-col gap-2 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="type-body-sb-m text-fg">Frames ({count(frames.length)})</h2>
          <div className="flex gap-2">
            {multi && <Button variant="secondary" size="sm" disabled={busy || frames.length === 0} onClick={onSelectAll}>Select all</Button>}
            <Button variant="ghost" size="sm" disabled={busy || picked.length === 0} onClick={onClear}>Clear</Button>
          </div>
        </div>
        <p className="type-body-r-xs text-muted">The first frame you select sets the size of the slides.{!multi && " Carousels are off in this environment: choose one frame."}</p>
        {frames.length === 0 ? (
          <p className="type-body-r-s text-muted">{pageId ? "This page has no frames to import. Choose another page or file." : "Choose a page to see its frames."}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {frames.map((f) => {
              const on = picked.includes(f.id);
              const reason = on ? null : disabledReason(f, frames, picked, multi);
              const box = outline(f.width, f.height);
              return (
                <li key={f.id}>
                  <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl border border-border bg-surface px-3 py-2 has-focus-visible:ring-2 has-focus-visible:ring-ring/40", on && "border-brand-400 bg-brand-100", reason && "cursor-not-allowed opacity-60")}>
                    <input type="checkbox" className="mt-1" checked={on} disabled={busy || reason !== null} onChange={() => onToggle(f.id)} />
                    <span aria-hidden className="grid h-12 w-16 shrink-0 place-items-center">
                      <span
                        data-testid="frame-outline"
                        className="h-(--ph) w-(--pw) rounded-sm border-2 border-dashed border-brand-400 bg-brand-100"
                        style={{ "--pw": `${box.w}px`, "--ph": `${box.h}px` } as React.CSSProperties}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2">
                        <span className="break-words type-body-sb-s text-fg">{f.name}</span>
                        <span className="type-body-r-xs text-muted">{sizeLabel(f)}</span>
                      </span>
                      <span className="block type-body-r-xs text-muted">{count(f.nodeCount)} objects · {count(f.textChars)} characters</span>
                      {reason && <span className="block type-body-r-xs text-red-600">{reason}</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <p className="type-body-r-xs text-muted">Proportions only. This is not a rendered preview of the Figma frame.</p>
      </section>

      {picked.length > 1 && (
        <section aria-label="Slide order" className="card flex flex-col gap-2 p-4 sm:p-5">
          <h2 className="type-body-sb-m text-fg">Slide order</h2>
          <ol className="flex flex-col gap-1.5">
            {picked.map((id, i) => (
              <li key={id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-1.5">
                <span aria-hidden className="w-5 shrink-0 text-center type-body-sb-xs text-muted">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate type-body-r-s text-fg">{byId.get(id)?.name ?? id}</span>
                <Button variant="secondary" size="icon-sm" aria-label={`Move slide ${i + 1} up`} disabled={busy || i === 0} onClick={() => onMove(i, -1)}><ArrowUpIcon /></Button>
                <Button variant="secondary" size="icon-sm" aria-label={`Move slide ${i + 1} down`} disabled={busy || i === picked.length - 1} onClick={() => onMove(i, 1)}><ArrowDownIcon /></Button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
