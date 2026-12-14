// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TemplateCover } from "./TemplateCover";

afterEach(cleanup);

describe("TemplateCover", () => {
  it("shows the preview image when there is one", () => {
    const { container } = render(<TemplateCover template={{ category: "Case Study", previewUrl: "/uploads/p.png", slideImages: [{ url: "/uploads/s1.png", label: null }] }} />);
    expect(container.querySelector("img")!.getAttribute("src")).toContain("/uploads/p.png");
  });

  it("falls back to the first slide, so a carousel with no preview still has a face", () => {
    const { container } = render(<TemplateCover template={{ category: "Case Study", previewUrl: null, slideImages: [{ url: "/uploads/s1.png", label: "Cover" }, { url: "/uploads/s2.png", label: null }] }} />);
    expect(container.querySelector("img")!.getAttribute("src")).toContain("/uploads/s1.png");
  });

  it("shows the caller's newer picture (the draft's saved Studio design) over the template's own", () => {
    const { container } = render(<TemplateCover template={{ category: "Case Study", previewUrl: "/uploads/p.png", slideImages: [] }} previewImage="/uploads/saved.jpg" />);
    expect(container.querySelector("img")!.getAttribute("src")).toContain("/uploads/saved.jpg");
  });

  it("a stored cover (the designer's upload override) beats the published revision's preview", () => {
    const { container } = render(<TemplateCover template={{ category: "Case Study", previewUrl: "/uploads/p.png", slideImages: [{ url: "/uploads/s1.png", label: null }], canvasPreviewUrls: ["/uploads/r1.png", "/uploads/r2.png"] }} />);
    expect(container.querySelector("img")!.getAttribute("src")).toContain("/uploads/p.png");
  });

  it("with no stored cover it shows the published revision's first slide over a slide image", () => {
    const { container } = render(<TemplateCover template={{ category: "Case Study", previewUrl: null, slideImages: [{ url: "/uploads/s1.png", label: null }], canvasPreviewUrls: ["/uploads/r1.png", "/uploads/r2.png"] }} />);
    expect(container.querySelector("img")!.getAttribute("src")).toContain("/uploads/r1.png");
  });

  it("the caller's newer picture still wins over the published revision", () => {
    const { container } = render(<TemplateCover template={{ category: "Case Study", previewUrl: null, slideImages: [], canvasPreviewUrls: ["/uploads/r1.png"] }} previewImage="/uploads/saved.jpg" />);
    expect(container.querySelector("img")!.getAttribute("src")).toContain("/uploads/saved.jpg");
  });

  it("with neither it is a plain tile with the category, and says there is no preview", () => {
    const { container } = render(<TemplateCover template={{ category: "Case Study", previewUrl: null, slideImages: [] }} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Case Study")).toBeTruthy();
    expect(screen.getByText("No preview")).toBeTruthy();
  });

  it("a caller that has no slide list (a post's reference) still works", () => {
    render(<TemplateCover template={{ category: "Blog Post", previewUrl: null }} />);
    expect(screen.getByText("No preview")).toBeTruthy();
  });
});
