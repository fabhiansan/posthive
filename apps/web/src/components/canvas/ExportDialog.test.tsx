// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExportDialog } from "./ExportDialog";

afterEach(cleanup);

describe("ExportDialog", () => {
  it("shows the platform defaults and the actual file/page/ZIP result, and exports every selected choice", async () => {
    const onExport = vi.fn(async () => {});
    const onClose = vi.fn();
    render(<ExportDialog open onClose={onClose} platforms={["linkedin", "instagram"]} slides={5} width={1080} height={1350} onExport={onExport} />);

    expect(screen.getByText("LinkedIn · Carousel · 5 slides")).toBeTruthy();
    expect(screen.getByText("1 PDF file · 5 pages · 1080 × 1350")).toBeTruthy();
    expect(screen.getByText("Instagram · Carousel · 5 slides")).toBeTruthy();
    expect(screen.getByText("5 PNG files (.zip) · 1080 × 1350")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(onExport).toHaveBeenCalledWith([{ platform: "linkedin", format: "pdf" }, { platform: "instagram", format: "png" }]));
    expect(onClose).toHaveBeenCalled();
  });

  it("switches a card's format and reports it, and a single image is one file", async () => {
    const onExport = vi.fn(async () => {});
    render(<ExportDialog open onClose={() => {}} platforms={["instagram"]} slides={1} width={1080} height={1080} onExport={onExport} />);
    expect(screen.getByText("1 PNG file · 1080 × 1080")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "JPG" }));
    expect(screen.getByText("1 JPG file · 1080 × 1080")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Export" }));
    await waitFor(() => expect(onExport).toHaveBeenCalledWith([{ platform: "instagram", format: "jpeg" }]));
  });
});
