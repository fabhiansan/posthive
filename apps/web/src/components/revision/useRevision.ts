"use client";

import { useCallback, useEffect, useState } from "react";
import { loadRevision, type RevisionData } from "@/lib/revision";

export type RevisionLoad =
  | { kind: "loading" }
  | { kind: "ready"; data: RevisionData }
  | { kind: "forbidden" | "notFound" }
  | { kind: "failed"; message: string };

/** The post and the Admin's rejection of it, for the Revision page and the editor's revision mode. `reload` asks again (after Assign again). */
export function useRevision(jobId: string | null) {
  const [load, setLoad] = useState<RevisionLoad>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!jobId) return;
    let live = true;
    loadRevision(jobId).then(
      (data) => { if (live) setLoad({ kind: "ready", data }); },
      (e: unknown) => {
        if (!live) return;
        const status = (e as { status?: number } | null)?.status;
        setLoad(status === 403 ? { kind: "forbidden" } : status === 404 ? { kind: "notFound" } : { kind: "failed", message: e instanceof Error ? e.message : "Something went wrong. Try again." });
      },
    );
    return () => { live = false; };
  }, [jobId, attempt]);

  // keep the last answer on screen while a reload runs: the page does not flash back to a skeleton after Assign again
  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { load, reload };
}
