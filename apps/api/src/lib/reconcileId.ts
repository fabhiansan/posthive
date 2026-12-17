/**
 * The post id a person gives when they confirm by hand that a post_unknown channel did publish. LinkedIn: the post's address or its urn,
 * only the urn is kept (a /feed/update/ address, a URL-encoded urn, or a share link ending in -activity-<digits>). Any other platform: the id
 * as typed, 1..200 characters, no control characters. Returns null when it is not an id.
 */
// Each form is anchored on both sides: a bare urn is the whole text, an address holds it as a whole path segment, a share link
// holds -<kind>-<digits> followed by a separator or the end. Trailing garbage after the digits is never silently dropped.
const URN = /^urn:li:(share|ugcPost|activity):(\d+)$/i;
const URN_IN_ADDRESS = /^https?:\/\/[^\s/]*linkedin\.com\/[^\s?#]*?\/(urn:li:(?:share|ugcPost|activity):\d+)\/?(?:[?#]\S*)?$/i;
const SHARE_LINK = /^https?:\/\/[^\s/]*linkedin\.com\/posts\/[^\s?#]*-(activity|ugcPost|share)-(\d+)(?:-[A-Za-z0-9_]+)?\/?(?:[?#]\S*)?$/i;
const KIND: Record<string, string> = { share: "share", ugcpost: "ugcPost", activity: "activity" };

export function reconcileExternalId(platform: string, raw: string): string | null {
  let text = raw.trim();
  if (platform === "linkedin") {
    try { text = decodeURIComponent(text); } catch { /* not encoded: use it as it is */ }
    const bare = text.match(URN) ?? text.match(URN_IN_ADDRESS)?.[1]?.match(URN);
    if (bare) return `urn:li:${KIND[bare[1]!.toLowerCase()]}:${bare[2]}`;
    const link = text.match(SHARE_LINK);
    return link ? `urn:li:${KIND[link[1]!.toLowerCase()]}:${link[2]}` : null;
  }
  return text.length >= 1 && text.length <= 200 && !/[\u0000-\u001f\u007f]/.test(text) ? text : null;
}
