// Team mode. A workspace is "a team" once it has at least one Marketing member (role "member"). From then on approval is
// mandatory: Marketing writes and sends for approval, the approvers (owner, admin) only view, approve and reject.
//
// It is worked out from the members on every request and never stored, so it cannot go stale: the last Marketing person
// leaving, being removed or deleting their account puts the workspace back at once. A pending invite has no row yet, so it
// does not count. The design team alone does not make a team: nobody would be left to write.
//
// The answer keeps the name `approvalRequired` (the web, the public API and MCP all read that name). The Workspace column of
// the same name is no longer read.

/** The Prisma `select` of a workspace that tells whether it has Marketing: one COUNT on the (workspaceId, userId) index. */
export const TEAM_SELECT = { _count: { select: { members: { where: { role: "member" } } } } } as const;

/** A workspace read with TEAM_SELECT is a team when it has Marketing. A missing workspace is not. */
export function inTeamMode(workspace: { _count: { members: number } } | null | undefined): boolean {
  return (workspace?._count.members ?? 0) > 0;
}
