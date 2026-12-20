-- Review comments, Phase 1 data foundation (docs/comments/02): the slide targets of one ContentSubmission and, later, one-way Admin
-- comments on them. Additive only: two NEW tables, their constraints and triggers. No existing table, column, row or trigger is touched;
-- no reviewNote / note value is read, copied or rewritten (targets for submissions that already exist are created lazily by the app).
--
-- A target belongs to exactly one submission, a comment to exactly one target of the SAME submission (composite FK). Both tables are
-- immutable like ContentSubmission / DesignSubmission: UPDATE is refused (the one exception is account deletion, below) and a direct
-- DELETE is refused; they are deleted only by the cascade from the submission (itself from the post or the workspace).
--
-- ROLLBACK (by hand; there is no automatic down migration): DROP TABLE "ReviewComment"; DROP TABLE "ReviewSlideTarget"; then DROP the six
-- functions "ReviewSlideTarget_*" / "ReviewComment_*" created below. Nothing else references them.

-- CreateTable
CREATE TABLE IF NOT EXISTS "ReviewSlideTarget" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "postJobId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "sourceKey" TEXT,
    "kind" TEXT NOT NULL,
    "mediaUrl" TEXT NOT NULL,
    "posterUrl" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewSlideTarget_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReviewComment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewComment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ReviewSlideTarget_workspaceId_postJobId_idx" ON "ReviewSlideTarget"("workspaceId", "postJobId");
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewSlideTarget_submissionId_position_key" ON "ReviewSlideTarget"("submissionId", "position");
-- The pair the comment's composite foreign key points at: a comment can only name a target of its own submission.
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewSlideTarget_id_submissionId_key" ON "ReviewSlideTarget"("id", "submissionId");
-- One comment per slide target per cycle (Phase 1).
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewComment_targetId_key" ON "ReviewComment"("targetId");
CREATE INDEX IF NOT EXISTS "ReviewComment_submissionId_idx" ON "ReviewComment"("submissionId");
CREATE INDEX IF NOT EXISTS "ReviewComment_workspaceId_createdAt_idx" ON "ReviewComment"("workspaceId", "createdAt");
-- Implied by the unique targetId above; Prisma wants it declared on the defining side of the one-to-one composite relation.
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewComment_targetId_submissionId_key" ON "ReviewComment"("targetId", "submissionId");

-- AddForeignKey + CHECKs. CASCADE: the submission owns its targets and comments (and the post and the workspace own the submission).
-- No foreign key on "workspaceId", "postJobId" or "authorId": an immutable row must not change when an account is deleted.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewSlideTarget_submissionId_fkey') THEN
    ALTER TABLE "ReviewSlideTarget" ADD CONSTRAINT "ReviewSlideTarget_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ContentSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewComment_submissionId_fkey') THEN
    ALTER TABLE "ReviewComment" ADD CONSTRAINT "ReviewComment_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ContentSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewComment_targetId_submissionId_fkey') THEN
    ALTER TABLE "ReviewComment" ADD CONSTRAINT "ReviewComment_targetId_submissionId_fkey" FOREIGN KEY ("targetId", "submissionId") REFERENCES "ReviewSlideTarget"("id", "submissionId") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewSlideTarget_position_check') THEN
    ALTER TABLE "ReviewSlideTarget" ADD CONSTRAINT "ReviewSlideTarget_position_check" CHECK ("position" >= 1);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewSlideTarget_kind_check') THEN
    ALTER TABLE "ReviewSlideTarget" ADD CONSTRAINT "ReviewSlideTarget_kind_check" CHECK ("kind" IN ('image', 'video', 'pdf_page'));
  END IF;
  -- Postgres counts characters (code points); btrim only guards a blank body (the API has already trimmed it with JS trim()).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewComment_body_check') THEN
    ALTER TABLE "ReviewComment" ADD CONSTRAINT "ReviewComment_body_check" CHECK (char_length("body") BETWEEN 1 AND 2000 AND char_length(btrim("body")) >= 1);
  END IF;
END $$;

-- RLS (same policy as the other app tables: no direct Supabase API access)
ALTER TABLE "ReviewSlideTarget" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ReviewComment" ENABLE ROW LEVEL SECURITY;

