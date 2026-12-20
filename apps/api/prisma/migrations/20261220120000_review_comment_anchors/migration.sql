-- Review comments, Phase 2A: spatial anchors and many comments per slide target. Additive/relaxed only: TWO new nullable columns and ONE
-- CHECK on "ReviewComment", the Phase 1 target-level unique indexes removed, and two non-unique lookup indexes added. No row is rewritten
-- or deleted, no trigger or RLS policy is touched, and no old migration is edited.
--
--   "anchorX"/"anchorY"  DOUBLE PRECISION, normalized [0,1] relative to the target image. Either both NULL (non-spatial) or both present
--                        and in [0,1]; the range check also excludes NaN and +/-Infinity.
--
-- A target may now hold many comments (anchored or not): the Phase 1 "one comment per target" unique indexes
-- ("ReviewComment_targetId_key", "ReviewComment_targetId_submissionId_key") are dropped and NOT replaced by a partial unique index, so
-- no comment is rejected merely for sharing its target. Immutability needs no change: "ReviewComment_refuse_update" compares every column
-- through to_jsonb and strips only "authorId" for account deletion, so anchors are immutable and survive anonymization untouched.
--
-- ROLLBACK (by hand; there is no automatic down migration): ALTER TABLE "ReviewComment" DROP CONSTRAINT "ReviewComment_anchor_check",
-- DROP COLUMN "anchorX", DROP COLUMN "anchorY"; DROP INDEX IF EXISTS "ReviewComment_targetId_submissionId_createdAt_idx";
-- DROP INDEX IF EXISTS "ReviewComment_submissionId_createdAt_idx"; then recreate "ReviewComment_targetId_key" /
-- "ReviewComment_targetId_submissionId_key" / "ReviewComment_submissionId_idx" from 20261218120000 (only if no target has > 1 comment).

-- AlterTable
ALTER TABLE "ReviewComment" ADD COLUMN IF NOT EXISTS "anchorX" DOUBLE PRECISION;
ALTER TABLE "ReviewComment" ADD COLUMN IF NOT EXISTS "anchorY" DOUBLE PRECISION;

-- AddCheck. Every existing row has both anchors NULL, so none can fail; NOT VALID then VALIDATE does not block writes while it scans.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewComment_anchor_check') THEN
    ALTER TABLE "ReviewComment" ADD CONSTRAINT "ReviewComment_anchor_check" CHECK (
      ("anchorX" IS NULL AND "anchorY" IS NULL)
      OR (
        "anchorX" IS NOT NULL AND "anchorY" IS NOT NULL
        AND "anchorX" >= 0 AND "anchorX" <= 1
        AND "anchorY" >= 0 AND "anchorY" <= 1
      )
    ) NOT VALID;
  END IF;
END $$;
ALTER TABLE "ReviewComment" VALIDATE CONSTRAINT "ReviewComment_anchor_check";

-- DropIndex
DROP INDEX IF EXISTS "ReviewComment_targetId_key";
DROP INDEX IF EXISTS "ReviewComment_targetId_submissionId_key";
DROP INDEX IF EXISTS "ReviewComment_submissionId_idx";

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ReviewComment_targetId_submissionId_createdAt_idx" ON "ReviewComment"("targetId", "submissionId", "createdAt");
CREATE INDEX IF NOT EXISTS "ReviewComment_submissionId_createdAt_idx" ON "ReviewComment"("submissionId", "createdAt");
