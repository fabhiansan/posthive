// Workspace Settings: account groups and who may post to which account. Pure, so the rules are tested without a database.
//
// A group has a SOURCE account and other accounts it is MIRRORED to. While mirroring is on, a post for the source account is also
// published to the mirrors, with the same caption, media and time. A person who is not limited ("all groups": every owner and
// admin, and everyone from before groups gated posting) may post to every account; one who is limited may post only to the accounts
// of the groups they were given.
import type { Prisma } from "@prisma/client";

/** What an account needs to be mirrored to: it is connected and its token has not run out. */
export interface AccountHealth {
  platform: string;
  expiresAt: Date | null;
}

/** Platforms whose token the refresh cron renews, so an expiry date on them is not the person's business (as on the old Accounts page). */
const AUTO_REFRESH = new Set(["threads", "instagram", "facebook", "youtube", "tiktok"]);

/** An account whose token is gone: posts to it would fail until it is reconnected. */
export function needsReconnect(account: AccountHealth, now: Date): boolean {
  if (!account.expiresAt || AUTO_REFRESH.has(account.platform)) return false;
  return account.expiresAt.getTime() <= now.getTime();
}

export interface GroupRecord {
  id: string;
  name: string;
  sourceAccountId: string | null;
  mirroring: boolean;
  members: { accountId: string }[];
}

export type GroupState = "mirroring" | "paused" | "plain";

export interface GroupView {
  id: string;
  name: string;
  sourceAccountId: string | null;
  mirrorAccountIds: string[];
  accountIds: string[];
  /** mirroring: on and healthy. paused: off, or a mirror (or the source) needs reconnect. plain: no source, a named set only. */
  state: GroupState;
  /** The accounts that stop it from mirroring right now. */
  blockedBy: string[];
}

/** One group as the page draws it. `health` maps an account id to its token state; an account that is gone is blocking too. */
export function toGroupView(group: GroupRecord, health: ReadonlyMap<string, AccountHealth>, now: Date): GroupView {
  const accountIds = group.members.map((m) => m.accountId);
  const source = group.sourceAccountId;
  const mirrorAccountIds = source ? accountIds.filter((id) => id !== source) : [];
  const blockedBy = source
    ? [source, ...mirrorAccountIds].filter((id) => {
        const account = health.get(id);
        return !account || needsReconnect(account, now);
      })
    : [];
  const state: GroupState = !source ? "plain" : group.mirroring && blockedBy.length === 0 ? "mirroring" : "paused";
  return { id: group.id, name: group.name, sourceAccountId: source, mirrorAccountIds, accountIds, state, blockedBy };
}

/** The cards at the top of the tab: groups, how many mirror, accounts in a group, accounts in none. */
export function groupStats(views: GroupView[], accountIds: string[]): { groups: number; mirroring: number; inGroups: number; ungrouped: number } {
  const grouped = new Set(views.flatMap((v) => v.accountIds));
  return {
    groups: views.length,
    mirroring: views.filter((v) => v.state === "mirroring").length,
    inGroups: accountIds.filter((id) => grouped.has(id)).length,
    ungrouped: accountIds.filter((id) => !grouped.has(id)).length,
  };
}

/**
 * The accounts a post for `sourceIds` must also go to: the mirrors of every group that has one of them as its source, while the
 * group is on and none of its accounts needs a reconnect. Accounts the post already has are not added twice.
 */
export function mirrorTargets(sourceIds: readonly string[], views: readonly GroupView[]): string[] {
  const have = new Set(sourceIds);
  const out: string[] = [];
  for (const v of views) {
    if (v.state !== "mirroring" || !v.sourceAccountId || !have.has(v.sourceAccountId)) continue;
    for (const id of v.mirrorAccountIds) {
      if (!have.has(id)) {
        have.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

export interface MemberAccess {
  role: string | null;
  allGroups: boolean;
  /** The groups the person was given (read only when `allGroups` is false). */
  groupIds: readonly string[];
}

/** Owner and admin are never limited: the groups are a limit on who WRITES, and an approver does not write. */
export const isLimited = (m: MemberAccess): boolean => !m.allGroups && m.role !== "owner" && m.role !== "admin";

/**
 * The account ids a person may post to, or null for every account. A limited person gets the accounts of their groups: a mirror
 * is theirs to post to only through its source, but listing it here would let them pick it directly, so only the SOURCE and plain
 * members count as pickable; mirrors arrive by mirroring.
 */
export function allowedAccountIds(access: MemberAccess, views: readonly GroupView[]): Set<string> | null {
  if (!isLimited(access)) return null;
  const mine = new Set(access.groupIds);
  const out = new Set<string>();
  for (const v of views) {
    if (!mine.has(v.id)) continue;
    // while a group mirrors, its source is the door and the mirrors arrive by mirroring; a plain or paused group is a set of accounts
    if (v.sourceAccountId && v.state === "mirroring") out.add(v.sourceAccountId);
    else for (const id of v.accountIds) out.add(id);
  }
  return out;
}

/** The accounts of `ids` that a person may not use (an empty list when every one is allowed). */
export function forbiddenAccounts(ids: readonly string[], allowed: Set<string> | null): string[] {
  return allowed === null ? [] : ids.filter((id) => !allowed.has(id));
}

/** Prisma select for a group with its members: one shape for the routes. */
export const GROUP_SELECT = {
  id: true,
  name: true,
  sourceAccountId: true,
  mirroring: true,
  members: { select: { accountId: true } },
} satisfies Prisma.AccountGroupSelect;

/** The team column: derived from the role, no field of its own. */
export function teamOf(role: string): "Operations" | "Marketing" | "Design" {
  return role === "designer" ? "Design" : role === "member" ? "Marketing" : "Operations";
}
