"use client";

import { useState } from "react";
import { FileTextIcon, ImageOffIcon } from "lucide-react";
import { assetUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { DesignPreview } from "@/lib/design-preview";

/** The design a Studio post was submitted with: its own files in slide order, at their own proportions (contained, never cropped). */
export function PathAPreview({ preview, approvalRequired = true }: { preview: DesignPreview; approvalRequired?: boolean }) {
  // A file that fails stays in its own place with a plain note; the others still show
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());

  if (preview.kind === "empty" || preview.kind === "unavailable") {
    return (
      <div role="status" className="flex items-start gap-3 rounded-xl border border-dashed border-neutral-300 px-4 py-4">
        <ImageOffIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <p className="type-body-m-m text-fg">{preview.kind === "empty" ? (approvalRequired ? "No design submitted for review yet" : "No design saved for publishing yet") : "Design preview unavailable"}</p>
      </div>
    );
  }

  if (preview.kind === "pdf") {
    return (
      <a
        href={assetUrl(preview.file)}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Open PDF, ${preview.slides} ${preview.slides === 1 ? "page" : "pages"}`}
        className="flex items-center gap-3 rounded-xl border border-border bg-bg px-4 py-4 text-fg hover:bg-neutral-100"
      >
        <FileTextIcon aria-hidden="true" className="size-8 shrink-0 text-muted-foreground" />
        <span className="min-w-0">
          <span className="block type-body-sb-s">Open PDF</span>
          <span className="block type-body-r-xs text-muted-foreground">{preview.slides} {preview.slides === 1 ? "page" : "pages"} · opens in a new tab</span>
        </span>
      </a>
    );
  }

  const many = preview.files.length > 1;
  const name = approvalRequired ? "Submitted design" : "Post design";
  const ratio = { "--ar": `${preview.width} / ${preview.height}` } as React.CSSProperties;
  return (
    <ol aria-label={name} style={ratio} className={cn("grid gap-3", many ? "grid-cols-2 sm:grid-cols-3" : "max-w-sm grid-cols-1")}>
      {preview.files.map((url, i) => (
        <li key={`${url}-${i}`} className="aspect-(--ar) overflow-hidden rounded-xl bg-bg">
          {gone.has(url) ? (
            <div className="flex size-full flex-col items-center justify-center gap-1.5 p-2 text-center text-muted-foreground">
              <ImageOffIcon aria-hidden="true" className="size-5" />
              <span className="type-body-r-xxs">Preview unavailable</span>
            </div>
          ) : (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={assetUrl(url)}
              alt={many ? `Slide ${i + 1} of ${preview.files.length}` : name}
              loading="lazy"
              className="size-full object-contain"
              onError={() => setGone((g) => new Set(g).add(url))}
            />
          )}
        </li>
      ))}
    </ol>
  );
}
