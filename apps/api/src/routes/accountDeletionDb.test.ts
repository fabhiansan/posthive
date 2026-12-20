// DELETE /user against a REAL PostgreSQL: the five guard triggers, the two relaxed CHECKs, and the whole deletion end to end.
// Runs only when TEST_DATABASE_URL is set, and only against a database whose name contains "test" (never production). The
// database must be migrated to the head (`prisma migrate deploy`), including 20261210100000_account_deletion_anonymize.
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/posthive_test npx vitest run src/routes/accountDeletionDb.test.ts
import Fastify, { type FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);

vi.mock("../lib/prisma.js", async () => {
  const { PrismaClient: Client } = await import("@prisma/client");
  return { prisma: new Client({ datasourceUrl: process.env.TEST_DATABASE_URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" }) };
});
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "t-gone" }),
  clearAuthCookies: () => {},
}));

import { accountDeletionRoutes } from "./accountDeletion.js";

const db = new PrismaClient({ datasourceUrl: URL ?? "postgresql://unused:unused@127.0.0.1:1/unused" });
const NOW = new Date("2026-12-01T00:00:00Z");
const FUTURE = new Date("2030-01-01T00:00:00Z");
const J = (v: unknown) => v as never;

/** True when the statement is refused (a trigger or a CHECK), false when it ran. */
async function refused(sql: string, ...args: unknown[]): Promise<boolean> {
  try {
    await db.$executeRawUnsafe(sql, ...args);
    return false;
  } catch {
    return true;
  }
}
const one = async <T>(sql: string, ...args: unknown[]): Promise<T> => (await db.$queryRawUnsafe<T[]>(sql, ...args))[0];

