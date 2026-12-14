// The Figma-import conversion path against a REAL PostgreSQL: persistImportedDesign's replace (row lock, version check, rollback,
// asset cleanup) and the CanvasImportOperation idempotency table with its partial unique index. Only the image preparation (sharp)
// is mocked; storage is a real LocalDiskStorage in a temp dir.
// Runs only when TEST_DATABASE_URL is set, and only against a database whose name contains "test" (never production). The
// database must be migrated to the head (`prisma migrate deploy`).
//   TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55433/posthive_test npx vitest run src/routes/canvasImportDb.test.ts
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversionPlan } from "../lib/figNative/types.js";

const URL = process.env.TEST_DATABASE_URL;
const dbName = URL ? new globalThis.URL(URL).pathname.slice(1) : "";
if (URL && !/test/i.test(dbName)) throw new Error(`TEST_DATABASE_URL must name a test database (got "${dbName}")`);
const UNUSED = "postgresql://unused:unused@127.0.0.1:1/unused";

// A pool wide enough for five concurrent replaces plus the lock holder.
const pooled = (url: string) => {
  const u = new globalThis.URL(url);
  u.searchParams.set("connection_limit", "20");
  u.searchParams.set("pool_timeout", "30");
  return u.toString();
};

vi.mock("../lib/prisma.js", async () => {
  const { PrismaClient: Client } = await import("@prisma/client");
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) return { prisma: new Client({ datasourceUrl: "postgresql://unused:unused@127.0.0.1:1/unused" }) };
  const u = new globalThis.URL(raw);
  u.searchParams.set("connection_limit", "20");
  u.searchParams.set("pool_timeout", "30");
  return { prisma: new Client({ datasourceUrl: u.toString() }) };
});
vi.mock("../lib/figNative/assets.js", () => ({
  prepareExtractedAsset: async () => ({ png: Buffer.from("png"), width: 10, height: 10, bytes: 3, sourceFormat: "png" }),
}));

import { persistImportedDesign } from "../lib/figNative/persist.js";
import { claimImportOperation, completeImportOperation, failImportOperation, importOperationFingerprint, priorImportedDesign } from "../lib/figNative/operations.js";
import { LocalDiskStorage } from "../lib/storage.js";

const db = new PrismaClient({ datasourceUrl: URL ? pooled(URL) : UNUSED });
const lockClient = new PrismaClient({ datasourceUrl: URL ? pooled(URL) : UNUSED });
const J = (v: unknown) => v as never;
const P = "t-ci-";
const WS = `${P}ws`;
const WS_OTHER = `${P}ws-other`;
const USER = `${P}user`;
const USER_OTHER = `${P}user-other`;
const ORIGINAL = { original: true };

