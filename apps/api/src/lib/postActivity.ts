// The edit history of a post (PostActivity): who did what and when, and for an edit which fields changed (from and to).
// The writer never fails the action it describes: a history row that cannot be written is logged and the action goes on.
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import { CANVAS_KEYS } from "./jobEditRules.js";

export type ActivityAction = "created" | "edited" | "submitted" | "approved" | "scheduled" | "rejected" | "design_saved" | "design_resubmitted" | "deleted";

/**
 * What the promotion of a draft to a scheduled post is called in the history: "approved" only when somebody had sent it for
 * review (an approver answered), else "scheduled" (approval is off, and the person who made it scheduled it themselves).
 * Calling the second one "approved" would put an approval in the audit trail that never happened.
 */
export const promotionAction = (approvalStatusBefore: string | null | undefined): "approved" | "scheduled" => (approvalStatusBefore === "pending" ? "approved" : "scheduled");

/** Most characters of a text kept in a row (a caption, a note): the history says what changed, it does not copy the post. */
export const ACTIVITY_TEXT_MAX = 500;
/** Most items of a list kept in a row (the pictures of a post). */
const LIST_MAX = 10;

/** Plain, short and JSON-safe: long text is cut, a long list keeps its first items and says how many more. */
function shorten(value: unknown): unknown {
  if (typeof value === "string") return value.length > ACTIVITY_TEXT_MAX ? `${value.slice(0, ACTIVITY_TEXT_MAX)}…` : value;
  if (Array.isArray(value)) {
    const head = value.slice(0, LIST_MAX).map(shorten);
    return value.length > LIST_MAX ? [...head, `… ${value.length - LIST_MAX} more`] : head;
  }
  if (value && typeof value === "object") return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "string" ? shorten(v) : v)));
  return value ?? null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What an edit changed: the fields of `after` whose value differs from `before` (the post's content as it was), with the value
 * before and after. A field sent with the value it already has is no change; the Studio's own link is bookkeeping, not an edit.
 */
export function changesOf(before: Record<string, unknown>, after: Record<string, unknown>): { fields: string[]; changes: Record<string, { from: unknown; to: unknown }> } {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) {
    if ((CANVAS_KEYS as readonly string[]).includes(key)) continue;
    if (same(before[key], after[key])) continue;
    changes[key] = { from: shorten(before[key] ?? null), to: shorten(after[key]) };
  }
  return { fields: Object.keys(changes), changes };
}

export interface ActivityEntry {
  action: ActivityAction;
  fields?: string[];
  changes?: Record<string, { from: unknown; to: unknown }>;
  note?: string | null;
}

/**
 * Writes the entries for one post, AFTER the action they describe succeeded and outside its transaction: in Postgres one failed
 * statement aborts the whole transaction, so a history row written inside it could undo the approval or the edit it records.
 * The cost is that a crash between the two leaves an action with no row; the history is a record, not a lock.
 * An edit entry with no changed field is skipped. Never throws.
 */
export async function logActivity(a: { workspaceId: string; postJobId: string; actorId: string | null; entries: ActivityEntry[] }): Promise<void> {
  return logActivityFor({ workspaceId: a.workspaceId, postJobIds: [a.postJobId], actorId: a.actorId, entries: a.entries });
}

/**
 * The same entries for many posts in ONE insert (a bulk send or a bulk delete of up to 500 posts): one round trip instead of one
 * per post (measured on the dev database: 500 posts take 351 ms one by one and 31 ms together).
 */
export async function logActivityFor(a: { workspaceId: string; postJobIds: string[]; actorId: string | null; entries: ActivityEntry[] }): Promise<void> {
  const data = a.postJobIds.flatMap((postJobId) => a.entries
    .filter((e) => e.action !== "edited" || (e.fields?.length ?? 0) > 0)
    .map((e) => ({
      workspaceId: a.workspaceId,
      postJobId,
      actorId: a.actorId,
      action: e.action,
      fields: e.fields ?? [],
      changes: (e.changes ? (shorten(e.changes) as Prisma.InputJsonValue) : undefined),
      note: e.note ? (shorten(e.note) as string) : null,
    })));
  if (data.length === 0) return;
  try {
    await prisma.postActivity.createMany({ data });
  } catch (err) {
    console.warn(`[post-activity] could not record ${a.entries.map((e) => e.action).join(", ")} for ${a.postJobIds.length} post(s):`, (err as Error).message);
  }
}

