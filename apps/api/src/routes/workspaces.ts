import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { withAuth, getUser, getWorkspaceId } from "../lib/auth/withAuth.js";
import { sendWorkspaceInviteEmail } from "../lib/mailer.js";
import { enforcePlan } from "../lib/enforcePlan.js";
import { teamOf } from "../lib/accountGroups.js";
import { getPlan } from "../lib/plans.js";

const createBody = z.object({
  name: z.string().min(1).max(80).trim(),
});

const updateBody = z.object({
  name: z.string().min(1).max(80).trim().optional(),
});

const inviteBody = z.object({
  email: z.string().email(),
  role: z.enum(["admin", "designer", "member"]).default("member"),
  /** Marketing (and design) may be limited to some account groups; an owner/admin never is. */
  allGroups: z.boolean().default(true),
  groupIds: z.array(z.string().min(1)).max(100).default([]),
});

const memberBody = z.object({
  role: z.enum(["admin", "designer", "member"]).optional(),
  allGroups: z.boolean().optional(),
  groupIds: z.array(z.string().min(1)).max(100).optional(),
});

export async function workspaceRoutes(app: FastifyInstance): Promise<void> {

  // GET /workspaces — list all workspaces the user is a member of
  app.get("/workspaces", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);

    const memberships = await prisma.workspaceMember.findMany({
      where: { userId },
      orderBy: { joinedAt: "asc" },
      include: {
        workspace: {
          select: {
            id: true,
            name: true,
            plan: true,
            planStatus: true,
            trialEndsAt: true,
            createdAt: true,
            _count: { select: { members: true } },
          },
        },
      },
    });

    // Which of these workspaces have Marketing (team mode, the same rule as TEAM_SELECT): one grouped query on the workspaceId index
    const teams = new Set(
      (await prisma.workspaceMember.groupBy({ by: ["workspaceId"], where: { workspaceId: { in: memberships.map((m) => m.workspace.id) }, role: "member" } })).map((g) => g.workspaceId),
    );

    const activeWorkspaceId = (await prisma.user.findUnique({
      where: { id: userId },
      select: { activeWorkspaceId: true },
    }))?.activeWorkspaceId;

    return reply.send({
      workspaces: memberships.map(m => ({
        id: m.workspace.id,
        name: m.workspace.name,
        plan: m.workspace.plan,
        planStatus: m.workspace.planStatus,
        trialEndsAt: m.workspace.trialEndsAt,
        memberCount: m.workspace._count.members,
        role: m.role,
        joinedAt: m.joinedAt,
        isActive: m.workspace.id === activeWorkspaceId,
        createdAt: m.workspace.createdAt,
        // team mode (has Marketing): the approvers only review. Worked out here, never stored (lib/auth/teamMode.ts)
        approvalRequired: teams.has(m.workspace.id),
        // the same rule as the members list: an admin is never limited
        allGroups: m.allGroups || m.role === "owner" || m.role === "admin",
      })),
    });
  });

  // POST /workspaces — create a new workspace with a 14-day trial
  app.post("/workspaces", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const parsed = createBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

    const trialEndsAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

    const workspace = await prisma.workspace.create({
      data: {
        name: parsed.data.name,
        plan: "trialing",
        planStatus: "trialing",
        trialEndsAt,
        allowTrial: true,
        members: { create: { userId, role: "owner" } },
      },
      select: { id: true, name: true, plan: true, planStatus: true, createdAt: true },
    });

    await prisma.user.update({ where: { id: userId }, data: { activeWorkspaceId: workspace.id } });

    return reply.status(201).send({ workspace });
  });

  // PATCH /workspaces/switch/:id — change the user's active workspace
  app.patch("/workspaces/switch/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id } = req.params as { id: string };

    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!membership) return reply.status(404).send({ error: "Workspace not found or not a member" });

    await prisma.user.update({ where: { id: userId }, data: { activeWorkspaceId: id } });

    return reply.send({ ok: true, activeWorkspaceId: id });
  });

  // PATCH /workspaces/:id — rename workspace (owner/admin only). Approval is not a switch any more: it follows the team (teamMode.ts)
  app.patch("/workspaces/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id } = req.params as { id: string };
    const parsed = updateBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    if (parsed.data.name === undefined) {
      return reply.status(400).send({ error: "Nothing to update" });
    }

    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!membership) return reply.status(404).send({ error: "Workspace not found" });
    if (!["owner", "admin"].includes(membership.role)) {
      return reply.status(403).send({ error: "Only owners and admins can update the workspace" });
    }

    const workspace = await prisma.workspace.update({
      where: { id },
      data: {
        ...(parsed.data.name ? { name: parsed.data.name } : {}),
      },
      select: { id: true, name: true },
    });

    return reply.send({ workspace });
  });

  // DELETE /workspaces/:id/leave — leave a workspace (non-owners only)
  app.delete("/workspaces/:id/leave", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id } = req.params as { id: string };

    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!membership) return reply.status(404).send({ error: "Workspace not found" });
    if (membership.role === "owner") return reply.status(400).send({ error: "Owners cannot leave — delete the workspace or transfer ownership first" });

    await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: id, userId } } });

    // Switch active workspace to oldest remaining one
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { activeWorkspaceId: true } });
    if (user?.activeWorkspaceId === id) {
      const next = await prisma.workspaceMember.findFirst({
        where: { userId },
        orderBy: { joinedAt: "asc" },
        select: { workspaceId: true },
      });
      if (next) {
        await prisma.user.update({ where: { id: userId }, data: { activeWorkspaceId: next.workspaceId } });
      }
    }

    return reply.status(204).send();
  });

  // DELETE /workspaces/:id — delete workspace (owner only, cannot delete last workspace)
  app.delete("/workspaces/:id", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id } = req.params as { id: string };

    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!membership || membership.role !== "owner") {
      return reply.status(403).send({ error: "Only the workspace owner can delete it" });
    }

    // Prevent deleting last workspace
    const membershipCount = await prisma.workspaceMember.count({ where: { userId } });
    if (membershipCount <= 1) {
      return reply.status(400).send({ error: "Cannot delete your only workspace" });
    }

    // Before cascade delete, find all members who have this as their active workspace
    const affectedUsers = await prisma.user.findMany({
      where: { activeWorkspaceId: id },
      select: { id: true },
    });

    // Cascade handled by schema (accounts, jobs, templates, members). The post history has no foreign key (it outlives a deleted
    // post), so the cascade does not reach it: it goes in the same transaction, first, so a workspace that stays keeps its history.
    await prisma.$transaction([prisma.postActivity.deleteMany({ where: { workspaceId: id } }), prisma.workspace.delete({ where: { id } })]);

    // Reset activeWorkspaceId for all affected members (including owner)
    await Promise.all(affectedUsers.map(async (u) => {
      const next = await prisma.workspaceMember.findFirst({
        where: { userId: u.id },
        orderBy: { joinedAt: "asc" },
        select: { workspaceId: true },
      });
      if (next) {
        await prisma.user.update({ where: { id: u.id }, data: { activeWorkspaceId: next.workspaceId } });
      }
    }));

    return reply.status(204).send();
  });

  // ─── Members ──────────────────────────────────────────────────────────────

  // GET /workspaces/:id/members — list members (owner/admin)
  app.get("/workspaces/:id/members", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id } = req.params as { id: string };

    const membership = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!membership) return reply.status(404).send({ error: "Workspace not found" });
    if (!["owner", "admin"].includes(membership.role)) {
      return reply.status(403).send({ error: "Only owners and admins can view members" });
    }

    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId: id },
      orderBy: { joinedAt: "asc" },
      take: 500,
      include: {
        user: { select: { id: true, name: true, email: true, avatarUrl: true } },
        groups: { select: { groupId: true } },
      },
    });

    // "Seat available" on the Team tab: the plan's seats minus the people in it. Self-hosted (billing off) has no limit.
    const seats = process.env.ENABLE_BILLING === "true"
      ? await prisma.workspace.findUnique({ where: { id }, select: { plan: true } }).then((w) => {
          const max = getPlan(w?.plan ?? "trialing").maxSeats;
          return { used: members.length, max, available: Math.max(0, max - members.length) };
        })
      : null;

    return reply.send({
      seats,
      members: members.map(m => ({
        id: m.id,
        userId: m.userId,
        name: m.user.name,
        email: m.user.email,
        avatarUrl: m.user.avatarUrl,
        role: m.role,
        team: teamOf(m.role),
        // owner and admin are never limited, whatever the column says
        allGroups: m.allGroups || m.role === "owner" || m.role === "admin",
        groupIds: m.groups.map((g) => g.groupId),
        joinedAt: m.joinedAt,
        isCurrentUser: m.userId === userId,
      })),
    });
  });

  // PATCH /workspaces/:id/members/:memberId — change the role (owner only) and the account groups the person may post to (owner/admin)
  app.patch("/workspaces/:id/members/:memberId", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id, memberId } = req.params as { id: string; memberId: string };
    const parsed = memberBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });
    const { role, allGroups, groupIds } = parsed.data;
    if (role === undefined && allGroups === undefined && groupIds === undefined) return reply.status(400).send({ error: "Nothing to update" });

    const requester = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!requester || !["owner", "admin"].includes(requester.role)) {
      return reply.status(403).send({ error: "Only owners and admins can change a member" });
    }
    if (role !== undefined && requester.role !== "owner") {
      return reply.status(403).send({ error: "Only the owner can change roles" });
    }

    const target = await prisma.workspaceMember.findFirst({
      where: { id: memberId, workspaceId: id },
    });
    if (!target) return reply.status(404).send({ error: "Member not found" });
    if (target.role === "owner") return reply.status(400).send({ error: "Cannot change the owner" });
    // an admin is not limited by groups
    if ((allGroups !== undefined || groupIds !== undefined) && (target.role === "admin" || role === "admin")) {
      return reply.status(400).send({ error: "An admin can post to every account group." });
    }

    if (groupIds !== undefined) {
      const valid = await prisma.accountGroup.count({ where: { id: { in: groupIds }, workspaceId: id } });
      if (valid !== groupIds.length) return reply.status(400).send({ error: "One of the account groups is not in this workspace." });
    }

    await prisma.$transaction([
      prisma.workspaceMember.update({
        where: { id: memberId },
        // an admin is never limited: promoting to admin clears the limit, so a later demotion does not silently re-limit the person
        data: { ...(role !== undefined ? { role } : {}), ...(role === "admin" ? { allGroups: true } : allGroups !== undefined ? { allGroups } : {}) },
      }),
      ...(groupIds !== undefined
        ? [
            prisma.workspaceMemberGroup.deleteMany({ where: { memberId } }),
            prisma.workspaceMemberGroup.createMany({ data: groupIds.map((groupId) => ({ memberId, groupId })) }),
          ]
        : []),
    ]);

    return reply.send({ ok: true });
  });

  // DELETE /workspaces/:id/members/:memberId — remove member (owner/admin, cannot remove owner)
  app.delete("/workspaces/:id/members/:memberId", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id, memberId } = req.params as { id: string; memberId: string };

    const requester = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!requester || !["owner", "admin"].includes(requester.role)) {
      return reply.status(403).send({ error: "Only owners and admins can remove members" });
    }

    const target = await prisma.workspaceMember.findFirst({
      where: { id: memberId, workspaceId: id },
    });
    if (!target) return reply.status(404).send({ error: "Member not found" });
    if (target.role === "owner") return reply.status(400).send({ error: "Cannot remove the owner" });
    if (target.userId === userId) return reply.status(400).send({ error: "Cannot remove yourself" });

    await prisma.workspaceMember.delete({ where: { id: memberId } });

    return reply.status(204).send();
  });

  // ─── Invites ──────────────────────────────────────────────────────────────

  // POST /workspaces/:id/invite — send an invite (owner/admin)
  app.post("/workspaces/:id/invite", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId, name: inviterName } = getUser(req);
    const { id } = req.params as { id: string };
    const parsed = inviteBody.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: parsed.error.flatten() });

    const requester = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!requester || !["owner", "admin"].includes(requester.role)) {
      return reply.status(403).send({ error: "Only owners and admins can invite members" });
    }

    const workspace = await prisma.workspace.findUnique({
      where: { id },
      select: { id: true, name: true },
    });
    if (!workspace) return reply.status(404).send({ error: "Workspace not found" });

    // Plan gate — seats
    const seatBlocked = await enforcePlan(userId, id, "seats");
    if (seatBlocked) return reply.status(402).send(seatBlocked);

    if (parsed.data.groupIds.length > 0) {
      const valid = await prisma.accountGroup.count({ where: { id: { in: parsed.data.groupIds }, workspaceId: id } });
      if (valid !== parsed.data.groupIds.length) return reply.status(400).send({ error: "One of the account groups is not in this workspace." });
    }
    // an admin is not limited by groups
    const allGroups = parsed.data.role === "admin" ? true : parsed.data.allGroups;

    // Check invitee is not already a member
    const existingUser = await prisma.user.findUnique({
      where: { email: parsed.data.email },
      select: { id: true },
    });
    if (existingUser) {
      const alreadyMember = await prisma.workspaceMember.findUnique({
        where: { workspaceId_userId: { workspaceId: id, userId: existingUser.id } },
      });
      if (alreadyMember) return reply.status(409).send({ error: "User is already a member" });
    }

    // Expire any existing pending invite for this email+workspace
    await prisma.workspaceInvite.updateMany({
      where: { workspaceId: id, email: parsed.data.email, acceptedAt: null },
      data: { expiresAt: new Date(0) },
    });

    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const invite = await prisma.workspaceInvite.create({
      data: {
        workspaceId: id,
        email: parsed.data.email,
        role: parsed.data.role,
        token,
        expiresAt,
        allGroups,
        groupIds: allGroups ? [] : parsed.data.groupIds,
      },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    });

    const acceptUrl = `${process.env.WEB_URL}/invite?token=${token}`;
    await sendWorkspaceInviteEmail(parsed.data.email, inviterName, workspace.name, parsed.data.role, acceptUrl);

    return reply.status(201).send({ invite });
  });

  // GET /workspaces/:id/invites — list pending invites (owner/admin)
  app.get("/workspaces/:id/invites", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id } = req.params as { id: string };

    const requester = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!requester || !["owner", "admin"].includes(requester.role)) {
      return reply.status(403).send({ error: "Only owners and admins can view invites" });
    }

    const invites = await prisma.workspaceInvite.findMany({
      where: { workspaceId: id, acceptedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: "desc" },
      select: { id: true, email: true, role: true, expiresAt: true, createdAt: true, allGroups: true, groupIds: true },
    });

    return reply.send({ invites: invites.map((i) => ({ ...i, team: teamOf(i.role) })) });
  });

  // DELETE /workspaces/:id/invites/:inviteId — cancel a pending invite
  app.delete("/workspaces/:id/invites/:inviteId", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { id, inviteId } = req.params as { id: string; inviteId: string };

    const requester = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: id, userId } },
    });
    if (!requester || !["owner", "admin"].includes(requester.role)) {
      return reply.status(403).send({ error: "Only owners and admins can cancel invites" });
    }

    const invite = await prisma.workspaceInvite.findFirst({
      where: { id: inviteId, workspaceId: id },
    });
    if (!invite) return reply.status(404).send({ error: "Invite not found" });

    await prisma.workspaceInvite.delete({ where: { id: inviteId } });

    return reply.status(204).send();
  });

  // POST /workspaces/:id/invites/:inviteId/resend: a new link for a pending invite, valid 7 days again (owner/admin). The old link stops working.
  app.post("/workspaces/:id/invites/:inviteId/resend", { preHandler: [withAuth], config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (req, reply) => {
    const { id: userId, name: inviterName } = getUser(req);
    const { id, inviteId } = req.params as { id: string; inviteId: string };

    const requester = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: id, userId } } });
    if (!requester || !["owner", "admin"].includes(requester.role)) {
      return reply.status(403).send({ error: "Only owners and admins can resend invites" });
    }

    const invite = await prisma.workspaceInvite.findFirst({ where: { id: inviteId, workspaceId: id, acceptedAt: null, expiresAt: { gt: new Date() } }, include: { workspace: { select: { name: true } } } });
    if (!invite) return reply.status(404).send({ error: "Invite not found" });

    const token = crypto.randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await prisma.workspaceInvite.update({ where: { id: invite.id }, data: { token, expiresAt } });
    await sendWorkspaceInviteEmail(invite.email, inviterName, invite.workspace.name, invite.role, `${process.env.WEB_URL}/invite?token=${token}`);

    return reply.send({ invite: { id: invite.id, email: invite.email, role: invite.role, expiresAt, createdAt: invite.createdAt } });
  });

  // ─── Public invite accept (no workspace auth context needed) ──────────────

  // GET /invites/:token — fetch invite info (public, no auth)
  app.get("/invites/:token", async (req, reply) => {
    const { token } = req.params as { token: string };

    const invite = await prisma.workspaceInvite.findUnique({
      where: { token },
      include: { workspace: { select: { name: true } } },
    });

    if (!invite) return reply.status(404).send({ error: "Invite not found" });
    if (invite.acceptedAt) return reply.status(410).send({ error: "Invite already accepted" });
    if (invite.expiresAt < new Date()) return reply.status(410).send({ error: "Invite has expired" });

    return reply.send({
      invite: {
        id: invite.id,
        email: invite.email,
        role: invite.role,
        workspaceName: invite.workspace.name,
        expiresAt: invite.expiresAt,
      },
    });
  });

  // POST /invites/:token/accept — accept an invite (requires auth)
  app.post("/invites/:token/accept", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { token } = req.params as { token: string };

    const invite = await prisma.workspaceInvite.findUnique({
      where: { token },
      include: { workspace: { select: { id: true, name: true } } },
    });

    if (!invite) return reply.status(404).send({ error: "Invite not found" });
    if (invite.acceptedAt) return reply.status(410).send({ error: "Invite already accepted" });
    if (invite.expiresAt < new Date()) return reply.status(410).send({ error: "Invite has expired" });

    // Check user email matches invite email
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    if (user?.email.toLowerCase() !== invite.email.toLowerCase()) {
      return reply.status(403).send({ error: "This invite was sent to a different email address" });
    }

    // Check not already a member
    const existing = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId } },
    });
    if (existing) return reply.status(409).send({ error: "You are already a member of this workspace" });

    // Plan gate — verify workspace still has a free seat
    const seatBlocked = await enforcePlan(userId, invite.workspaceId, "seats");
    if (seatBlocked) return reply.status(402).send(seatBlocked);

    // the groups the invite named that still exist
    const groupIds = invite.allGroups ? [] : (await prisma.accountGroup.findMany({ where: { workspaceId: invite.workspaceId, id: { in: invite.groupIds } }, select: { id: true } })).map((g) => g.id);

    await prisma.$transaction([
      prisma.workspaceMember.create({
        data: {
          workspaceId: invite.workspaceId,
          userId,
          role: invite.role,
          allGroups: invite.allGroups,
          groups: { create: groupIds.map((groupId) => ({ groupId })) },
        },
      }),
      prisma.workspaceInvite.delete({
        where: { id: invite.id },
      }),
      prisma.user.update({
        where: { id: userId },
        data: { activeWorkspaceId: invite.workspaceId },
      }),
    ]);

    return reply.send({ ok: true, workspaceId: invite.workspaceId, workspaceName: invite.workspace.name });
  });
}
