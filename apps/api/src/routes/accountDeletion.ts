// DELETE /user: the person deletes their own account, at once (no grace period).
//
// What happens to their data (approved behaviour):
//  - A workspace they OWN is deleted for everyone, with everything in it (as before).
//  - In a workspace they only BELONG to, their posts, connected social accounts and templates go to the workspace's surviving
//    owner, so scheduled posts keep publishing. With no surviving owner they are deleted (as before).
//  - Workspace-owned Canvas content stays (designs, documents, revisions, submissions, assets, names, uploads a design claims).
//    Their id is replaced by the sentinel SENTINEL where a column must stay filled (and by NULL where it may be empty), and the
//    free text they wrote (review notes, comments, feedback) is erased. What they submitted (captions, design names, briefs) stays.
//  - Their personal Canvas drafts with no submission, feedback, reset links, OAuth states and pending invites go. Their uploads go too unless a post, template or submission
//    still references them (releaseMedia).
// All database work is ONE transaction; files are removed after it commits and a failure there never fails the request.
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { prisma } from "../lib/prisma.js";
import { withAuth, getUser, clearAuthCookies } from "../lib/auth/withAuth.js";
import { releaseMedia } from "../lib/mediaDelete.js";
import { removeRevisionStudio } from "../lib/revisionStudio.js";
import type { StorageAdapter } from "../lib/storage.js";
import { dropProfilePhotoFile } from "./profilePhoto.js";

/** Stands in for a deleted person's id in the columns that cannot be empty (the same value the migration's guards accept). */
export const DELETED_USER = "deleted-user";

type Tx = Prisma.TransactionClient;

/**
 * The surviving owner of each workspace: the longest-standing owner who is not the person leaving.
 * `owners` must already be ordered oldest first.
 */
export function survivingOwners(owners: { workspaceId: string; userId: string }[], leavingId: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const o of owners) if (o.userId !== leavingId && !out.has(o.workspaceId)) out.set(o.workspaceId, o.userId);
  return out;
}

/**
 * Takes a person's name and their free text out of a DesignRequest.history array, keeping every other key of every entry
 * (the history is JSON the app reads leniently, so unknown keys are carried through untouched). Matched by the stable `byUserId`
 * ONLY, never by display name: an entry whose `byUserId` is the person loses `by`, `byUserId` and `note`; an `admin` note whose
 * `byUserId` is the person is removed. Entries written before the id existed (name only) are left as they are: a name cannot be
 * safely attributed to one person. Returns null when nothing changed.
 */
export function scrubDesignHistory(history: unknown, userId: string): unknown[] | null {
  if (!Array.isArray(history) || !userId) return null;
  let changed = false;
  const out = history.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
    let e = entry as Record<string, unknown>;
    if (e.byUserId === userId) {
      e = { ...e, by: null, byUserId: null, ...("note" in e ? { note: null } : {}) };
      changed = true;
    }
    const admin = e.admin;
    if (admin && typeof admin === "object" && !Array.isArray(admin) && (admin as Record<string, unknown>).byUserId === userId) {
      e = { ...e, admin: null };
      changed = true;
    }
    return e;
  });
  return changed ? out : null;
}

interface Deleted {
  missing: boolean;
  supabaseId: string | null;
  avatarUrl: string | null;
  /** Avatar files of the connected accounts that were deleted (not the ones handed to an owner). */
  accountAvatars: string[];
  /** All the person's uploads, now owned by the sentinel: released after the commit unless something still references them. */
  uploads: string[];
}

