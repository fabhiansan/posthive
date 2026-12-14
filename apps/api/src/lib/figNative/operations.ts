import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { FigNativeError } from "./types.js";

// shortcut: completed rows are retained (they are the replay record and `priorImportedDesign`'s source) and the 10-minute
// lease is the only crash takeover window. Upgrade to a periodic cleanup of old rows (`expiresAt` is indexed) and a lease
// heartbeat if conversion time grows or this table gets big.
export const IMPORT_OPERATION_LEASE_MS = 10 * 60_000;

export interface ImportOperationClaim {
  id: string;
  attempt: number;
}

export type ClaimImportOperationResult =
  | { kind: "run"; operation: ImportOperationClaim }
  | { kind: "replay"; result: Prisma.JsonValue }
  | { kind: "busy" };

/** SHA-256 hex of the request's identity: the import, the frame SET (order and repeats do not matter) and the replace target. */
export function importOperationFingerprint(input: { importId: string; frameIds: readonly string[]; replace?: { designId: string; version: number } }): string {
  const body = JSON.stringify({
    importId: input.importId,
    frameIds: [...new Set(input.frameIds)].sort(),
    designId: input.replace?.designId ?? null,
    version: input.replace?.version ?? null,
  });
  return createHash("sha256").update(body).digest("hex");
}

const isUnique = (error: unknown) => (error as { code?: string } | null)?.code === "P2002";
const lease = () => new Date(Date.now() + IMPORT_OPERATION_LEASE_MS);
const CLEAR_ERROR = { errorCode: null, errorStatus: null, errorMessage: null } as const;

export async function claimImportOperation(input: {
  workspaceId: string;
  userId: string;
  importId: string;
  key: string;
  fingerprint: string;
  frameIds: readonly string[];
  designId?: string;
  designVersion?: number;
}): Promise<ClaimImportOperationResult> {
  const { workspaceId, userId, importId, key, fingerprint } = input;
  try {
    const row = await prisma.canvasImportOperation.create({
      data: {
        workspaceId,
        userId,
        importId,
        key,
        fingerprint,
        frameIds: [...new Set(input.frameIds)].sort(),
        designId: input.designId,
        designVersion: input.designVersion,
        status: "pending",
        attempt: 1,
        expiresAt: lease(),
      },
      select: { id: true },
    });
    return { kind: "run", operation: { id: row.id, attempt: 1 } };
  } catch (error) {
    if (!isUnique(error)) throw error;
  }

  // Two rounds: the first read can lose a takeover race to a request that changed the row in between.
  for (let round = 0; round < 2; round++) {
    const row = await prisma.canvasImportOperation.findUnique({
      where: { workspaceId_userId_key: { workspaceId, userId, key } },
      select: { id: true, fingerprint: true, status: true, attempt: true, expiresAt: true, result: true },
    });
    // No row under this key: the partial index refused because another key of this import is pending.
    if (!row) return { kind: "busy" };
    if (row.fingerprint !== fingerprint) {
      throw new FigNativeError("IDEMPOTENCY_KEY_MISMATCH", 409, "This Idempotency-Key was already used for a different import request.");
    }
    if (row.status === "completed") return { kind: "replay", result: row.result as Prisma.JsonValue };

    let where: Prisma.CanvasImportOperationWhereInput;
    if (row.status === "failed") {
      where = { id: row.id, status: "failed" };
    } else if (row.expiresAt.getTime() <= Date.now()) {
      where = { id: row.id, status: "pending", attempt: row.attempt, expiresAt: row.expiresAt };
    } else {
      return { kind: "busy" };
    }
    try {
      const { count } = await prisma.canvasImportOperation.updateMany({
        where,
        data: { status: "pending", attempt: { increment: 1 }, expiresAt: lease(), ...CLEAR_ERROR },
      });
      if (count === 1) return { kind: "run", operation: { id: row.id, attempt: row.attempt + 1 } };
    } catch (error) {
      // A failed row cannot go back to pending while another key of this import is pending (the partial index).
      if (isUnique(error)) return { kind: "busy" };
      throw error;
    }
  }
  return { kind: "busy" };
}

/**
 * The atomic completion point: runs inside the design's transaction, so the design and its stored result commit together. A
 * lost lease (another attempt took over) matches no row and throws, which rolls the design write back.
 */
export async function completeImportOperation(tx: Prisma.TransactionClient, operation: ImportOperationClaim, result: Prisma.InputJsonValue): Promise<void> {
  const body = (typeof result === "object" && result !== null ? result : {}) as { designId?: unknown; version?: unknown };
  const { count } = await tx.canvasImportOperation.updateMany({
    where: { id: operation.id, status: "pending", attempt: operation.attempt },
    data: {
      status: "completed",
      result,
      designId: typeof body.designId === "string" ? body.designId : undefined,
      designVersion: typeof body.version === "number" ? body.version : undefined,
      ...CLEAR_ERROR,
    },
  });
  if (count !== 1) throw new Error("The import operation is no longer pending for this attempt.");
}

export async function failImportOperation(operation: ImportOperationClaim, error: { code: string; status: number; message: string }): Promise<void> {
  await prisma.canvasImportOperation.updateMany({
    where: { id: operation.id, status: "pending", attempt: operation.attempt },
    data: { status: "failed", errorCode: error.code, errorStatus: error.status, errorMessage: error.message.slice(0, 500) },
  });
}

/** The design the person's latest completed conversion of this import made (or replaced), so a new selection updates it. */
export async function priorImportedDesign(workspaceId: string, userId: string, importId: string): Promise<string | null> {
  const row = await prisma.canvasImportOperation.findFirst({
    where: { workspaceId, userId, importId, status: "completed", designId: { not: null } },
    orderBy: { updatedAt: "desc" },
    select: { designId: true },
  });
  return row?.designId ?? null;
}
