"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUpIcon, RotateCcwIcon } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  FIG_IMPORT_MAX_BYTES,
  cancelFigImport,
  cancelFigImportKeepalive,
  canvasProblem,
  convertFigImport,
  figImportReportKey,
  heartbeatFigImport,
  listFigFrames,
  startFigImport,
  type FigFrameSummary,
  type FigImportOpened,
  type FigImportPage,
} from "@/lib/canvas";

interface FigImportDialogProps {
  open: boolean;
  onClose(): void;
}

/**
 * Where the dialog is. `upload` is the idle start (also where a failure or an expired session lands, with `error` set);
 * `uploading` (the browser sending the file, with real byte counts) and `parsing` (the whole body is sent; the server
 * starts the importer and reads the file) are the two halves of one request; `loadingFrames` and `converting` are the other
 * in-flight requests; `complete` is a finished conversion on its way to the editor.
 */
type Phase = "upload" | "uploading" | "parsing" | "pages" | "loadingFrames" | "frames" | "converting" | "complete";

const HEARTBEAT_MS = 20_000;
const noop = () => undefined;
const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const count = (n: number) => n.toLocaleString();

/** The server's refusal code, when it sent one. */
const refusalCode = (err: unknown): string | null => {
  const code = (err as { data?: { code?: unknown } } | null)?.data?.code;
  return typeof code === "string" ? code : null;
};

const EXPIRED = "That import expired. Choose the file again.";

const problem = (err: unknown, fallback: string): string => {
  const code = refusalCode(err);
  if (code === "FIG_BUSY") return "Another Figma import is in progress. Try again in a moment.";
  if (code === "FIG_NOT_FOUND") return EXPIRED;
  return canvasProblem(err, fallback);
};

/** Fits the frame's proportions into a 176 x 128 px box. Not a render: only width and height are known. */
function outline(width: number, height: number) {
  const w = Number.isFinite(width) && width > 0 ? width : 1;
  const h = Number.isFinite(height) && height > 0 ? height : 1;
  const scale = Math.min(176 / w, 128 / h);
  return { w: Math.max(4, Math.round(w * scale)), h: Math.max(4, Math.round(h * scale)) };
}

function FramePreview({ frame }: { frame: FigFrameSummary | null }) {
  if (!frame) {
    return (
      <section aria-label="Frame details" className="rounded-xl border border-dashed border-border bg-surface p-3">
        <h3 className="section-label">Frame details</h3>
        <p className="mt-2 type-body-r-xs text-muted">Choose a frame to see its size and contents.</p>
      </section>
    );
  }
  const box = outline(frame.width, frame.height);
  return (
    <section aria-label="Frame details" aria-live="polite" className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-3">
      <h3 className="section-label">Frame details</h3>
      <div className="flex h-36 items-center justify-center rounded-lg bg-bg">
        <div
          data-testid="frame-outline"
          className="h-(--ph) w-(--pw) rounded-sm border-2 border-dashed border-brand-400 bg-brand-50"
          style={{ "--pw": `${box.w}px`, "--ph": `${box.h}px` } as React.CSSProperties}
        />
      </div>
      <p className="type-body-r-xs text-muted">Proportions only. This is not a rendered preview of the Figma frame.</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 type-body-r-xs">
        <dt className="text-muted">Name</dt>
        <dd className="min-w-0 break-words text-fg">{frame.name}</dd>
        <dt className="text-muted">Type</dt>
        <dd className="text-fg">{frame.kind.toLowerCase()}</dd>
        <dt className="text-muted">Size</dt>
        <dd className="text-fg">{Math.round(frame.width)} × {Math.round(frame.height)}</dd>
        <dt className="text-muted">Nesting</dt>
        <dd className="text-fg">level {frame.depth}</dd>
        <dt className="text-muted">Objects</dt>
        <dd className="text-fg">{count(frame.nodeCount)} of 500</dd>
        <dt className="text-muted">Text</dt>
        <dd className="text-fg">{count(frame.textChars)} of 80,000 characters</dd>
        <dt className="text-muted">Unsupported</dt>
        <dd className="text-fg">{frame.unsupportedEstimate > 0 ? `~${count(frame.unsupportedEstimate)} (estimate)` : "none found (estimate)"}</dd>
      </dl>
    </section>
  );
}

/**
 * Designer only. A .fig is uploaded once, a page is chosen, then exactly one frame. Converting creates a draft design
 * and opens it in the existing editor. Unsupported Figma features are reported, never approximated silently.
 *
 * Lifecycle: every request carries the AbortSignal of one controller and a generation number; closing, cancelling or
 * starting the next request invalidates the generation, so a late answer is dropped (and an upload that still created a
 * server session has it cancelled). `sessionRef` holds the id of an open session that was not converted: it is released on
 * close, on unmount and, with a keepalive request, when the page is hidden. While it is open a heartbeat keeps it alive.
 */
