// content.videoPosters: a video of a post (a key of content.mediaUrls) -> a still image the web captured when the video was uploaded.
// It is only a picture for lists and the bell (a video url is never a thumbnail); the runner never reads it.
import { images } from "./dashboardData.js";
import { toStoredUrl } from "./mediaUrl.js";

/** What a request may carry: every key a video of the final media list, every value a picture the browser can show. */
export function normalizeVideoPosters(sent: Record<string, string>, finalMedia: readonly string[], max = 20): { posters: Record<string, string> } | { error: string } {
  const entries = Object.entries(sent);
  if (entries.length > max) return { error: `videoPosters holds at most ${max} entries` };
  const posters: Record<string, string> = {};
  for (const [k, v] of entries) {
    const video = toStoredUrl(k);
    const poster = toStoredUrl(v);
    if (!finalMedia.includes(video) || images([video]).length > 0) return { error: "videoPosters must be keyed by a video of this post's mediaUrls" };
    if (images([poster])[0] !== poster) return { error: "A video poster must be a picture this app stored (not a video)" };
    posters[video] = poster;
  }
  return { posters };
}

/** The poster map of a stored content, as far as it is well formed (strings only). */
export function videoPostersOf(content: unknown): Record<string, string> {
  const map = (content as { videoPosters?: unknown } | null)?.videoPosters;
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map).filter((e): e is [string, string] => typeof e[1] === "string"));
}

/** The still of the first video of a post that has one, or null. Never the video's own address. */
export function videoPosterFor(content: Record<string, unknown>): string | null {
  const posters = videoPostersOf(content);
  const media = Array.isArray(content.mediaUrls) ? content.mediaUrls : [];
  for (const url of media) {
    const poster = typeof url === "string" ? images([posters[url]])[0] : undefined;
    if (poster) return poster;
  }
  return null;
}
