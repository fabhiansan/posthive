// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { DesignTemplate } from "@/lib/templates";
import type { Info } from "./TemplateInfoStep";

import { MarketingPreviewCard } from "./DetailsAside";

afterEach(cleanup);

const template = (patch: Partial<DesignTemplate> = {}): DesignTemplate => ({
  id: "t1",
  name: "Case Study",
  pillar: null,
  category: "Case Study",
  linkUrl: null,
  previewUrl: null,
  published: true,
  format: "single",
  slides: null,
  platforms: [],
  slideImages: [],
  captionGuideline: null,
  designId: null,
  createdAt: "2026-11-12T03:00:00.000Z",
  updatedAt: "2026-11-13T03:00:00.000Z",
  createdBy: "Dewi Kusuma",
  ...patch,
});

describe("MarketingPreviewCard", () => {
  it("shows the published revision's first preview when there is no saved image", () => {
    render(<MarketingPreviewCard template={template({ canvasPreviewUrls: ["/uploads/r1.png"] })} />);
    expect(screen.getByRole("img", { name: "Cover image" }).getAttribute("src")).toBe("http://localhost:3001/uploads/r1.png");
    expect(screen.queryByTestId("live-preview")).toBeNull();
  });

  it("shows the empty well for a linked design with no persisted snapshot (no second renderer)", () => {
    render(<MarketingPreviewCard template={template({ designId: "d1" })} />);
    expect(screen.getByText("No cover image yet")).toBeTruthy();
  });

  it("says there is no cover image when there is neither a preview nor a design", () => {
    render(<MarketingPreviewCard template={template()} />);
    expect(screen.getByText("No cover image yet")).toBeTruthy();
  });

  it("a uploaded cover is the override for a saved template: it beats the revision preview", () => {
    render(<MarketingPreviewCard template={template({ previewUrl: "/uploads/p.png", canvasPreviewUrls: ["/uploads/r1.png"] })} />);
    expect(screen.getByRole("img", { name: "Cover image" }).getAttribute("src")).toBe("http://localhost:3001/uploads/p.png");
  });

  describe("in the wizard", () => {
    const info: Info = { type: { pillar: null, category: null }, format: "", slides: "", platforms: [], cover: null, caption: "", link: "" };
    const create = vi.fn(() => "blob:chosen");
    const revoke = vi.fn();
    beforeEach(() => { URL.createObjectURL = create; URL.revokeObjectURL = revoke; });

    it("a chosen cover file is the override and beats the revision preview", () => {
      const file = new File(["x"], "mine.png", { type: "image/png" });
      render(<MarketingPreviewCard info={{ ...info, cover: file }} revisionCover="/canvas-previews/r/1.png" />);
      expect(screen.getByRole("img", { name: "Cover image" }).getAttribute("src")).toBe("blob:chosen");
    });

    it("with no chosen file the revision preview shows; with neither the empty well", () => {
      const { rerender } = render(<MarketingPreviewCard info={info} revisionCover="/canvas-previews/r/1.png" />);
      expect(screen.getByRole("img", { name: "Cover image" }).getAttribute("src")).toBe("http://localhost:3001/canvas-previews/r/1.png");
      rerender(<MarketingPreviewCard info={info} />);
      expect(screen.getByText("Add a cover image to see it here")).toBeTruthy();
    });
  });
});
