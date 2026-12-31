// DELETE /user: the order of work, what is skipped, and what happens after the commit. The database is a recording fake (the
// triggers and CHECKs it relies on are covered by accountDeletionDb.test.ts, which needs TEST_DATABASE_URL).
import Fastify, { type FastifyInstance } from "fastify";
import bcrypt from "bcryptjs";
import { afterEach, beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  log: [] as string[],
  raw: [] as Array<{ sql: string; values: unknown[] }>,
  calls: [] as Array<{ name: string; args: unknown }>,
  userRow: null as null | { passwordHash: string | null },
  me: { email: "Gone@x.co", name: "Gone Person", avatarUrl: null as string | null, supabaseId: null as string | null },
  lockEmpty: false,
  memberships: [] as Array<{ workspaceId: string; role: string }>,
  owners: [] as Array<{ workspaceId: string; userId: string }>,
  accounts: [] as Array<{ id: string; avatarUrl: string | null }>,
  drafts: [] as Array<{ id: string }>,
  histories: [] as Array<{ id: string; history: unknown }>,
  uploads: [] as Array<{ url: string; claimedAt: Date | null }>,
  txFails: false,
  txCount: 0,
  deleteUser: vi.fn(),
  storageDeleted: [] as string[],
}));

const sqlOf = (strings: TemplateStringsArray) => strings.join("?").replace(/\s+/g, " ").trim();

function makeTx() {
  const rec = (name: string, result: unknown = { count: 0 }) => vi.fn(async (args?: unknown) => {
    h.log.push(name);
    h.calls.push({ name, args });
    return result;
  });
  return {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = sqlOf(strings);
      h.raw.push({ sql, values });
      if (sql.includes('FROM "User" WHERE "id"')) { h.log.push("lock user"); return h.lockEmpty ? [] : [h.me]; }
      if (sql.includes('FROM "Design" WHERE')) return h.drafts;
      if (sql.includes('FROM "DesignRequest"')) return h.histories;
      if (sql.includes('UPDATE "Upload"')) return h.uploads;
      return [];
    }),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = sqlOf(strings);
      h.raw.push({ sql, values });
      h.log.push(`sql: ${sql.slice(0, 40)}`);
      return 1;
    }),
    workspaceMember: {
      findMany: vi.fn(async (args: { where: { userId?: string } }) => {
        h.log.push("members");
        return args.where.userId === "me" ? h.memberships : h.owners;
      }),
    },
    account: { findMany: vi.fn(async () => h.accounts), deleteMany: rec("account.deleteMany") },
    accountGroup: { updateMany: rec("accountGroup.updateMany") },
    postJobTarget: { deleteMany: rec("postJobTarget.deleteMany") },
    postJob: { deleteMany: rec("postJob.deleteMany") },
    // the hidden Revision Studio rows (none here); recorded in `calls` only, so the exact `log` sequences stay as they are
    revisionStudioLink: { findMany: vi.fn(async (args?: unknown) => { h.calls.push({ name: "revisionStudioLink.findMany", args }); return []; }) },
    workspace: { deleteMany: rec("workspace.deleteMany") },
    feedback: { deleteMany: rec("feedback.deleteMany") },
    cancellationFeedback: { deleteMany: rec("cancellationFeedback.deleteMany") },
    passwordReset: { deleteMany: rec("passwordReset.deleteMany") },
    oAuthState: { deleteMany: rec("oAuthState.deleteMany") },
    workspaceInvite: { deleteMany: rec("workspaceInvite.deleteMany") },
    user: { delete: rec("user.delete") },
  };
}

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    user: { findUnique: vi.fn(async () => h.userRow) },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>, opts: unknown) => {
      h.txCount++;
      h.calls.push({ name: "$transaction", args: opts });
      if (h.txFails) throw new Error("deadlock detected");
      const result = await fn(makeTx());
      if (!h.lockEmpty) h.userRow = null; // the commit: the person is gone
      return result;
    }),
  },
}));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async () => {},
  getUser: () => ({ id: "me" }),
  clearAuthCookies: () => { h.log.push("cookies"); },
}));
vi.mock("../lib/mediaDelete.js", () => ({
  releaseMedia: vi.fn(async (_s: unknown, urls: string[], owners: string[]) => { h.log.push(`release ${urls.join(",")} as ${owners.join(",")}`); return urls; }),
}));
vi.mock("./profilePhoto.js", () => ({
  dropProfilePhotoFile: vi.fn(async (_s: unknown, url: string | null) => { h.log.push(`photo ${url}`); }),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: { deleteUser: h.deleteUser } } }),
}));

