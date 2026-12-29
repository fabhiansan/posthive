"use client";

// The mini-toolbar over the selected field of the Studio (Step 8): Ask AI / Shorten / Rewrite on a text field, Pick photo from post / Replace…
// on the Photo field. Placed through the live CanvasStage view (the artboard's rendered rect), never over the stage's own interactions.
import type { CSSProperties } from "react";
import type { CanvasStageView } from "posthive-canvas";
import { ImageIcon, SparklesIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import type { FieldTarget } from "./useFieldAssistant";

const GAP = 8;
const HEIGHT = 36;

/** Where the toolbar sits (stage host CSS pixels): above the layer, or just below it when there is no room above. Null: the view is not usable. */
export function toolbarPosition(box: { x: number; y: number; height: number }, view: CanvasStageView): { x: number; y: number } | null {
  if (![view.scale, view.x, view.y, box.x, box.y, box.height].every(Number.isFinite)) return null;
  const x = view.x + box.x * view.scale;
  const top = view.y + box.y * view.scale;
  const above = top - HEIGHT - GAP;
  return { x, y: above >= 4 ? above : top + box.height * view.scale + GAP };
}

export interface FieldMiniToolbarProps {
  target: FieldTarget;
  box: { x: number; y: number; height: number };
  view: CanvasStageView | null;
  /** A request of this field is running: the buttons wait. */
  busy: boolean;
  /** The AI is out of requests: the text buttons stay off. */
  exhausted?: boolean;
  /** A short failure of a toolbar action while the Assistant panel is not showing this field (so it is never lost). */
  error?: string | null;
  onAsk(): void;
  onShorten(): void;
  onRewrite(): void;
  onPhoto(): void;
}

const BTN = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 type-body-sb-xs text-fg outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-neutral-950 disabled:pointer-events-none disabled:opacity-50";

export function FieldMiniToolbar({ target, box, view, busy, exhausted, error, onAsk, onShorten, onRewrite, onPhoto }: FieldMiniToolbarProps) {
  const at = view ? toolbarPosition(box, view) : null;
  if (!at) return null;
  const text = target.kind === "text";
  return (
    <div data-field-toolbar="" className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
      <div
        style={{ "--tb-x": `${at.x}px`, "--tb-y": `${at.y}px` } as CSSProperties}
        className="absolute top-(--tb-y) left-[max(0.25rem,min(var(--tb-x),calc(100%-15rem)))] flex max-w-[calc(100%-0.5rem)] flex-col items-start gap-1"
      >
        <div role="toolbar" aria-label={`Change ${target.label}`} aria-busy={busy} className={cn("pointer-events-auto flex items-center gap-0.5 rounded-xl border border-border bg-surface p-0.5 shadow-md")}>
          {text ? (
            <>
              <button type="button" className={cn(BTN, "bg-brand-100 text-brand-800 hover:bg-brand-100")} disabled={busy} onClick={onAsk}>
                <SparklesIcon aria-hidden className="size-3.5" /> Ask AI
              </button>
              <button type="button" className={BTN} disabled={busy || exhausted} onClick={onShorten}>
                Shorten
              </button>
              <button type="button" className={BTN} disabled={busy || exhausted} onClick={onRewrite}>
                Rewrite
              </button>
            </>
          ) : (
            <>
              <button type="button" className={cn(BTN, "bg-brand-100 text-brand-800 hover:bg-brand-100")} disabled={busy} onClick={onPhoto}>
                <ImageIcon aria-hidden className="size-3.5" /> Pick photo from post
              </button>
              <button type="button" className={BTN} disabled={busy} onClick={onPhoto}>
                Replace…
              </button>
            </>
          )}
        </div>
        {error && (
          <p role="alert" className="pointer-events-auto max-w-72 rounded-lg border border-red-200 bg-red-50 px-2 py-1 type-body-r-xs text-red-600">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
