// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { packExport } from "./exportFiles";
import { checkExport } from "./exportCheck";

/** A PNG header with a real IHDR size; the exporter never decodes pixels, it checks the file it wrote. */
const png = (width: number, height: number) => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new Blob([bytes], { type: "image/png" });
};

const jpeg = (width: number, height: number) => {
  const bytes = new Uint8Array(27);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xc0, 0x00, 0x11, 0x08]);
  const view = new DataView(bytes.buffer);
  view.setUint16(13, height);
  view.setUint16(15, width);
  return new Blob([bytes], { type: "image/jpeg" });
};

const slides = (make: (w: number, h: number) => Blob, count: number) =>
  Array.from({ length: count }, () => ({ blob: make(1080, 1350), width: 1080, height: 1350 }));

describe("packExport", () => {
  it("wraps every slide of a carousel in one PDF, in order", async () => {
    const file = await packExport({ platform: "linkedin", format: "pdf" }, slides(jpeg, 3), "my-design");
    expect(file.name).toBe("my-design-linkedin.pdf");
    expect(file.blob.type).toBe("application/pdf");
    const text = new TextDecoder("latin1").decode(new Uint8Array(await file.blob.arrayBuffer()));
    expect(text).toContain("/Count 3");
    expect(text).toContain("/Kids [3 0 R 6 0 R 9 0 R]");
  });

  it("packages a carousel's images into one ZIP, numbered in slide order", async () => {
    const file = await packExport({ platform: "instagram", format: "png" }, slides(png, 3), "my-design");
    expect(file.name).toBe("my-design-instagram.zip");
    expect(file.blob.type).toBe("application/zip");
    await expect(checkExport(file.blob, { format: "zip", names: ["slide-1.png", "slide-2.png", "slide-3.png"] })).resolves.toBeUndefined();
    await expect(checkExport(file.blob, { format: "zip", names: ["slide-3.png", "slide-2.png", "slide-1.png"] })).rejects.toThrow();
  });

  it("gives a single image one file, never a ZIP, and keeps the requested extension", async () => {
    const single = slides(png, 1);
    const image = await packExport({ platform: "instagram", format: "png" }, single, "my-design");
    expect(image.name).toBe("my-design-instagram.png");
    expect(image.blob).toBe(single[0].blob);

    const jpg = await packExport({ platform: "generic", format: "jpeg" }, slides(jpeg, 1), "my-design");
    expect(jpg.name).toBe("my-design-generic.jpg");

    const pdf = await packExport({ platform: "linkedin", format: "pdf" }, slides(jpeg, 1), "my-design");
    expect(pdf.name).toBe("my-design-linkedin.pdf");
    await expect(checkExport(pdf.blob, { format: "pdf", pages: 1 })).resolves.toBeUndefined();
  });

  it("refuses a design with no slide, and a PDF choice whose slides were not drawn as JPEG", async () => {
    await expect(packExport({ platform: "linkedin", format: "pdf" }, [], "my-design")).rejects.toThrow("no slide");
    await expect(packExport({ platform: "linkedin", format: "pdf" }, slides(png, 2), "my-design")).rejects.toThrow("JPG is not valid");
  });
});
