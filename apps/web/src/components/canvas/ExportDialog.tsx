"use client";

import { useEffect, useState } from "react";
import { DownloadIcon } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { platformLabel } from "@/lib/platforms";
import type { ExportChoice, ExportFormat, ExportPlatform } from "@/lib/exportFiles";

const FORMAT_LABEL: Record<ExportFormat, string> = { png: "PNG", jpeg: "JPG", pdf: "PDF" };
const OPTIONS: Record<ExportPlatform, ExportFormat[]> = {
  linkedin: ["pdf", "png", "jpeg"],
  instagram: ["png", "jpeg", "pdf"],
  generic: ["png", "jpeg", "pdf"],
};

const defaultFormat = (platform: ExportPlatform): ExportFormat => (platform === "linkedin" ? "pdf" : "png");

interface ExportDialogProps {
  open: boolean;
  onClose(): void;
  /** The post's channels; only LinkedIn and Instagram get a card. Empty/other = one generic card. */
  platforms: readonly string[];
  slides: number;
  width: number;
  height: number;
  /** Downloads every selected output. Throw to keep the dialog open (the caller reports the error). */
  onExport(choices: ExportChoice[]): Promise<void>;
}

/**
 * "Export design": a download-only dialog. It follows the supplied reference: one card per target platform, the
 * platform default selected (LinkedIn PDF, Instagram PNG), the actual dimensions and the file/page/ZIP result.
 * Export never touches the compose draft; the caller downloads and closes.
 */
export function ExportDialog({ open, onClose, platforms, slides, width, height, onExport }: ExportDialogProps) {
  const cards: ExportPlatform[] = [
    ...(platforms.includes("linkedin") ? (["linkedin"] as const) : []),
    ...(platforms.includes("instagram") ? (["instagram"] as const) : []),
  ];
  const targets: ExportPlatform[] = cards.length > 0 ? cards : ["generic"];
  const [formats, setFormats] = useState<Record<string, ExportFormat>>({});
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormats(Object.fromEntries(targets.map((p) => [p, defaultFormat(p)])));
    setExporting(false);
  }, [open]); // the targets are derived from the post, which cannot change while the dialog is open

  const result = (format: ExportFormat) => {
    const files = slides > 1 ? (format === "pdf" ? `1 PDF file · ${slides} pages` : `${slides} ${FORMAT_LABEL[format]} files (.zip)`) : format === "pdf" ? "1 PDF file" : `1 ${FORMAT_LABEL[format]} file`;
    return `${files} · ${width} × ${height}`;
  };

  async function run() {
    if (exporting) return;
    setExporting(true);
    try {
      await onExport(targets.map((platform) => ({ platform, format: formats[platform] ?? defaultFormat(platform) })));
      onClose();
    } catch {
      // the caller showed the reason; keep the dialog open so the person can try again
    } finally {
      setExporting(false);
    }
  }

  return (
    <Modal open={open} onClose={() => { if (!exporting) onClose(); }} maxWidth={620}>
      <div className="flex max-h-[85vh] flex-col gap-4 p-5" role="dialog" aria-labelledby="export-heading">
        <div>
          <h2 id="export-heading" className="type-body-sb-m text-fg">Export design</h2>
          <p className="mt-1 type-body-r-xs text-muted">Format follows the target platform. A carousel with more than one slide can be exported as PDF.</p>
        </div>

        <div className="flex flex-col gap-3">
          {targets.map((platform) => (
            <div key={platform} className="rounded-xl border border-border bg-surface p-3">
              <p className="type-body-sb-s text-fg">
                {platform === "generic" ? "Design" : platformLabel(platform)} · {slides > 1 ? "Carousel" : "Single Image/Video"} · {slides} {slides === 1 ? "slide" : "slides"}
              </p>
              <p className="mt-0.5 type-body-r-xs text-muted">{result(formats[platform] ?? defaultFormat(platform))}</p>
              <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={`${platform === "generic" ? "Design" : platformLabel(platform)} format`}>
                {OPTIONS[platform].map((format) => (
                  <button
                    key={format}
                    type="button"
                    aria-pressed={(formats[platform] ?? defaultFormat(platform)) === format}
                    onClick={() => setFormats((f) => ({ ...f, [platform]: format }))}
                    className={cn("chip px-3 py-1.5 type-body-sb-xs", (formats[platform] ?? defaultFormat(platform)) === format && "chip-active")}
                  >
                    {FORMAT_LABEL[format]}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        <p className="type-body-r-xs text-muted">The download goes to your device. The saved design on the content draft does not change.</p>

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={exporting}>Cancel</Button>
          <Button onClick={() => void run()} disabled={exporting} aria-busy={exporting}>
            {exporting ? <Spinner size="sm" label="Exporting" /> : <DownloadIcon />} {exporting ? "Exporting…" : "Export"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
