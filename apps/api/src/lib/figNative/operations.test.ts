import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  create: vi.fn(),
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("../prisma.js", () => ({ prisma: { canvasImportOperation: h } }));

import { IMPORT_OPERATION_LEASE_MS, claimImportOperation, completeImportOperation, failImportOperation, importOperationFingerprint, priorImportedDesign } from "./operations.js";

const NOW = new Date("2026-12-11T12:00:00.000Z");
const claimInput = {
  workspaceId: "ws-1",
  userId: "user-1",
  importId: "import-1",
  key: "key-1",
  fingerprint: "fp-1",
  frameIds: ["2:1", "1:1", "2:1"],
};
const unique = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
const row = (over: Record<string, unknown> = {}) => ({
  id: "op-1",
  fingerprint: "fp-1",
  status: "pending",
  attempt: 1,
  expiresAt: new Date(NOW.getTime() + 60_000),
  result: null,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const fn of Object.values(h)) fn.mockReset();
});

describe("importOperationFingerprint", () => {
  it("ignores frame order and repeats, and tells the import and the replace target apart", () => {
    const a = importOperationFingerprint({ importId: "i", frameIds: ["b", "a"] });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(importOperationFingerprint({ importId: "i", frameIds: ["a", "b", "a"] })).toBe(a);
    expect(importOperationFingerprint({ importId: "j", frameIds: ["a", "b"] })).not.toBe(a);
    expect(importOperationFingerprint({ importId: "i", frameIds: ["a", "b"], replace: { designId: "d", version: 1 } })).not.toBe(a);
    expect(importOperationFingerprint({ importId: "i", frameIds: ["a", "b"], replace: { designId: "d", version: 2 } })).not.toBe(
      importOperationFingerprint({ importId: "i", frameIds: ["a", "b"], replace: { designId: "d", version: 1 } }),
    );
  });
});

describe("claimImportOperation", () => {
  it("inserts a pending row with a lease, sorted unique frames, and attempt 1", async () => {
    h.create.mockResolvedValue({ id: "op-1" });
    const claim = await claimImportOperation({ ...claimInput, designId: "d-1", designVersion: 3 });
    expect(claim).toEqual({ kind: "run", operation: { id: "op-1", attempt: 1 } });
    expect(h.create).toHaveBeenCalledWith({
      data: {
        workspaceId: "ws-1",
        userId: "user-1",
        importId: "import-1",
        key: "key-1",
        fingerprint: "fp-1",
        frameIds: ["1:1", "2:1"],
        designId: "d-1",
        designVersion: 3,
        status: "pending",
        attempt: 1,
        expiresAt: new Date(NOW.getTime() + IMPORT_OPERATION_LEASE_MS),
      },
      select: { id: true },
    });
  });

  it("rethrows an error that is not a unique violation", async () => {
    h.create.mockRejectedValue(new Error("db down"));
    await expect(claimImportOperation(claimInput)).rejects.toThrow("db down");
    expect(h.findUnique).not.toHaveBeenCalled();
  });

  it("replays the stored result of a completed operation with the same fingerprint", async () => {
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValue(row({ status: "completed", result: { designId: "d-1" } }));
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "replay", result: { designId: "d-1" } });
    expect(h.findUnique).toHaveBeenCalledWith({
      where: { workspaceId_userId_key: { workspaceId: "ws-1", userId: "user-1", key: "key-1" } },
      select: { id: true, fingerprint: true, status: true, attempt: true, expiresAt: true, result: true },
    });
    expect(h.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a key reused for a different request", async () => {
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValue(row({ status: "completed", fingerprint: "other" }));
    await expect(claimImportOperation(claimInput)).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_MISMATCH", status: 409 });
  });

  it("answers busy for a pending operation whose lease is still live", async () => {
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValue(row());
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "busy" });
    expect(h.updateMany).not.toHaveBeenCalled();
  });

  it("answers busy when no row has this key (the partial index refused another key of the same import)", async () => {
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValue(null);
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "busy" });
  });

  it("takes over a pending operation whose lease ran out, as attempt 2, conditional on the row it read", async () => {
    const expired = new Date(NOW.getTime() - 1);
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValue(row({ expiresAt: expired }));
    h.updateMany.mockResolvedValue({ count: 1 });
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "run", operation: { id: "op-1", attempt: 2 } });
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { id: "op-1", status: "pending", attempt: 1, expiresAt: expired },
      data: {
        status: "pending",
        attempt: { increment: 1 },
        expiresAt: new Date(NOW.getTime() + IMPORT_OPERATION_LEASE_MS),
        errorCode: null,
        errorStatus: null,
        errorMessage: null,
      },
    });
  });

  it("retries a failed operation as attempt 2 and clears its error", async () => {
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValue(row({ status: "failed" }));
    h.updateMany.mockResolvedValue({ count: 1 });
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "run", operation: { id: "op-1", attempt: 2 } });
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { id: "op-1", status: "failed" },
      data: { status: "pending", attempt: { increment: 1 }, expiresAt: new Date(NOW.getTime() + IMPORT_OPERATION_LEASE_MS), errorCode: null, errorStatus: null, errorMessage: null },
    });
  });

  it("re-reads once after losing a takeover race, then runs, replays or gives up as busy", async () => {
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValueOnce(row({ status: "failed" })).mockResolvedValueOnce(row({ status: "completed", result: { ok: true } }));
    h.updateMany.mockResolvedValue({ count: 0 });
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "replay", result: { ok: true } });

    h.findUnique.mockReset();
    h.updateMany.mockReset();
    h.findUnique.mockResolvedValue(row({ status: "failed" }));
    h.updateMany.mockResolvedValue({ count: 0 });
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "busy" });
    expect(h.findUnique).toHaveBeenCalledTimes(2);
  });

  it("answers busy when a failed operation cannot go back to pending because another key of the import is pending", async () => {
    h.create.mockRejectedValue(unique());
    h.findUnique.mockResolvedValue(row({ status: "failed" }));
    h.updateMany.mockRejectedValue(unique());
    expect(await claimImportOperation(claimInput)).toEqual({ kind: "busy" });
  });
});

