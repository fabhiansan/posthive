-- Analytics > Audience: each account's followers now and their breakdowns, and the workspace's target market. Additive; safe to run twice.
CREATE TABLE IF NOT EXISTS "AccountAudience" (
    "accountId" TEXT NOT NULL,
    "followers" INTEGER,
    "followersAt" TIMESTAMP(3),
    "demographics" JSONB,
    "demographicsAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountAudience_pkey" PRIMARY KEY ("accountId")
);

DO $$ BEGIN
    ALTER TABLE "AccountAudience" ADD CONSTRAINT "AccountAudience_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "audienceTargets" JSONB;
