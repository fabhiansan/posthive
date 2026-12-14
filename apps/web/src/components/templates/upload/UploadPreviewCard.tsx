"use client";

import { useMemo } from "react";
import type { FigFrameSummary } from "@/lib/canvas";
import { blockedReason, mb, sizeLabel } from "@/lib/template-upload";
import { FigImportPreview } from "./FigImportPreview";
import { EmptyWell } from "./UploadSummaryCard";
import { useFigPreview } from "./useFigPreview";

/**
 * The card beside the upload: real values only. Once the server has read the page, the first importable frame (file order)
 * is rendered by the review step's engine preview; the frame count and size appear with it. It only reads the live import
 * session: it never converts, creates a design or ends the session.
 */
export function UploadPreviewCard({ file, frames, page, importId }: { file: File | null; frames: readonly FigFrameSummary[]; page?: { index: number; total: number } | null; importId?: string | null }) {
  // A size is shown only when every importable frame has it; otherwise the size is set by the first frame chosen.
  const open = frames.filter((f) => !blockedReason(f));
  const firstId = open[0]?.id;
  const ids = useMemo(() => (firstId ? [firstId] : []), [firstId]);
  const preview = useFigPreview(importId ?? null, ids, !!importId && !!firstId);
  const art = preview.data?.art;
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
      {!importId || !firstId ? (
        <EmptyWell className="max-h-92">No preview yet</EmptyWell>
      ) : art ? (
        <FigImportPreview importId={importId} art={art} />
      ) : preview.loading ? (
        <EmptyWell className="max-h-92"><span role="status">Rendering the first frame...</span></EmptyWell>
      ) : (
        <EmptyWell className="max-h-92">The first frame could not be rendered.</EmptyWell>
      )}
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
