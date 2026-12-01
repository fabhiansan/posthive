-- One row per imported plan file (Workspace > Plan Quartal). Additive only: a post made here has no plan (planId NULL).
CREATE TABLE IF NOT EXISTS "ContentPlan" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL,
    "importedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContentPlan_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "PostJob" ADD COLUMN IF NOT EXISTS "planId" TEXT;

CREATE INDEX IF NOT EXISTS "ContentPlan_workspaceId_importedAt_idx" ON "ContentPlan"("workspaceId", "importedAt");
CREATE INDEX IF NOT EXISTS "PostJob_workspaceId_planId_idx" ON "PostJob"("workspaceId", "planId");

ALTER TABLE "ContentPlan" ADD CONSTRAINT "ContentPlan_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ContentPlan" ADD CONSTRAINT "ContentPlan_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PostJob" ADD CONSTRAINT "PostJob_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ContentPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: the posts of one import carry the same importSource (file name + import instant) in their content. The content is read
-- with a regular expression, not as JSON, so a row that is not valid JSON cannot fail the migration. Studio saves rewrite the
-- content as jsonb, which adds a space after the colon: the pattern allows it.
CREATE TEMP TABLE "_plan_src" AS
SELECT
  "id" AS "postId",
  "workspaceId",
  "userId",
  "createdAt",
  "scheduledFor",
  substring("content" from '"importedAt"\s*:\s*"(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)"') AS "imp",
  substring("content" from '"fileName"\s*:\s*"([^"]*)"') AS "fname"
FROM "PostJob"
WHERE "importKey" IS NOT NULL AND "workspaceId" IS NOT NULL AND "planId" IS NULL;

DELETE FROM "_plan_src" WHERE "imp" IS NULL;

CREATE TEMP TABLE "_plan_new" AS
SELECT
  'cp' || substr(md5(random()::text || clock_timestamp()::text || "workspaceId" || "imp" || coalesce("fname", '')), 1, 24) AS "id",
  "workspaceId",
  "imp",
  "fname",
  ("imp")::timestamptz AS "importedAt",
  (array_agg("userId" ORDER BY "createdAt"))[1] AS "importedById",
  -- named after the quarter most of its posts fall in (the median date, in WIB; "when" is a UTC wall time whatever the session time zone is); a plan with no dated post takes its import day
  coalesce(
    percentile_disc(0.5) WITHIN GROUP (ORDER BY "scheduledFor") FILTER (WHERE "scheduledFor" > TIMESTAMP '1971-01-01'),
    ("imp")::timestamptz AT TIME ZONE 'UTC'
  ) AS "when"
FROM "_plan_src"
GROUP BY "workspaceId", "imp", "fname";

INSERT INTO "ContentPlan" ("id", "workspaceId", "name", "fileName", "importedAt", "importedById")
SELECT
  "id",
  "workspaceId",
  'Q' || to_char(("when" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Jakarta', 'Q') || ' ' || to_char(("when" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Jakarta', 'YYYY') || ' Content Plan',
  coalesce(nullif("fname", ''), 'Imported plan'),
  "importedAt",
  "importedById"
FROM "_plan_new";

UPDATE "PostJob" p
SET "planId" = n."id"
FROM "_plan_src" s
JOIN "_plan_new" n ON n."workspaceId" = s."workspaceId" AND n."imp" = s."imp" AND n."fname" IS NOT DISTINCT FROM s."fname"
WHERE p."id" = s."postId";

DROP TABLE "_plan_src";
DROP TABLE "_plan_new";