describe("completeImportOperation / failImportOperation", () => {
  const operation = { id: "op-1", attempt: 2 };

  it("completes only the pending row of this attempt and stores the result with its design", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    await completeImportOperation({ canvasImportOperation: { updateMany } } as never, operation, { designId: "d-1", version: 4 });
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "op-1", status: "pending", attempt: 2 },
      data: { status: "completed", result: { designId: "d-1", version: 4 }, designId: "d-1", designVersion: 4, errorCode: null, errorStatus: null, errorMessage: null },
    });
  });

  it("throws when no row matches, so the caller's transaction rolls back", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    await expect(completeImportOperation({ canvasImportOperation: { updateMany } } as never, operation, { designId: "d-1" })).rejects.toThrow();
  });

  it("fails only the pending row of this attempt", async () => {
    h.updateMany.mockResolvedValue({ count: 1 });
    await failImportOperation(operation, { code: "FIG_ABORTED", status: 499, message: "The import was cancelled." });
    expect(h.updateMany).toHaveBeenCalledWith({
      where: { id: "op-1", status: "pending", attempt: 2 },
      data: { status: "failed", errorCode: "FIG_ABORTED", errorStatus: 499, errorMessage: "The import was cancelled." },
    });
  });
});

describe("priorImportedDesign", () => {
  it("answers the latest completed operation's design for the same person and import", async () => {
    h.findFirst.mockResolvedValue({ designId: "d-1" });
    expect(await priorImportedDesign("ws-1", "user-1", "import-1")).toBe("d-1");
    expect(h.findFirst).toHaveBeenCalledWith({
      where: { workspaceId: "ws-1", userId: "user-1", importId: "import-1", status: "completed", designId: { not: null } },
      orderBy: { updatedAt: "desc" },
      select: { designId: true },
    });
    h.findFirst.mockResolvedValue(null);
    expect(await priorImportedDesign("ws-1", "user-1", "import-1")).toBeNull();
  });
});
