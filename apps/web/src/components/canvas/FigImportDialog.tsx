"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileUpIcon, RotateCcwIcon } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import {
  FIG_IMPORT_MAX_BYTES,
  cancelFigImport,
  canvasProblem,
  convertFigImport,
  figImportReportKey,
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

const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const count = (n: number) => n.toLocaleString();

/** The server's refusal code, when it sent one. */
const refusalCode = (err: unknown): string | null => {
  const code = (err as { data?: { code?: unknown } } | null)?.data?.code;
  return typeof code === "string" ? code : null;
};

const problem = (err: unknown, fallback: string): string => {
  const code = refusalCode(err);
  if (code === "FIG_BUSY") return "Another Figma import is in progress. Try again in a moment.";
  if (code === "FIG_NOT_FOUND") return "That import expired. Choose the file again.";
  return canvasProblem(err, fallback);
};

/**
 * Designer only. A .fig is uploaded once, a page is chosen, then exactly one frame. Converting creates a draft design
 * and opens it in the existing editor. Unsupported Figma features are reported, never approximated silently.
 */
export function FigImportDialog({ open, onClose }: FigImportDialogProps) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [opened, setOpened] = useState<FigImportOpened | null>(null);
  const [page, setPage] = useState<FigImportPage | null>(null);
  const [frames, setFrames] = useState<FigFrameSummary[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const converted = useRef(false);

  const reset = () => {
    setFile(null);
    setOpened(null);
    setPage(null);
    setFrames(null);
    setSelected(null);
    setBusy(false);
    setError(null);
    converted.current = false;
  };

  const close = () => {
    if (busy) return;
    if (opened && !converted.current) void cancelFigImport(opened.importId).catch(() => undefined);
    reset();
    onClose();
  };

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
    setPage(target);
    setFrames(null);
    setSelected(null);
    setBusy(true);
    setError(null);
    try {
      const result = await listFigFrames(source.importId, target.id);
      setFrames(result.frames);
    } catch (err) {
      setPage(null);
      setOpened(null);
      setError(problem(err, "The frames of that page could not be read. Choose the file again."));
    } finally {
      setBusy(false);
    }
  }

  async function loadPage(target: FigImportPage) {
    if (!opened || busy) return;
    await loadFrames(opened, target);
  }

  async function upload() {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await startFigImport(file);
      converted.current = false;
      setOpened(result);
      if (result.pages.length === 1) {
        await loadFrames(result, result.pages[0]);
      }
    } catch (err) {
      setError(problem(err, "The .fig could not be read."));
    } finally {
      setBusy(false);
    }
  }

  function discard() {
    if (opened && !converted.current) void cancelFigImport(opened.importId).catch(() => undefined);
    setOpened(null);
    setPage(null);
    setFrames(null);
    setSelected(null);
  }

  async function convert() {
    if (!opened || !selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      const report = await convertFigImport(opened.importId, selected);
      converted.current = true;
      try {
        sessionStorage.setItem(figImportReportKey(report.designId), JSON.stringify(report));
      } catch {
        // The design still opens; only the summary banner is lost.
      }
      router.push(`/canvas/${report.designId}`);
    } catch (err) {
      if (refusalCode(err) === "FIG_NOT_FOUND") {
        setOpened(null);
        setPage(null);
        setFrames(null);
        setSelected(null);
      }
      setError(problem(err, "The frame could not be imported."));
      setBusy(false);
    }
  }

  const step = !opened ? "upload" : !page ? "page" : !frames ? "frames-loading" : "frames";
  const chosen = frames?.find((frame) => frame.id === selected) ?? null;

  return (
    <Modal open={open} onClose={close} maxWidth={640}>
      <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto p-5" role="dialog" aria-labelledby="fig-import-heading">
        <div>
          <h2 id="fig-import-heading" className="type-body-sb-m text-fg">Import from Figma</h2>
          <p className="mt-1 type-body-r-xs text-muted">
            Choose one frame from a .fig file. It becomes a draft design you can edit here. Unsupported Figma features are reported and are not imported.
          </p>
        </div>

        {step === "upload" && (
          <div className="flex flex-col gap-3">
            <label className="section-label" htmlFor="fig-file">Figma file</label>
            <input
              id="fig-file"
              type="file"
              accept=".fig"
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

        {step === "page" && opened && (
          <div className="flex flex-col gap-2">
            <p className="section-label">Page</p>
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

        {step === "frames-loading" && opened && (
          <div className="flex items-center justify-center gap-2 py-8 type-body-r-s text-muted">
            <Spinner label="Reading frames" /> Reading {page?.name}…
          </div>
        )}

        {step === "frames" && frames && (
          <div className="flex min-h-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <p className="section-label">{page?.name} · choose one frame</p>
              {opened && opened.pages.length > 1 && (
                <Button variant="ghost" size="sm" onClick={() => { setPage(null); setFrames(null); setSelected(null); }} disabled={busy}>
                  Other page
                </Button>
              )}
            </div>
            {frames.length === 0 ? (
              <p className="rounded-xl border border-border bg-surface p-3 type-body-r-s text-muted">
                This page has no frames to import. Choose another page or file.
              </p>
            ) : (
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
          <Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button>
          {step === "upload" && (
            <Button onClick={() => void upload()} disabled={!file || busy} aria-busy={busy}>
              {busy ? <Spinner size="sm" label="Reading" /> : <FileUpIcon />} {busy ? "Reading…" : "Read file"}
            </Button>
          )}
          {step === "frames" && (
            <Button onClick={() => void convert()} disabled={!selected || busy} aria-busy={busy}>
              {busy ? <Spinner size="sm" label="Importing" /> : <FileUpIcon />} {busy ? "Importing…" : "Import frame"}
            </Button>
          )}
          {step === "page" && opened && (
            <Button
              variant="secondary"
              onClick={() => { discard(); }}
              disabled={busy}
            >
              <RotateCcwIcon /> Choose another file
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
