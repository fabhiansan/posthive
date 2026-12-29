"use client";

import { SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Marketing's Studio banner over the canvas (spec Step 5): some bound text fields are still empty. Generate with AI opens the
 * Assistant's Generate panel; Fill manually selects the first empty field. Neither calls the AI from here.
 */
export function EmptyFieldsBanner({ count, onGenerate, onFillManually, disabled = false }: { count: number; onGenerate(): void; onFillManually(): void; disabled?: boolean }) {
  return (
    <div role="region" aria-label="Empty fields" data-testid="empty-fields-banner" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-brand-100 px-3 py-2">
      <p className="min-w-0 flex-1 type-body-sb-s text-brand-800">{count === 1 ? "1 field is empty. Fill it from this post’s copy and photos?" : `${count} fields are empty. Fill them from this post’s copy and photos?`}</p>
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" size="sm" onClick={onGenerate}>
          <SparklesIcon /> Generate with AI
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onFillManually} disabled={disabled}>
          Fill manually
        </Button>
      </div>
    </div>
  );
}
