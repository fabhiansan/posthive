"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  FIG_IMPORT_MAX_BYTES,
  cancelFigImport,
  cancelFigImportKeepalive,
  convertFigImport,
  figImportReportKey,
  heartbeatFigImport,
  listFigFrames,
  startFigImport,
  type FigFrameSummary,
  type FigImportOpened,
  type FigImportReport,
} from "@/lib/canvas";
import { figRestore, type FigRestoreBundle } from "@/lib/figRestore";
import { CONVERT_DEADLINE_MS, EXPIRED, figProblem, mb, moveId, MAX_FRAMES, refusalCode, selectAllIds } from "@/lib/template-upload";

const HEARTBEAT_MS = 20_000;
const noop = () => undefined;

export type FigPhase = "idle" | "uploading" | "loadingFrames" | "converting";

/**
 * The .fig import of the Upload Template wizard. Every request carries the signal of one controller and a generation number,
 * so a late answer is dropped. The server session lives from the upload to the convert: it is released on discard, on unmount
 * and when the page is hidden, and a heartbeat keeps it alive. A plain convert attempt ends it on the server, so a failed or
 * stopped convert leaves `lost` set: "Try again" uploads the kept File again and restores the frames that still exist.
 * A Review convert (`keepSession`) keeps the session on success AND on failure (the picks stay, a retry replays the stored result,
 * unless the server says the session is gone). It is reopened from Studio: `handOff()` must run before navigating to Studio so the
 * unmount does not delete it, and `restore()` reopens it from the sessionStorage bundle (`lib/figRestore.ts`).
 */