-- A target is born under the submission it names, in that submission's workspace and for that submission's post (the columns carry no
-- foreign key, so this is what makes them trustworthy).
CREATE OR REPLACE FUNCTION "ReviewSlideTarget_check_insert"() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ContentSubmission" s
    WHERE s."id" = NEW."submissionId" AND s."workspaceId" = NEW."workspaceId" AND s."postJobId" = NEW."postJobId"
  ) THEN
    RAISE EXCEPTION 'A review target must match its submission''s workspace and post (submission %).', NEW."submissionId"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ReviewSlideTarget_check_insert" ON "ReviewSlideTarget";
CREATE TRIGGER "ReviewSlideTarget_check_insert"
  BEFORE INSERT ON "ReviewSlideTarget"
  FOR EACH ROW EXECUTE FUNCTION "ReviewSlideTarget_check_insert"();

-- A comment is born under its target's submission and workspace (the composite foreign key already proves target + submission).
CREATE OR REPLACE FUNCTION "ReviewComment_check_insert"() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "ReviewSlideTarget" t
    WHERE t."id" = NEW."targetId" AND t."submissionId" = NEW."submissionId" AND t."workspaceId" = NEW."workspaceId"
  ) THEN
    RAISE EXCEPTION 'A review comment must match its target''s submission and workspace (target %).', NEW."targetId"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ReviewComment_check_insert" ON "ReviewComment";
CREATE TRIGGER "ReviewComment_check_insert"
  BEFORE INSERT ON "ReviewComment"
  FOR EACH ROW EXECUTE FUNCTION "ReviewComment_check_insert"();

-- A target never changes.
CREATE OR REPLACE FUNCTION "ReviewSlideTarget_refuse_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'A review target cannot be changed (target %).', OLD."id"
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ReviewSlideTarget_immutable_update" ON "ReviewSlideTarget";
CREATE TRIGGER "ReviewSlideTarget_immutable_update"
  BEFORE UPDATE ON "ReviewSlideTarget"
  FOR EACH ROW EXECUTE FUNCTION "ReviewSlideTarget_refuse_update"();

-- A comment never changes, with ONE exception that mirrors account deletion (20261210100000_account_deletion_anonymize): the author's id
-- may become the sentinel 'deleted-user', every other column byte-identical. The text stays: it is feedback addressed to Marketing about
-- the content, and the body CHECK (1..2000 characters) allows no empty comment.
CREATE OR REPLACE FUNCTION "ReviewComment_refuse_update"() RETURNS trigger AS $$
BEGIN
  IF OLD."authorId" <> 'deleted-user' AND NEW."authorId" = 'deleted-user'
     AND (to_jsonb(NEW) - 'authorId')::text = (to_jsonb(OLD) - 'authorId')::text THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A review comment cannot be changed (comment %).', OLD."id"
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ReviewComment_immutable_update" ON "ReviewComment";
CREATE TRIGGER "ReviewComment_immutable_update"
  BEFORE UPDATE ON "ReviewComment"
  FOR EACH ROW EXECUTE FUNCTION "ReviewComment_refuse_update"();

-- A direct DELETE is refused. The cascade from the submission (or the post / workspace above it) runs inside the referential-integrity
-- trigger, so pg_trigger_depth() is 2 or more there, and that one is allowed.
CREATE OR REPLACE FUNCTION "ReviewSlideTarget_refuse_delete"() RETURNS trigger AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'A review target cannot be deleted (target %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ReviewSlideTarget_immutable_delete" ON "ReviewSlideTarget";
CREATE TRIGGER "ReviewSlideTarget_immutable_delete"
  BEFORE DELETE ON "ReviewSlideTarget"
  FOR EACH ROW EXECUTE FUNCTION "ReviewSlideTarget_refuse_delete"();

CREATE OR REPLACE FUNCTION "ReviewComment_refuse_delete"() RETURNS trigger AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'A review comment cannot be deleted (comment %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "ReviewComment_immutable_delete" ON "ReviewComment";
CREATE TRIGGER "ReviewComment_immutable_delete"
  BEFORE DELETE ON "ReviewComment"
  FOR EACH ROW EXECUTE FUNCTION "ReviewComment_refuse_delete"();