describe.skipIf(!URL)("account deletion on PostgreSQL", () => {
  let app: FastifyInstance;
  const removed: string[] = [];
  const storage = { ownsUrl: () => true, delete: vi.fn(async (u: string) => { removed.push(u); }) };

  beforeAll(async () => {
    // a clean slate for this test's own ids (a failed earlier run)
    await db.postJobTarget.deleteMany({ where: { accountId: { startsWith: "t-" } } });
    await db.workspace.deleteMany({ where: { id: { startsWith: "t-" } } });
    await db.user.deleteMany({ where: { id: { startsWith: "t-" } } });
    await db.$executeRawUnsafe(`DELETE FROM "Upload" WHERE "url" LIKE '/uploads/t-%'`);

    const hash = bcrypt.hashSync("pw", 4);
    for (const [id, name] of [["t-gone", "Gone Person"], ["t-heir", "Heir"], ["t-other", "Other"]]) {
      await db.user.create({ data: { id, email: `${id}@test.example`, name, passwordHash: id === "t-gone" ? hash : null } });
    }
    await db.workspace.create({ data: { id: "t-own", name: "Owned" } });
    await db.workspace.create({ data: { id: "t-shared", name: "Shared" } });
    await db.workspaceMember.createMany({ data: [
      { workspaceId: "t-own", userId: "t-gone", role: "owner" }, { workspaceId: "t-own", userId: "t-other", role: "member" },
      { workspaceId: "t-shared", userId: "t-heir", role: "owner" }, { workspaceId: "t-shared", userId: "t-gone", role: "member" }, { workspaceId: "t-shared", userId: "t-other", role: "member" },
    ] });
    await db.user.update({ where: { id: "t-other" }, data: { activeWorkspaceId: "t-own" } });
    await db.user.update({ where: { id: "t-gone" }, data: { activeWorkspaceId: "t-shared" } });

    await db.account.create({ data: { id: "t-acc-shared", platform: "bluesky", displayName: "s", credentials: "x", userId: "t-gone", workspaceId: "t-shared", avatarUrl: "/uploads/t-keep-avatar.png" } });
    await db.account.create({ data: { id: "t-acc-own", platform: "bluesky", displayName: "o", credentials: "x", userId: "t-gone", workspaceId: "t-own", avatarUrl: "/uploads/t-doomed-avatar.png" } });
    await db.accountGroup.create({ data: { id: "t-group", name: "g", workspaceId: "t-shared", sourceAccountId: "t-acc-shared" } });
    await db.postJob.create({ data: { id: "t-post-shared", content: "{}", userId: "t-gone", workspaceId: "t-shared", status: "draft", reviewedByUserId: "t-gone", reviewNote: "my review note", approvalStatus: "rejected" } });
    await db.postJob.create({ data: { id: "t-post-own", content: "{}", userId: "t-gone", workspaceId: "t-own" } });
    await db.postJobTarget.create({ data: { postJobId: "t-post-shared", accountId: "t-acc-shared" } });
    await db.postJobTarget.create({ data: { postJobId: "t-post-own", accountId: "t-acc-own" } });
    await db.template.create({ data: { id: "t-tpl", name: "tpl", category: "cat", userId: "t-gone", workspaceId: "t-shared" } });

    // Canvas, in both workspaces: a published template design with a revision, and instances of it
    for (const ws of ["t-shared", "t-own"]) {
      const k = ws === "t-shared" ? "s" : "o";
      await db.design.create({ data: { id: `t-d-${k}`, workspaceId: ws, kind: "template", name: "tpl", document: J({ a: 1 }), createdByUserId: "t-gone" } });
      await db.designRevision.create({ data: { id: `t-rev-${k}`, designId: `t-d-${k}`, number: 1, designVersion: 1, document: J({ a: 1 }), manifest: J({}), createdByUserId: "t-gone" } });
      await db.design.create({ data: { id: `t-i-${k}-sub`, workspaceId: ws, kind: "instance", name: "inst", baseRevisionId: `t-rev-${k}`, overrides: J({ o: 1 }), createdByUserId: "t-gone" } });
      await db.designSubmission.create({ data: { id: `t-sub-${k}`, workspaceId: ws, instanceId: `t-i-${k}-sub`, number: 1, instanceVersion: 1, name: "Submitted name", note: "secret note", baseRevisionId: `t-rev-${k}`, overrides: J({ o: 1 }), document: J({ d: 1 }), submittedByUserId: "t-gone" } });
      await db.designReviewRequest.create({ data: { id: `t-rev-req-${k}`, workspaceId: ws, submissionId: `t-sub-${k}`, status: "changes_requested", comment: "please fix", decidedByUserId: "t-gone", decidedAt: NOW } });
    }
    await db.design.create({ data: { id: "t-i-draft", workspaceId: "t-shared", kind: "instance", name: "draft", baseRevisionId: "t-rev-s", overrides: J({}), createdByUserId: "t-gone" } });
    await db.design.create({ data: { id: "t-i-archived", workspaceId: "t-shared", kind: "instance", name: "arch", baseRevisionId: "t-rev-s", overrides: J({}), createdByUserId: "t-gone" } });
    await db.designSubmission.create({ data: { id: "t-sub-arch", workspaceId: "t-shared", instanceId: "t-i-archived", number: 1, instanceVersion: 1, name: "arch", baseRevisionId: "t-rev-s", overrides: J({}), document: J({}), submittedByUserId: "t-gone" } });
    await db.designReviewRequest.create({ data: { id: "t-rev-req-arch", workspaceId: "t-shared", submissionId: "t-sub-arch", status: "approved", comment: "ok", decidedByUserId: "t-gone", decidedAt: NOW } });
    await db.design.update({ where: { id: "t-i-archived" }, data: { archivedAt: NOW } });
    await db.designAsset.create({ data: { id: "t-asset", workspaceId: "t-shared", storageRef: "t-ref", width: 1, height: 1, bytes: 1, sourceFormat: "png", createdByUserId: "t-gone" } });

    // post review history in the shared workspace
    await db.contentSubmission.create({ data: { id: "t-cs-sent-back", workspaceId: "t-shared", postJobId: "t-post-shared", number: 1, content: J({ c: 1 }), targets: J([]), artifacts: J([]), status: "changes_requested", note: "reviewer note", revisionCategories: ["text_data", "design"], generalNote: "general note", textSuggestions: J({ title: "Suggested" }), submittedByUserId: "t-gone", reviewedByUserId: "t-gone", reviewedAt: NOW } });
    await db.contentSubmission.create({ data: { id: "t-cs-pending", workspaceId: "t-shared", postJobId: "t-post-shared", number: 2, content: J({ c: 2 }), commentText: "caption comment", targets: J([]), artifacts: J([]), status: "pending", submittedByUserId: "t-gone" } });
    await db.designRequest.create({ data: { id: "t-dr", workspaceId: "t-shared", postJobId: "t-post-shared", brief: "the brief", assigneeId: "t-gone", designerNote: "designer note", revisionNote: "rev note", createdById: "t-gone",
      history: J([{ kind: "submitted", at: NOW.toISOString(), by: "Gone Person", byUserId: "t-gone", figmaUrl: "https://figma.com/x", note: "n", extraKey: 7 }, { kind: "revision", at: NOW.toISOString(), by: "Heir", byUserId: "t-heir", note: "keep me", admin: { note: "a", by: "Gone Person", byUserId: "t-gone", at: NOW.toISOString() } },
        { kind: "submitted", at: NOW.toISOString(), by: "Gone Person", figmaUrl: null, note: "legacy entry, name only" }, { kind: "revision", at: NOW.toISOString(), by: "Gone Person", byUserId: "t-same-name", figmaUrl: null, note: "same-name colleague" }]) } });
    await db.notification.create({ data: { id: "t-notif", workspaceId: "t-shared", userId: "t-other", kind: "post_deleted", actorId: "t-gone", title: "Title stays", note: "reason" } });

    await db.feedback.create({ data: { id: "t-fb", userId: "t-gone", type: "bug", message: "m", replies: { create: { sender: "admin", message: "r" } } } });
    await db.cancellationFeedback.create({ data: { id: "t-cf", userId: "t-gone", plan: "pro", reason: "x" } });
    await db.passwordReset.create({ data: { id: "t-pr", userId: "t-gone", token: "t-pr-token", expiresAt: FUTURE } });
    await db.oAuthState.create({ data: { id: "t-os", userId: "t-gone", nonce: "t-nonce", expiresAt: FUTURE } });
    await db.workspaceInvite.create({ data: { id: "t-inv", workspaceId: "t-shared", email: "T-GONE@test.example", token: "t-inv-token", expiresAt: FUTURE } });
    await db.upload.createMany({ data: [
      { url: "/uploads/t-free.png", userId: "t-gone" },
      { url: "/uploads/t-claimed.png", userId: "t-gone", claimedAt: NOW }, // used by a surviving post
      { url: "/uploads/t-claimed-orphan.png", userId: "t-gone", claimedAt: NOW }, // claimed, nothing uses it
      { url: "/uploads/t-claimed-ownpost.png", userId: "t-gone", claimedAt: NOW }, // used only by a post that is deleted with its workspace
    ] });
    await db.postJob.update({ where: { id: "t-post-shared" }, data: { content: JSON.stringify({ media: ["/uploads/t-claimed.png"] }) } });
    await db.postJob.update({ where: { id: "t-post-own" }, data: { content: JSON.stringify({ media: ["/uploads/t-claimed-ownpost.png"] }) } });

    app = Fastify();
    await app.register(accountDeletionRoutes, { storage: storage as never });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    if (URL) {
      await db.postJobTarget.deleteMany({ where: { accountId: { startsWith: "t-" } } });
      await db.workspace.deleteMany({ where: { id: { startsWith: "t-" } } });
      await db.user.deleteMany({ where: { id: { startsWith: "t-" } } });
      await db.$executeRawUnsafe(`DELETE FROM "Upload" WHERE "url" LIKE '/uploads/t-%'`);
    }
    await db.$disconnect();
  });

  describe("the guards (nothing may change except the anonymized columns)", () => {
    it("DesignRevision: only the author may be cleared, once", async () => {
      expect(await refused(`UPDATE "DesignRevision" SET "number" = 9 WHERE "id" = 't-rev-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignRevision" SET "document" = '{"a":2}'::jsonb WHERE "id" = 't-rev-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignRevision" SET "createdByUserId" = 'someone' WHERE "id" = 't-rev-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignRevision" SET "createdByUserId" = NULL, "number" = 9 WHERE "id" = 't-rev-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignRevision" SET "createdByUserId" = NULL WHERE "id" = 't-rev-s'`)).toBe(false);
      expect(await refused(`UPDATE "DesignRevision" SET "createdByUserId" = NULL WHERE "id" = 't-rev-s'`)).toBe(true); // a no-op is still refused
      await db.$executeRawUnsafe(`UPDATE "DesignRevision" SET "createdByUserId" = 't-gone' WHERE "id" = 't-rev-s'`).catch(() => {});
    });

    it("an archived Design: only the author may be cleared", async () => {
      expect(await refused(`UPDATE "Design" SET "name" = 'x' WHERE "id" = 't-i-archived'`)).toBe(true);
      expect(await refused(`UPDATE "Design" SET "archivedAt" = NULL WHERE "id" = 't-i-archived'`)).toBe(true);
      expect(await refused(`UPDATE "Design" SET "overrides" = '{"x":1}'::jsonb WHERE "id" = 't-i-archived'`)).toBe(true);
      expect(await refused(`UPDATE "Design" SET "createdByUserId" = 'someone' WHERE "id" = 't-i-archived'`)).toBe(true);
      expect(await refused(`UPDATE "Design" SET "createdByUserId" = NULL, "updatedAt" = now() WHERE "id" = 't-i-archived'`)).toBe(true);
      expect(await refused(`UPDATE "Design" SET "createdByUserId" = NULL WHERE "id" = 't-i-archived'`)).toBe(false);
      // a live design still saves as usual
      expect(await refused(`UPDATE "Design" SET "name" = 'renamed' WHERE "id" = 't-i-draft'`)).toBe(false);
    });

    it("DesignSubmission: submitter -> sentinel and note -> NULL only together; nothing else", async () => {
      expect(await refused(`UPDATE "DesignSubmission" SET "name" = 'x' WHERE "id" = 't-sub-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignSubmission" SET "document" = '{}'::jsonb WHERE "id" = 't-sub-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignSubmission" SET "overrides" = '{}'::jsonb WHERE "id" = 't-sub-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignSubmission" SET "submittedByUserId" = 'someone' WHERE "id" = 't-sub-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignSubmission" SET "note" = NULL WHERE "id" = 't-sub-s'`)).toBe(true); // erasing the note needs the sentinel
      expect(await refused(`UPDATE "DesignSubmission" SET "submittedByUserId" = 'deleted-user', "name" = 'x' WHERE "id" = 't-sub-s'`)).toBe(true);
      expect(await refused(`DELETE FROM "DesignSubmission" WHERE "id" = 't-sub-s'`)).toBe(true);
    });

    it("DesignReviewRequest: a decided one may lose its reviewer and comment together; a pending one may not be touched that way", async () => {
      expect(await refused(`UPDATE "DesignReviewRequest" SET "comment" = NULL WHERE "id" = 't-rev-req-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignReviewRequest" SET "decidedByUserId" = 'someone' WHERE "id" = 't-rev-req-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignReviewRequest" SET "status" = 'approved' WHERE "id" = 't-rev-req-s'`)).toBe(true);
      expect(await refused(`UPDATE "DesignReviewRequest" SET "decidedByUserId" = 'deleted-user', "decidedAt" = now() WHERE "id" = 't-rev-req-s'`)).toBe(true);
      expect(await refused(`DELETE FROM "DesignReviewRequest" WHERE "id" = 't-rev-req-s'`)).toBe(true);
    });

    it("ContentSubmission: the original rules still hold, plus the anonymize writes", async () => {
      // a snapshot column never changes
      expect(await refused(`UPDATE "ContentSubmission" SET "content" = '{}'::jsonb WHERE "id" = 't-cs-pending'`)).toBe(true);
      expect(await refused(`UPDATE "ContentSubmission" SET "commentText" = 'x' WHERE "id" = 't-cs-pending'`)).toBe(true);
      expect(await refused(`UPDATE "ContentSubmission" SET "submittedByUserId" = 'someone' WHERE "id" = 't-cs-pending'`)).toBe(true);
      // a decided row cannot be decided again
      expect(await refused(`UPDATE "ContentSubmission" SET "status" = 'approved', "note" = NULL WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      // the reviewer's note goes only with the reviewer
      expect(await refused(`UPDATE "ContentSubmission" SET "note" = NULL WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      expect(await refused(`UPDATE "ContentSubmission" SET "reviewedByUserId" = 'someone' WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      // ...and so does the General Note; the categories and the suggestions never change, not even with the sentinel
      expect(await refused(`UPDATE "ContentSubmission" SET "generalNote" = NULL WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      expect(await refused(`UPDATE "ContentSubmission" SET "generalNote" = 'other' WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      expect(await refused(`UPDATE "ContentSubmission" SET "reviewedByUserId" = 'deleted-user', "note" = NULL, "generalNote" = NULL, "revisionCategories" = ARRAY['design']::text[] WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      expect(await refused(`UPDATE "ContentSubmission" SET "reviewedByUserId" = 'deleted-user', "note" = NULL, "generalNote" = NULL, "textSuggestions" = NULL WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      expect(await refused(`DELETE FROM "ContentSubmission" WHERE "id" = 't-cs-sent-back'`)).toBe(true);
      // a normal decision (pending -> approved) is the original path and still works; undo it by hand is impossible, so use a throwaway row
      await db.contentSubmission.create({ data: { id: "t-cs-throwaway", workspaceId: "t-shared", postJobId: "t-post-shared", number: 3, content: J({}), targets: J([]), artifacts: J([]), submittedByUserId: "t-heir" } });
      expect(await refused(`UPDATE "ContentSubmission" SET "status" = 'approved', "reviewedByUserId" = 't-heir', "reviewedAt" = now() WHERE "id" = 't-cs-throwaway'`)).toBe(false);
    });

    it("the CHECKs: a sent-back decision needs its text, unless the sentinel owns it and the text is NULL", async () => {
      const insertReview = (id: string, decidedBy: string, comment: string | null) => refused(
        `INSERT INTO "DesignReviewRequest" ("id","workspaceId","submissionId","status","comment","decidedByUserId","decidedAt") VALUES ($1,'t-shared',$2,'changes_requested',$3,$4,now())`,
        id, "t-sub-nobody", comment, decidedBy);
      // the foreign key needs a real submission: use one with no review yet
      await db.design.create({ data: { id: "t-i-chk", workspaceId: "t-shared", kind: "instance", name: "chk", baseRevisionId: "t-rev-s", overrides: J({}), createdByUserId: "t-heir" } });
      await db.designSubmission.create({ data: { id: "t-sub-chk1", workspaceId: "t-shared", instanceId: "t-i-chk", number: 1, instanceVersion: 1, name: "c", baseRevisionId: "t-rev-s", overrides: J({}), document: J({}), submittedByUserId: "t-heir" } });
      await db.designSubmission.create({ data: { id: "t-sub-chk2", workspaceId: "t-shared", instanceId: "t-i-chk", number: 2, instanceVersion: 2, name: "c", baseRevisionId: "t-rev-s", overrides: J({}), document: J({}), submittedByUserId: "t-heir" } });
      const insert = (sub: string, decidedBy: string, comment: string | null) => refused(
        `INSERT INTO "DesignReviewRequest" ("id","workspaceId","submissionId","status","comment","decidedByUserId","decidedAt") VALUES ('t-chk-' || $1,'t-shared',$1,'changes_requested',$2,$3,now())`,
        sub, comment, decidedBy);
      void insertReview;
      expect(await insert("t-sub-chk1", "t-heir", null)).toBe(true);
      expect(await insert("t-sub-chk1", "t-heir", "   ")).toBe(true);
      expect(await insert("t-sub-chk1", "deleted-user", "   ")).toBe(true); // the sentinel excuses a NULL, not a blank
      expect(await insert("t-sub-chk1", "deleted-user", null)).toBe(false);
      expect(await insert("t-sub-chk2", "t-heir", "real reason")).toBe(false);

      const insertCs = (n: number, reviewedBy: string, note: string | null) => refused(
        `INSERT INTO "ContentSubmission" ("id","workspaceId","postJobId","number","content","targets","artifacts","status","note","submittedByUserId","reviewedByUserId","reviewedAt")
         VALUES ('t-chk-cs-' || $1::text,'t-shared','t-post-shared',$1,'{}','[]','[]','changes_requested',$2,'x',$3,now())`, n, note, reviewedBy);
      expect(await insertCs(10, "t-heir", null)).toBe(true);
      expect(await insertCs(11, "t-heir", "  ")).toBe(true);
      expect(await insertCs(12, "deleted-user", null)).toBe(false);
      expect(await insertCs(13, "t-heir", "reason")).toBe(false);
    });
  });

  describe("DELETE /user end to end", () => {
    it("deletes, hands over, anonymizes and erases as approved", async () => {
      const res = await app.inject({ method: "DELETE", url: "/user", payload: { password: "pw" } });
      expect(res.statusCode, res.body).toBe(200);

      // the person and the workspace they owned (with its posts, accounts and Canvas history) are gone; the others moved on
      expect(await db.user.findUnique({ where: { id: "t-gone" } })).toBeNull();
      expect(await db.workspace.findUnique({ where: { id: "t-own" } })).toBeNull();
      expect(await db.postJob.findUnique({ where: { id: "t-post-own" } })).toBeNull();
      expect(await db.account.findUnique({ where: { id: "t-acc-own" } })).toBeNull();
      expect(await db.designSubmission.findUnique({ where: { id: "t-sub-o" } })).toBeNull();
      expect((await db.user.findUnique({ where: { id: "t-other" } }))!.activeWorkspaceId).toBe("t-shared");

      // the shared workspace's content now belongs to its owner and still publishes
      expect((await db.postJob.findUnique({ where: { id: "t-post-shared" } }))!.userId).toBe("t-heir");
      expect((await db.account.findUnique({ where: { id: "t-acc-shared" } }))!.userId).toBe("t-heir");
      expect((await db.template.findUnique({ where: { id: "t-tpl" } }))!.userId).toBe("t-heir");
      expect(await db.postJobTarget.count({ where: { postJobId: "t-post-shared", accountId: "t-acc-shared" } })).toBe(1);
      expect((await db.accountGroup.findUnique({ where: { id: "t-group" } }))!.sourceAccountId).toBe("t-acc-shared");

      // Canvas: workspace content survives without an author; the draft with no submission is gone, the others stay
      expect(await db.design.findUnique({ where: { id: "t-i-draft" } })).toBeNull();
      for (const id of ["t-d-s", "t-i-s-sub", "t-i-archived"]) expect((await db.design.findUnique({ where: { id } }))!.createdByUserId, id).toBeNull();
      expect((await db.design.findUnique({ where: { id: "t-i-archived" } }))!.archivedAt).not.toBeNull();
      expect((await db.designRevision.findUnique({ where: { id: "t-rev-s" } }))!.createdByUserId).toBeNull();
      expect((await db.designAsset.findUnique({ where: { id: "t-asset" } }))!.createdByUserId).toBeNull();
      const sub = (await db.designSubmission.findUnique({ where: { id: "t-sub-s" } }))!;
      expect([sub.submittedByUserId, sub.note, sub.name]).toEqual(["deleted-user", null, "Submitted name"]);
      expect(sub.document).toEqual({ d: 1 });
      expect(sub.overrides).toEqual({ o: 1 });
      for (const id of ["t-rev-req-s", "t-rev-req-arch"]) {
        const r = (await db.designReviewRequest.findUnique({ where: { id } }))!;
        expect([r.decidedByUserId, r.comment], id).toEqual(["deleted-user", null]);
      }
      expect((await db.designReviewRequest.findUnique({ where: { id: "t-rev-req-s" } }))!.status).toBe("changes_requested");

      // post review history keeps what was submitted
      const sent = (await db.contentSubmission.findUnique({ where: { id: "t-cs-sent-back" } }))!;
      expect([sent.submittedByUserId, sent.reviewedByUserId, sent.note, sent.status]).toEqual(["deleted-user", "deleted-user", null, "changes_requested"]);
      expect(sent.content).toEqual({ c: 1 });
      // the General Note goes with the reviewer; the categories and the suggested title/caption are feedback to Marketing and stay
      expect([sent.generalNote, sent.revisionCategories, sent.textSuggestions]).toEqual([null, ["text_data", "design"], { title: "Suggested" }]);
      const pending = (await db.contentSubmission.findUnique({ where: { id: "t-cs-pending" } }))!;
      expect([pending.submittedByUserId, pending.commentText, pending.status]).toEqual(["deleted-user", "caption comment", "pending"]);

      // their free text is erased, other people's and the brief stay
      expect((await db.postJob.findUnique({ where: { id: "t-post-shared" } }))!.reviewNote).toBeNull();
      const dr = (await db.designRequest.findUnique({ where: { id: "t-dr" } }))!;
      expect([dr.brief, dr.designerNote, dr.revisionNote, dr.assigneeId, dr.createdById]).toEqual(["the brief", null, null, null, null]);
      expect(dr.history).toEqual([
        { kind: "submitted", at: NOW.toISOString(), by: null, byUserId: null, figmaUrl: "https://figma.com/x", note: null, extraKey: 7 },
        { kind: "revision", at: NOW.toISOString(), by: "Heir", byUserId: "t-heir", note: "keep me", admin: null },
        { kind: "submitted", at: NOW.toISOString(), by: "Gone Person", figmaUrl: null, note: "legacy entry, name only" }, // no id: kept
        { kind: "revision", at: NOW.toISOString(), by: "Gone Person", byUserId: "t-same-name", figmaUrl: null, note: "same-name colleague" },
      ]);
      const notif = (await db.notification.findUnique({ where: { id: "t-notif" } }))!;
      expect([notif.title, notif.note, notif.actorId]).toEqual(["Title stays", null, null]);

      // rows that were only theirs
      expect(await db.feedback.count({ where: { id: "t-fb" } })).toBe(0);
      expect(await db.feedbackReply.count({ where: { feedbackId: "t-fb" } })).toBe(0);
      expect(await db.cancellationFeedback.count({ where: { id: "t-cf" } })).toBe(0);
      expect(await db.passwordReset.count({ where: { id: "t-pr" } })).toBe(0);
      expect(await db.oAuthState.count({ where: { id: "t-os" } })).toBe(0);
      expect(await db.workspaceInvite.count({ where: { id: "t-inv" } })).toBe(0);

      // uploads: the sentinel owns them; every unreferenced one (claimed or not) was released, the one a surviving post uses stays
      const up = await db.upload.findMany({ where: { url: { startsWith: "/uploads/t-" } }, orderBy: { url: "asc" } });
      expect(up.map((u) => [u.url, u.userId])).toEqual([["/uploads/t-claimed.png", "deleted-user"]]);
      expect(removed).toContain("/uploads/t-free.png");
      expect(removed).toContain("/uploads/t-claimed-orphan.png");
      expect(removed).toContain("/uploads/t-claimed-ownpost.png");
      expect(removed).not.toContain("/uploads/t-claimed.png");
      expect(removed).toContain("/uploads/t-doomed-avatar.png"); // the deleted account's avatar
      expect(removed).not.toContain("/uploads/t-keep-avatar.png"); // the handed-over account keeps its avatar
    });

    it("a second request deletes nothing and answers 200", async () => {
      const again = await app.inject({ method: "DELETE", url: "/user", payload: { password: "pw" } });
      expect(again.statusCode).toBe(200);
      expect((await one<{ n: bigint }>(`SELECT count(*) AS n FROM "User" WHERE "id" = 't-gone'`)).n).toBe(0n);
    });
  });
});