export function useFigImport() {
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<FigPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<FigImportOpened | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const [frames, setFrames] = useState<FigFrameSummary[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [report, setReport] = useState<FigImportReport | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [lost, setLost] = useState(false);
  const [sent, setSent] = useState<{ loaded: number | null; total: number | null }>({ loaded: null, total: null });
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const session = useRef<string | null>(null);
  const timedOut = useRef(false);
  const remembered = useRef<{ pageId: string | null; picked: string[] }>({ pageId: null, picked: [] });
  const bundleDesign = useRef<string | null>(null); // set by restore(): the bundle that must forget a session the server dropped
  const restored = useRef(false);

  const begin = () => {
    controller.current?.abort();
    controller.current = new AbortController();
    return { gen: ++generation.current, signal: controller.current.signal };
  };
  const stale = (gen: number) => gen !== generation.current;
  const release = () => {
    const id = session.current;
    session.current = null;
    if (id) void cancelFigImport(id).catch(noop);
  };

  const clearSession = () => {
    session.current = null;
    setOpened(null);
    setPageId(null);
    setFrames([]);
    setPicked([]);
  };

  const expired = () => {
    clearSession();
    setLost(true);
    setError(EXPIRED);
    if (bundleDesign.current) figRestore.clearSession(bundleDesign.current);
  };

  useEffect(() => {
    const onHide = () => {
      if (restored.current) return; // a Review reopened from Studio is a live session the user may come back to; the server's TTL ends it
      const id = session.current;
      session.current = null;
      if (id) cancelFigImportKeepalive(id);
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      generation.current++;
      controller.current?.abort();
      release();
    };
  }, []);

  const sessionId = opened?.importId ?? null;
  useEffect(() => {
    if (!sessionId || phase === "converting") return;
    let pending = false;
    const timer = setInterval(() => {
      if (pending) return;
      pending = true;
      heartbeatFigImport(sessionId)
        .catch((err: unknown) => {
          if ((err as { status?: number } | null)?.status === 404) expired();
        })
        .finally(() => { pending = false; });
    }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [sessionId, phase]);

  // One shared clock while converting: the deadline is the whole request's, there is no per-frame progress to show.
  useEffect(() => {
    if (phase !== "converting") return;
    setElapsed(0);
    const start = Date.now();
    const timer = setInterval(() => {
      const ms = Date.now() - start;
      setElapsed(ms);
      if (ms >= CONVERT_DEADLINE_MS) {
        timedOut.current = true;
        controller.current?.abort();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [phase]);

  const pickFile = useCallback((next: File | null) => {
    setError(null);
    setLost(false);
    if (!next) return setFile(null);
    if (!next.name.toLowerCase().endsWith(".fig")) {
      setFile(null);
      return setError("Choose a .fig file exported from Figma.");
    }
    if (next.size > FIG_IMPORT_MAX_BYTES) {
      setFile(null);
      return setError(`That file is ${mb(next.size)}. The limit is 50 MB.`);
    }
    setFile(next);
  }, []);

  async function loadFrames(importId: string, id: string, keep: string[] = []) {
    const { gen, signal } = begin();
    setPageId(id);
    setFrames([]);
    setPicked([]);
    setPhase("loadingFrames");
    setError(null);
    try {
      const result = await listFigFrames(importId, id, signal);
      if (stale(gen)) return false;
      setFrames(result.frames);
      setPicked(keep.filter((k) => result.frames.some((f) => f.id === k)));
      setPhase("idle");
      return true;
    } catch (err) {
      if (stale(gen)) return false;
      setPhase("idle");
      setPageId(null);
      if (refusalCode(err) === "FIG_NOT_FOUND" || (err as { status?: number } | null)?.status === 404) {
        expired();
        return false;
      }
      setError(figProblem(err, "The frames of that page could not be read."));
      return false;
    }
  }

  /** Uploads the file and opens its session. Resolves true when the wizard may show the frames step. */
  async function open() {
    if (!file || phase !== "idle") return false;
    const keep = remembered.current;
    remembered.current = { pageId: null, picked: [] };
    restored.current = false;
    bundleDesign.current = null;
    const { gen, signal } = begin();
    setPhase("uploading");
    setSent({ loaded: null, total: null });
    setError(null);
    setLost(false);
    try {
      const result = await startFigImport(file, signal, (event) => {
        if (!stale(gen)) setSent(event.stage === "parsing" ? { loaded: null, total: null } : { loaded: event.loaded, total: event.total });
      });
      if (stale(gen)) {
        void cancelFigImport(result.importId).catch(noop); // cancelled while the answer was on its way: the server still opened a session
        return false;
      }
      session.current = result.importId;
      setOpened(result);
      const only = result.pages.length === 1 ? result.pages[0].id : null;
      const again = keep.pageId && result.pages.some((p) => p.id === keep.pageId) ? keep.pageId : only;
      if (again) return await loadFrames(result.importId, again, keep.picked);
      setPhase("idle");
      return true;
    } catch (err) {
      if (stale(gen)) return false;
      setPhase("idle");
      setError(figProblem(err, "The .fig could not be read."));
      return false;
    }
  }

  async function choosePage(id: string) {
    if (opened && phase === "idle") await loadFrames(opened.importId, id);
  }

  /** Reopens the kept session of a design the Studio was opened from: the frames and the picks are read again from the live session. */
  async function restore(bundle: FigRestoreBundle) {
    if (!bundle.importId) return false;
    session.current = bundle.importId;
    restored.current = true;
    bundleDesign.current = bundle.designId;
    remembered.current = { pageId: null, picked: [] };
    setFile(null);
    setReport(null);
    setLost(false);
    setError(null);
    setOpened({ ...bundle.opened, importId: bundle.importId });
    if (!bundle.pageId) return true;
    return loadFrames(bundle.importId, bundle.pageId, bundle.picked ?? []);
  }

  /** The Studio takes the session over: the unmount must not delete it. Call before every navigation to the Studio. */
  function handOff() {
    session.current = null;
  }

  /**
   * One request for the chosen frames in slide order. Returns the report, or null (the reason is in `error`). `target` updates
   * that design. `keepSession` (Review only, which reopens from Studio) asks the server to keep the session; by default the
   * convert ends it, as for every one-shot import.
   */
  async function convert(target?: { designId: string; version: number }, keepSession = false) {
    if (!opened || picked.length === 0 || picked.length > MAX_FRAMES || phase !== "idle") return null;
    const importId = opened.importId;
    const { gen, signal } = begin();
    timedOut.current = false;
    setPhase("converting");
    setError(null);
    // The server owns the session while it converts and ends it itself; a DELETE from here could remove the files mid-save.
    session.current = null;
    remembered.current = { pageId, picked };
    try {
      const result = await convertFigImport(importId, picked, signal, { ...(keepSession && { keepSession: true as const }), ...target });
      if (stale(gen)) return null;
      setPhase("idle");
      try { sessionStorage.setItem(figImportReportKey(result.designId), JSON.stringify(result)); } catch { /* only the banner in Canvas is lost */ }
      setReport(result);
      return result;
    } catch (err) {
      const stopped = stale(gen) && !timedOut.current;
      setPhase("idle");
      // Review keeps the server session, so a failed convert (lost answer, 409 in progress) is retried with the same picks: the server replays the stored result.
      if (keepSession && !stopped && refusalCode(err) !== "FIG_NOT_FOUND") {
        session.current = importId;
        setError(timedOut.current ? "The import took longer than 4 minutes. Your frames are still chosen: try again, or choose fewer frames." : `${figProblem(err, "The frames could not be imported.")} Your frames are still chosen. Try again to finish the import.`);
        return null;
      }
      clearSession();
      setLost(true);
      setError(stopped ? "Import stopped. Nothing was created if it stopped in time. Try again to choose the frames." : timedOut.current ? "The import took longer than 4 minutes and was stopped. Try again with fewer frames." : figProblem(err, "The frames could not be imported."));
      return null;
    }
  }

  /** Stops a running convert (the user confirmed). */
  function stop() {
    generation.current++;
    controller.current?.abort();
    clearSession();
    setPhase("idle");
    setLost(true);
    setError("Import stopped. If it was nearly finished, the design may still appear in your Canvas designs. Try again to choose the frames.");
  }

  function discard() {
    generation.current++;
    controller.current?.abort();
    release();
    clearSession();
    setPhase("idle");
    setError(null);
    setLost(false);
    setReport(null);
  }

  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const setAll = () => setPicked((p) => selectAllIds(frames, p));
  const clear = () => setPicked([]);
  const move = (at: number, by: -1 | 1) => setPicked((p) => moveId(p, at, by));
  const keepFirst = () => setPicked((p) => p.slice(0, MAX_FRAMES));

  return { file, phase, error, opened, pageId, frames, picked, report, elapsed, lost, sent, pickFile, open, choosePage, convert, restore, handOff, stop, discard, toggle, setAll, clear, move, keepFirst, setError, setPicked };
}
