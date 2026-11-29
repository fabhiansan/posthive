-- Step 5: one immutable snapshot per "Submit for Review". Additive only: the table is new and nothing existing is changed.
--
-- The Canvas preview in "PostJob"."content" is disposable (a Save replaces it, Detach removes it). These rows are the
-- evidence the admin reviews: content, targets and the rendered platform files (a LinkedIn carousel PDF, an Instagram
-- slide set) are copied at submit time and can never be changed afterwards. Only the review decision moves, once.

CREATE TABLE IF NOT EXISTS "ContentSubmission" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "postJobId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "content" JSONB NOT NULL,
    "commentText" TEXT,
    "targets" JSONB NOT NULL,
    "canvasInstanceId" TEXT,
    "instanceVersion" INTEGER,
    "artifacts" JSONB NOT NULL,
    "mediaUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "note" TEXT,
    "submittedByUserId" TEXT NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),

    CONSTRAINT "ContentSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex. (postJobId, number) is also what the foreign key checks on delete.
CREATE UNIQUE INDEX IF NOT EXISTS "ContentSubmission_postJobId_number_key" ON "ContentSubmission"("postJobId", "number");
CREATE INDEX IF NOT EXISTS "ContentSubmission_workspaceId_status_idx" ON "ContentSubmission"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "ContentSubmission_postJobId_idx" ON "ContentSubmission"("postJobId");

-- AddForeignKey. CASCADE: the post owns its history, and deleting a post (admins only while it is in review) takes it along.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_postJobId_fkey') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_postJobId_fkey" FOREIGN KEY ("postJobId") REFERENCES "PostJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_status_check') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_status_check" CHECK ("status" IN ('pending', 'approved', 'changes_requested', 'superseded'));
  END IF;
  -- A decision names who and when; a snapshot that is still pending or was replaced has neither.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_reviewed_check') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_reviewed_check" CHECK (
      ("status" IN ('approved', 'changes_requested') AND "reviewedAt" IS NOT NULL AND "reviewedByUserId" IS NOT NULL)
      OR ("status" IN ('pending', 'superseded') AND "reviewedAt" IS NULL AND "reviewedByUserId" IS NULL AND "note" IS NULL)
    );
  END IF;
  -- Sent back with a reason, always.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_note_check') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_note_check" CHECK ("status" <> 'changes_requested' OR ("note" IS NOT NULL AND btrim("note") <> ''));
  END IF;
END $$;

-- RLS (same policy as the other app tables: no direct Supabase API access)
ALTER TABLE "ContentSubmission" ENABLE ROW LEVEL SECURITY;

-- The snapshot is write-once: no UPDATE may touch what was submitted, and a decision happens once (pending -> decided).
CREATE OR REPLACE FUNCTION "ContentSubmission_guard_update"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" <> 'pending' THEN
    RAISE EXCEPTION 'A submission that is no longer pending cannot be changed (submission %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."status" = 'pending'
     OR NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId"
     OR NEW."postJobId" IS DISTINCT FROM OLD."postJobId"
     OR NEW."number" IS DISTINCT FROM OLD."number"
     OR NEW."content"::text IS DISTINCT FROM OLD."content"::text
     OR NEW."commentText" IS DISTINCT FROM OLD."commentText"
     OR NEW."targets"::text IS DISTINCT FROM OLD."targets"::text
     OR NEW."canvasInstanceId" IS DISTINCT FROM OLD."canvasInstanceId"
     OR NEW."instanceVersion" IS DISTINCT FROM OLD."instanceVersion"
     OR NEW."artifacts"::text IS DISTINCT FROM OLD."artifacts"::text
     OR NEW."mediaUrls" IS DISTINCT FROM OLD."mediaUrls"
     OR NEW."submittedByUserId" IS DISTINCT FROM OLD."submittedByUserId"
     OR NEW."submittedAt" IS DISTINCT FROM OLD."submittedAt" THEN
    RAISE EXCEPTION 'A submission snapshot cannot be changed (submission %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ContentSubmission_guard_update" ON "ContentSubmission";
CREATE TRIGGER "ContentSubmission_guard_update"
  BEFORE UPDATE ON "ContentSubmission"
  FOR EACH ROW EXECUTE FUNCTION "ContentSubmission_guard_update"();

-- A direct DELETE is refused. The cascade from deleting a post runs inside the referential-integrity trigger, so
-- pg_trigger_depth() is 2 or more there, and that one is allowed.
CREATE OR REPLACE FUNCTION "ContentSubmission_refuse_delete"() RETURNS trigger AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'A submission cannot be deleted (submission %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ContentSubmission_immutable_delete" ON "ContentSubmission";
CREATE TRIGGER "ContentSubmission_immutable_delete"
  BEFORE DELETE ON "ContentSubmission"
  FOR EACH ROW EXECUTE FUNCTION "ContentSubmission_refuse_delete"();
