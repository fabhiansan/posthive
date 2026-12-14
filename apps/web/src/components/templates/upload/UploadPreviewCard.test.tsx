// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  hook: vi.fn(),
  state: { data: null as unknown, error: null as string | null, loading: false, retry: vi.fn() },
  convertFigImport: vi.fn(),
  cancelFigImport: vi.fn(),
}));

vi.mock("@/components/templates/upload/useFigPreview", () => ({ useFigPreview: (...a: unknown[]) => { h.hook(...a); return h.state; } }));
vi.mock("@/components/templates/upload/FigImportPreview", () => ({
  FigImportPreview: (p: { importId: string; frameIds?: string[] }) => <div data-testid="engine-preview" data-import={p.importId} data-ids={p.frameIds?.join(",") ?? ""} />,
}));
vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), convertFigImport: h.convertFigImport, cancelFigImport: h.cancelFigImport }));

import { UploadPreviewCard } from "./UploadPreviewCard";

const frame = (id: string, extra: Record<string, unknown> = {}) => ({
  id, name: id, kind: "FRAME", width: 1080, height: 1350, depth: 1, nodeCount: 10, textChars: 100, overCap: false, overTextCap: false, unsupportedEstimate: 0, ...extra,
});
const OK = [frame("a"), frame("b")];
const file = new File(["x"], "deck.fig");

beforeEach(() => {
  vi.clearAllMocks();
  h.state = { data: null, error: null, loading: false, retry: vi.fn() };
});
afterEach(cleanup);

describe("UploadPreviewCard", () => {
  it("renders the first valid frame and asks the hook for it", () => {
    h.state.data = { art: { schemaVersion: 1 } };
    render(<UploadPreviewCard file={file} frames={[frame("s", { kind: "SECTION" }), ...OK]} importId="imp" />);
    expect(screen.getByTestId("engine-preview").getAttribute("data-import")).toBe("imp");
    expect(screen.getByTestId("engine-preview").getAttribute("data-ids")).toBe("");
    expect(h.hook).toHaveBeenLastCalledWith("imp", ["a"], true);
    expect(screen.getByText("deck.fig")).toBeTruthy();
  });

  it("shows a loading line while the preview is drawn", () => {
    h.state.loading = true;
    render(<UploadPreviewCard file={file} frames={OK} importId="imp" />);
    expect(screen.getByRole("status").textContent).toMatch(/Rendering/);
    expect(screen.queryByTestId("engine-preview")).toBeNull();
  });

  it("falls back on an error or an answer without art", () => {
    h.state.error = "boom";
    const { rerender } = render(<UploadPreviewCard file={file} frames={OK} importId="imp" />);
    expect(screen.getByText("The first frame could not be rendered.")).toBeTruthy();
    expect(screen.queryByTestId("engine-preview")).toBeNull();
    h.state.error = null;
    rerender(<UploadPreviewCard file={file} frames={OK} importId="imp" />);
    expect(screen.getByText("The first frame could not be rendered.")).toBeTruthy();
  });

  it("keeps the hook disabled when no frame is importable or there is no session", () => {
    const { rerender } = render(<UploadPreviewCard file={file} frames={[frame("s", { kind: "SECTION" }), frame("o", { overCap: true })]} importId="imp" />);
    expect(h.hook).toHaveBeenLastCalledWith("imp", [], false);
    expect(screen.queryByTestId("engine-preview")).toBeNull();
    expect(screen.getByText("No preview yet")).toBeTruthy();
    rerender(<UploadPreviewCard file={file} frames={OK} importId={null} />);
    expect(h.hook).toHaveBeenLastCalledWith(null, ["a"], false);
    expect(screen.getByText("No preview yet")).toBeTruthy();
  });

  it("passes new values to the hook when the import or frames change", () => {
    const { rerender } = render(<UploadPreviewCard file={file} frames={OK} importId="imp" />);
    rerender(<UploadPreviewCard file={file} frames={[frame("z")]} importId="imp2" />);
    expect(h.hook).toHaveBeenLastCalledWith("imp2", ["z"], true);
    rerender(<UploadPreviewCard file={null} frames={[]} importId={null} />);
    expect(h.hook).toHaveBeenLastCalledWith(null, [], false);
  });

  it("never converts or ends the session", () => {
    h.state.data = { art: { schemaVersion: 1 } };
    render(<UploadPreviewCard file={file} frames={OK} importId="imp" />);
    expect(h.convertFigImport).not.toHaveBeenCalled();
    expect(h.cancelFigImport).not.toHaveBeenCalled();
  });
});
