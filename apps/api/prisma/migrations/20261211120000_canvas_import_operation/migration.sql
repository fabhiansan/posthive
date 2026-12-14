-- Persistent idempotency for the Figma import convert route.
CREATE TABLE "CanvasImportOperation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "frameIds" TEXT[],
    "designId" TEXT,
    "designVersion" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "result" JSONB,
    "errorCode" TEXT,
    "errorStatus" INTEGER,
    "errorMessage" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CanvasImportOperation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CanvasImportOperation_workspaceId_userId_key_key" ON "CanvasImportOperation"("workspaceId", "userId", "key");

CREATE INDEX "CanvasImportOperation_workspaceId_userId_importId_status_idx" ON "CanvasImportOperation"("workspaceId", "userId", "importId", "status");

CREATE INDEX "CanvasImportOperation_expiresAt_idx" ON "CanvasImportOperation"("expiresAt");

-- One live conversion per import: a second key for the same import is refused while one is pending.
-- Prisma cannot express a partial index; keep it here.
CREATE UNIQUE INDEX "CanvasImportOperation_active_import_key"
  ON "CanvasImportOperation" ("workspaceId", "userId", "importId")
  WHERE "status" = 'pending';

ALTER TABLE "CanvasImportOperation" ADD CONSTRAINT "CanvasImportOperation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
