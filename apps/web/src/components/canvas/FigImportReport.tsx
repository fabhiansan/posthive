"use client";

import { useEffect, useState } from "react";
import { XIcon } from "lucide-react";
import { figImportReportKey, type FigImportReport as FigReport } from "@/lib/canvas";

const count = (n: number) => n.toLocaleString();

const WARNING_LABELS: Record<string, string> = {
  "unsupported-fill-fallback": "Unsupported paints approximated by a solid colour",
  "unsupported-fill": "Unsupported fills not imported",
  "unsupported-stroke": "Inside and outside strokes drawn centred",
  "container-paint-dropped": "Group and frame fills and strokes not imported",
  "mixed-image-fill": "Image fills that cover other fills imported alone",
  mask: "Unsupported masks left unclipped",
  "blend-mode": "Unsupported blend modes not applied",
  "blend-mode-approximated": "Blend modes approximated",
  "paint-blend-mode": "Per-paint blend modes ignored",
  "component-link": "Component links not preserved",
  "clipping-not-supported": "Clipping not applied",
  "frame-clipping-not-supported": "Clipping not applied",
  "image-scale-mode": "Image crop/tile imported as cover",
  "region-fills-dropped": "Per-region vector fills dropped",
  "mixed-fill-rule": "Mixed fill rules approximated",
  "vector-vertex-props": "Per-vertex vector styling dropped",
  "vector-arc": "Vector arcs traced as outlines",
  "stroke-dash": "Dashed strokes imported solid",
  "font-fallback": "Fonts substituted",
  "image-store-failed": "Images could not be saved",
};

const warningLabel = (code: string) => {
  const label = WARNING_LABELS[code] ?? code.replace(/[-_]+/g, " ").trim();
  return label.charAt(0).toUpperCase() + label.slice(1);
};

// Two codes may share a label (the two clipping codes), so counts are merged by label.
function warningKinds(report: FigReport): [string, number][] {
  let byCode = report.warningSummary?.countByCode;
  if (!byCode) {
    // An older stored report has no summary: count its warning rows instead.
    byCode = {};
    for (const w of report.warnings ?? []) byCode[w.code] = (byCode[w.code] ?? 0) + (w.count ?? 1);
  }
  const byLabel = new Map<string, number>();
  for (const [code, n] of Object.entries(byCode)) byLabel.set(warningLabel(code), (byLabel.get(warningLabel(code)) ?? 0) + n);
  return [...byLabel].sort((a, b) => b[1] - a[1]);
}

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

  const all = report.unsupported ?? [];
  const unsupported = all.slice(0, 4);
  const more = all.length - unsupported.length;
  const warnings = report.counts.warningCount;
  const masks = report.counts.maskNodes ?? 0;
  const clips = report.counts.clippedContainers ?? 0;
  const gradients = report.counts.gradientPaints ?? 0;
  const kinds = warningKinds(report);
  const shownKinds = kinds.slice(0, 4);
  const moreKinds = kinds.length - shownKinds.length;
  const omitted = report.warningSummary?.omittedWarnings ?? 0;

  return (
    <div className="flex items-start gap-3" role="status">
      <div className="min-w-0 flex-1">
        <p className="type-body-sb-s text-fg">Imported “{report.frame.name}”</p>
        <p className="type-body-r-xs text-muted">
          {count(report.counts.sourceNodes)} source objects → {count(report.counts.convertedNodes)} native objects
          {" · "}{count(report.counts.unsupportedNodes)} unsupported skipped
          {" · "}{count(report.assets.saved)} {report.assets.saved === 1 ? "image" : "images"} saved
          {masks > 0 && <> · {count(masks)} {masks === 1 ? "mask" : "masks"} applied</>}
          {clips > 0 && <> · {count(clips)} {clips === 1 ? "clip" : "clips"} applied</>}
          {gradients > 0 && <> · {count(gradients)} {gradients === 1 ? "gradient" : "gradients"} imported natively</>}
          {warnings > 0 && <> · {count(warnings)} {warnings === 1 ? "warning" : "warnings"}</>}
        </p>
        {unsupported.length > 0 && (
          <p className="type-body-r-xs text-muted">
            Not imported: {unsupported.map((item) => `${item.nodeName} (${item.nodeType})${item.count > 1 ? ` ×${count(item.count)}` : ""}`).join(", ")}
            {more > 0 && ` and ${count(more)} more`}.
          </p>
        )}
        {shownKinds.length > 0 && (
          <p className="type-body-r-xs text-muted">
            Warnings: {shownKinds.map(([label, n]) => `${label} (${count(n)})`).join(", ")}
            {moreKinds > 0 && ` and ${count(moreKinds)} more kinds`}.
          </p>
        )}
        {omitted > 0 && <p className="type-body-r-xs text-muted">{count(omitted)} more warning rows not listed.</p>}
        <p className="type-body-r-xs text-muted">Unsupported Figma features are not imported; approximations are listed above.</p>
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
