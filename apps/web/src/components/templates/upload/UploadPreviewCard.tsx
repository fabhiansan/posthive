import type { FigFrameSummary } from "@/lib/canvas";
import { blockedReason, mb, sizeLabel } from "@/lib/template-upload";
import { EmptyWell } from "./UploadSummaryCard";

/**
 * The card beside the upload: real values only. Before the next step there is no render of the file, so the well is an
 * empty outline; the frame count and size appear once the server has read the page.
 */
export function UploadPreviewCard({ file, frames, page }: { file: File | null; frames: readonly FigFrameSummary[]; page?: { index: number; total: number } | null }) {
  // A size is shown only when every importable frame has it; otherwise the size is set by the first frame chosen.
  const open = frames.filter((f) => !blockedReason(f));
  const first = open.length > 0 && open.every((f) => sizeLabel(f) === sizeLabel(open[0])) ? open[0] : undefined;
  const rows = [
    { label: "File name", value: file?.name ?? null },
    { label: "File size", value: file ? mb(file.size) : null },
    { label: "File type", value: file ? ".fig" : null },
    { label: "Frames found", value: frames.length > 0 ? String(frames.length) : null },
    { label: "Frame size", value: first ? `${sizeLabel(first)} px` : null },
  ];
  return (
    <section aria-label="Upload preview" className="card flex min-w-0 flex-col gap-4 p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="type-body-sb-m text-fg">Upload preview</h2>
        {page && <p className="type-body-r-xs text-muted">Page {page.index} of {page.total}</p>}
      </div>
      <EmptyWell className="max-h-92">The rendered preview appears on the next step</EmptyWell>
      <dl className="flex flex-col gap-3">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4">
            <dt className="type-body-r-s text-muted">{row.label}</dt>
            <dd className={row.value ? "min-w-0 break-all text-right type-body-m-s text-fg" : "text-right type-body-r-s text-neutral-500"}>{row.value ?? "Not known yet"}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
