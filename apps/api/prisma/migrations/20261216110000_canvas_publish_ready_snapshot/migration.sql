-- A Canvas (Path A) post scheduled in a workspace WITHOUT review (no Marketing member) is still published from an immutable snapshot of its
-- design, not from the live Canvas state. That snapshot is an unreviewed ContentSubmission with the new status 'publish_ready', bound to the
-- post by its OWN pointer so "approvedSubmissionId" stays strictly "an owner/admin approved this exact row".
-- Additive only: no data is changed, no old migration is edited, no trigger is dropped or disabled.
--
-- Triggers checked and left as they are:
--   * ContentSubmission_guard_update (20261210100000 body): any row whose status is not 'pending' is immutable except the account-deletion
--     anonymization of submittedByUserId. A publish_ready row is therefore write-once, and anonymizing its submitter still passes
--     (reviewedByUserId / note stay NULL, which the anonymize branch accepts as "unchanged").
--   * ContentSubmission_immutable_delete: a direct DELETE is refused, the cascade from deleting the post is allowed. Unchanged.
--   * accountDeletion's UPDATEs match "reviewedByUserId" = <user>, which a publish_ready row never has: untouched.
--
-- ROLLBACK (by hand): DELETE FROM "ContentSubmission" WHERE "status" = 'publish_ready' (as the table owner, after
-- ALTER TABLE ... DISABLE TRIGGER "ContentSubmission_immutable_delete", re-enabled right after; the posts' pointers go NULL by SET NULL),
-- ALTER TABLE "PostJob" DROP CONSTRAINT "PostJob_one_submission_pointer_check", DROP the FK, the index and the column, then restore the two
-- ContentSubmission checks from 20261129200000_content_submissions.

ALTER TABLE "PostJob" ADD COLUMN IF NOT EXISTS "publishingSubmissionId" TEXT;

CREATE INDEX IF NOT EXISTS "PostJob_publishingSubmissionId_idx" ON "PostJob"("publishingSubmissionId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PostJob_publishingSubmissionId_fkey') THEN
    ALTER TABLE "PostJob" ADD CONSTRAINT "PostJob_publishingSubmissionId_fkey" FOREIGN KEY ("publishingSubmissionId") REFERENCES "ContentSubmission"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- A post is bound to an approved snapshot OR a publish-ready one, never both. (No row has the new column set yet, so nothing can fail.)
ALTER TABLE "PostJob" DROP CONSTRAINT IF EXISTS "PostJob_one_submission_pointer_check";
ALTER TABLE "PostJob" ADD CONSTRAINT "PostJob_one_submission_pointer_check" CHECK (
  "approvedSubmissionId" IS NULL OR "publishingSubmissionId" IS NULL
) NOT VALID;
ALTER TABLE "PostJob" VALIDATE CONSTRAINT "PostJob_one_submission_pointer_check";

-- ContentSubmission: the new status, and the review columns it must NOT have (it is never reviewed). The old definitions are a subset of the
-- new ones, so no existing row can fail: NOT VALID then VALIDATE does not block writes.
ALTER TABLE "ContentSubmission" DROP CONSTRAINT IF EXISTS "ContentSubmission_status_check";
ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_status_check" CHECK (
  "status" IN ('pending', 'approved', 'changes_requested', 'superseded', 'publish_ready')
) NOT VALID;
ALTER TABLE "ContentSubmission" VALIDATE CONSTRAINT "ContentSubmission_status_check";

ALTER TABLE "ContentSubmission" DROP CONSTRAINT IF EXISTS "ContentSubmission_reviewed_check";
ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_reviewed_check" CHECK (
  ("status" IN ('approved', 'changes_requested') AND "reviewedAt" IS NOT NULL AND "reviewedByUserId" IS NOT NULL)
  OR ("status" IN ('pending', 'superseded', 'publish_ready') AND "reviewedAt" IS NULL AND "reviewedByUserId" IS NULL AND "note" IS NULL)
) NOT VALID;
ALTER TABLE "ContentSubmission" VALIDATE CONSTRAINT "ContentSubmission_reviewed_check";
