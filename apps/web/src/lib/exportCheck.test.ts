// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { checkExport } from "./exportCheck";
import { jpegsToPdf } from "./pdf";
import { zipStore } from "./zip";

/** A PNG header with a real IHDR size: enough for the signature/size check, which never decodes pixels. */
const png = (width: number, height: number, type = "image/png") => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new Blob([bytes], { type });
};

/** SOI, one APP0 segment the check must skip, then SOF0 with the size. */
const jpeg = (width: number, height: number, type = "image/jpeg") => {
  const bytes = new Uint8Array(27);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x11, 0x08]);
  const view = new DataView(bytes.buffer);
  view.setUint16(13, height);
  view.setUint16(15, width);
  return new Blob([bytes], { type });
};

const data = (s: string) => new TextEncoder().encode(s);
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

describe("checkExport", () => {
  it("accepts the image the stage makes when it is the design's own size", async () => {
    await expect(checkExport(png(1080, 1350), { format: "png", width: 1080, height: 1350 })).resolves.toBeUndefined();
    await expect(checkExport(jpeg(1080, 1350), { format: "jpeg", width: 1080, height: 1350 })).resolves.toBeUndefined();
  });

  it("refuses an image with another size, another type, or no bytes", async () => {
    await expect(checkExport(png(1080, 1080), { format: "png", width: 1080, height: 1350 })).rejects.toThrow("PNG is not valid");
    await expect(checkExport(png(1080, 1350, "image/jpeg"), { format: "png", width: 1080, height: 1350 })).rejects.toThrow("PNG is not valid");
    await expect(checkExport(new Blob([]), { format: "jpeg", width: 1080, height: 1350 })).rejects.toThrow("JPG is not valid");
    await expect(checkExport(new Blob([data("not an image")], { type: "image/png" }), { format: "png", width: 10, height: 10 })).rejects.toThrow("PNG is not valid");
  });

  it("accepts a genuine multi-page PDF and counts its pages, not its claims", async () => {
    const pdf = await jpegsToPdf([jpeg(1080, 1350), jpeg(1080, 1350)], 1080, 1350);
    await expect(checkExport(pdf, { format: "pdf", pages: 2 })).resolves.toBeUndefined();
    await expect(checkExport(pdf, { format: "pdf", pages: 1 })).rejects.toThrow("PDF is not valid");
  });

  it("refuses a truncated PDF even when its declared count matches", async () => {
    const pdf = await jpegsToPdf([jpeg(1080, 1350), jpeg(1080, 1350)], 1080, 1350);
    const bytes = (await bytesOf(pdf)).slice(0, 200); // the header and the page tree survive, the trailer does not
    await expect(checkExport(new Blob([bytes], { type: "application/pdf" }), { format: "pdf", pages: 2 })).rejects.toThrow("PDF is not valid");
  });

  it("accepts the ordered ZIP zipStore writes, and refuses the same slides in another order", async () => {
    const names = ["slide-1.png", "slide-2.png"];
    const zip = zipStore(names.map((name, i) => ({ name, data: data(`slide ${i + 1}`) })));
    await expect(checkExport(zip, { format: "zip", names })).resolves.toBeUndefined();
    await expect(checkExport(zip, { format: "zip", names: [...names].reverse() })).rejects.toThrow("ZIP is not valid");
    await expect(checkExport(zip, { format: "zip", names: ["slide-1.png"] })).rejects.toThrow("ZIP is not valid");
  });

  it("refuses a ZIP whose bytes changed after it was written", async () => {
    const names = ["slide-1.png"];
    const zip = zipStore([{ name: names[0], data: data("slide 1") }]);
    const bytes = await bytesOf(zip);
    bytes[30 + names[0].length] ^= 0x20; // the first byte of the entry's data; the CRC no longer matches
    await expect(checkExport(new Blob([bytes], { type: "application/zip" }), { format: "zip", names })).rejects.toThrow("ZIP is not valid");
  });
});
