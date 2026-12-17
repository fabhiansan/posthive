// What a channel cannot take among a post's files, read from their addresses. Mirrored from apps/api/src/lib/platformMedia.ts: keep the
// rules and the sentences identical. The SERVER is the authority (409 at every step toward publishing, and the runner fails the post);
// this only shows the problem while the person is still on the page. One rule lives only on the server: "a Reel needs a video"
// (content.mediaType === "reel"), because the editor never sets mediaType.

const extensionOf = (url: string): string | null => url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? null;
const VIDEO = new Set(["mp4", "mov", "m4v", "webm"]);
const IG_VIDEO = new Set(["mp4", "mov"]);
// PNG and WEBP are fine: the server makes the JPEG when it publishes. Only a GIF (it moves) is refused.
const IG_REFUSED_PICTURE: Record<string, string> = { gif: "a GIF" };
const isDesignPath = (url: string) => url.startsWith("/uploads/canvas-designs/");

/** One plain sentence per problem. `designs`: the approved Canvas designs among the files, which have their own warning. */
export function platformMediaProblems(mediaUrls: readonly string[], platforms: readonly string[], designs: ReadonlySet<string> = new Set()): string[] {
  const files = mediaUrls.map((url, i) => ({ n: i + 1, ext: extensionOf(url), design: designs.has(url) || isDesignPath(url) }));
  const problems: string[] = [];
  for (const platform of new Set(platforms)) {
    if (platform === "instagram") {
      for (const f of files) {
        if (f.design || f.ext === null) continue;
        if (IG_REFUSED_PICTURE[f.ext]) problems.push(`Instagram takes still pictures only. File ${f.n} is ${IG_REFUSED_PICTURE[f.ext]}: export it as JPG or PNG and upload it again.`);
        else if (VIDEO.has(f.ext) && !IG_VIDEO.has(f.ext)) problems.push(`Instagram takes MP4 or MOV videos only. File ${f.n} is a ${f.ext.toUpperCase()}: export it as MP4 and upload it again.`);
      }
    } else if (platform === "linkedin" && files.some((f) => f.ext !== null && VIDEO.has(f.ext)) && files.length > 1) {
      problems.push("LinkedIn shows a carousel as a document, which cannot hold a video, and a video is posted on its own. Remove the other files, or untick LinkedIn or pause its account group (Instagram still goes out).");
    }
  }
  return problems;
}

// ── The ratio of a picture ─────────────────────────────────────────────────────────────────────────────────────────────────
// Designs for Instagram and LinkedIn are 4:5 (1080 × 1350). Instagram takes 4:5 up to 1.91:1 (Meta, IG User Media) and refuses the
// rest. The ratio is read from the picture in the browser (the server never opens a file when it checks a post), so this is a warning
// on the page, never a block. A rounding of a pixel or two is still 4:5.

const DESIGN_RATIO = 4 / 5;
const IG_MIN_RATIO = 4 / 5; // width / height
const IG_MAX_RATIO = 1.91;
const TOLERANCE = 0.01;

export interface PictureSize {
  /** The file's number on the post (1-based), the same number the other warnings use. */
  n: number;
  width: number;
  height: number;
}

/** One sentence per picture that is not 4:5. `null` marks a picture that has not loaded yet: it is skipped. */
export function ratioProblems(pictures: ReadonlyArray<PictureSize | null>, platforms: readonly string[]): string[] {
  const channels = new Set(platforms);
  const onInstagram = channels.has("instagram");
  if (!onInstagram && !channels.has("linkedin")) return [];
  const problems: string[] = [];
  for (const p of pictures) {
    if (!p || p.width <= 0 || p.height <= 0) continue;
    const ratio = p.width / p.height;
    if (Math.abs(ratio - DESIGN_RATIO) / DESIGN_RATIO <= TOLERANCE) continue;
    const refused = onInstagram && (ratio < IG_MIN_RATIO - TOLERANCE * IG_MIN_RATIO || ratio > IG_MAX_RATIO);
    problems.push(refused
      ? `File ${p.n} is ${p.width} × ${p.height}. Instagram takes pictures from 4:5 to 1.91:1, so it will refuse this one. Crop it to 4:5 (1080 × 1350).`
      : `File ${p.n} is ${p.width} × ${p.height}, not 4:5 (1080 × 1350), the size designs are made at for Instagram and LinkedIn. Check the preview: it may be cropped.`);
  }
  return problems;
}
