// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { CanvasDocument } from "posthive-canvas";
import { UploadReviewStep } from "./UploadReviewStep";

vi.mock("./FramePickStep", () => ({ FramePickStep: () => null }));
vi.mock("./FigImportPreview", () => ({
  FigImportPreview: ({ importId, art, frameIds }: { importId: string; art: CanvasDocument | null; frameIds?: string[] }) => (
    <div data-testid="engine-preview" data-import={importId} data-art={art ? "yes" : "no"} data-ids={frameIds?.join(",")} />
  ),
}));

afterEach(cleanup);

const counts = { convertedNodes: 1, unsupportedNodes: 0, textNodes: 0, imageNodes: 0, warningCount: 0 };
const frames = [{ id: "1:2", name: "Cover", width: 1080, height: 1350 }, { id: "1:3", name: "Two", width: 1080, height: 1350 }];
const view = (preview: unknown, picked = ["1:2"]) =>
  render(
    <UploadReviewStep
      fileName="x.fig"
      importId="imp"
      pick={{ frames, picked } as never}
      preview={{ data: null, error: null, loading: false, retry: () => {}, ...(preview as object) } as never}
    />,
  );

describe("UploadReviewStep preview source", () => {
  it("draws the exact document with the engine when the API sends `art`", () => {
    view({ data: { art: { schemaVersion: 1 }, frameIds: ["1:2"], warnings: [], counts } });
    const p = screen.getByTestId("engine-preview");
    expect(p.getAttribute("data-import")).toBe("imp");
    expect(p.getAttribute("data-art")).toBe("yes");
    expect(p.getAttribute("data-ids")).toBe("1:2");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("labels image layers and image files separately, with failures only when there are some", () => {
    view({ data: { art: { schemaVersion: 1 }, warnings: [], counts: { ...counts, imageNodes: 0 }, assets: { saved: 2, failed: 1 } } });
    expect(screen.getByText("Image layers").nextElementSibling!.textContent).toBe("0");
    expect(screen.getByText("Image files saved").nextElementSibling!.textContent).toBe("2 (1 failed)");
    expect(screen.queryByText("Asset slots")).toBeNull();
    cleanup();
    view({ data: { art: { schemaVersion: 1 }, warnings: [], counts, assets: { saved: 3, failed: 0 } } });
    expect(screen.getByText("Image files saved").nextElementSibling!.textContent).toBe("3");
  });

  it("an older response without `assets` still renders; the saved row shows 0", () => {
    view({ data: { art: { schemaVersion: 1 }, warnings: [], counts: { ...counts, imageNodes: 2 } } });
    expect(screen.getByText("Image layers").nextElementSibling!.textContent).toBe("2");
    expect(screen.getByText("Image files saved").nextElementSibling!.textContent).toBe("0");
  });

  it("keeps the engine preview mounted (loading) while the answer is on its way", () => {
    view({ loading: true });
    expect(screen.getByTestId("engine-preview").getAttribute("data-art")).toBe("no");
  });

  it("shows an error, not the engine preview", () => {
    view({ error: "The preview could not be drawn." });
    expect(screen.queryByTestId("engine-preview")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("could not be drawn");
  });

  it("asks for frames of one size instead of drawing an invalid pick", () => {
    view({ loading: true }, []);
    expect(screen.queryByTestId("engine-preview")).toBeNull();
    expect(screen.getByText("Choose frames of one size below to see the preview.")).toBeTruthy();
  });
});
