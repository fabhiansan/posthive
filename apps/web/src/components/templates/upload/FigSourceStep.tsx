import { useRef, useState } from "react";
import { FileIcon, UploadCloudIcon } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import type { FigImportOpened } from "@/lib/canvas";
import { cn } from "@/lib/cn";
import { mb } from "@/lib/template-upload";
import type { FigPhase } from "./useFigImport";

/**
 * The upload step: a drop area and, once a file is chosen, a card for it. The file is sent as soon as it is chosen, so the
 * "Uploaded" pill means the server holds it; the bar shows the real bytes sent while they are measurable, and nothing
 * (just the words) while the server reads the file.
 */
export function FigSourceStep({ file, error, phase, sent, opened, pageId, onPick, onRetry, onPage }: {
  file: File | null;
  error: string | null;
  phase: FigPhase;
  sent: { loaded: number | null; total: number | null };
  opened: FigImportOpened | null;
  pageId: string | null;
  onPick(file: File | null): void;
  onRetry(): void;
  onPage(id: string): void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const reading = phase === "uploading";
  const measured = reading && sent.loaded !== null && sent.total !== null && sent.total > 0;
  const percent = measured ? Math.min(100, Math.floor((sent.loaded! / sent.total!) * 100)) : 0;
  const choose = (files: FileList | null | undefined) => {
    const next = files?.[0];
    if (next) onPick(next);
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section aria-labelledby="source-heading" className="card flex flex-col gap-4 p-5">
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="source-heading" className="type-body-sb-m text-fg">Upload source file</h2>
          <p className="type-body-r-xs text-muted">Deleted from the server after the import</p>
        </div>
        <div
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); choose(e.dataTransfer.files); }}
          className={cn("dropzone flex min-h-62 flex-col items-center justify-center gap-3 bg-brand-50 px-6 py-8 text-center", over && "border-brand-500 bg-brand-100")}
        >
          <UploadCloudIcon aria-hidden className="size-10 text-neutral-500" />
          <p className="type-body-m-m text-fg">Drag &amp; drop your Figma file here</p>
          <p className="type-body-r-s text-muted">.fig only · Up to 50 MB</p>
          <Button variant="secondary" disabled={reading} onClick={() => input.current?.click()}>Browse files</Button>
          <input ref={input} type="file" accept=".fig,application/zip,application/x-zip-compressed" hidden aria-label="Figma file" onChange={(e) => { choose(e.target.files); e.target.value = ""; }} />
        </div>
        <p className="type-body-r-xs text-muted">A frame can have up to 500 objects and 80,000 characters of text. Frames become slides; text and images stay editable.</p>
        {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">{error}</p>}
      </section>

      {file && (
        <section aria-labelledby="uploaded-heading" className="card flex flex-col gap-4 p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="uploaded-heading" className="type-body-sb-m text-fg">Uploaded file</h2>
            <p className="type-body-r-xs text-muted">1 file</p>
          </div>
          <div className="flex items-start gap-4">
            <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-xl bg-brand-100 text-brand-800 [&_svg]:size-6"><FileIcon /></span>
            <div className="min-w-0 flex-1">
              <p className="break-all type-body-sb-s text-fg">{file.name}</p>
              <p className="type-body-r-xs text-muted">Figma document · {mb(file.size)}</p>
            </div>
            {opened ? (
              <span className="rounded-md bg-green-50 px-2 py-0.5 type-body-m-xs text-green-700">Uploaded</span>
            ) : reading ? (
              <span className="rounded-md bg-neutral-100 px-2 py-0.5 type-body-m-xs text-neutral-800">Uploading</span>
            ) : null}
          </div>
          {reading && (
            <div role="status" className="flex flex-col gap-1.5">
              {measured && (
                <div
                  role="progressbar"
                  aria-label="Upload progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent}
                  className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-100"
                >
                  <div
                    className="h-full w-(--w) rounded-full bg-green-600"
                    style={{ "--w": `${percent}%` } as React.CSSProperties}
                  />
                </div>
              )}
              <p className="flex items-center gap-2 type-body-r-xs text-muted">
                {!measured && <Spinner size="sm" label="Reading the file" />}
                {measured ? `Uploading ${mb(sent.loaded!)} of ${mb(sent.total!)} · ${percent}%` : "Reading the file…"}
              </p>
            </div>
          )}
          {opened && opened.pages.length > 1 && (
            <label className="block" htmlFor="source-page">
              <span className="type-body-sb-xs text-muted">Figma page</span>
              <select id="source-page" value={pageId ?? ""} disabled={phase !== "idle"} onChange={(e) => onPage(e.target.value)} className="field mt-1.5">
                {!pageId && <option value="" disabled>Choose a page</option>}
                {opened.pages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <div className="flex flex-wrap gap-2 border-t border-border pt-4">
            {!opened && !reading && error && <Button onClick={onRetry}>Try again</Button>}
            <Button variant="secondary" disabled={reading} onClick={() => input.current?.click()}>Replace file</Button>
            <Button variant="secondary" onClick={() => onPick(null)}>Remove file</Button>
          </div>
        </section>
      )}
    </div>
  );
}