import { accountDeletionRoutes, scrubDesignHistory, survivingOwners } from "./accountDeletion.js";

const storage = {
  ownsUrl: (u: string) => u.startsWith("http://own/"),
  delete: vi.fn(async (u: string) => { h.log.push(`storage.delete ${u}`); h.storageDeleted.push(u); }),
};

let app: FastifyInstance;
const hash = bcrypt.hashSync("right-password", 4);

beforeAll(async () => {
  app = Fastify();
  await app.register(accountDeletionRoutes, { storage: storage as never });
  await app.ready();
});
afterAll(async () => { await app.close(); });
beforeEach(() => {
  Object.assign(h, {
    log: [], raw: [], calls: [], txFails: false, txCount: 0, lockEmpty: false, storageDeleted: [],
    userRow: { passwordHash: hash },
    me: { email: "Gone@x.co", name: "Gone Person", avatarUrl: null, supabaseId: null },
    memberships: [], owners: [], accounts: [], drafts: [], histories: [], uploads: [],
  });
  h.deleteUser.mockReset().mockResolvedValue({ error: null });
  storage.delete.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const del = (payload?: unknown) => app.inject({ method: "DELETE", url: "/user", ...(payload === undefined ? {} : { payload: payload as object }) });
const rawWith = (text: string) => h.raw.find((r) => r.sql.includes(text));

describe("DELETE /user: the password", () => {
  it("a wrong password is refused and nothing is touched", async () => {
    const res = await del({ password: "nope" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Incorrect password");
    expect(h.txCount).toBe(0);
    expect(h.log).toEqual([]);
  });
  it.each([["no body", undefined], ["an empty body", {}], ["a number", { password: 5 }]])("%s is refused: Password required", async (_n, body) => {
    const res = await del(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("Password required");
    expect(h.txCount).toBe(0);
  });
  it("an account with no password (Supabase) needs only the session", async () => {
    h.userRow = { passwordHash: null };
    expect((await del()).statusCode).toBe(200);
    expect(h.txCount).toBe(1);
  });
});

describe("DELETE /user: the transaction", () => {
  it("one transaction (60 s / 10 s): lock first, the person deleted last, files and cookies after the commit", async () => {
    h.me.avatarUrl = "http://own/avatars/x.webp";
    h.accounts = [{ id: "a1", avatarUrl: "http://own/profile-pics/a1.png" }, { id: "a2", avatarUrl: "https://elsewhere/a2.png" }, { id: "a3", avatarUrl: null }];
    h.uploads = [{ url: "/uploads/free.png", claimedAt: null }, { url: "/uploads/used.png", claimedAt: new Date() }];
    const res = await del({ password: "right-password" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    expect(h.txCount).toBe(1);
    expect(h.calls.find((c) => c.name === "$transaction")!.args).toEqual({ timeout: 60_000, maxWait: 10_000 });
    expect(h.log[0]).toBe("lock user");
    const commit = h.log.indexOf("user.delete");
    expect(commit).toBe(h.log.findIndex((l) => l.startsWith("release")) - 1); // user.delete is the last thing in the transaction
    expect(h.log.slice(commit + 1)).toEqual([
      "release /uploads/free.png,/uploads/used.png as deleted-user", // every upload (claimed too), owned by the sentinel; releaseMedia keeps the referenced ones
      "storage.delete http://own/profile-pics/a1.png", // an outside address is left alone
      "photo http://own/avatars/x.webp",
      "cookies",
    ]);
  });

  it("deletes targets before posts and accounts, and clears a group's source before the account goes", async () => {
    h.accounts = [{ id: "a1", avatarUrl: null }];
    h.memberships = [{ workspaceId: "w1", role: "owner" }];
    await del({ password: "right-password" });
    const order = ["accountGroup.updateMany", "postJobTarget.deleteMany", "postJob.deleteMany", "account.deleteMany", "workspace.deleteMany", "user.delete"].map((n) => h.log.indexOf(n));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(h.calls.find((c) => c.name === "accountGroup.updateMany")!.args).toMatchObject({ where: { sourceAccountId: { in: ["a1"] } }, data: { sourceAccountId: null } });
    expect(h.calls.find((c) => c.name === "postJob.deleteMany")!.args).toEqual({ where: { OR: [{ userId: "me" }, { workspaceId: { in: ["w1"] } }] } });
    expect(h.calls.find((c) => c.name === "workspace.deleteMany")!.args).toEqual({ where: { id: { in: ["w1"] } } });
  });

  it("removes the hidden Revision Studio designs of the posts that go and of the person BEFORE the posts are deleted", async () => {
    h.memberships = [{ workspaceId: "w1", role: "owner" }];
    await del({ password: "right-password" });
    const names = h.calls.map((c) => c.name);
    expect(names.indexOf("revisionStudioLink.findMany")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("revisionStudioLink.findMany")).toBeLessThan(names.indexOf("postJob.deleteMany"));
    const where = (h.calls.find((c) => c.name === "revisionStudioLink.findMany")!.args as { where: { AND: [{ OR: unknown[] }] } }).where.AND[0];
    expect(where).toEqual({ OR: [{ postJob: { OR: [{ userId: "me" }, { workspaceId: { in: ["w1"] } }] } }, { createdByUserId: "me" }] });
  });

  it("a transaction that fails answers an error and cleans up nothing", async () => {
    h.me.avatarUrl = "http://own/avatars/x.webp";
    h.txFails = true;
    const res = await del({ password: "right-password" });
    expect(res.statusCode).toBe(500);
    expect(h.log).toEqual([]);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it("a person who is already gone (nothing found) is a 200 with no cleanup", async () => {
    h.userRow = null;
    expect((await del({ password: "x" })).statusCode).toBe(200);
    expect(h.txCount).toBe(0);
    expect(h.log).toEqual(["cookies"]);
  });
  it("a person who vanishes between the check and the lock is a 200 with no cleanup", async () => {
    h.lockEmpty = true;
    h.me.avatarUrl = "http://own/avatars/x.webp";
    expect((await del({ password: "right-password" })).statusCode).toBe(200);
    expect(h.log).toEqual(["lock user", "cookies"]);
  });
  it("a repeated request deletes once", async () => {
    expect((await del({ password: "right-password" })).statusCode).toBe(200);
    expect((await del({ password: "right-password" })).statusCode).toBe(200);
    expect(h.txCount).toBe(1);
    expect(h.log.filter((l) => l === "user.delete")).toHaveLength(1);
  });
});

describe("DELETE /user: other people's workspaces", () => {
  const memberOf = () => {
    h.memberships = [{ workspaceId: "own", role: "owner" }, { workspaceId: "wA", role: "member" }, { workspaceId: "wB", role: "admin" }, { workspaceId: "wC", role: "designer" }];
    h.owners = [{ workspaceId: "wA", userId: "ownerA" }, { workspaceId: "wB", userId: "me" }, { workspaceId: "wB", userId: "ownerB" }];
  };

  it("hands posts, accounts and templates of a shared workspace to its surviving owner; a workspace with no owner left is not handed over", async () => {
    memberOf();
    await del({ password: "right-password" });
    for (const table of ["PostJob", "Account", "Template"]) {
      const r = h.raw.find((x) => x.sql.startsWith(`UPDATE "${table}"`) && x.sql.includes(`SET "userId"`))!;
      expect(r, table).toBeTruthy();
      // [workspaces, heirs, leaving person]: wC has no surviving owner, so it is absent
      expect(r.values).toEqual([["wA", "wB"], ["ownerA", "ownerB"], "me"]);
    }
    // what stays with "me" (wC, no workspace) is deleted by the old rule; the owned workspace goes whole
    expect(h.calls.find((c) => c.name === "postJob.deleteMany")!.args).toEqual({ where: { OR: [{ userId: "me" }, { workspaceId: { in: ["own"] } }] } });
    // the hand-over comes before the delete of what is left
    const handOver = h.log.findIndex((l) => l.startsWith('sql: UPDATE "PostJob" p SET'));
    expect(handOver).toBeGreaterThan(-1);
    expect(handOver).toBeLessThan(h.log.indexOf("postJob.deleteMany"));
  });

  it("deletes the history of the posts that go and of the workspaces they owned, BEFORE those posts are gone; a handed-over post keeps its history", async () => {
    memberOf(); // a shared workspace too, so a hand-over really happens first
    await del({ password: "right-password" });
    const gone = rawWith('DELETE FROM "PostActivity"')!;
    expect(gone).toBeTruthy();
    expect(gone.sql).toContain('"workspaceId" = ANY(');
    expect(gone.sql).toContain('FROM "PostJob"'); // the posts that are about to be deleted, found while they still exist
    expect(gone.values).toContainEqual(["own"]); // only the owned workspace: not wA / wB, where the posts were handed over
    expect(gone.values).toContain("me");
    const at = h.log.findIndex((l) => l.startsWith('sql: DELETE FROM "PostActivity"'));
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(h.log.indexOf("postJob.deleteMany"));
    // after the hand-over (a post handed to an owner is no longer "userId = me", so its history is not found and stays)
    const handOver = h.log.findIndex((l) => l.startsWith('sql: UPDATE "PostJob" p SET'));
    expect(handOver).toBeGreaterThan(-1); // it happened
    expect(at).toBeGreaterThan(handOver);
  });

  it("takes the person's name off the history rows that stay, and erases the reasons they wrote", async () => {
    await del({ password: "right-password" });
    const scrub = rawWith('UPDATE "PostActivity"')!;
    expect(scrub).toBeTruthy();
    expect(scrub.sql).toContain('"actorId" = NULL');
    expect(scrub.sql).toContain('"note" = NULL');
    expect(scrub.values).toEqual(["me"]);
  });

  it("with no shared workspace there is no hand-over at all", async () => {
    h.memberships = [{ workspaceId: "own", role: "owner" }];
    await del({ password: "right-password" });
    expect(h.raw.some((r) => /^UPDATE "(PostJob|Account|Template)" \w+ SET "userId"/.test(r.sql))).toBe(false);
  });

  it("erases their notes and anonymizes the guarded rows with raw SQL (never an ORM update that bumps updatedAt)", async () => {
    await del({ password: "right-password" });
    const sqls = h.raw.map((r) => r.sql).join("\n");
    expect(sqls).toContain('UPDATE "DesignSubmission" SET "submittedByUserId" = ?, "note" = NULL');
    expect(sqls).toContain('UPDATE "DesignReviewRequest" SET "decidedByUserId" = ?, "comment" = NULL');
    expect(sqls).toContain('UPDATE "ContentSubmission" SET "reviewedByUserId" = ?, "note" = NULL, "generalNote" = NULL');
    expect(sqls).toContain('UPDATE "ContentSubmission" SET "submittedByUserId" = ?');
    expect(sqls).toContain('UPDATE "ReviewComment" SET "authorId" = ? WHERE "authorId"');
    expect(rawWith('UPDATE "ReviewComment"')!.values).toEqual(["deleted-user", "me"]);
    expect(sqls).toContain('UPDATE "ReviewCommentDraft" SET "authorId" = ? WHERE "authorId"');
    expect(rawWith('UPDATE "ReviewCommentDraft"')!.values).toEqual(["deleted-user", "me"]);
    expect(sqls).toContain('UPDATE "Design" SET "createdByUserId" = NULL');
    expect(sqls).toContain('UPDATE "DesignRevision" SET "createdByUserId" = NULL');
    expect(sqls).toContain('UPDATE "PostJob" SET "reviewNote" = NULL WHERE "reviewedByUserId"');
    expect(sqls).toContain('UPDATE "DesignRequest" SET "designerNote" = NULL WHERE "assigneeId"');
    expect(sqls).toContain('UPDATE "DesignRequest" SET "revisionNote" = NULL WHERE "createdById"');
    expect(sqls).toContain('UPDATE "Notification" SET "note" = NULL WHERE "actorId"');
    expect(rawWith('UPDATE "DesignSubmission"')!.values).toEqual(["deleted-user", "me"]);
  });

  it("deletes personal Canvas drafts only where no submission points at them", async () => {
    h.drafts = [{ id: "d1" }, { id: "d2" }];
    await del({ password: "right-password" });
    const lock = rawWith('FROM "Design" WHERE')!;
    expect(lock.sql).toContain("FOR UPDATE");
    const gone = rawWith('DELETE FROM "Design"')!;
    expect(gone.sql).toContain('NOT EXISTS (SELECT 1 FROM "DesignSubmission"');
    expect(gone.values).toEqual([["d1", "d2"]]);
    // nothing to delete: no DELETE is sent
    h.userRow = { passwordHash: hash }; h.raw = []; h.drafts = [];
    await del({ password: "right-password" });
    expect(rawWith('DELETE FROM "Design"')).toBeUndefined();
  });

  it("a failing upload cleanup does not fail the answer", async () => {
    h.uploads = [{ url: "/uploads/a.png", claimedAt: new Date() }];
    const { releaseMedia } = await import("../lib/mediaDelete.js");
    vi.mocked(releaseMedia).mockRejectedValueOnce(new Error("disk"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await del({ password: "right-password" })).statusCode).toBe(200);
  });

  it("rewrites a design request's history by the author's id only, never by name", async () => {
    h.histories = [
      { id: "r1", history: [{ kind: "revision", by: "Gone Person", byUserId: "me", note: "mine", at: "x", extra: 1 }] },
      { id: "r2", history: [{ kind: "submitted", by: "Someone Else", byUserId: "other", note: "theirs" }] },
      { id: "r3", history: [{ kind: "submitted", by: "Gone Person", note: "same name, no id" }] },
    ];
    await del({ password: "right-password" });
    const writes = h.raw.filter((r) => r.sql.startsWith('UPDATE "DesignRequest" SET "history"'));
    expect(writes).toHaveLength(1);
    expect(writes[0].values[1]).toBe("r1");
    expect(JSON.parse(writes[0].values[0] as string)).toEqual([{ kind: "revision", by: null, byUserId: null, note: null, at: "x", extra: 1 }]);
    expect(rawWith('FROM "DesignRequest"')!.values).toEqual(["me"]);
    // every remaining request is scanned, not only current shared workspaces or assignee/creator rows
    expect(rawWith('FROM "DesignRequest"')!.sql).not.toContain("workspaceId");
    expect(rawWith('FROM "DesignRequest"')!.sql).not.toContain("assigneeId");
  });
});

describe("DELETE /user: after the commit nothing can fail the request", () => {
  it("a Supabase error is logged with the id only, and the answer is still 200", async () => {
    vi.stubEnv("AUTH_PROVIDER", "supabase");
    h.me.supabaseId = "sb-123";
    h.deleteUser.mockResolvedValue({ error: { message: "boom gone@x.co" } });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await del({ password: "right-password" });
    expect(res.statusCode).toBe(200);
    expect(h.deleteUser).toHaveBeenCalledWith("sb-123");
    expect(errors).toHaveBeenCalledTimes(1);
    expect(errors.mock.calls[0]).toEqual(["[delete-account] supabase user not deleted", { supabaseId: "sb-123" }]);
    expect(JSON.stringify(errors.mock.calls)).not.toContain("gone@x.co");
  });
  it("a Supabase call that throws is the same", async () => {
    vi.stubEnv("AUTH_PROVIDER", "supabase");
    h.me.supabaseId = "sb-123";
    h.deleteUser.mockRejectedValue(new Error("network"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await del({ password: "right-password" })).statusCode).toBe(200);
  });
  it("Supabase is not called for a local account", async () => {
    vi.stubEnv("AUTH_PROVIDER", "local");
    h.me.supabaseId = "sb-123";
    await del({ password: "right-password" });
    expect(h.deleteUser).not.toHaveBeenCalled();
  });
  it("a file that cannot be removed does not fail the answer, and the later steps still run", async () => {
    h.me.avatarUrl = "http://own/avatars/x.webp";
    h.accounts = [{ id: "a1", avatarUrl: "http://own/profile-pics/a1.png" }];
    storage.delete.mockRejectedValueOnce(new Error("disk"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await del({ password: "right-password" });
    expect(res.statusCode).toBe(200);
    expect(h.log.at(-2)).toBe("photo http://own/avatars/x.webp");
    expect(h.log.at(-1)).toBe("cookies");
  });
});

describe("survivingOwners", () => {
  it("is the oldest owner who is not the person leaving, per workspace", () => {
    const rows = [
      { workspaceId: "a", userId: "me" }, { workspaceId: "a", userId: "o1" }, { workspaceId: "a", userId: "o2" },
      { workspaceId: "b", userId: "me" },
    ];
    expect([...survivingOwners(rows, "me")]).toEqual([["a", "o1"]]);
  });
  it("is empty with no owners", () => expect(survivingOwners([], "me").size).toBe(0));
});

describe("scrubDesignHistory (by id only)", () => {
  it("clears by, byUserId and note of the person's entries and keeps every other key", () => {
    const out = scrubDesignHistory([{ kind: "revision", at: "t", by: "Ann", byUserId: "ann", figmaUrl: "https://f", note: "hi", unknown: { a: 1 } }, { kind: "submitted", by: "Bob", byUserId: "bob", note: "keep" }], "ann")!;
    expect(out).toEqual([{ kind: "revision", at: "t", by: null, byUserId: null, figmaUrl: "https://f", note: null, unknown: { a: 1 } }, { kind: "submitted", by: "Bob", byUserId: "bob", note: "keep" }]);
  });
  it("removes an admin note the person wrote and keeps the entry's own note", () => {
    const out = scrubDesignHistory([{ kind: "revision", by: "Bob", byUserId: "bob", note: "mine", admin: { note: "n", by: "Ann", byUserId: "ann", at: "t" } }], "ann")!;
    expect(out).toEqual([{ kind: "revision", by: "Bob", byUserId: "bob", note: "mine", admin: null }]);
  });
  it("does not add a note key to an entry that had none", () => {
    expect(scrubDesignHistory([{ kind: "approved", by: "Ann", byUserId: "ann" }], "ann")).toEqual([{ kind: "approved", by: null, byUserId: null }]);
  });
  it("never matches a name: a same-name colleague and legacy entries without an id are untouched", () => {
    const history = [{ kind: "submitted", by: "Ann", note: "legacy" }, { kind: "revision", by: "Bob", note: "x", admin: { note: "n", by: "Ann", at: "t" } }, { kind: "submitted", by: "Ann", byUserId: "other-ann", note: "colleague" }];
    expect(scrubDesignHistory(history, "ann")).toBeNull();
    expect(scrubDesignHistory(history, "Ann")).toBeNull();
  });
  it("is null when nothing carries the id, and for anything that is not an array", () => {
    expect(scrubDesignHistory([{ by: "Bob", byUserId: "bob", note: "x" }], "ann")).toBeNull();
    expect(scrubDesignHistory({ byUserId: "ann" }, "ann")).toBeNull();
    expect(scrubDesignHistory(null, "ann")).toBeNull();
    expect(scrubDesignHistory([{ byUserId: "" }], "")).toBeNull();
  });
  it("leaves entries that are not objects as they are", () => {
    expect(scrubDesignHistory(["x", null, { byUserId: "ann" }], "ann")).toEqual(["x", null, { by: null, byUserId: null }]);
  });
});
