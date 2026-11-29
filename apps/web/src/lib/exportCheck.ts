// Export hands a finished file straight to the browser, so its own bytes are checked first: a PDF that lost a page or
// a ZIP that lost a slide is worse than a failed export, because the person only finds out when the platform refuses
// it. Signatures, headers, counts and CRCs only; nothing here decodes an image.

import { crc32 } from "./zip";

/** What the file must be, in the terms the export already knows: the design's pixels, the slide count, the entry names. */
export type ExportExpectation =
  | { format: "png" | "jpeg"; width: number; height: number }
  | { format: "pdf"; pages: number }
  | { format: "zip"; names: readonly string[] };

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const KIND = { png: "PNG", jpeg: "JPG", pdf: "PDF", zip: "ZIP" } as const;
const MIME = { png: "image/png", jpeg: "image/jpeg", pdf: "application/pdf", zip: "application/zip" } as const;

const invalid = (format: ExportExpectation["format"]) => new Error(`The exported ${KIND[format]} is not valid. Try exporting again.`);

const startsWith = (bytes: Uint8Array, signature: readonly number[]) =>
  bytes.length >= signature.length && signature.every((byte, i) => bytes[i] === byte);

/** PNG: the signature, then the IHDR chunk holds the size as two big-endian 32-bit numbers. */
function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (!startsWith(bytes, PNG_SIGNATURE) || bytes.length < 24) return null;
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== "IHDR") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** JPEG: segments start with 0xFF and a marker; any EXIF/ICC segment comes first, then SOF0/1/2 holds the size. */
function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2; // a marker with no payload
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return null; // the scan starts before any frame header
    const length = view.getUint16(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (length < 7) return null;
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    }
    at += 2 + length;
  }
  return null;
}

/** PDF: the header and trailer of what pdf.ts writes, the declared page count, and one page object per page. */
function pdfPageCount(bytes: Uint8Array): { declared: number; pages: number } | null {
  const text = new TextDecoder("latin1").decode(bytes);
  if (!text.startsWith("%PDF-") || !text.trimEnd().endsWith("%%EOF")) return null;
  const count = /\/Count (\d+)/.exec(text);
  if (!count) return null;
  return { declared: Number(count[1]), pages: (text.match(/\/Type \/Page /g) ?? []).length };
}

interface ZipEntry {
  name: string;
  crc: number;
  size: number;
  dataAt: number;
}

/** ZIP: read back the central directory, which is what a reader uses, and locate each entry's bytes. */
function zipEntries(bytes: Uint8Array): ZipEntry[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22; // zipStore writes no archive comment, so the end record is the last 22 bytes
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) return null;
  const total = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < total; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null;
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    if (localAt + 30 > bytes.length || view.getUint32(localAt, true) !== 0x04034b50) return null;
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const dataAt = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
    if (dataAt + size > bytes.length) return null;
    entries.push({ name, crc, size, dataAt });
    at += 46 + nameLength + extra + comment;
  }
  return entries;
}

/**
 * Reads a finished export back from its bytes. Resolves when it is the file that was asked for; throws one plain
 * sentence when it is empty, the wrong type, the wrong size, missing a page, or holds the wrong slides in the wrong
 * order. The caller reports it and keeps the person in Studio: nothing has been downloaded yet.
 */
export async function checkExport(blob: Blob, expected: ExportExpectation): Promise<void> {
  if (blob.size === 0 || blob.type !== MIME[expected.format]) throw invalid(expected.format);

  const bytes = new Uint8Array(await blob.arrayBuffer());
  switch (expected.format) {
    case "png":
    case "jpeg": {
      const size = expected.format === "png" ? pngSize(bytes) : jpegSize(bytes);
      if (!size || size.width !== expected.width || size.height !== expected.height) throw invalid(expected.format);
      return;
    }
    case "pdf": {
      const pages = pdfPageCount(bytes);
      if (!pages || pages.declared !== expected.pages || pages.pages !== expected.pages) throw invalid("pdf");
      return;
    }
    case "zip": {
      const entries = zipEntries(bytes);
      if (!entries || entries.length !== expected.names.length) throw invalid("zip");
      expected.names.forEach((name, i) => {
        const entry = entries[i];
        // Same names in the same order (a platform reads a carousel in this order), and each entry still holds its bytes.
        if (entry.name !== name || crc32(bytes.subarray(entry.dataAt, entry.dataAt + entry.size)) !== entry.crc) throw invalid("zip");
      });
    }
  }
}
