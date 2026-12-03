// @vitest-environment jsdom
// The dialog's own contract: one frame, explicit choice, over-cap frames refused, report handed to the editor.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const startFigImport = vi.fn();
const listFigFrames = vi.fn();
const convertFigImport = vi.fn();
const cancelFigImport = vi.fn();

vi.mock("@/lib/canvas", () => ({
  FIG_IMPORT_MAX_BYTES: 50_000_000,
  figImportReportKey: (designId: string) => `report:${designId}`,
  startFigImport: (...args: unknown[]) => startFigImport(...args),
  listFigFrames: (...args: unknown[]) => listFigFrames(...args),
  convertFigImport: (...args: unknown[]) => convertFigImport(...args),
  cancelFigImport: (...args: unknown[]) => cancelFigImport(...args),
  canvasProblem: (_error: unknown, fallback: string) => fallback,
}));

import { FigImportDialog } from "./FigImportDialog";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

beforeEach(() => {
  cancelFigImport.mockResolvedValue(undefined);
  startFigImport.mockResolvedValue({
    importId: "imp-1",
    fileName: "design.fig",
    sizeBytes: 1000,
    sha256: "abc",
    pages: [{ id: "page-1", name: "Page 1" }],
    timings: { sessionMs: 4 },
  });
  listFigFrames.mockResolvedValue({
    page: { id: "page-1", name: "Page 1" },
    frames: [
      { id: "frame-ok", name: "Artboard", kind: "FRAME", width: 1080, height: 1080, depth: 0, nodeCount: 12, textChars: 40, overCap: false, overTextCap: false, unsupportedEstimate: 2 },
      { id: "frame-big", name: "Huge", kind: "FRAME", width: 1080, height: 1080, depth: 0, nodeCount: 701, textChars: 0, overCap: true, overTextCap: false, unsupportedEstimate: 0 },
    ],
    timings: { loadPageMs: 8, countMs: 1 },
  });
  convertFigImport.mockResolvedValue({
    designId: "design-1",    frame: { id: "frame-ok", name: "Artboard", width: 1080, height: 1080, nodeCount: 12, textChars: 40 },
    warnings: [],
    warningSummary: { countByCode: {}, omittedWarnings: 0 },
    counts: { sourceNodes: 12, convertedNodes: 9, unsupportedNodes: 3, textNodes: 2, imageNodes: 1, groupNodes: 4, maskNodes: 0, clippedContainers: 0, warningCount: 0 },
    unsupported: [{ nodeId: "v1", nodeName: "Star", nodeType: "STAR", reason: "unsupported-type", count: 1 }],
    assets: { saved: 1, failed: 0 },
    timings: { loadPageMs: 8, buildIrMs: 2, convertMs: 3 },
  });
});

describe("Figma import dialog", () => {
  it("uploads, lists frames with the cap, imports the chosen frame and hands over the report", async () => {
    render(<FigImportDialog open onClose={() => {}} />);

    const file = new File(["fig"], "design.fig");
    fireEvent.change(screen.getByLabelText("Figma file"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: /Read file/ }));

    await screen.findByText("Artboard");
    expect(startFigImport).toHaveBeenCalledWith(file);
    expect(listFigFrames).toHaveBeenCalledWith("imp-1", "page-1");

    const big = screen.getByRole("radio", { name: /Huge/ }) as HTMLInputElement;
    expect(big.disabled).toBe(true);
    expect(screen.getByText(/Too large to import: 701 objects/)).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: /Artboard/ }));

    const note = document.body.textContent ?? "";
    expect(note).not.toContain("gradients, masks, advanced vector features and effects are reported as unsupported");
    expect(note).toContain("simple vectors become native layers");
    expect(note).toContain("Masks and frame clipping are applied when they are representable");
    expect(note).toContain("Linear gradients, several fills and strokes per layer and the supported blend modes are imported; a radial gradient only when it is circular.");
    expect(note).toContain("Any other paint becomes its first visible colour, with a warning.");
    expect(note).not.toContain("unsupported masks, gradients");
    expect(note).toContain("advanced vector features");
    expect(note).toContain("The unsupported count is an estimate; conversion can report a few more.");
    expect(screen.getByTitle(/An estimate/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Import frame/ }));

    await waitFor(() => expect(convertFigImport).toHaveBeenCalledWith("imp-1", "frame-ok"));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/canvas/design-1"));
    expect(JSON.parse(sessionStorage.getItem("report:design-1") ?? "null")).toMatchObject({ designId: "design-1" });
    expect(cancelFigImport).not.toHaveBeenCalled();
  });

  it("cancels the server session when the dialog closes before converting", async () => {
    const onClose = vi.fn();
    render(<FigImportDialog open onClose={onClose} />);

    fireEvent.change(screen.getByLabelText("Figma file"), { target: { files: [new File(["fig"], "design.fig")] } });
    fireEvent.click(screen.getByRole("button", { name: /Read file/ }));
    await screen.findByText("Artboard");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(cancelFigImport).toHaveBeenCalledWith("imp-1");
    expect(onClose).toHaveBeenCalled();
  });

  it("refuses a file that is not a .fig before uploading", () => {
    render(<FigImportDialog open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText("Figma file"), { target: { files: [new File(["x"], "design.png")] } });
    expect(screen.getByRole("alert").textContent).toMatch(/\.fig/);
    expect(startFigImport).not.toHaveBeenCalled();
  });
});
