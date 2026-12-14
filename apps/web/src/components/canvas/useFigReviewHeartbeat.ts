import { useEffect } from "react";
import { heartbeatFigImport } from "@/lib/canvas";
import { figRestore } from "@/lib/figRestore";

const HEARTBEAT_MS = 20_000;

/**
 * Keeps the wizard's kept import session alive while Studio is open on an unlinked design reached from Review, so Back to review
 * still finds it. A 404 means it expired: forget its id (the design, the picks and the version stay). Never deletes the session,
 * and a failed beat is silent.
 */
export function useFigReviewHeartbeat(designId: string | undefined, enabled: boolean): void {
  useEffect(() => {
    if (!designId || !enabled) return;
    const importId = figRestore.read(designId)?.importId;
    if (!importId) return;
    let stopped = false;
    let pending = false;
    const beat = () => {
      if (stopped || pending) return;
      pending = true;
      heartbeatFigImport(importId)
        .catch((err: unknown) => {
          if ((err as { status?: number } | null)?.status === 404) {
            stopped = true;
            figRestore.clearSession(designId);
          }
        })
        .finally(() => { pending = false; });
    };
    const onVisible = () => { if (document.visibilityState === "visible") beat(); };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [designId, enabled]);
}
