// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Wordmark } from "./Wordmark";

afterEach(cleanup);

describe("Wordmark", () => {
  it("renders the full logo with light-surface contrast by default", () => {
    const { container } = render(<Wordmark size="md" />);
    const logo = screen.getByRole("img", { name: "Lilt" });
    expect(logo.className).toContain("text-brand-900");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/icon.svg");
    expect(container.querySelectorAll("defs")).toHaveLength(0);
    expect(container.querySelectorAll("svg path")).toHaveLength(4);
  });

  it("renders the dark-surface variant", () => {
    const { container } = render(<Wordmark size="md" surface="dark" />);
    expect(screen.getByRole("img", { name: "Lilt" }).className).toContain("text-[#FFD24B]");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/icon-transparent.svg");
  });

  it("renders the mark variant as an image", () => {
    render(<Wordmark variant="mark" size="lg" />);
    const img = screen.getByRole("img", { name: "Lilt" });
    expect(img.tagName).toBe("IMG");
    expect(img.getAttribute("src")).toBe("/icon.svg");
  });
});
