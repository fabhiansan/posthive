// Which accounts a person may post to (Workspace Settings > Team, "Account groups" column). The rule is in lib/accountGroups.ts;
// this reads the person's groups and answers it for the routes that pick accounts for a post. Owner and admin, and a person who was
// never limited, are not touched: the check is one query for them (their membership), and none for the groups.
import { prisma } from "./prisma.js";
import { allowedAccountIds, forbiddenAccounts, toGroupView, GROUP_SELECT, type GroupView } from "./accountGroups.js";

export const ACCOUNT_NOT_ALLOWED = {
  error: "You can only post to the accounts of the groups an admin gave you. Ask an admin to add this account to one of your groups.",
  code: "ACCOUNT_NOT_ALLOWED",
} as const;

/** The ids of `accountIds` the person may NOT use. An empty list when every one is allowed (or the person is not limited). */
export async function accountsNotAllowed(userId: string, workspaceId: string, accountIds: readonly string[]): Promise<string[]> {
  if (accountIds.length === 0) return [];
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true, allGroups: true, groups: { select: { groupId: true } } },
  });
  if (!member) return [...accountIds];
  const access = { role: member.role, allGroups: member.allGroups, groupIds: member.groups.map((g) => g.groupId) };
  if (access.allGroups || access.role === "owner" || access.role === "admin") return [];
  const groups = await prisma.accountGroup.findMany({ where: { workspaceId, id: { in: access.groupIds } }, select: GROUP_SELECT });
  // who may post where depends on the group's switch, not on the health of its accounts: every account counts as healthy here
  const healthy = new Map(groups.flatMap((g) => g.members.map((m) => [m.accountId, { platform: "", expiresAt: null }] as const)));
  const views: GroupView[] = groups.map((g) => toGroupView(g, healthy, new Date(0)));
  return forbiddenAccounts(accountIds, allowedAccountIds(access, views));
}
