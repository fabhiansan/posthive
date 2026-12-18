-- Analytics data (Instagram and LinkedIn). Additive; every statement is safe to run twice.

-- When the platform really took the post. Analytics counts a post in the month it went out.
ALTER TABLE "PostJobTarget" ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);

-- Old rows: the last write of a published target was the one that published it (or the comment after it), so updatedAt is the best
-- guess we have. Only rows with a platform id and a published state; nothing else is touched.
UPDATE "PostJobTarget" SET "publishedAt" = "updatedAt"
WHERE "publishedAt" IS NULL AND "platformPostId" IS NOT NULL AND "status" IN ('post_done', 'comment_done', 'comment_failed');

CREATE INDEX IF NOT EXISTS "PostJobTarget_accountId_publishedAt_idx" ON "PostJobTarget"("accountId", "publishedAt");

-- More numbers per post. null = the platform does not give it.
ALTER TABLE "PostStats" ADD COLUMN IF NOT EXISTS "reach" INTEGER;
ALTER TABLE "PostStats" ADD COLUMN IF NOT EXISTS "saves" INTEGER;
ALTER TABLE "PostStats" ADD COLUMN IF NOT EXISTS "clicks" INTEGER;

-- Instagram rows kept REACH under the name "views" (the old sync could only read reach). The table is a cache the sync rebuilds, and the
-- first sync takes every Instagram post of the last 90 days again, so these wrong rows are dropped instead of being shown as views.
-- Only rows the old sync wrote: the new one always fills saves or reach when Instagram gives them, so a row that has either is new and stays.
DELETE FROM "PostStats" WHERE "saves" IS NULL AND "reach" IS NULL AND "targetId" IN (
  SELECT t."id" FROM "PostJobTarget" t JOIN "Account" a ON a."id" = t."accountId" WHERE a."platform" = 'instagram'
);

-- One account, one day, as the platform reports it.
CREATE TABLE IF NOT EXISTS "AccountDailyStats" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER,
    "reach" INTEGER,
    "followersGained" INTEGER,
    "fetchedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountDailyStats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AccountDailyStats_accountId_day_key" ON "AccountDailyStats"("accountId", "day");

DO $$ BEGIN
  ALTER TABLE "AccountDailyStats" ADD CONSTRAINT "AccountDailyStats_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