async function deleteAccountData(tx: Tx, userId: string): Promise<Deleted> {
  // 1. Lock the person first: a second delete waits here and then finds nothing to do.
  const [me] = await tx.$queryRaw<{ email: string; avatarUrl: string | null; supabaseId: string | null }[]>`
    SELECT "email", "avatarUrl", "supabaseId" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
  if (!me) return { missing: true, supabaseId: null, avatarUrl: null, accountAvatars: [], uploads: [] };

  // 2. Which workspaces are theirs to delete, and which only theirs to leave (and who takes over the content there).
  const memberships = await tx.workspaceMember.findMany({ where: { userId }, select: { workspaceId: true, role: true } });
  const owned = memberships.filter((m) => m.role === "owner").map((m) => m.workspaceId);
  const shared = memberships.filter((m) => m.role !== "owner").map((m) => m.workspaceId);
  const ownerRows = shared.length
    ? await tx.workspaceMember.findMany({
        where: { workspaceId: { in: shared }, role: "owner", userId: { not: userId } },
        orderBy: [{ joinedAt: "asc" }, { id: "asc" }],
        select: { workspaceId: true, userId: true },
      })
    : [];
  const heirs = survivingOwners(ownerRows, userId);
  const heirWs = [...heirs.keys()];
  const heirIds = heirWs.map((w) => heirs.get(w)!);

  // 3. Hand the content of a shared workspace to its owner. Raw SQL: it must not touch updatedAt, and it is not a media write.
  if (heirWs.length) {
    await tx.$executeRaw`UPDATE "PostJob" p SET "userId" = t."heir" FROM unnest(${heirWs}::text[], ${heirIds}::text[]) AS t("ws", "heir")
      WHERE p."userId" = ${userId} AND p."workspaceId" = t."ws"`;
    await tx.$executeRaw`UPDATE "Account" a SET "userId" = t."heir" FROM unnest(${heirWs}::text[], ${heirIds}::text[]) AS t("ws", "heir")
      WHERE a."userId" = ${userId} AND a."workspaceId" = t."ws"`;
    await tx.$executeRaw`UPDATE "Template" x SET "userId" = t."heir" FROM unnest(${heirWs}::text[], ${heirIds}::text[]) AS t("ws", "heir")
      WHERE x."userId" = ${userId} AND x."workspaceId" = t."ws"`;
  }

  // 4. What is left of theirs, plus everything in the workspaces they own, is deleted (the rule before this change).
  const ownedClause = owned.length ? [{ workspaceId: { in: owned } }] : [];
  const jobsGone: Prisma.PostJobWhereInput = { OR: [{ userId }, ...ownedClause] };
  // The edit history of the posts that are about to go, and of the workspaces they owned: it has no foreign key, so it would
  // stay. Done here, after the hand-over (a post handed to an owner is no longer "theirs" and keeps its history) and before the
  // posts are deleted (this is how the rows are found).
  await tx.$executeRaw`DELETE FROM "PostActivity" WHERE "workspaceId" = ANY(${owned}::text[])
    OR "postJobId" IN (SELECT "id" FROM "PostJob" WHERE "userId" = ${userId})`;
  // What stays (a post handed to an owner): the person's name comes off it, and the reasons they wrote (a send-back note, a delete
  // reason) are erased, like the review notes of step 8.
  await tx.$executeRaw`UPDATE "PostActivity" SET "actorId" = NULL, "note" = NULL WHERE "actorId" = ${userId}`;
  const accountsGone: Prisma.AccountWhereInput = { OR: [{ userId }, ...ownedClause] };
  const doomedAccounts = await tx.account.findMany({ where: accountsGone, select: { id: true, avatarUrl: true } });
  if (doomedAccounts.length) {
    // No foreign key on the group's source: clear it before the account goes.
    await tx.accountGroup.updateMany({ where: { sourceAccountId: { in: doomedAccounts.map((a) => a.id) } }, data: { sourceAccountId: null } });
  }
  // PostJobTarget -> Account is RESTRICT, so the targets go before the accounts and the posts.
  await tx.postJobTarget.deleteMany({ where: { OR: [{ postJob: jobsGone }, { account: accountsGone }] } });
  // The hidden Revision Studio designs of the posts that go, and of the person (their instances go in step 6; a base left behind
  // would show up in the designers' list). Pinned by a Canvas submission: archived and kept, like any submitted design.
  await removeRevisionStudio(tx, { OR: [{ postJob: jobsGone }, { createdByUserId: userId }] });
  await tx.postJob.deleteMany({ where: jobsGone });
  await tx.account.deleteMany({ where: accountsGone });

  // 5. Workspaces they own: the people left behind move to another workspace, then the workspace goes (cascade).
  // No ownership transfer is attempted on purpose: choosing a new owner for someone else's workspace (and its billing, accounts and
  // approvals) is a decision this request must not make, so the workspace and its content are deleted for every member.
  await tx.$executeRaw`UPDATE "User" SET "activeWorkspaceId" = NULL WHERE "id" = ${userId}`;
  if (owned.length) {
    await tx.$executeRaw`UPDATE "User" u SET "activeWorkspaceId" = (
        SELECT m."workspaceId" FROM "WorkspaceMember" m WHERE m."userId" = u."id" AND m."workspaceId" <> ALL(${owned}::text[])
        ORDER BY m."joinedAt" ASC LIMIT 1)
      WHERE u."activeWorkspaceId" = ANY(${owned}::text[]) AND u."id" <> ${userId}`;
    await tx.workspace.deleteMany({ where: { id: { in: owned } } });
  }

  // 6. Canvas. Their personal drafts go unless a submission points at them (locked first, so a submission made right now makes
  // the foreign key refuse the delete and this whole transaction rolls back, instead of losing review history).
  const drafts = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Design" WHERE "kind" = 'instance' AND "createdByUserId" = ${userId} ORDER BY "id" FOR UPDATE`;
  if (drafts.length) {
    await tx.$executeRaw`DELETE FROM "Design" d WHERE d."id" = ANY(${drafts.map((d) => d.id)}::text[])
      AND NOT EXISTS (SELECT 1 FROM "DesignSubmission" s WHERE s."instanceId" = d."id")`;
  }
  // The rest stays with the workspace, with no author. Raw: these rows are guarded by triggers (migration 20261210100000),
  // and @updatedAt would change a column they freeze.
  await tx.$executeRaw`UPDATE "Design" SET "createdByUserId" = NULL WHERE "createdByUserId" = ${userId}`;
  await tx.$executeRaw`UPDATE "DesignRevision" SET "createdByUserId" = NULL WHERE "createdByUserId" = ${userId}`;
  await tx.$executeRaw`UPDATE "DesignAsset" SET "createdByUserId" = NULL WHERE "createdByUserId" = ${userId}`;
  await tx.$executeRaw`UPDATE "DesignSubmission" SET "submittedByUserId" = ${DELETED_USER}, "note" = NULL WHERE "submittedByUserId" = ${userId}`;
  await tx.$executeRaw`UPDATE "DesignReviewRequest" SET "decidedByUserId" = ${DELETED_USER}, "comment" = NULL WHERE "decidedByUserId" = ${userId}`;

  // 7. Post review history: reviewer first (erases the note and the General Note with it; the categories and the suggested title/caption
  // are feedback addressed to Marketing and stay), then the submitter.
  await tx.$executeRaw`UPDATE "ContentSubmission" SET "reviewedByUserId" = ${DELETED_USER}, "note" = NULL, "generalNote" = NULL WHERE "reviewedByUserId" = ${userId}`;
  await tx.$executeRaw`UPDATE "ContentSubmission" SET "submittedByUserId" = ${DELETED_USER} WHERE "submittedByUserId" = ${userId}`;
  // Slide comments (no FK on the author): only the id is anonymized, the guard allows nothing else. The text stays: it is feedback for Marketing.
  await tx.$executeRaw`UPDATE "ReviewComment" SET "authorId" = ${DELETED_USER} WHERE "authorId" = ${userId}`;
  // Saved (unsent) slide comment drafts are shared with the other reviewers: they stay, with the author's id replaced
  await tx.$executeRaw`UPDATE "ReviewCommentDraft" SET "authorId" = ${DELETED_USER} WHERE "authorId" = ${userId}`;

  // 8. Free text they wrote on rows that stay.
  await tx.$executeRaw`UPDATE "PostJob" SET "reviewNote" = NULL WHERE "reviewedByUserId" = ${userId} AND "reviewNote" IS NOT NULL`;
  await tx.$executeRaw`UPDATE "DesignRequest" SET "designerNote" = NULL WHERE "assigneeId" = ${userId} AND "designerNote" IS NOT NULL`;
  await tx.$executeRaw`UPDATE "DesignRequest" SET "revisionNote" = NULL WHERE "createdById" = ${userId} AND "revisionNote" IS NOT NULL`;
  await tx.$executeRaw`UPDATE "Notification" SET "note" = NULL WHERE "actorId" = ${userId} AND "note" IS NOT NULL`;
  // The history is matched by the author's stable id (`byUserId`) only, across every remaining request: a former member's
  // entry in a workspace they already left must not survive. Older entries with only a name stay (see scrubDesignHistory).
  const histories = await tx.$queryRaw<{ id: string; history: unknown }[]>`
    SELECT "id", "history" FROM "DesignRequest"
    WHERE strpos("history"::text, ${userId}) > 0
    ORDER BY "id" FOR UPDATE`;
  for (const row of histories) {
    const next = scrubDesignHistory(row.history, userId);
    if (next) await tx.$executeRaw`UPDATE "DesignRequest" SET "history" = ${JSON.stringify(next)}::jsonb WHERE "id" = ${row.id}`;
  }

  // 9. Rows that are only theirs.
  await tx.feedback.deleteMany({ where: { userId } }); // its replies cascade
  await tx.cancellationFeedback.deleteMany({ where: { userId } });
  await tx.passwordReset.deleteMany({ where: { userId } });
  await tx.oAuthState.deleteMany({ where: { userId } });
  await tx.workspaceInvite.deleteMany({ where: { email: { equals: me.email, mode: "insensitive" }, acceptedAt: null } });

  // 10. Their uploads lose their owner; ALL of them (claimed too: their posts may be gone) go to releaseMedia after the commit,
  // which removes only those nothing references any more.
  const uploads = await tx.$queryRaw<{ url: string }[]>`
    UPDATE "Upload" SET "userId" = ${DELETED_USER} WHERE "userId" = ${userId} RETURNING "url"`;

  // 11. The person, last. The rest (sessions, keys, memberships, notifications, sign-in history) cascades.
  await tx.user.delete({ where: { id: userId } });

  return {
    missing: false,
    supabaseId: me.supabaseId,
    avatarUrl: me.avatarUrl,
    accountAvatars: doomedAccounts.map((a) => a.avatarUrl).filter((u): u is string => !!u),
    uploads: uploads.map((u) => u.url),
  };
}

