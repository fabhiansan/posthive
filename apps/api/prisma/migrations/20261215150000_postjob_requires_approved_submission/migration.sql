-- Path A discriminator: a post that publishes from an approved Canvas submission. Set when a Canvas link is saved and never cleared,
-- so a removed link or a missing submission fails closed in the worker instead of publishing the live uploads.
ALTER TABLE "PostJob" ADD COLUMN IF NOT EXISTS "requiresApprovedSubmission" BOOLEAN NOT NULL DEFAULT false;

-- Existing Canvas posts: a Canvas link in the content (a regex, not a jsonb cast: one malformed row must not fail the migration) or a
-- submission that carries one. approvedSubmissionId is left as it is.
UPDATE "PostJob" p SET "requiresApprovedSubmission" = true
WHERE p."requiresApprovedSubmission" = false
  AND (
    p."content" ~ '"canvasInstanceId"[[:space:]]*:[[:space:]]*"[^"]+"'
    OR EXISTS (
      SELECT 1 FROM "ContentSubmission" s
      WHERE s."postJobId" = p."id" AND s."canvasInstanceId" IS NOT NULL AND s."canvasInstanceId" <> ''
    )
  );
