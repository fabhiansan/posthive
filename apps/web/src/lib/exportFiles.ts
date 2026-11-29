// What Export puts on the person's device: one file per target card, built from the slides and checked before it is
// handed to the browser. Pure apart from reading the slide blobs back, so the matrix is tested without a Studio.

import { checkExport } from "./exportCheck";
import { jpegsToPdf } from "./pdf";
import { zipStore } from "./zip";

export type ExportFormat = "png" | "jpeg" | "pdf";
export type ExportPlatform = "linkedin" | "instagram" | "generic";
export interface ExportChoice {
  platform: ExportPlatform;
  format: ExportFormat;
}

/** One drawn slide: the file the stage made and the design's own pixels (the file is checked against them). */
export interface ExportImage {
  blob: Blob;
  width: number;
  height: number;
}

export interface PackedExport {
  name: string;
  blob: Blob;
}

const EXTENSION = { png: "png", jpeg: "jpg" } as const;

/**
 * Builds the requested download. A PDF choice needs JPEG renders (a PDF page wraps a JPEG); PDF becomes one file with
 * one page per slide, and PNG/JPG becomes one file for a single image or one ordered ZIP for a carousel. The format and
 * extension are exactly the ones asked for; every output is read back before it is returned, so a corrupt file never
 * reaches the download.
 */
export async function packExport(choice: ExportChoice, images: readonly ExportImage[], baseName: string): Promise<PackedExport> {
  if (images.length === 0) throw new Error("There is no slide to export.");
  const stem = `${baseName}-${choice.platform}`;

  if (choice.format === "pdf") {
    for (const image of images) await checkExport(image.blob, { format: "jpeg", width: image.width, height: image.height });
    const pdf = await jpegsToPdf(images.map((image) => image.blob), images[0].width, images[0].height);
    await checkExport(pdf, { format: "pdf", pages: images.length });
    return { name: `${stem}.pdf`, blob: pdf };
  }

  for (const image of images) await checkExport(image.blob, { format: choice.format, width: image.width, height: image.height });
  const ext = EXTENSION[choice.format];
  if (images.length === 1) return { name: `${stem}.${ext}`, blob: images[0].blob };

  const names = images.map((_, i) => `slide-${i + 1}.${ext}`);
  const entries = await Promise.all(images.map(async (image, i) => ({ name: names[i], data: new Uint8Array(await image.blob.arrayBuffer()) })));
  const zip = zipStore(entries);
  await checkExport(zip, { format: "zip", names });
  return { name: `${stem}.zip`, blob: zip };
}
