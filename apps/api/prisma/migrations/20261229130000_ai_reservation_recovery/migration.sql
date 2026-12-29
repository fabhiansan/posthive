-- AI quota reservation recovery: every request in flight gets its own row, so a process that dies between "reserve" and "settle/release"
-- no longer leaves "AiUsage"."reserved" counted until the month ends. Additive only: ONE new table "AiReservation". No existing row, column,
-- constraint or policy is touched and no data is rewritten; every statement is safe to run twice.
--   "AiReservation"."id"         the reservation's identity (held by the request; settle/release delete it, so they act once)
--   "AiReservation"."period"     the WIB month the request STARTED in ("YYYY-MM"), same as "AiUsage"."period"
--   "AiReservation"."expiresAt"  after this instant the row counts for nothing and the next reserve of the workspace + month deletes it
-- "AiUsage"."reserved" stays, but lib/ai/quota.ts recounts it from these rows under the "AiUsage" row lock (FOR UPDATE) on every reserve,
-- settle and release, so a stale value left by the previous version (reserved with no row) heals on the next reserve.
--
-- ROLLBACK (by hand; there is no automatic down migration): DROP TABLE "AiReservation";

-- CreateTable
CREATE TABLE IF NOT EXISTS "AiReservation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiReservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AiReservation_workspaceId_period_expiresAt_idx" ON "AiReservation"("workspaceId", "period", "expiresAt");
CREATE INDEX IF NOT EXISTS "AiReservation_expiresAt_idx" ON "AiReservation"("expiresAt");

-- AddForeignKey + AddCheck
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiReservation_workspaceId_fkey') THEN
    ALTER TABLE "AiReservation" ADD CONSTRAINT "AiReservation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AiReservation_period_check') THEN
    ALTER TABLE "AiReservation" ADD CONSTRAINT "AiReservation_period_check" CHECK ("period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
  END IF;
END $$;

-- RLS (same policy as the other tables: no direct Supabase API access)
ALTER TABLE "AiReservation" ENABLE ROW LEVEL SECURITY;
