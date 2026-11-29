import { z } from "zod";
import sharp from "sharp";
import type { StorageAdapter } from "./storage.js";
import { MAX_EXPORT_FILES, MAX_EXPORT_SLIDES } from "./designExport.js";

// Step 5: the immutable media and snapshot a "Submit for Review" creates. The Studio's preview (content.canvasExport) is
// disposable; these artifacts are drawn from the same composed deck at submit time and never change again.

export const submissionArtifactSchema = z.object({
  platform: z.string().min(1).max(32),
  format: z.enum(["pdf", "png", "jpeg"]),
  /** One for a single image; the deck's slide count for a carousel. For a PDF this is also its page count. */
  slides: z.number().int().min(1).max(MAX_EXPORT_SLIDES),
  width: z.number().int().min(1).max(10_000),
  height: z.number().int().min(1).max(10_000),
  /** In page/slide order; a PDF is one file. */
  files: z.array(z.string().min(1).max(2048)).min(1).max(MAX_EXPORT_FILES),
});

export type SubmissionArtifact = z.infer<typeof submissionArtifactSchema>;

export const submitBodySchema = z.object({
  /** The Studio's version the files were drawn from; required for a post with a Canvas design. */
  instanceVersion: z.number().int().min(0).optional(),
  artifacts: z.array(submissionArtifactSchema).max(10).optional(),
});

/** The platforms whose review media the spec defines (docs/compose §9.3). Any other channel keeps its uploaded media. */
export const ARTIFACT_PLATFORMS = ["linkedin", "instagram"] as const;

/** A PDF's real page count, or -1 when the bytes are not a finished PDF. `\b` keeps "Pages" from counting as "Page". */
export function pdfPages(bytes: Buffer): number {
  const text = bytes.toString("latin1");
  if (!text.startsWith("%PDF-") || !text.trimEnd().endsWith("%%EOF")) return -1;
  return (text.match(/\/Type\s*\/Page\b/g) ?? []).length;
}

/**
 * One plain sentence for an artifact that does not match the post, or null. It reads the declared shape only; the bytes
 * are checked separately (`artifactBytesProblem`) because that needs storage.
 */
export function artifactProblem(
  artifact: SubmissionArtifact,
  post: { platforms: ReadonlySet<string>; format: "single" | "carousel"; slides: number },
): string | null {
  if (!post.platforms.has(artifact.platform)) return `${artifact.platform} is not a channel of this post.`;
  if (artifact.files.length !== new Set(artifact.files).size) return "The same file is listed twice in one package.";
  if (post.format === "single") {
    if (artifact.slides !== 1 || artifact.files.length !== 1) return "A single image is one file.";
    if (artifact.format === "pdf") return "A single image cannot be sent as a PDF.";
    return null;
  }
  if (artifact.slides !== post.slides) {
    return `The ${artifact.platform} package is not for this post's ${post.slides} slides.`;
  }
  // A carousel is a Document Post on LinkedIn (one PDF, a page per slide) and a slide set on Instagram (docs §9.3).
  if (artifact.platform === "linkedin") {
    return artifact.format === "pdf" && artifact.files.length === 1 ? null : "A LinkedIn carousel is one PDF with a page per slide.";
  }
  if (artifact.format === "pdf") return `A ${artifact.platform} carousel cannot be sent as a PDF.`;
  return artifact.files.length === post.slides ? null : `The ${artifact.platform} package does not have one file for each of the ${post.slides} slides.`;
}

/**
 * Reads each uploaded file back and checks what its own bytes say: a PDF has one page per slide, an image is the size the
 * package declares. Returns a refusal to send as the answer, or null. Never edits or moves a file.
 */
export async function artifactBytesProblem(
  storage: StorageAdapter,
  artifacts: readonly SubmissionArtifact[],
): Promise<{ status: number; body: { error: string; code: string } } | null> {
  for (const artifact of artifacts) {
    for (const url of artifact.files) {
      let bytes: Buffer;
      try {
        bytes = await storage.getBuffer(url);
      } catch {
        return { status: 422, body: { error: `One of the ${artifact.platform} files could not be read back. Send it again.`, code: "ARTIFACT_UNREADABLE" } };
      }
      if (artifact.format === "pdf") {
        const pages = pdfPages(bytes);
        if (pages !== artifact.slides) {
          return { status: 422, body: { error: `The ${artifact.platform} PDF has ${pages < 0 ? "no readable" : pages} page${pages === 1 ? "" : "s"}, not ${artifact.slides}. Export it again.`, code: "ARTIFACT_INVALID" } };
        }
        continue;
      }
      const meta = await sharp(bytes).metadata().catch(() => null);
      if (!meta || meta.width !== artifact.width || meta.height !== artifact.height) {
        return { status: 422, body: { error: `A ${artifact.platform} slide is not ${artifact.width} × ${artifact.height}. Export it again.`, code: "ARTIFACT_INVALID" } };
      }
    }
  }
  return null;
}

/** Every file the snapshot shows, once each, in package order. */
export function artifactUrls(artifacts: readonly SubmissionArtifact[]): string[] {
  return [...new Set(artifacts.flatMap((a) => a.files))];
}
