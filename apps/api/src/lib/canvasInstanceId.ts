/**
 * The ONE reading of a stored Canvas link (`content.canvasInstanceId`, `ContentSubmission.canvasInstanceId`): a non-blank string is a link
 * and is returned UNCHANGED (a padded id is not trimmed: it will not match any design, so it fails closed, e.g. STALE_INSTANCE); anything
 * else (missing, not a string, empty or whitespace-only) is no link. Review origin, snapshot, bulk skip and publish classifiers all use it,
 * so they cannot disagree about a legacy whitespace-only value.
 */
export function canvasInstanceIdOf(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}