import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { withAuth, getUser, getWorkspaceId, requireAccountsRole } from "../lib/auth/withAuth.js";
import { GROUP_SELECT, groupStats, toGroupView, type AccountHealth } from "../lib/accountGroups.js";

// Workspace Settings > Account groups. A group has a source account and the accounts it is mirrored to; while mirroring is on, a post
// for the source also goes to the mirrors (lib/accountGroups.ts: `mirrorTargets`, applied where a post is made and scheduled).
// Read by every role (the editor limits what a person may pick by the groups they were given); written by owner/admin and by Marketing with access to all groups (requireAccountsRole).

const NAME_MAX = 80;

const groupBody = z.object({
  name: z.string().trim().min(1).max(NAME_MAX),
  /** The account whose posts are mirrored. */
  sourceAccountId: z.string().min(1).nullable().optional(),
  /** The accounts the source is mirrored to (never the source itself). */
  mirrorAccountIds: z.array(z.string().min(1)).max(50).default([]),
  mirroring: z.boolean().default(true),
});
const patchBody = groupBody.partial();

async function healthOf(workspaceId: string): Promise<Map<string, AccountHealth>> {
  const accounts = await prisma.account.findMany({ where: { workspaceId }, select: { id: true, platform: true, expiresAt: true }, take: 500 });
  return new Map(accounts.map((a) => [a.id, { platform: a.platform, expiresAt: a.expiresAt }]));
}

export async function accountGroupRoutes(app: FastifyInstance) {
  // GET /account-groups: the groups with their state, and the numbers of the cards
  app.get("/account-groups", { preHandler: [withAuth] }, async (req, reply) => {
    const workspaceId = getWorkspaceId(req);
    if (!workspaceId) return reply.status(400).send({ error: "No active workspace" });

    const [groups, health] = await Promise.all([
      prisma.accountGroup.findMany({ where: { workspaceId }, select: GROUP_SELECT, orderBy: { createdAt: "asc" }, take: 200 }),
      healthOf(workspaceId),
    ]);
    const now = new Date();
    const views = groups.map((g) => toGroupView(g, health, now));
    return reply.send({ groups: views, stats: groupStats(views, [...health.keys()]) });
  });

  // Whether the accounts and the source of a body are real accounts of this workspace, and the source is not its own mirror
  async function problem(workspaceId: string, body: { sourceAccountId?: string | null; mirrorAccountIds?: string[] }): Promise<string | null> {
    const ids = [...(body.sourceAccountId ? [body.sourceAccountId] : []), ...(body.mirrorAccountIds ?? [])];
    if (new Set(ids).size !== ids.length) return "An account can be in a group once: the source cannot also be a mirror.";
    if (ids.length) {
      const valid = await prisma.account.count({ where: { id: { in: ids }, workspaceId } });
      if (valid !== ids.length) return "One of the accounts is not in this workspace.";
    }
    if (body.sourceAccountId && (body.mirrorAccountIds?.length ?? 0) === 0) return "Pick at least one account to mirror to.";
    if (!body.sourceAccountId && (body.mirrorAccountIds?.length ?? 0) > 0) return "Pick the source account the others are mirrored from.";
    return null;
  }

  const memberRows = (sourceAccountId: string | null | undefined, mirrorAccountIds: string[]) =>
    [...(sourceAccountId ? [sourceAccountId] : []), ...mirrorAccountIds].map((accountId) => ({ accountId }));

  // POST /account-groups: create a group (owner/admin)
  app.post("/account-groups", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!workspaceId) return reply.status(400).send({ error: "No active workspace" });
    const roleBlocked = await requireAccountsRole(userId, workspaceId);
    if (roleBlocked) return reply.status(403).send(roleBlocked);

    const parsed = groupBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "Give the group a name (at most 80 characters) and pick the accounts.", code: "VALIDATION" });
    const { name, sourceAccountId = null, mirrorAccountIds, mirroring } = parsed.data;
    const bad = await problem(workspaceId, { sourceAccountId, mirrorAccountIds });
    if (bad) return reply.status(400).send({ error: bad, code: "VALIDATION" });

    const group = await prisma.accountGroup.create({
      data: { name, workspaceId, sourceAccountId, mirroring, members: { create: memberRows(sourceAccountId, mirrorAccountIds) } },
      select: GROUP_SELECT,
    });
    return reply.status(201).send({ group: toGroupView(group, await healthOf(workspaceId), new Date()) });
  });

  // PATCH /account-groups/:id: rename, change the accounts, turn mirroring on or off (owner/admin)
  app.patch("/account-groups/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!workspaceId) return reply.status(400).send({ error: "No active workspace" });
    const roleBlocked = await requireAccountsRole(userId, workspaceId);
    if (roleBlocked) return reply.status(403).send(roleBlocked);

    const { id } = req.params as { id: string };
    const existing = await prisma.accountGroup.findFirst({ where: { id, workspaceId }, select: GROUP_SELECT });
    if (!existing) return reply.status(404).send({ error: "Not found" });

    const parsed = patchBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: "The name is at most 80 characters.", code: "VALIDATION" });
    const patch = parsed.data;

    // The accounts are replaced as a whole when either the source or the mirrors are sent; the other half keeps what it was
    const touchesAccounts = patch.sourceAccountId !== undefined || patch.mirrorAccountIds !== undefined;
    const source = patch.sourceAccountId !== undefined ? patch.sourceAccountId : existing.sourceAccountId;
    const mirrors = patch.mirrorAccountIds ?? existing.members.map((m) => m.accountId).filter((a) => a !== existing.sourceAccountId);
    if (touchesAccounts) {
      const bad = await problem(workspaceId, { sourceAccountId: source, mirrorAccountIds: mirrors });
      if (bad) return reply.status(400).send({ error: bad, code: "VALIDATION" });
    }

    await prisma.$transaction([
      ...(touchesAccounts
        ? [prisma.accountGroupMember.deleteMany({ where: { groupId: id } }), prisma.accountGroupMember.createMany({ data: memberRows(source, mirrors).map((m) => ({ groupId: id, ...m })) })]
        : []),
      prisma.accountGroup.update({
        where: { id },
        data: { ...(patch.name ? { name: patch.name } : {}), ...(touchesAccounts ? { sourceAccountId: source } : {}), ...(patch.mirroring !== undefined ? { mirroring: patch.mirroring } : {}) },
      }),
    ]);
    const updated = await prisma.accountGroup.findFirst({ where: { id, workspaceId }, select: GROUP_SELECT });
    return reply.send({ group: toGroupView(updated!, await healthOf(workspaceId), new Date()) });
  });

  // DELETE /account-groups/:id (owner/admin). A person limited to this group loses it: with no groups left they may post nowhere.
  app.delete("/account-groups/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const workspaceId = getWorkspaceId(req);
    if (!workspaceId) return reply.status(400).send({ error: "No active workspace" });
    const roleBlocked = await requireAccountsRole(userId, workspaceId);
    if (roleBlocked) return reply.status(403).send(roleBlocked);

    const { id } = req.params as { id: string };
    const group = await prisma.accountGroup.findFirst({ where: { id, workspaceId } });
    if (!group) return reply.status(404).send({ error: "Not found" });

    await prisma.accountGroup.delete({ where: { id } });
    return reply.status(204).send();
  });
}