function plan(): ConversionPlan {
  return {
    frame: { id: "1:1", name: "Landing page", width: 100, height: 100, nodeCount: 1, textChars: 0 },
    document: {
      schemaVersion: 1,
      width: 100,
      height: 100,
      background: { color: "#FFFFFF" },
      nodes: [
        { id: "image_1", name: "Photo", type: "image", parentId: null, x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true, permission: "protected", fit: "cover", assetId: "", imageHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
      ],
      source: { kind: "fig", ref: "Landing page", importedAt: "2026-01-01T00:00:00.000Z" },
    },
    assets: [{ hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", format: "image/png", width: 10, height: 10, bytes: 3, tempPath: "C:/private/temp.png", nodeIds: ["image_1"] }],
    warnings: [],
    warningSummary: { countByCode: {}, omittedWarnings: 0 },
    unsupported: [],
    counts: { sourceNodes: 1, convertedNodes: 1, unsupportedNodes: 0, textNodes: 0, imageNodes: 1, groupNodes: 0, maskNodes: 0, clippedContainers: 0, warningCount: 0 },
    timings: { loadPageMs: 1, buildIrMs: 1, convertMs: 1 },
    sha256: "sha",
  } as ConversionPlan;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!URL)("Canvas import conversion on PostgreSQL", () => {
  let dir: string;
  let storage: LocalDiskStorage;
  let seq = 0;

  const files = async () => (await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile());
  const assetRows = () => db.designAsset.count({ where: { workspaceId: { startsWith: P } } });
  const snapshot = (id: string) => db.design.findUniqueOrThrow({ where: { id }, select: { name: true, document: true, version: true, updatedAt: true, createdByUserId: true } });
  const replaceAt = (designId: string, version: number, extra: { userId?: string; workspaceId?: string; record?: Parameters<typeof persistImportedDesign>[0]["record"] } = {}) =>
    persistImportedDesign({ workspaceId: extra.workspaceId ?? WS, userId: extra.userId ?? USER, plans: [plan()], storage, replace: { designId, version }, record: extra.record });
  const code = (e: unknown) => (e as { code?: string })?.code;

  async function seedDesign(name = "Seeded name"): Promise<string> {
    const id = `${P}d-${++seq}`;
    await db.design.create({ data: { id, workspaceId: WS, kind: "template", name, document: J(ORIGINAL), createdByUserId: USER } });
    return id;
  }

  async function clean() {
    await db.canvasImportOperation.deleteMany({ where: { workspaceId: { startsWith: P } } });
    await db.designAsset.deleteMany({ where: { workspaceId: { startsWith: P } } });
    await db.template.deleteMany({ where: { id: { startsWith: P } } });
    await db.design.deleteMany({ where: { workspaceId: { startsWith: P } } });
    await db.workspace.deleteMany({ where: { id: { startsWith: P } } });
    await db.user.deleteMany({ where: { id: { startsWith: P } } });
  }

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "canvas-import-db-"));
    storage = new LocalDiskStorage(dir);
    await clean();
    for (const id of [USER, USER_OTHER]) await db.user.create({ data: { id, email: `${id}@test.example`, name: id } });
    await db.workspace.create({ data: { id: WS, name: "Import ws" } });
    await db.workspace.create({ data: { id: WS_OTHER, name: "Other ws" } });
  });

  afterAll(async () => {
    await clean();
    await db.$disconnect();
    await lockClient.$disconnect();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db.canvasImportOperation.deleteMany({ where: { workspaceId: { startsWith: P } } });
    await db.designAsset.deleteMany({ where: { workspaceId: { startsWith: P } } });
    await db.template.deleteMany({ where: { id: { startsWith: P } } });
    await db.design.deleteMany({ where: { workspaceId: { startsWith: P } } });
    await rm(dir, { recursive: true, force: true });
  });

  describe("replace", () => {
    it("five concurrent replaces at one version: exactly one wins, four VERSION_CONFLICT, one increment, no stray assets", async () => {
      const id = await seedDesign();
      const results = await Promise.allSettled(Array.from({ length: 5 }, () => replaceAt(id, 1)));
      const ok = results.filter((r) => r.status === "fulfilled");
      const bad = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(ok).toHaveLength(1);
      expect(bad).toHaveLength(4);
      for (const r of bad) expect(code(r.reason)).toBe("VERSION_CONFLICT");
      expect((ok[0] as PromiseFulfilledResult<{ version: number; designId: string }>).value).toMatchObject({ designId: id, version: 2 });

      const row = await snapshot(id);
      expect(row.version).toBe(2);
      expect(row.name).toBe("Seeded name");
      expect(row.document).not.toEqual(ORIGINAL);
      expect(await db.design.count({ where: { workspaceId: WS } })).toBe(1);
      // the winner keeps its one asset; the four losers' rows and files are gone
      expect(await assetRows()).toBe(1);
      expect(await files()).toHaveLength(1);
    });

    it("a stale version fails VERSION_CONFLICT, then the correct next version succeeds", async () => {
      const id = await seedDesign();
      expect((await replaceAt(id, 1)).version).toBe(2);
      const before = await snapshot(id);
      await expect(replaceAt(id, 1)).rejects.toMatchObject({ code: "VERSION_CONFLICT", status: 409 });
      expect(await snapshot(id)).toEqual(before);
      expect((await replaceAt(id, 2)).version).toBe(3);
      expect((await snapshot(id)).version).toBe(3);
    });

    it("refuses a linked template, a published design, a wrong creator and a wrong workspace; nothing changes and nothing leaks", async () => {
      const linked = await seedDesign();
      await db.template.create({ data: { id: `${P}tpl`, name: "t", category: `${P}cat`, userId: USER, workspaceId: WS, designId: linked } });
      const published = await seedDesign();
      await db.designRevision.create({ data: { id: `${P}rev`, designId: published, number: 1, designVersion: 1, document: J(ORIGINAL), manifest: J({}), createdByUserId: USER } });
      const plain = await seedDesign();

      const cases: Array<[string, () => Promise<unknown>, string]> = [
        ["linked", () => replaceAt(linked, 1), "DESIGN_LINKED"],
        ["published", () => replaceAt(published, 1), "DESIGN_PUBLISHED"],
        ["wrong creator", () => replaceAt(plain, 1, { userId: USER_OTHER }), "DESIGN_NOT_FOUND"],
        ["wrong workspace", () => replaceAt(plain, 1, { workspaceId: WS_OTHER }), "DESIGN_NOT_FOUND"],
        ["missing", () => replaceAt(`${P}nope`, 1), "DESIGN_NOT_FOUND"],
      ];
      for (const [label, run, expected] of cases) {
        await expect(run(), label).rejects.toMatchObject({ code: expected });
      }
      for (const id of [linked, published, plain]) {
        const row = await snapshot(id);
        expect(row.version).toBe(1);
        expect(row.document).toEqual(ORIGINAL);
      }
      expect(await assetRows()).toBe(0);
      expect(await files()).toHaveLength(0);
    });

    it("a record callback that throws after the update rolls the design back and removes the new assets and files", async () => {
      const id = await seedDesign();
      const before = await snapshot(id);
      let sawWrite: unknown;
      await expect(
        replaceAt(id, 1, {
          record: async (tx, saved) => {
            // inside the transaction the replace is visible...
            sawWrite = await tx.design.findUnique({ where: { id: saved.designId }, select: { version: true } });
            throw new Error("record boom");
          },
        }),
      ).rejects.toThrow("record boom");
      expect(sawWrite).toEqual({ version: 2 });
      // ...and after the throw none of it is
      expect(await snapshot(id)).toEqual(before);
      expect(await assetRows()).toBe(0);
      expect(await files()).toHaveLength(0);
    });

    it("waits on the design's row lock; a holder that changes nothing lets the replace succeed afterwards", async () => {
      const id = await seedDesign();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const hasLock = new Promise<void>((r) => (locked = r));
      const holder = lockClient.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Design" WHERE "id" = ${id} FOR UPDATE`;
          locked();
          await gate;
        },
        { timeout: 30_000, maxWait: 30_000 },
      );
      await hasLock;

      let settled = false;
      const replace = replaceAt(id, 1).finally(() => (settled = true));
      replace.catch(() => undefined);
      await sleep(1000);
      expect(settled).toBe(false);
      // direct proof that it is blocked by a Postgres lock, not just slow
      const waiting = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      expect(Number(waiting[0].n)).toBeGreaterThanOrEqual(1);
      expect((await snapshot(id)).version).toBe(1);

      release();
      await holder;
      await expect(replace).resolves.toMatchObject({ designId: id, version: 2 });
      expect((await snapshot(id)).version).toBe(2);
    });

    it("waits on the lock, then re-reads: a holder that bumps the version makes the replace VERSION_CONFLICT", async () => {
      const id = await seedDesign();
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const hasLock = new Promise<void>((r) => (locked = r));
      const holder = lockClient.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "Design" WHERE "id" = ${id} FOR UPDATE`;
          locked();
          await gate;
          await tx.design.update({ where: { id }, data: { version: { increment: 1 }, document: J({ editor: "saved" }) } });
        },
        { timeout: 30_000, maxWait: 30_000 },
      );
      await hasLock;

      let settled = false;
      const replace = replaceAt(id, 1).finally(() => (settled = true));
      replace.catch(() => undefined);
      await sleep(1000);
      expect(settled).toBe(false);

      release();
      await holder;
      await expect(replace).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
      const row = await snapshot(id);
      expect(row.version).toBe(2); // the holder's write only
      expect(row.document).toEqual({ editor: "saved" });
      expect(await assetRows()).toBe(0);
      expect(await files()).toHaveLength(0);
    });
  });

  describe("import operations", () => {
    const base = { workspaceId: WS, userId: USER, frameIds: ["1:1"] };
    const fp = (importId: string) => importOperationFingerprint({ importId, frameIds: ["1:1"] });
    const claim = (importId: string, key: string, fingerprint = fp(importId)) => claimImportOperation({ ...base, importId, key, fingerprint });
    const kinds = (rs: Array<{ kind: string }>) => rs.map((r) => r.kind).sort();

    it("concurrent claims of one key give exactly one owner and the rest busy", async () => {
      const rs = await Promise.all(Array.from({ length: 8 }, () => claim("imp-a", "key-a")));
      expect(kinds(rs)).toEqual(["busy", "busy", "busy", "busy", "busy", "busy", "busy", "run"]);
      const run = rs.find((r) => r.kind === "run") as { kind: "run"; operation: { id: string; attempt: number } };
      expect(run.operation.attempt).toBe(1);
      expect(await db.canvasImportOperation.count({ where: { workspaceId: WS, importId: "imp-a" } })).toBe(1);
    });

    it("the partial unique index: a second key for the same import is busy while one is pending, free once it is not", async () => {
      expect((await claim("imp-b", "key-1")).kind).toBe("run");
      expect((await claim("imp-b", "key-2")).kind).toBe("busy");
      expect(await db.canvasImportOperation.count({ where: { workspaceId: WS, importId: "imp-b" } })).toBe(1);
      // another import (or another person) is independent
      expect((await claim("imp-c", "key-3")).kind).toBe("run");
      expect((await claimImportOperation({ ...base, userId: USER_OTHER, importId: "imp-b", key: "key-4", fingerprint: fp("imp-b") })).kind).toBe("run");
      // a raw second pending row for the same import is refused by Postgres itself
      await expect(
        db.canvasImportOperation.create({ data: { workspaceId: WS, userId: USER, importId: "imp-b", key: "key-raw", fingerprint: "x", frameIds: [], status: "pending", expiresAt: new Date(Date.now() + 1000) } }),
      ).rejects.toMatchObject({ code: "P2002" });
      // once the first is failed, the second key may run
      const first = await db.canvasImportOperation.findUniqueOrThrow({ where: { workspaceId_userId_key: { workspaceId: WS, userId: USER, key: "key-1" } } });
      await failImportOperation({ id: first.id, attempt: first.attempt }, { code: "X", status: 500, message: "boom" });
      expect((await claim("imp-b", "key-2")).kind).toBe("run");
    });

    it("a completed row replays the stored result and makes no new design; a different fingerprint is IDEMPOTENCY_KEY_MISMATCH", async () => {
      const importId = "imp-d";
      const first = await claim(importId, "key-d");
      expect(first.kind).toBe("run");
      const operation = (first as { kind: "run"; operation: { id: string; attempt: number } }).operation;

      let stored: Record<string, unknown> | undefined;
      const saved = await persistImportedDesign({
        workspaceId: WS,
        userId: USER,
        plans: [plan()],
        storage,
        record: async (tx, row) => {
          stored = { designId: row.designId, version: row.version, assets: row.assets, slides: row.slideIds };
          await completeImportOperation(tx, operation, stored as never);
        },
      });
      expect(await db.design.count({ where: { workspaceId: WS } })).toBe(1);
      const row = await db.canvasImportOperation.findUniqueOrThrow({ where: { id: operation.id } });
      expect(row).toMatchObject({ status: "completed", designId: saved.designId, designVersion: 1, errorCode: null });
      expect(row.result).toEqual(stored);

      // retries (even concurrent ones) get the same body and never run again
      const replays = await Promise.all([claim(importId, "key-d"), claim(importId, "key-d"), claim(importId, "key-d")]);
      for (const r of replays) expect(r).toEqual({ kind: "replay", result: stored });
      expect(await db.design.count({ where: { workspaceId: WS } })).toBe(1);
      expect(await priorImportedDesign(WS, USER, importId)).toBe(saved.designId);
      expect(await priorImportedDesign(WS, USER_OTHER, importId)).toBeNull();

      await expect(claim(importId, "key-d", fp("a-different-import"))).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_MISMATCH", status: 409 });
      await expect(claimImportOperation({ ...base, importId, key: "key-d", fingerprint: importOperationFingerprint({ importId, frameIds: ["1:1"], replace: { designId: saved.designId, version: 1 } }) })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_MISMATCH" });
      // a pending row's fingerprint is checked too
      await claim("imp-e", "key-e");
      await expect(claim("imp-e", "key-e", "other")).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_MISMATCH" });
    });

    it("a stale pending row is taken over by exactly one claimer; the old attempt can no longer complete, so its design write rolls back", async () => {
      const importId = "imp-f";
      const first = (await claim(importId, "key-f")) as { kind: "run"; operation: { id: string; attempt: number } };
      expect((await claim(importId, "key-f")).kind).toBe("busy"); // lease still live
      await db.canvasImportOperation.update({ where: { id: first.operation.id }, data: { expiresAt: new Date(Date.now() - 1000) } });

      const rs = await Promise.all(Array.from({ length: 5 }, () => claim(importId, "key-f")));
      expect(kinds(rs)).toEqual(["busy", "busy", "busy", "busy", "run"]);
      const taken = (rs.find((r) => r.kind === "run") as { kind: "run"; operation: { id: string; attempt: number } }).operation;
      expect(taken).toEqual({ id: first.operation.id, attempt: 2 });
      const row = await db.canvasImportOperation.findUniqueOrThrow({ where: { id: taken.id } });
      expect(row.status).toBe("pending");
      expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());

      // the stale attempt 1 finishes late: completion is refused, the whole design write is undone, its assets are removed
      await expect(
        persistImportedDesign({ workspaceId: WS, userId: USER, plans: [plan()], storage, record: (tx) => completeImportOperation(tx, first.operation, { designId: "x", version: 1 }) }),
      ).rejects.toThrow("no longer pending");
      expect(await db.design.count({ where: { workspaceId: WS } })).toBe(0);
      expect(await assetRows()).toBe(0);
      expect(await files()).toHaveLength(0);
      // and it cannot mark the live attempt failed
      await failImportOperation(first.operation, { code: "X", status: 500, message: "late" });
      expect((await db.canvasImportOperation.findUniqueOrThrow({ where: { id: taken.id } })).status).toBe("pending");

      // attempt 2 completes normally
      const done = await persistImportedDesign({ workspaceId: WS, userId: USER, plans: [plan()], storage, record: (tx, saved) => completeImportOperation(tx, taken, { designId: saved.designId, version: saved.version }) });
      expect(await claim(importId, "key-f")).toEqual({ kind: "replay", result: { designId: done.designId, version: 1 } });
      expect(await db.design.count({ where: { workspaceId: WS } })).toBe(1);
    });

    it("a failed row is retried (attempt + 1, error cleared); it is busy if another key of the import is pending", async () => {
      const importId = "imp-g";
      const first = (await claim(importId, "key-g")) as { kind: "run"; operation: { id: string; attempt: number } };
      await failImportOperation(first.operation, { code: "FIG_CONVERT_FAILED", status: 422, message: "bad frame" });
      const failed = await db.canvasImportOperation.findUniqueOrThrow({ where: { id: first.operation.id } });
      expect(failed).toMatchObject({ status: "failed", errorCode: "FIG_CONVERT_FAILED", errorStatus: 422 });

      // another key takes the import while the first is failed...
      expect((await claim(importId, "key-g2")).kind).toBe("run");
      // ...so the failed key cannot go back to pending (the partial index) and stays failed
      expect((await claim(importId, "key-g")).kind).toBe("busy");
      expect((await db.canvasImportOperation.findUniqueOrThrow({ where: { id: first.operation.id } })).status).toBe("failed");

      // free the import: now the failed key retries, with the error cleared
      const other = await db.canvasImportOperation.findUniqueOrThrow({ where: { workspaceId_userId_key: { workspaceId: WS, userId: USER, key: "key-g2" } } });
      await failImportOperation({ id: other.id, attempt: other.attempt }, { code: "X", status: 500, message: "x" });
      expect(await claim(importId, "key-g")).toEqual({ kind: "run", operation: { id: first.operation.id, attempt: 2 } });
      expect(await db.canvasImportOperation.findUniqueOrThrow({ where: { id: first.operation.id } })).toMatchObject({ status: "pending", attempt: 2, errorCode: null, errorStatus: null, errorMessage: null });
    });

    it("concurrent retries of one failed row: exactly one runs", async () => {
      const first = (await claim("imp-h", "key-h")) as { kind: "run"; operation: { id: string; attempt: number } };
      await failImportOperation(first.operation, { code: "X", status: 500, message: "x" });
      const rs = await Promise.all(Array.from({ length: 5 }, () => claim("imp-h", "key-h")));
      expect(kinds(rs)).toEqual(["busy", "busy", "busy", "busy", "run"]);
      expect((await db.canvasImportOperation.findUniqueOrThrow({ where: { id: first.operation.id } })).attempt).toBe(2);
    });
  });
});
