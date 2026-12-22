"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon } from "lucide-react";

const SHOWN_MS = 4000;

/**
 * The confirmation pill of AI Generate > Image ("Background updated"): drawn over the canvas area, bottom centre, never over the footer.
 * Editors render `toast` inside their canvas wrapper (position: relative) and call `show` once a change is confirmed.
 */
export function useCanvasToast(): { toast: ReactNode; show: (text: string) => void } {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = useCallback((next: string) => {
    clearTimeout(timer.current);
    setText(next);
    timer.current = setTimeout(() => setText(null), SHOWN_MS);
  }, []);
  const toast = (
    <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-12 z-20 flex justify-center">
      {text && (
        <span className="inline-flex items-center gap-2 rounded-full bg-blue-950 px-4 py-2.5 type-body-sb-s text-white shadow-lg">
          <CheckIcon aria-hidden className="size-4" /> {text}
        </span>
      )}
    </div>
  );
  return { toast, show };
}
