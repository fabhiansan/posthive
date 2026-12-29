-- AI usage quota: how many AI requests each workspace may make per WIB calendar month, and how many it has made. Additive only: ONE new column
-- on "Workspace" and ONE new table "AiUsage". No existing row, column, constraint or policy is touched; every statement is safe to run twice.
--   "Workspace"."aiMonthlyRequestLimit"  the workspace's monthly limit (default 200); changed in the database by an operator, no settings screen
--   "AiUsage"."period"    the WIB month, "YYYY-MM" (lib/ai/usagePeriod.ts); one row per workspace and month, created on the first request
--   "AiUsage"."used"      settled (successful) requests; "reserved" = requests in flight (reserved before the provider call, then settled or released)
-- A request is reserved with ONE conditional UPDATE (used + reserved < limit), so concurrent requests can never go over the limit.
--
-- ROLLBACK (by hand; there is no automatic down migration): DROP TABLE "AiUsage"; ALTER TABLE "Workspace" DROP COLUMN "aiMonthlyRequestLimit";

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "aiMonthlyRequestLimit" INTEGER NOT NULL DEFAULT 200;

-- CreateTable
CREATE TABLE IF NOT EXISTS "AiUsage" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AiUsage_workspaceId_period_key" ON "AiUsage"("workspaceId", "period");
CREATE INDEX IF NOT EXISTS "AiUsage_workspaceId_idx" ON "AiUsage"("workspaceId");

-- AddForeignKey + AddCheck
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiUsage_workspaceId_fkey') THEN
    ALTER TABLE "AiUsage" ADD CONSTRAINT "AiUsage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiUsage_counts_check') THEN
    ALTER TABLE "AiUsage" ADD CONSTRAINT "AiUsage_counts_check" CHECK ("used" >= 0 AND "reserved" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiUsage_period_check') THEN
    ALTER TABLE "AiUsage" ADD CONSTRAINT "AiUsage_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Workspace_aiMonthlyRequestLimit_check') THEN
    ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_aiMonthlyRequestLimit_check" CHECK ("aiMonthlyRequestLimit" >= 1);
  END IF;
END $$;

-- RLS (same policy as the other tables: no direct Supabase API access)
ALTER TABLE "AiUsage" ENABLE ROW LEVEL SECURITY;
