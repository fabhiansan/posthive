// What a channel cannot take among a post's files, read from their addresses only (no file is opened, so it is cheap at every step).
// Mirrored for the editor in apps/web/src/lib/platformMedia.ts; keep the two rule sets identical. The server is the authority: the
// routes refuse with 409 (code DESIGN_IMAGE_INCOMPATIBLE, the existing code for "a channel cannot take this file") and the runner
// fails the post with the sentence before the platform is called.
//
// Each rule has a source:
//  - Instagram: pictures are JPEG only; Reels and carousel videos are MOV or MP4 (Meta, IG User Media reference). A person may upload
//    PNG, JPG or WEBP: the adapter makes the JPEG when it publishes (a transparent background becomes white), so only a GIF (it
//    moves) is refused here.
//  - LinkedIn: the adapter uploads the FIRST video of a post and ignores every other file (adapters/linkedin.ts, createPost), so a
//    video is fine on its own, and anything more would be dropped without a word.
// The ratio of a picture and the length of a video are not known from an address: the editor reads them from the file.

import { asContent, designImageProblems, designsOfContent, isCanvasDesignUploadPath } from "./designImage.js";

const extensionOf = (url: string): string | null => url.split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ?? null;
const VIDEO = new Set(["mp4", "mov", "m4v", "webm"]);
const IG_VIDEO = new Set(["mp4", "mov"]);
const IG_REFUSED_PICTURE: Record<string, string> = { gif: "a GIF" };

/** One plain sentence per problem: which file, and what to do. Empty = nothing known to be wrong. */
export function platformMediaProblems(content: unknown, platforms: Iterable<string>): string[] {
  const parsed = asContent(content);
  if (!parsed) return [];
  const urls = Array.isArray(parsed.mediaUrls) ? parsed.mediaUrls.filter((u): u is string => typeof u === "string") : [];
  // an approved Canvas design has its own rule (designImage.ts): never reported twice
  const designs = new Set(designsOfContent(parsed).map((d) => d.mediaUrl));
  const files = urls.map((url, i) => ({ n: i + 1, ext: extensionOf(url), design: designs.has(url) || isCanvasDesignUploadPath(url) }));
  const problems: string[] = [];
  for (const platform of new Set(platforms)) {
    if (platform === "instagram") {
      for (const f of files) {
        if (f.design || f.ext === null) continue;
        if (IG_REFUSED_PICTURE[f.ext]) problems.push(`Instagram takes still pictures only. File ${f.n} is ${IG_REFUSED_PICTURE[f.ext]}: export it as JPG or PNG and upload it again.`);
        else if (VIDEO.has(f.ext) && !IG_VIDEO.has(f.ext)) problems.push(`Instagram takes MP4 or MOV videos only. File ${f.n} is a ${f.ext.toUpperCase()}: export it as MP4 and upload it again.`);
      }
      if (parsed.mediaType === "reel" && !files.some((f) => f.ext !== null && VIDEO.has(f.ext))) problems.push("A Reel needs a video. Upload an MP4 or MOV, or post the pictures as a regular post.");
    } else if (platform === "linkedin" && files.some((f) => f.ext !== null && VIDEO.has(f.ext)) && files.length > 1) {
      problems.push("LinkedIn shows a carousel as a document, which cannot hold a video, and a video is posted on its own. Remove the other files, or untick LinkedIn or pause its account group (Instagram still goes out).");
    }
  }
  return problems;
}

/** Everything a channel cannot take on this post: the approved Canvas designs and the files. What every gate toward publishing asks. */
export const mediaProblems = (content: unknown, platforms: Iterable<string>): string[] => {
  const list = [...platforms];
  return [...designImageProblems(content, list), ...platformMediaProblems(content, list)];
};
