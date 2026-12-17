-- Phase 3 publish recovery. Additive: existing rows stay valid.
-- postRequestAt: set just before the request that creates the post is sent (LinkedIn); null on every existing row.
ALTER TABLE "PostJobTarget" ADD COLUMN IF NOT EXISTS "postRequestAt" TIMESTAMP(3);

-- Append-only audit of a person resolving a post_unknown target by hand. No foreign keys on purpose: it must survive the deletion
-- of the post, the target or the user.
CREATE TABLE IF NOT EXISTS "PublishReconciliation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "postJobId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "externalId" TEXT,
    "previousError" TEXT,
    "byUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublishReconciliation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PublishReconciliation_workspaceId_createdAt_idx" ON "PublishReconciliation"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "PublishReconciliation_postJobId_idx" ON "PublishReconciliation"("postJobId");
