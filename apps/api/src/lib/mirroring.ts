// Account-group mirroring at publish time (Workspace Settings > Account groups). When a post is about to go out, the accounts the
// groups of its source accounts are mirrored to are added as targets, so the same caption, media and time reach them. Doing it here,
// and not where a post is made, covers every way a post is made (the editor, the public API, MCP, an import, a repeat) and honours
// what the group is when the post goes out: a group paused or deleted in between mirrors nothing.
import type { Account, PostJobTarget } from "@prisma/client";
import { prisma } from "./prisma.js";
import { GROUP_SELECT, mirrorTargets, toGroupView, type AccountHealth } from "./accountGroups.js";

export type TargetWithAccount = PostJobTarget & { account: Account };

/**
 * The targets the post has, plus the mirror targets that were added for it now. `added` are the new ones' ids, so a repeating post
 * does not copy them into its next occurrence (the group decides again each time). A failure to look up or write the mirrors is
 * logged and the post goes out as it is: a mirror must never stop the post itself.
 */
export async function withMirrorTargets(
  postJobId: string,
  workspaceId: string | null,
  targets: TargetWithAccount[],
): Promise<{ targets: TargetWithAccount[]; added: Set<string> }> {
  if (!workspaceId || targets.length === 0) return { targets, added: new Set() };
  try {
    // only the accounts the post was MADE for are sources: a mirror added on an earlier run (a retry) is not one, so groups do not chain
    const sourceIds = targets.filter((t) => !t.mirrored).map((t) => t.accountId);
    const have = targets.map((t) => t.accountId);
    const groups = await prisma.accountGroup.findMany({
      where: { workspaceId, mirroring: true, sourceAccountId: { in: sourceIds } },
      select: GROUP_SELECT,
    });
    if (groups.length === 0) return { targets, added: new Set() };

    // every account of those groups, to know which are healthy (a mirror that needs a reconnect pauses the whole group)
    const accountIds = [...new Set(groups.flatMap((g) => g.members.map((m) => m.accountId)))];
    const accounts = await prisma.account.findMany({ where: { id: { in: accountIds }, workspaceId } });
    const health = new Map<string, AccountHealth>(accounts.map((a) => [a.id, { platform: a.platform, expiresAt: a.expiresAt }]));
    const views = groups.map((g) => toGroupView(g, health, new Date()));
    const extra = mirrorTargets(sourceIds, views).filter((id) => !have.includes(id));
    if (extra.length === 0) return { targets, added: new Set() };

    // createMany is safe to repeat only because `extra` excludes what the post has: a retry reads the targets it already got
    await prisma.postJobTarget.createMany({ data: extra.map((accountId) => ({ postJobId, accountId, mirrored: true })) });
    const created = await prisma.postJobTarget.findMany({
      where: { postJobId, accountId: { in: extra } },
      include: { account: true },
    });
    return { targets: [...targets, ...created], added: new Set(created.map((t) => t.id)) };
  } catch (err) {
    console.warn(`[mirroring] could not add the mirror accounts for job ${postJobId}:`, err instanceof Error ? err.message : err);
    return { targets, added: new Set() };
  }
}