/** What the drawer shows of one row. */
export interface ActivityView {
  id: string;
  action: string;
  /** The person's name, or null when it is not found (the person left, or it was the system). */
  by: string | null;
  at: string;
  fields: string[];
  changes: Record<string, { from: unknown; to: unknown }> | null;
  note: string | null;
}

/** Newest rows kept for a post in the drawer: a post is edited a few dozen times, not thousands. */
export const HISTORY_LIMIT = 100;

/**
 * The history of one post, oldest first, with the names of the people. Only owner, admin and Marketing may see it: the design
 * team is not asked (null). A history that cannot be read is an empty one: it never breaks the drawer it sits in.
 */
export async function historyOf(role: string | null, workspaceId: string, postJobId: string): Promise<ActivityView[] | null> {
  if (role !== "owner" && role !== "admin" && role !== "member") return null;
  try {
    const rows = await prisma.postActivity.findMany({
      where: { postJobId, workspaceId },
      orderBy: { createdAt: "desc" },
      take: HISTORY_LIMIT,
      select: { id: true, action: true, actorId: true, fields: true, changes: true, note: true, createdAt: true },
    });
    const ids = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
    const names = new Map((ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : []).map((u) => [u.id, u.name]));
    return rows
      .map((r) => ({
        id: r.id,
        action: r.action,
        by: r.actorId ? names.get(r.actorId) ?? null : null,
        at: r.createdAt.toISOString(),
        fields: r.fields,
        changes: (r.changes as ActivityView["changes"]) ?? null,
        note: r.note,
      }))
      .reverse();
  } catch (err) {
    console.warn(`[post-activity] could not read the history of ${postJobId}:`, (err as Error).message);
    return [];
  }
}

/** How long a history row is kept (G7): a year, then the cleanup cron removes it. */
export const ACTIVITY_RETENTION_DAYS = 365;

/** Removes the rows older than the retention, in batches so one run never holds a long lock. Never throws; answers how many went. */
export async function purgeOldActivity(now = Date.now()): Promise<number> {
  const cut = new Date(now - ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let total = 0;
  try {
    for (;;) {
      const old = await prisma.postActivity.findMany({ where: { createdAt: { lt: cut } }, take: 1000, select: { id: true } });
      if (old.length === 0) break;
      const { count } = await prisma.postActivity.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
      total += count;
      if (old.length < 1000) break;
    }
  } catch (err) {
    console.warn("[post-activity] could not purge old history:", (err as Error).message);
  }
  return total;
}

/**
 * The history entry of ONE edit, built the same way by every writer (the web editor, the public API, MCP): the content keys that
 * changed (`before` and `after` are the content JSON as objects), plus what lives outside the content: the publishing date, the
 * first comment, and whether the channels changed. An empty `fields` means the edit changed nothing: logActivity then skips it.
 */
export function editEntry(a: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  scheduledFor?: { from: Date | null; to: Date | null };
  commentText?: { from: string | null; to: string | null };
  accounts?: { from: string[]; changed: boolean };
}): ActivityEntry {
  const diff = changesOf(a.before, a.after);
  const when = a.scheduledFor;
  if (when && (when.from?.getTime() ?? null) !== (when.to?.getTime() ?? null)) {
    diff.changes.scheduledFor = { from: when.from?.toISOString() ?? null, to: when.to?.toISOString() ?? null };
    diff.fields.push("scheduledFor");
  }
  const comment = a.commentText;
  if (comment && (comment.from || null) !== (comment.to || null)) {
    diff.changes.commentText = { from: comment.from, to: comment.to || null };
    diff.fields.push("commentText");
  }
  if (a.accounts?.changed) {
    diff.changes.accounts = { from: a.accounts.from, to: "changed" };
    diff.fields.push("accounts");
  }
  return { action: "edited", fields: diff.fields, changes: diff.changes };
}
