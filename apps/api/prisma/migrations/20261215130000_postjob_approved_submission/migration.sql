-- The exact ContentSubmission an approver approved, so the publish worker reads that snapshot's artifacts and never "the latest".
-- Set in the approval transaction (routes/jobs.ts approvePost). SET NULL: a deleted submission (only ever by the post's own cascade) leaves no dangling id.
ALTER TABLE "PostJob" ADD COLUMN IF NOT EXISTS "approvedSubmissionId" TEXT;

CREATE INDEX IF NOT EXISTS "PostJob_approvedSubmissionId_idx" ON "PostJob"("approvedSubmissionId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PostJob_approvedSubmissionId_fkey') THEN
    ALTER TABLE "PostJob" ADD CONSTRAINT "PostJob_approvedSubmissionId_fkey" FOREIGN KEY ("approvedSubmissionId") REFERENCES "ContentSubmission"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Posts approved before this column existed: their one approved snapshot; posts with several are left without a reference
-- (never guess by number or date: a post with no reference fails closed in the worker).
UPDATE "PostJob" p SET "approvedSubmissionId" = s."id"
FROM (
  SELECT MIN("id") AS "id", "postJobId" FROM "ContentSubmission" WHERE "status" = 'approved' GROUP BY "postJobId" HAVING COUNT(*) = 1
) s
WHERE s."postJobId" = p."id" AND p."approvalStatus" = 'approved' AND p."approvedSubmissionId" IS NULL;