export async function accountDeletionRoutes(app: FastifyInstance, { storage }: { storage: StorageAdapter }): Promise<void> {
  app.delete("/user", { preHandler: [withAuth] }, async (req, reply) => {
    const { id: userId } = getUser(req);
    const { password } = (req.body ?? {}) as { password?: unknown };

    const user = await prisma.user.findUnique({ where: { id: userId }, select: { passwordHash: true } });
    if (!user) {
      // Already deleted (a repeated request): nothing to do, and the browser still gets rid of its cookies.
      clearAuthCookies(reply);
      return reply.send({ ok: true });
    }

    // Accounts with a password require confirmation; accounts without (e.g. Supabase auth
    // or directly-seeded rows) are already verified by the JWT session alone.
    if (user.passwordHash) {
      if (typeof password !== "string" || !password) return reply.status(400).send({ error: "Password required" });
      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) return reply.status(400).send({ error: "Incorrect password" });
    }

    const done = await prisma.$transaction((tx) => deleteAccountData(tx, userId), { timeout: 60_000, maxWait: 10_000 });

    if (!done.missing) {
      // After the commit nothing below may fail the request: the account is gone either way.
      const attempt = async (what: string, run: () => Promise<unknown>) => {
        try {
          await run();
        } catch (err) {
          console.error(`[delete-account] ${what} failed:`, err instanceof Error ? err.name : "error");
        }
      };
      await attempt("upload release", () => releaseMedia(storage, done.uploads, [DELETED_USER]));
      for (const url of done.accountAvatars) {
        await attempt("account avatar", async () => {
          if (storage.ownsUrl(url)) await storage.delete(url);
        });
      }
      await attempt("profile photo", () => dropProfilePhotoFile(storage, done.avatarUrl));
      // Also remove from Supabase auth so the row doesn't linger in auth.users
      if (process.env.AUTH_PROVIDER === "supabase" && done.supabaseId) {
        const supabaseId = done.supabaseId;
        try {
          const { createClient } = await import("@supabase/supabase-js");
          const admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
            auth: { autoRefreshToken: false, persistSession: false },
          });
          const { error } = await admin.auth.admin.deleteUser(supabaseId);
          if (error) console.error("[delete-account] supabase user not deleted", { supabaseId });
        } catch {
          console.error("[delete-account] supabase user not deleted", { supabaseId });
        }
      }
    }

    clearAuthCookies(reply);
    return reply.send({ ok: true });
  });
}
