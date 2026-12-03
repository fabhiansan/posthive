// @vitest-environment jsdom
// The banner a finished import leaves on the editor: counts, per-record skips, warning kinds, dismiss.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/lib/canvas", () => ({ figImportReportKey: (designId: string) => `report:${designId}` }));

import { FigImportReport } from "./FigImportReport";

const base = {
  designId: "d1",
  frame: { id: "f1", name: "Artboard", width: 1080, height: 1080, nodeCount: 12, textChars: 40 },
  counts: { sourceNodes: 12, convertedNodes: 9, unsupportedNodes: 3, textNodes: 2, imageNodes: 1, groupNodes: 4, maskNodes: 4, clippedContainers: 4, warningCount: 10 },
  unsupported: [{ nodeId: "u1", nodeName: "clippath", nodeType: "GROUP", reason: "unsupported-type", count: 2 }],
  assets: { saved: 1, failed: 0 },
  timings: { loadPageMs: 1, buildIrMs: 1, convertMs: 1 },
};

const seed = (report: object) => sessionStorage.setItem("report:d1", JSON.stringify(report));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("Figma import report", () => {
  it("shows counts, per-record skips, warning kinds and the omitted rows", () => {
    seed({ ...base, warnings: [], warningSummary: { countByCode: { mask: 4, "unsupported-fill-fallback": 6 }, omittedWarnings: 3 } });
    render(<FigImportReport designId="d1" />);

    const text = document.body.textContent ?? "";
    expect(text).toContain("12 source objects → 9 native objects");
    expect(text).toContain("3 unsupported skipped");
    expect(text).toContain("1 image saved");
    expect(text).toContain("4 masks applied");
    expect(text).toContain("4 clips applied");
    expect(text).toContain("10 warnings");
    expect(text).toContain("clippath (GROUP) ×2");
    expect(text).toContain("Unsupported paints approximated by a solid colour (6), Unsupported masks left unclipped (4)");
    expect(text).not.toContain("Gradients approximated");
    expect(text).toContain("3 more warning rows not listed.");
    expect(text).toContain("approximations are listed above");
    expect(text).not.toContain("nothing was approximated silently");
  });

  it("derives warning kinds from the rows of an old report without a summary", () => {
    seed({
      ...base,
      warnings: [
        { code: "blend-mode", message: "x" },
        { code: "blend-mode", message: "x" },
        { code: "odd_new-code", message: "x", count: 5 },
      ],
    });
    render(<FigImportReport designId="d1" />);

    const text = document.body.textContent ?? "";
    expect(text).toContain("Odd new code (5)");
    expect(text).toContain("Unsupported blend modes not applied (2)");
    expect(text).not.toContain("more warning rows not listed");
  });

  it("names the paint and blend warnings and counts native gradients when the API sends them", () => {
    const codes = {
      "blend-mode-approximated": 7,
      "paint-blend-mode": 6,
      "unsupported-stroke": 5,
      "container-paint-dropped": 4,
      "unsupported-fill": 3,
      "mixed-image-fill": 2,
    };
    seed({ ...base, counts: { ...base.counts, gradientPaints: 7 }, warnings: [], warningSummary: { countByCode: codes, omittedWarnings: 0 } });
    render(<FigImportReport designId="d1" />);

    const text = document.body.textContent ?? "";
    expect(text).toContain("7 gradients imported natively");
    expect(text).toContain("Blend modes approximated (7), Per-paint blend modes ignored (6), Inside and outside strokes drawn centred (5), Group and frame fills and strokes not imported (4)");
    expect(text).toContain("and 2 more kinds");
  });

  it("shows no gradient count for a report that has none", () => {
    seed({ ...base, warnings: [], warningSummary: { countByCode: {}, omittedWarnings: 0 } });
    render(<FigImportReport designId="d1" />);
    expect(document.body.textContent).not.toContain("imported natively");
  });

  it("handles a report with nothing unsupported and no warnings", () => {
    seed({ ...base, unsupported: [], warnings: [], warningSummary: { countByCode: {}, omittedWarnings: 0 }, counts: { ...base.counts, warningCount: 0, unsupportedNodes: 0 } });
    render(<FigImportReport designId="d1" />);

    const text = document.body.textContent ?? "";
    expect(text).toContain("Imported “Artboard”");
    expect(text).not.toContain("Not imported");
    expect(text).not.toContain("Warnings:");
  });

  it("dismiss removes the banner and the stored report", () => {
    seed({ ...base, warnings: [], warningSummary: { countByCode: {}, omittedWarnings: 0 } });
    render(<FigImportReport designId="d1" />);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss import report" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(sessionStorage.getItem("report:d1")).toBeNull();
  });
});
