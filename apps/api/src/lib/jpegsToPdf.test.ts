// A LinkedIn carousel is one PDF with a page per slide. The server makes it at publish time from the slides' own files (so a post
// mirrored from Instagram to LinkedIn needs no second upload), and the Documents API reads the page count back, so it must be exact.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { slidesToPdf } from "./jpegsToPdf.js";
import { pdfPages } from "./contentSubmission.js";

const picture = (width: number, height: number, background: string, format: "png" | "jpeg" | "webp" = "jpeg") =>
  sharp({ create: { width, height, channels: 4, background } })[format]().toBuffer();

describe("slidesToPdf", () => {
  it("one page per slide, in order, as a PDF that ends properly and whose page count is the slide count", async () => {
    const pdf = await slidesToPdf([await picture(108, 135, "#cc3333"), await picture(108, 135, "#33cc33"), await picture(108, 135, "#3333cc")]);
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(pdfPages(pdf)).toBe(3);
    expect(pdf.toString("latin1")).toContain("/Count 3 >>"); // the page tree says the same as the pages it holds
  });

  it("each page is the slide's own size at 96 dpi (a 1080 x 1350 design is 810 x 1012.5 pt)", async () => {
    const pdf = (await slidesToPdf([await picture(1080, 1350, "#ffffff")])).toString("latin1");
    expect(pdf).toContain("/MediaBox [0 0 810 1012.5]");
  });

  it("a very large slide is scaled down so no page is longer than 2700 px (a 4x export would make a document LinkedIn refuses), keeping its shape", async () => {
    const pdf = (await slidesToPdf([await picture(3600, 4500, "#ffffff", "jpeg")])).toString("latin1");
    expect(pdf).toContain("/MediaBox [0 0 1620 2025]"); // 2160 x 2700 px at 96 dpi (x 0.75 pt)
    expect(pdf).toContain("/Width 2160 /Height 2700");
  });

  it("a slide that is already small is never enlarged", async () => {
    const pdf = (await slidesToPdf([await picture(1080, 1350, "#ffffff")])).toString("latin1");
    expect(pdf).toContain("/Width 1080 /Height 1350");
  });

  it("a PNG and a WEBP slide are drawn too, and what was transparent is white (a PDF page has no see-through)", async () => {
    const clear = { r: 0, g: 0, b: 0, alpha: 0 };
    const pdf = await slidesToPdf([await picture(40, 50, clear as never, "png"), await picture(40, 50, clear as never, "webp")]);
    expect(pdfPages(pdf)).toBe(2);
    // the embedded JPEG of page 1: its first pixel is white, not black
    const text = pdf.toString("latin1");
    const start = text.indexOf("stream\n", text.indexOf("/DCTDecode")) + "stream\n".length;
    const end = text.indexOf("\nendstream", start);
    const { data } = await sharp(pdf.subarray(start, end)).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)].every((v) => v > 240)).toBe(true);
  });

  it("every page has the size of the FIRST slide: a slide of another size is fitted to it, never stretched past it", async () => {
    const pdf = await slidesToPdf([await picture(108, 135, "#ffffff"), await picture(200, 100, "#000000")]);
    const sizes = [...pdf.toString("latin1").matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((m) => `${m[1]}x${m[2]}`);
    expect(sizes).toEqual(["81x101.25", "81x101.25"]);
  });

  it("no slide, a file that is not a picture, or more than 300 slides is refused with a sentence (never a broken PDF)", async () => {
    await expect(slidesToPdf([])).rejects.toThrow(/needs at least one picture/i);
    await expect(slidesToPdf([Buffer.from("not an image")])).rejects.toThrow(/could not be read/i);
    const tiny = await picture(8, 10, "#ffffff");
    await expect(slidesToPdf([Buffer.from("not an image"), tiny])).rejects.toThrow(/^Picture 1 of the carousel could not be read/); // the first slide is named too
    await expect(slidesToPdf([tiny, Buffer.from("not an image")])).rejects.toThrow(/^Picture 2 of the carousel could not be read/);
    await expect(slidesToPdf(Array.from({ length: 301 }, () => tiny))).rejects.toThrow(/300/);
  });
});
