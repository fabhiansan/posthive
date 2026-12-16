-- Edit history of a post: who did what and when (docs: Content List drawer, "History"). Additive only; every statement is safe
-- to run twice. No foreign keys: the history outlives the post, and a removed person is only a name that is no longer found.

-- CreateTable
CREATE TABLE IF NOT EXISTS "PostActivity" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "postJobId" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "fields" TEXT[],
    "changes" JSONB,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostActivity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PostActivity_postJobId_createdAt_idx" ON "PostActivity"("postJobId", "createdAt");
CREATE INDEX IF NOT EXISTS "PostActivity_createdAt_idx" ON "PostActivity"("createdAt");
