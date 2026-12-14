import type { Prisma } from "@prisma/client";

/** Locks one designer's design row (kind "template") until the transaction ends. Lock order everywhere: the template first, then the design. */
export async function lockDesign(tx: Prisma.TransactionClient, id: string, workspaceId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Design" WHERE "id" = ${id} AND "workspaceId" = ${workspaceId} AND "kind" = ${"template"} FOR UPDATE`;
  return rows.length > 0;
}
