-- Plan the Quarter with AI: the proposed plan, its items and the AI revision proposals. Additive only (three new tables, one index
-- set each); every statement is safe to run twice. Nothing existing is touched: a plan is not a PostJob and not a ContentPlan.
-- User ids carry no foreign key; the plan goes with its workspace.
--
-- ROLLBACK (by hand; there is no automatic down migration): DROP TABLE "QuarterPlanRevision"; DROP TABLE "QuarterPlanItem"; DROP TABLE "QuarterPlan";

-- CreateTable
CREATE TABLE IF NOT EXISTS "QuarterPlan" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'collecting',
    "draftSettings" JSONB NOT NULL,
    "confirmedSettings" JSONB,
    "brandContext" JSONB,
    "messages" JSONB NOT NULL,
    "distributionExplanation" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuarterPlan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "QuarterPlanItem" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "plannedDate" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "accountIds" TEXT[],
    "pillar" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "keyMessage" TEXT NOT NULL,
    "suggestedTemplateId" TEXT,
    "suggestedTemplateSnapshot" JSONB,
    "lifecycleStatus" TEXT NOT NULL DEFAULT 'planned',
    "draftPostJobId" TEXT,
    "draftErrorCode" TEXT,
    "draftErrorMessage" TEXT,
    "draftAttemptAt" TIMESTAMP(3),
    "manualFields" TEXT[],
    "manualEdits" JSONB,
    "orderIndex" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuarterPlanItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "QuarterPlanRevision" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "instruction" TEXT NOT NULL,
    "basePlanVersion" INTEGER NOT NULL,
    "proposal" JSONB NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT NOT NULL,
    "appliedById" TEXT,
    "appliedAt" TIMESTAMP(3),
    "rejectedById" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "resolutions" JSONB,
    "beforeSnapshot" JSONB,
    "afterSnapshot" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuarterPlanRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "QuarterPlan_workspaceId_createdAt_idx" ON "QuarterPlan"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "QuarterPlan_workspaceId_status_idx" ON "QuarterPlan"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "QuarterPlanItem_planId_plannedDate_idx" ON "QuarterPlanItem"("planId", "plannedDate");
CREATE INDEX IF NOT EXISTS "QuarterPlanItem_planId_lifecycleStatus_idx" ON "QuarterPlanItem"("planId", "lifecycleStatus");
CREATE INDEX IF NOT EXISTS "QuarterPlanRevision_planId_createdAt_idx" ON "QuarterPlanRevision"("planId", "createdAt");

-- AddForeignKey
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'QuarterPlan_workspaceId_fkey') THEN
    ALTER TABLE "QuarterPlan" ADD CONSTRAINT "QuarterPlan_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'QuarterPlanItem_planId_fkey') THEN
    ALTER TABLE "QuarterPlanItem" ADD CONSTRAINT "QuarterPlanItem_planId_fkey" FOREIGN KEY ("planId") REFERENCES "QuarterPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'QuarterPlanRevision_planId_fkey') THEN
    ALTER TABLE "QuarterPlanRevision" ADD CONSTRAINT "QuarterPlanRevision_planId_fkey" FOREIGN KEY ("planId") REFERENCES "QuarterPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- RLS is ENABLED here, with no policies and without FORCE. That denies every row to a role that is not the table owner, not a
-- superuser and without BYPASSRLS (for example Supabase's anon and authenticated roles); the table owner / the API's own role
-- bypasses it. Workspace isolation is the API's authorization and workspace-scoped queries, NOT RLS.
ALTER TABLE "QuarterPlan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "QuarterPlanItem" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "QuarterPlanRevision" ENABLE ROW LEVEL SECURITY;
