"use client";

import { useCallback, useEffect, useState } from "react";
import { previewFigImport, type FigPreviewResult } from "@/lib/canvas";
import { figProblem } from "@/lib/template-upload";

const SETTLE_MS = 300; // the endpoint is limited to 10 a minute: a run of clicks in the picker becomes one request

/**
 * The rendered preview of the chosen frames (`POST /canvas/imports/:id/preview`). One request per settled choice, aborted when
 * the choice changes again; an answer only counts for the choice it was asked for, so a late or stale one is never shown.
 */
export function useFigPreview(importId: string | null, ids: readonly string[], enabled: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ key: string; data: FigPreviewResult | null; error: string | null }>({ key: "", data: null, error: null });
  const key = enabled && importId && ids.length > 0 ? `${importId}:${attempt}:${ids.join(",")}` : "";

  useEffect(() => {
    if (!key || !importId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      previewFigImport(importId, [...ids], controller.signal).then(
        (data) => setState({ key, data, error: null }),
        (err: unknown) => { if (!controller.signal.aborted) setState({ key, data: null, error: figProblem(err, "The preview could not be drawn.") }); },
      );
    }, SETTLE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` already holds the import, the ids and the attempt
  }, [key]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);
  const current = key !== "" && state.key === key ? state : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: key !== "" && current === null, retry };
}
