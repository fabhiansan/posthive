// @vitest-environment jsdom
// LinkedIn shows a carousel as a document you swipe, not a grid of pictures (the server sends it as one PDF with a page per slide), so
// the preview of the post must look like that. One picture stays a picture.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlatformPreview, type UploadedImage } from "./PlatformPreview";

afterEach(cleanup);

const li = { id: "a1", platform: "linkedin", displayName: "Acme" };
const pics = (n: number): UploadedImage[] => Array.from({ length: n }, (_, i) => ({ url: `/u/${i}.png`, previewUrl: `/u/${i}.png`, name: `File ${i + 1}` }));
const pagePictures = (c: HTMLElement) => [...c.querySelectorAll("img")].filter((i) => i.getAttribute("src")?.startsWith("/u/")).map((i) => i.getAttribute("src"));
const preview = (mediaItems: UploadedImage[], title?: string) => render(<PlatformPreview account={li} text="Caption" commentText="" mediaItems={mediaItems} title={title} />);

describe("LinkedIn preview", () => {
  it("a carousel is one document: its title, 'PDF · N pages', and the first page only", () => {
    const { container } = preview(pics(5), "Q4 launch");
    expect(screen.getByText("Q4 launch")).toBeTruthy();
    expect(screen.getByText("PDF · 5 pages")).toBeTruthy();
    expect(screen.getByText("Page 1 of 5")).toBeTruthy();
    expect(pagePictures(container)).toEqual(["/u/0.png"]); // one page, not a grid of five
  });

  it("the document is swiped with the arrows, one page at a time, and cannot go past either end", () => {
    const { container } = preview(pics(3));
    const next = screen.getByRole("button", { name: "Next page" });
    const prev = screen.getByRole("button", { name: "Previous page" });
    expect((prev as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(next);
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
    expect(pagePictures(container)).toEqual(["/u/1.png"]);
    fireEvent.click(next);
    expect(screen.getByText("Page 3 of 3")).toBeTruthy();
    expect((next as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(prev);
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
  });

  it("a post with no title is a document called Carousel", () => {
    preview(pics(2), "  ");
    expect(screen.getByText("Carousel")).toBeTruthy();
  });

  it("one picture stays a picture: no document, no page counter", () => {
    const { container } = preview(pics(1), "Q4 launch");
    expect(screen.queryByText(/PDF ·/)).toBeNull();
    expect(screen.queryByText(/Page 1 of/)).toBeNull();
    expect(pagePictures(container)).toEqual(["/u/0.png"]);
  });

  it("no pictures: neither", () => {
    preview([]);
    expect(screen.queryByText(/PDF ·/)).toBeNull();
  });
});
