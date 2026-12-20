"use client";

import { useState } from "react";
import { FileTextIcon, ImageOffIcon } from "lucide-react";
import { assetUrl } from "@/lib/api";
import type { ReviewSlide } from "@/lib/review";

/** The selected slide, large: an image, a video with its poster, or (a PDF page) the numbered page and a link, never an invented picture. Remount per slide (key). */
export function SlideStage({ slide, total }: { slide: ReviewSlide; total: number }) {
  const [failed, setFailed] = useState(false);

  if (slide.kind === "pdf_page") {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-border bg-bg px-6 py-10 text-center">
        <FileTextIcon aria-hidden="true" className="size-8 text-muted" />
        <p className="type-body-sb-s text-fg">Page {slide.position} of {total}</p>
        <a href={assetUrl(slide.mediaUrl)} target="_blank" rel="noreferrer" className="type-body-sb-xs text-brand-800 underline">
          Open the PDF
        </a>
      </div>
    );
  }

  if (slide.kind === "video") {
    return (
      <video
        controls
        playsInline
        preload="metadata"
        src={assetUrl(slide.mediaUrl)}
        poster={slide.posterUrl ? assetUrl(slide.posterUrl) : undefined}
        className="max-h-full max-w-full object-contain"
      />
    );
  }

  if (failed) {
    return (
      <div role="img" aria-label="This image could not be loaded" className="flex flex-col items-center gap-2 text-muted">
        <ImageOffIcon aria-hidden="true" className="size-8" />
        <p className="type-body-r-s">This image could not be loaded.</p>
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={assetUrl(slide.mediaUrl)} alt={total > 1 ? `Slide ${slide.position} of ${total}` : "Design"} onError={() => setFailed(true)} className="max-h-full max-w-full object-contain" />
  );
}
