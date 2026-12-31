-- Revision Studio (Path A direct upload): lets an admin's Design comments on a rejected direct-upload post open in the existing Studio as
-- image pages. Additive only: ONE new table with its keys, indexes and RLS. No existing table, column, row, trigger or policy is touched, and
-- PostJob.content is never changed (the link is the only marker, so the post stays "direct upload"). Every statement is safe to run twice.
--
-- A row ties (post, its sent-back submission, ONE person, the hash of the ordered mediaUrls the pages were built from) to a hidden base Design
-- (template kind), the instance made from it ("instanceId", unique) and the map of review target id -> instance slide id.
--
-- ROLLBACK (by hand; there is no automatic down migration): DROP TABLE "RevisionStudioLink";

-- CreateTable
CREATE TABLE IF NOT EXISTS "RevisionStudioLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "postJobId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "baseDesignId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "baseMediaHash" TEXT NOT NULL,
    "mediaUrls" JSONB NOT NULL,
    "slideByTargetId" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RevisionStudioLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "RevisionStudioLink_instanceId_key" ON "RevisionStudioLink"("instanceId");
CREATE UNIQUE INDEX IF NOT EXISTS "RevisionStudioLink_postJobId_submissionId_createdByUserId_b_key" ON "RevisionStudioLink"("postJobId", "submissionId", "createdByUserId", "baseMediaHash");
CREATE INDEX IF NOT EXISTS "RevisionStudioLink_workspaceId_postJobId_idx" ON "RevisionStudioLink"("workspaceId", "postJobId");
CREATE INDEX IF NOT EXISTS "RevisionStudioLink_baseDesignId_idx" ON "RevisionStudioLink"("baseDesignId");
CREATE INDEX IF NOT EXISTS "RevisionStudioLink_submissionId_idx" ON "RevisionStudioLink"("submissionId");

-- AddForeignKey (the link goes with its workspace, post, submission and either design)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RevisionStudioLink_workspaceId_fkey') THEN
    ALTER TABLE "RevisionStudioLink" ADD CONSTRAINT "RevisionStudioLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RevisionStudioLink_postJobId_fkey') THEN
    ALTER TABLE "RevisionStudioLink" ADD CONSTRAINT "RevisionStudioLink_postJobId_fkey" FOREIGN KEY ("postJobId") REFERENCES "PostJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RevisionStudioLink_submissionId_fkey') THEN
    ALTER TABLE "RevisionStudioLink" ADD CONSTRAINT "RevisionStudioLink_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ContentSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RevisionStudioLink_instanceId_fkey') THEN
    ALTER TABLE "RevisionStudioLink" ADD CONSTRAINT "RevisionStudioLink_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "Design"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'RevisionStudioLink_baseDesignId_fkey') THEN
    ALTER TABLE "RevisionStudioLink" ADD CONSTRAINT "RevisionStudioLink_baseDesignId_fkey" FOREIGN KEY ("baseDesignId") REFERENCES "Design"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS (same policy as the other review tables: no direct Supabase API access)
ALTER TABLE "RevisionStudioLink" ENABLE ROW LEVEL SECURITY;