export function FigImportDialog({ open, onClose }: FigImportDialogProps) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>("upload");
  const [opened, setOpened] = useState<FigImportOpened | null>(null);
  const [page, setPage] = useState<FigImportPage | null>(null);
  const [frames, setFrames] = useState<FigFrameSummary[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const session = useRef<string | null>(null);
  const inFlight = useRef(false);
  // Bytes the browser reports as sent; null while unknown (before the first event, or on the 401 retry that cannot measure).
  const [sent, setSent] = useState<{ loaded: number | null; total: number | null }>({ loaded: null, total: null });

  const busy = phase === "uploading" || phase === "parsing" || phase === "loadingFrames" || phase === "converting" || phase === "complete";

  /** Starts a request: aborts the previous one and returns what the answer must still match to be used. */
  const begin = () => {
    controller.current?.abort();
    controller.current = new AbortController();
    inFlight.current = true;
    return { gen: ++generation.current, signal: controller.current.signal };
  };
  const stale = (gen: number) => gen !== generation.current;
  const settle = () => {
    inFlight.current = false;
  };
  const invalidate = () => {
    generation.current++;
    controller.current?.abort();
    controller.current = null;
    inFlight.current = false;
  };
  const releaseSession = () => {
    const id = session.current;
    session.current = null;
    if (id) void cancelFigImport(id).catch(noop);
  };

  const clearSession = () => {
    setOpened(null);
    setPage(null);
    setFrames(null);
    setSelected(null);
  };

  const reset = () => {
    setFile(null);
    clearSession();
    setPhase("upload");
    setError(null);
  };

  const close = () => {
    invalidate();
    releaseSession();
    reset();
    onClose();
  };

  // The server dropped the session (heartbeat 404, or the page came back from the back/forward cache after pagehide).
  const expired = useCallback(() => {
    invalidate();
    session.current = null;
    clearSession();
    setPhase("upload");
    setError(EXPIRED);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- invalidate and clearSession only touch refs and state setters
  }, []);

  // The parent closed the dialog without going through close(): same cleanup. It is idempotent (close() already ran it, and
  // a converted session was cleared when the conversion finished), so there is never a second DELETE.
  useEffect(() => {
    if (open) return;
    invalidate();
    releaseSession();
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- these only touch refs and state setters
  }, [open]);

  // Leaving the page: the unmount cancels the session; a hidden page cancels it with a request that survives the page.
  useEffect(() => {
    const onHide = () => {
      const id = session.current;
      session.current = null;
      if (id) cancelFigImportKeepalive(id);
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      generation.current++;
      controller.current?.abort();
      const id = session.current;
      session.current = null;
      if (id) void cancelFigImport(id).catch(noop);
    };
  }, []);

  const sessionId = opened?.importId ?? null;
  const finished = phase === "complete";
  useEffect(() => {
    if (!sessionId || finished) return;
    let stopped = false;
    let pending = false;
    const timer = setInterval(() => {
      if (pending) return;
      pending = true;
      heartbeatFigImport(sessionId)
        .catch((err: unknown) => {
          // Any other failure is transient: the next beat tries again.
          if (!stopped && (err as { status?: number } | null)?.status === 404) expired();
        })
        .finally(() => {
          pending = false;
        });
    }, HEARTBEAT_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [sessionId, finished, expired]);

  function pickFile(next: File | null) {
    setError(null);
    if (!next) {
      setFile(null);
      return;
    }
    if (!next.name.toLowerCase().endsWith(".fig")) {
      setFile(null);
      setError("Choose a .fig file exported from Figma.");
      return;
    }
    if (next.size > FIG_IMPORT_MAX_BYTES) {
      setFile(null);
      setError(`That file is ${mb(next.size)}. The limit is 50 MB.`);
      return;
    }
    setFile(next);
  }

  async function loadFrames(source: FigImportOpened, target: FigImportPage) {
    const { gen, signal } = begin();
    setPage(target);
    setFrames(null);
    setSelected(null);
    setPhase("loadingFrames");
    setError(null);
    try {
      const result = await listFigFrames(source.importId, target.id, signal);
      if (stale(gen)) return;
      setFrames(result.frames);
      setPhase("frames");
      settle();
    } catch (err) {
      if (stale(gen)) return;
      settle();
      setPage(null);
      setFrames(null);
      if (refusalCode(err) === "FIG_NOT_FOUND") {
        session.current = null;
        clearSession();
        setPhase("upload");
      } else {
        setPhase("pages"); // the session is still open: another page, or the same one again
      }
      setError(problem(err, "The frames of that page could not be read."));
    }
  }

  async function loadPage(target: FigImportPage) {
    if (!opened || inFlight.current) return;
    await loadFrames(opened, target);
  }

  async function upload() {
    if (!file || inFlight.current) return;
    const { gen, signal } = begin();
    setPhase("uploading");
    setSent({ loaded: null, total: null });
    setError(null);
    try {
      const result = await startFigImport(file, signal, (event) => {
        if (stale(gen)) return;
        if (event.stage === "parsing") {
          setPhase("parsing");
        } else {
          setPhase("uploading");
          setSent({ loaded: event.loaded, total: event.total });
        }
      });
      if (stale(gen)) {
        // Cancelled or closed while the answer was on its way: the server still opened a session for it.
        void cancelFigImport(result.importId).catch(noop);
        return;
      }
      session.current = result.importId;
      setOpened(result);
      if (result.pages.length === 1) {
        await loadFrames(result, result.pages[0]);
      } else {
        setPhase("pages");
        settle();
      }
    } catch (err) {
      if (stale(gen)) return;
      settle();
      setPhase("upload");
      setError(problem(err, "The .fig could not be read."));
    }
  }

  function discard() {
    invalidate();
    releaseSession();
    clearSession();
    setPhase("upload");
  }

  async function convert() {
    if (!opened || !selected || inFlight.current) return;
    const { gen, signal } = begin();
    setPhase("converting");
    setError(null);
    // The server owns the session while it converts and releases it itself; a DELETE from here (close, the [open] effect,
    // unmount, pagehide) could remove the files mid-persist. Aborting the request is the whole cancel.
    session.current = null;
    try {
      const report = await convertFigImport(opened.importId, selected, signal);
      if (stale(gen)) return;
      setPhase("complete");
      try {
        sessionStorage.setItem(figImportReportKey(report.designId), JSON.stringify(report));
      } catch {
        // The design still opens; only the summary banner is lost.
      }
      router.push(`/canvas/${report.designId}`);
    } catch (err) {
      if (stale(gen)) return;
      settle();
      if (refusalCode(err) === "FIG_NOT_FOUND") {
        clearSession();
        setPhase("upload");
      } else {
        session.current = opened.importId; // a plain failure leaves the session open for another try
        setPhase("frames");
      }
      setError(problem(err, "The frame could not be imported."));
    }
  }

  const chosen = frames?.find((frame) => frame.id === selected) ?? null;
  // Only what the browser reported: bytes and their percentage. Null (unmeasured) falls back to one combined sentence.
  const measured = sent.loaded !== null && sent.total !== null && sent.total > 0;
  const percent = measured ? Math.min(100, Math.floor((sent.loaded! / sent.total!) * 100)) : null;
  const status =
    phase === "uploading"
      ? measured
        ? `Uploading ${mb(sent.loaded!)} of ${mb(sent.total!)} (${percent}%)…`
        : "Uploading and reading the file…"
      : phase === "parsing"
        ? "Starting the importer and reading the file… This can take a few seconds."
        : phase === "loadingFrames"
        ? `Reading ${page?.name ?? "the page"}…`
        : phase === "converting"
          ? "Importing the frame…"
          : phase === "complete"
            ? "Imported. Opening the design…"
            : null;

  return (
    <Modal open={open} onClose={close} maxWidth={640}>
      <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto p-5" role="dialog" aria-labelledby="fig-import-heading">
        <div>
          <h2 id="fig-import-heading" className="type-body-sb-m text-fg">Import from Figma</h2>
          <p className="mt-1 type-body-r-xs text-muted">
            Choose one frame from a .fig file. It becomes a draft design you can edit here. Unsupported Figma features are reported and are not imported.
          </p>
        </div>

        {(phase === "upload" || phase === "uploading" || phase === "parsing") && (
          <div className="flex flex-col gap-3">
            <label className="section-label" htmlFor="fig-file">Figma file</label>
            <input
              id="fig-file"
              type="file"
              accept=".fig,application/zip,application/x-zip-compressed"
              disabled={busy}
              onChange={(event) => pickFile(event.target.files?.[0] ?? null)}
              className="field w-full type-body-r-s"
            />
            <p className="type-body-r-xs text-muted">
              One .fig, up to 50 MB. The file is used only for this import and is deleted afterwards. The largest frame we import has 500 objects and 80,000 characters of text.
            </p>
            {file && <p className="type-body-r-s text-fg">{file.name} · {mb(file.size)}</p>}
          </div>
        )}

        {phase === "pages" && opened && (
          <div className="flex flex-col gap-2">
            <p className="section-label">Page</p>
            <p className="type-body-r-xs text-muted">
              {opened.fileName} · {mb(opened.sizeBytes)} · file read; importer started in {count(opened.timings.openMs ?? opened.timings.totalMs ?? opened.timings.sessionMs)} ms
            </p>
            <div className="flex flex-col gap-1.5">
              {opened.pages.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  disabled={busy}
                  onClick={() => void loadPage(entry)}
                  className="flex items-center justify-between rounded-xl border border-border bg-surface px-3 py-2 text-left hover:bg-brand-50 disabled:opacity-60"
                >
                  <span className="type-body-sb-s text-fg">{entry.name}</span>
                  <span className="type-body-r-xs text-muted">Choose</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {status && (
          <div className="flex items-center justify-center gap-2 py-4 type-body-r-s text-muted">
            <Spinner label={status} /> <span aria-hidden>{status}</span>
          </div>
        )}
        {phase === "uploading" && percent !== null && (
          <progress aria-label="Upload progress" value={sent.loaded!} max={sent.total!} className="h-2 w-full accent-brand-400" />
        )}

        {(phase === "frames" || phase === "converting" || phase === "complete") && frames && (
          <div className="flex min-h-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <p className="section-label">{page?.name} · choose one frame ({count(frames.length)})</p>
              {opened && opened.pages.length > 1 && (
                <Button variant="ghost" size="sm" onClick={() => { setPage(null); setFrames(null); setSelected(null); setPhase("pages"); }} disabled={busy}>
                  Other page
                </Button>
              )}
            </div>
            {frames.length === 0 ? (
              <p className="rounded-xl border border-border bg-surface p-3 type-body-r-s text-muted">
                This page has no frames to import. Choose another page or file.
              </p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-[1fr_13rem]">
                <div className="flex max-h-72 flex-col gap-1.5 overflow-y-auto" role="radiogroup" aria-label="Frames">
                  {frames.map((frame) => {
                    const tooMany = frame.overCap;
                    const tooMuchText = frame.overTextCap;
                    const disabled = busy || tooMany || tooMuchText;
                    return (
                      <label
                        key={frame.id}
                        className={cn(
                          "flex cursor-pointer items-start gap-2 rounded-xl border border-border bg-surface px-3 py-2",
                          frame.id === selected && "border-brand-400 bg-brand-50",
                          (tooMany || tooMuchText) && "cursor-not-allowed opacity-60",
                        )}
                      >
                        <input
                          type="radio"
                          name="fig-frame"
                          className="mt-1"
                          checked={frame.id === selected}
                          disabled={disabled}
                          onChange={() => setSelected(frame.id)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-baseline gap-x-2">
                            <span className="type-body-sb-s text-fg">{frame.name}</span>
                            <span className="type-body-r-xs text-muted">{frame.kind.toLowerCase()} · {Math.round(frame.width)} × {Math.round(frame.height)}</span>
                          </span>
                          <span className="mt-0.5 block type-body-r-xs text-muted">
                            {count(frame.nodeCount)} objects · {count(frame.textChars)} characters
                            {frame.unsupportedEstimate > 0 && (
                              <> · <span title="An estimate; conversion can report a few more.">~{count(frame.unsupportedEstimate)} unsupported (estimate)</span></>
                            )}
                          </span>
                          {tooMany && <span className="mt-1 block type-body-r-xs text-red-600">Too large to import: {count(frame.nodeCount)} objects (limit 500).</span>}
                          {!tooMany && tooMuchText && <span className="mt-1 block type-body-r-xs text-red-600">Too much text: {count(frame.textChars)} characters (limit 80,000).</span>}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <FramePreview frame={chosen} />
              </div>
            )}
            {chosen && (
              <p className="type-body-r-xs text-muted">
                Only this frame is imported. Nested frames become groups. Basic shapes, text and simple vectors become native layers. Masks and frame clipping are applied when they are representable. Linear gradients, several fills and strokes per layer and the supported blend modes are imported; a radial gradient only when it is circular. Any other paint becomes its first visible colour, with a warning. Unsupported masks, advanced vector features and effects are reported. The unsupported count is an estimate; conversion can report a few more.
              </p>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={close}>Cancel</Button>
          {(phase === "upload" || phase === "uploading" || phase === "parsing") && (
            <Button onClick={() => void upload()} disabled={!file || busy} aria-busy={phase !== "upload"}>
              {phase === "upload" ? <FileUpIcon /> : <Spinner size="sm" label={phase === "parsing" ? "Reading" : "Uploading"} />}{" "}
              {phase === "upload" ? "Read file" : phase === "parsing" ? "Reading…" : measured ? "Uploading…" : "Uploading and reading…"}
            </Button>
          )}
          {(phase === "frames" || phase === "converting" || phase === "complete") && (
            <Button onClick={() => void convert()} disabled={!selected || busy} aria-busy={busy}>
              {busy ? <Spinner size="sm" label="Importing" /> : <FileUpIcon />} {busy ? "Importing…" : "Import frame"}
            </Button>
          )}
          {phase === "pages" && opened && (
            <Button variant="secondary" onClick={discard}>
              <RotateCcwIcon /> Choose another file
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
