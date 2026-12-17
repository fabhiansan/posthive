// A LinkedIn carousel is ONE PDF with a page per slide (the Documents API; a multi-image post is only a grid). It is made here, at publish
// time, from the slides' own files, per LinkedIn target: a post mirrored from Instagram to LinkedIn needs no second upload, and nothing
// is stored. No PDF library: the structure is fixed (catalog, page tree, and per slide one page + one DCTDecode image + one content
// stream), the same one the Studio draws in the browser (apps/web/src/lib/pdf.ts).
//
// Every slide goes through sharp first: a PNG or a WEBP becomes a JPEG on a WHITE background (a PDF page has no see-through, and black
// would show where the picture was transparent), and a phone photo is turned upright. The page is the first slide at 96 dpi, so a
// 1080 x 1350 design is 810 x 1012.5 pt; a slide of another shape is fitted inside it on white, never stretched.

import sharp from "sharp";

const PT_PER_PX = 72 / 96;
/** The Documents API takes 300 pages (learn.microsoft.com, LinkedIn Documents API). */
export const MAX_PDF_SLIDES = 300;
/** The longest side of a page in pixels: twice a 1350 px design, plenty for a feed, and it keeps twenty pages far under LinkedIn's 100 MB. */
const MAX_PAGE_PX = 2700;
const JPEG_OPTIONS = { quality: 90, chromaSubsampling: "4:4:4", mozjpeg: false } as const;

const points = (px: number): number => Math.round(px * PT_PER_PX * 100) / 100;

/** A JPEG of exactly `width` x `height`: the slide fitted inside on white. */
async function page(source: Buffer, width: number, height: number): Promise<Buffer> {
  return sharp(source)
    .rotate()
    .resize(width, height, { fit: "contain", background: "#ffffff" })
    .flatten({ background: "#ffffff" })
    .jpeg(JPEG_OPTIONS)
    .toBuffer();
}

/** One page per slide, in order. Throws a plain sentence when there is no slide, one is not a picture, or there are too many. */
export async function slidesToPdf(slides: readonly Buffer[]): Promise<Buffer> {
  if (slides.length === 0) throw new Error("A LinkedIn carousel needs at least one picture, and this post has none.");
  if (slides.length > MAX_PDF_SLIDES) throw new Error(`A LinkedIn document takes ${MAX_PDF_SLIDES} pages at most, and this post has ${slides.length} slides.`);

  let width: number;
  let height: number;
  try {
    // .rotate() first: a photo stored sideways with an EXIF turn is as wide as it is tall once it is upright
    const first = await sharp(slides[0]).rotate().toBuffer({ resolveWithObject: true });
    const scale = Math.min(1, MAX_PAGE_PX / Math.max(first.info.width, first.info.height)); // never enlarged
    width = Math.max(1, Math.round(first.info.width * scale));
    height = Math.max(1, Math.round(first.info.height * scale));
  } catch {
    throw new Error("Picture 1 of the carousel could not be read, so the LinkedIn document was not made. Upload it again.");
  }
  const images: Buffer[] = [];
  for (const [i, slide] of slides.entries()) {
    try {
      images.push(await page(slide, width, height)); // one after the other: twenty full-size pictures are not decoded at once
    } catch {
      throw new Error(`Picture ${i + 1} of the carousel could not be read, so the LinkedIn document was not made. Upload it again.`);
    }
  }

  const w = points(width);
  const h = points(height);
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (part: Buffer | string) => {
    const bytes = typeof part === "string" ? Buffer.from(part, "latin1") : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: string) => {
    offsets[n] = length;
    push(`${n} 0 obj\n${body}\nendobj\n`);
  };

  push("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] /Count ${images.length} >>`);
  images.forEach((image, i) => {
    const pageObject = 3 + i * 3;
    object(pageObject, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${pageObject + 1} 0 R >> >> /Contents ${pageObject + 2} 0 R >>`);
    offsets[pageObject + 1] = length;
    push(`${pageObject + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`);
    push(image);
    push("\nendstream\nendobj\n");
    const content = `q\n${w} 0 0 ${h} 0 0 cm\n/Im0 Do\nQ\n`;
    object(pageObject + 2, `<< /Length ${content.length} >>\nstream\n${content}endstream`);
  });

  const total = 2 + images.length * 3;
  const xref = length;
  push(`xref\n0 ${total + 1}\n0000000000 65535 f \n`);
  for (let i = 1; i <= total; i++) push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}
