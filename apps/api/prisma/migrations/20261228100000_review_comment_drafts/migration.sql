-- Review comment drafts: the Admin's saved, per-slide Design comments of a submission that is still PENDING (before Reject). Additive only: ONE new
-- table with its constraints, indexes, RLS and one guard trigger. No existing table, column, row, trigger or policy is touched; every statement
-- is safe to run twice.
--
-- A draft is mutable and deletable (unlike "ReviewComment", which stays immutable): Reject turns every draft of the submission into a
-- "ReviewComment" in the SAME transaction that answers it and deletes the drafts; Approve and a newer submission delete them in their own
-- transaction (lib/reviewDraftsTx.ts). Drafts are shared by the owners and admins of the workspace (not private to the author).
--   "clientKey"   a key the browser makes once per new comment: a retried first save returns the draft already stored, never a second one
--   "version"     optimistic lock of a save (UPDATE ... WHERE "version" = $n, then +1)
--   "authorId"    who saved it last; no foreign key (like "ReviewComment"): account deletion replaces it with 'deleted-user'
--
-- ROLLBACK (by hand; there is no automatic down migration): DROP TABLE "ReviewCommentDraft"; DROP FUNCTION "ReviewCommentDraft_guard"();

-- CreateTable
CREATE TABLE IF NOT EXISTS "ReviewCommentDraft" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "postJobId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "clientKey" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "anchorX" DOUBLE PRECISION,
    "anchorY" DOUBLE PRECISION,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewCommentDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewCommentDraft_submissionId_clientKey_key" ON "ReviewCommentDraft"("submissionId", "clientKey");
CREATE INDEX IF NOT EXISTS "ReviewCommentDraft_targetId_submissionId_idx" ON "ReviewCommentDraft"("targetId", "submissionId");
CREATE INDEX IF NOT EXISTS "ReviewCommentDraft_workspaceId_postJobId_idx" ON "ReviewCommentDraft"("workspaceId", "postJobId");
CREATE INDEX IF NOT EXISTS "ReviewCommentDraft_authorId_idx" ON "ReviewCommentDraft"("authorId");

-- AddForeignKey (a draft belongs to a target of its OWN submission; both cascade)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewCommentDraft_submissionId_fkey') THEN
    ALTER TABLE "ReviewCommentDraft" ADD CONSTRAINT "ReviewCommentDraft_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ContentSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewCommentDraft_targetId_submissionId_fkey') THEN
    ALTER TABLE "ReviewCommentDraft" ADD CONSTRAINT "ReviewCommentDraft_targetId_submissionId_fkey" FOREIGN KEY ("targetId", "submissionId") REFERENCES "ReviewSlideTarget"("id", "submissionId") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddCheck (the same bounds as "ReviewComment": a draft that is saved can always be sent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewCommentDraft_body_check') THEN
    ALTER TABLE "ReviewCommentDraft" ADD CONSTRAINT "ReviewCommentDraft_body_check" CHECK (char_length("body") BETWEEN 1 AND 2000 AND char_length(btrim("body")) >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewCommentDraft_anchor_check') THEN
    ALTER TABLE "ReviewCommentDraft" ADD CONSTRAINT "ReviewCommentDraft_anchor_check" CHECK (
      ("anchorX" IS NULL AND "anchorY" IS NULL)
      OR (
        "anchorX" IS NOT NULL AND "anchorY" IS NOT NULL
        AND "anchorX" >= 0 AND "anchorX" <= 1
        AND "anchorY" >= 0 AND "anchorY" <= 1
      )
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewCommentDraft_clientKey_check') THEN
    ALTER TABLE "ReviewCommentDraft" ADD CONSTRAINT "ReviewCommentDraft_clientKey_check" CHECK (char_length("clientKey") BETWEEN 1 AND 100);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewCommentDraft_version_check') THEN
    ALTER TABLE "ReviewCommentDraft" ADD CONSTRAINT "ReviewCommentDraft_version_check" CHECK ("version" >= 1);
  END IF;
END $$;

-- RLS (same policy as the other review tables: no direct Supabase API access)
ALTER TABLE "ReviewCommentDraft" ENABLE ROW LEVEL SECURITY;

-- Scope guard. INSERT: the draft's workspace and post are its submission's, its target is a target of that submission and workspace, and the
-- submission is still pending. UPDATE: the scope columns never change (only the text, anchors, version and author do), and the submission is
-- still pending, except the one change account deletion makes: the author's id becomes the sentinel 'deleted-user'.
CREATE OR REPLACE FUNCTION "ReviewCommentDraft_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW."workspaceId" <> OLD."workspaceId" OR NEW."postJobId" <> OLD."postJobId" OR NEW."submissionId" <> OLD."submissionId"
       OR NEW."targetId" <> OLD."targetId" OR NEW."clientKey" <> OLD."clientKey" OR NEW."createdAt" <> OLD."createdAt" THEN
      RAISE EXCEPTION 'The scope of a review comment draft cannot be changed (draft %).', OLD."id"
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD."authorId" <> 'deleted-user' AND NEW."authorId" = 'deleted-user'
       AND (to_jsonb(NEW) - 'authorId' - 'updatedAt')::text = (to_jsonb(OLD) - 'authorId' - 'updatedAt')::text THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "ContentSubmission" s
    WHERE s."id" = NEW."submissionId" AND s."workspaceId" = NEW."workspaceId" AND s."postJobId" = NEW."postJobId" AND s."status" = 'pending'
  ) THEN
    RAISE EXCEPTION 'A review comment draft must belong to a pending submission of its own workspace and post (submission %).', NEW."submissionId"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "ReviewSlideTarget" t
    WHERE t."id" = NEW."targetId" AND t."submissionId" = NEW."submissionId" AND t."workspaceId" = NEW."workspaceId" AND t."postJobId" = NEW."postJobId"
  ) THEN
    RAISE EXCEPTION 'A review comment draft must match its target''s submission, workspace and post (target %).', NEW."targetId"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ReviewCommentDraft_guard" ON "ReviewCommentDraft";
CREATE TRIGGER "ReviewCommentDraft_guard"
  BEFORE INSERT OR UPDATE ON "ReviewCommentDraft"
  FOR EACH ROW EXECUTE FUNCTION "ReviewCommentDraft_guard"();
