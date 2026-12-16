// What a channel cannot take among a post's files, read from their addresses. Mirrored from apps/api/src/lib/platformMedia.ts: keep the
// rules and the sentences identical. The SERVER is the authority (409 at every step toward publishing, and the runner fails the post);
// this only shows the problem while the person is still on the page. One rule lives only on the server: "a Reel needs a video"
// (content.mediaType === "reel"), because the editor never sets mediaType.

const extensionOf = (url: string): string | null => url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? null;
const VIDEO = new Set(["mp4", "mov", "m4v", "webm"]);
const IG_VIDEO = new Set(["mp4", "mov"]);
const IG_NOT_JPEG: Record<string, string> = {
  png: "a PNG with a transparent background",
  webp: "a WEBP (a picture with a transparent background)",
  gif: "a GIF",
};
const isDesignPath = (url: string) => url.startsWith("/uploads/canvas-designs/");

/** One plain sentence per problem. `designs`: the approved Canvas designs among the files, which have their own warning. */
export function platformMediaProblems(mediaUrls: readonly string[], platforms: readonly string[], designs: ReadonlySet<string> = new Set()): string[] {
  const files = mediaUrls.map((url, i) => ({ n: i + 1, ext: extensionOf(url), design: designs.has(url) || isDesignPath(url) }));
  const problems: string[] = [];
  for (const platform of new Set(platforms)) {
    if (platform === "instagram") {
      for (const f of files) {
        if (f.design || f.ext === null) continue;
        if (IG_NOT_JPEG[f.ext]) problems.push(`Instagram takes JPEG pictures only. File ${f.n} is ${IG_NOT_JPEG[f.ext]}: export it as JPG and upload it again.`);
        else if (VIDEO.has(f.ext) && !IG_VIDEO.has(f.ext)) problems.push(`Instagram takes MP4 or MOV videos only. File ${f.n} is a ${f.ext.toUpperCase()}: export it as MP4 and upload it again.`);
      }
    } else if (platform === "linkedin" && files.some((f) => f.ext !== null && VIDEO.has(f.ext)) && files.length > 1) {
      problems.push("LinkedIn takes one video on its own. Remove the other files, or untick LinkedIn.");
    }
  }
  return problems;
}
