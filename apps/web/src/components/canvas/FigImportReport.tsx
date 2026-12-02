"use client";

import { useEffect, useState } from "react";
import { XIcon } from "lucide-react";
import { figImportReportKey, type FigImportReport as FigReport } from "@/lib/canvas";

const count = (n: number) => n.toLocaleString();

/** What a finished .fig import says about itself, once, on the design it created. */
export function FigImportReport({ designId }: { designId: string }) {
  const [report, setReport] = useState<FigReport | null>(null);

  useEffect(() => {
    let live = true;
    try {
      const raw = sessionStorage.getItem(figImportReportKey(designId));
      if (raw) {
        const parsed = JSON.parse(raw) as FigReport;
        if (live) setReport(parsed);
      }
    } catch {
      // A missing or unreadable summary must never stop the editor from opening.
    }
    return () => { live = false; };
  }, [designId]);

  if (!report) return null;

  const dismiss = () => {
    setReport(null);
    try { sessionStorage.removeItem(figImportReportKey(designId)); } catch { /* the banner is already gone */ }
  };

  const unsupported = report.unsupported.slice(0, 4);
  const more = report.unsupported.length - unsupported.length;
  const warnings = report.counts.warningCount;

  return (
    <div className="flex items-start gap-3" role="status">
      <div className="min-w-0 flex-1">
        <p className="type-body-sb-s text-fg">Imported “{report.frame.name}”</p>
        <p className="type-body-r-xs text-muted">
          {count(report.counts.sourceNodes)} source objects → {count(report.counts.convertedNodes)} native objects
          {" · "}{count(report.counts.unsupportedNodes)} unsupported skipped
          {" · "}{count(report.assets.saved)} {report.assets.saved === 1 ? "image" : "images"} saved
          {warnings > 0 && <> · {count(warnings)} {warnings === 1 ? "warning" : "warnings"}</>}
        </p>
        {unsupported.length > 0 && (
          <p className="type-body-r-xs text-muted">
            Not imported: {unsupported.map((item) => `${item.nodeName} (${item.nodeType})`).join(", ")}
            {more > 0 && ` and ${count(more)} more`}.
          </p>
        )}
        <p className="type-body-r-xs text-muted">Unsupported Figma features are not imported; nothing was approximated silently.</p>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss import report"
        className="rounded-lg p-1 text-muted outline-none hover:bg-neutral-100 hover:text-fg focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <XIcon className="size-4" />
      </button>
    </div>
  );
}
