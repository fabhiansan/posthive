-- Account deletion (DELETE /user, routes/accountDeletion.ts): let the five "frozen" tables be ANONYMIZED, and nothing else.
-- No data is changed here, no trigger is dropped or disabled, no delete trigger is touched.
--
-- The immutable review history keeps what was submitted and decided, but a person who deletes their account must leave no
-- user id or free-text note of theirs in it. The only writes the guards below let through are:
--   DesignRevision      "createdByUserId"                          -> NULL
--   Design (archived)   "createdByUserId"                          -> NULL
--   DesignSubmission    "submittedByUserId" -> 'deleted-user', and "note"    -> NULL (only together with the sentinel)
--   DesignReviewRequest "decidedByUserId"   -> 'deleted-user', and "comment" -> NULL (only together with the sentinel)
--   ContentSubmission   "submittedByUserId" / "reviewedByUserId" -> 'deleted-user', and "note" -> NULL (only with the reviewer sentinel)
-- Every other column must be byte-identical: both rows are turned into jsonb, the allowed columns are removed from each, and
-- the text of what is left must match. A write that changes any other column falls through to the ORIGINAL body (kept as it was).
--
-- ROLLBACK (by hand, in this order; there is no automatic down migration):
--   1. Rows anonymized by now would break the old CHECKs, and the old guards cannot repair them. While the NEW guards are still
--      in place, give every anonymized sent-back row a placeholder (this is not an anonymize write, so temporarily run it as the
--      table owner with `ALTER TABLE ... DISABLE TRIGGER <guard>` and re-enable it right after):
--        UPDATE "DesignReviewRequest" SET "comment" = '(removed)' WHERE "status" = 'changes_requested' AND "comment" IS NULL;
--        UPDATE "ContentSubmission"   SET "note"    = '(removed)' WHERE "status" = 'changes_requested' AND "note"    IS NULL;
--   2. Restore the two CHECKs: DROP CONSTRAINT, then ADD the old definitions from 20261119210000_design_review (comment_check) and
--      20261129200000_content_submissions (note_check).
--   3. Re-run CREATE OR REPLACE FUNCTION for the five functions with the bodies in 20261117210000_design_revision,
--      20261119210000_design_review (three) and 20261129200000_content_submissions.
--   The sentinel 'deleted-user' values stay in the data after a rollback; they are plain text and harmless.

-- 1. A published revision: only the author may be cleared.
CREATE OR REPLACE FUNCTION "DesignRevision_refuse_update"() RETURNS trigger AS $$
BEGIN
  IF OLD."createdByUserId" IS NOT NULL AND NEW."createdByUserId" IS NULL
     AND (to_jsonb(NEW) - 'createdByUserId')::text = (to_jsonb(OLD) - 'createdByUserId')::text THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A published design revision cannot be changed (revision %).', OLD."id"
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

-- 2. An archived design (the trigger's WHEN clause already limits it to rows with "archivedAt" set): only the author may be cleared.
CREATE OR REPLACE FUNCTION "Design_refuse_archived_update"() RETURNS trigger AS $$
BEGIN
  IF OLD."createdByUserId" IS NOT NULL AND NEW."createdByUserId" IS NULL
     AND (to_jsonb(NEW) - 'createdByUserId')::text = (to_jsonb(OLD) - 'createdByUserId')::text THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'An archived design cannot be changed (design %).', OLD."id"
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

-- 3. A design submission: the submitter becomes the sentinel; the submitter's note may be erased together with it.
CREATE OR REPLACE FUNCTION "DesignSubmission_refuse_update"() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['submittedByUserId', 'note']::text[])::text = (to_jsonb(OLD) - ARRAY['submittedByUserId', 'note']::text[])::text
     AND (NEW."submittedByUserId" = OLD."submittedByUserId" OR NEW."submittedByUserId" = 'deleted-user')
     AND (NEW."note" IS NOT DISTINCT FROM OLD."note" OR (NEW."note" IS NULL AND NEW."submittedByUserId" = 'deleted-user'))
     AND to_jsonb(NEW)::text <> to_jsonb(OLD)::text THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'A design submission cannot be changed (submission %).', OLD."id"
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

-- 4. A design review: a decided one may have its reviewer replaced by the sentinel and its comment erased with it.
CREATE OR REPLACE FUNCTION "DesignReviewRequest_guard_update"() RETURNS trigger AS $$
BEGIN
  IF OLD."decidedByUserId" IS NOT NULL
     AND (to_jsonb(NEW) - ARRAY['decidedByUserId', 'comment']::text[])::text = (to_jsonb(OLD) - ARRAY['decidedByUserId', 'comment']::text[])::text
     AND (NEW."decidedByUserId" = OLD."decidedByUserId" OR NEW."decidedByUserId" = 'deleted-user')
     AND (NEW."comment" IS NOT DISTINCT FROM OLD."comment" OR (NEW."comment" IS NULL AND NEW."decidedByUserId" = 'deleted-user'))
     AND to_jsonb(NEW)::text <> to_jsonb(OLD)::text THEN
    RETURN NEW;
  END IF;
  IF OLD."status" <> 'pending' THEN
    RAISE EXCEPTION 'A design review that is no longer pending cannot be changed (review %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW."status" = 'pending'
     OR NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."workspaceId" IS DISTINCT FROM OLD."workspaceId"
     OR NEW."submissionId" IS DISTINCT FROM OLD."submissionId"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'A pending design review can only be decided or superseded (review %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 5. A content submission: submitter and reviewer become the sentinel (a pending one too: its submitter may leave); the
--    reviewer's note may be erased together with the reviewer.
CREATE OR REPLACE FUNCTION "ContentSubmission_guard_update"() RETURNS trigger AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['submittedByUserId', 'reviewedByUserId', 'note']::text[])::text = (to_jsonb(OLD) - ARRAY['submittedByUserId', 'reviewedByUserId', 'note']::text[])::text
     AND (NEW."submittedByUserId" = OLD."submittedByUserId" OR NEW."submittedByUserId" = 'deleted-user')
     AND (NEW."reviewedByUserId" IS NOT DISTINCT FROM OLD."reviewedByUserId" OR (OLD."reviewedByUserId" IS NOT NULL AND NEW."reviewedByUserId" = 'deleted-user'))
     AND (NEW."note" IS NOT DISTINCT FROM OLD."note" OR (NEW."note" IS NULL AND NEW."reviewedByUserId" = 'deleted-user'))
     AND to_jsonb(NEW)::text <> to_jsonb(OLD)::text THEN
    RETURN NEW;
  END IF;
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

-- The two "a sent-back decision needs its text" CHECKs: an anonymized decision (sentinel reviewer, text erased) is allowed.
-- NOT VALID then VALIDATE: the new rule is weaker, so no existing row can fail, and VALIDATE does not block writes.
ALTER TABLE "DesignReviewRequest" DROP CONSTRAINT IF EXISTS "DesignReviewRequest_comment_check";
ALTER TABLE "DesignReviewRequest" ADD CONSTRAINT "DesignReviewRequest_comment_check" CHECK (
  "status" <> 'changes_requested'
  OR ("comment" IS NOT NULL AND btrim("comment") <> '')
  OR ("decidedByUserId" = 'deleted-user' AND "comment" IS NULL)
) NOT VALID;
ALTER TABLE "DesignReviewRequest" VALIDATE CONSTRAINT "DesignReviewRequest_comment_check";

ALTER TABLE "ContentSubmission" DROP CONSTRAINT IF EXISTS "ContentSubmission_note_check";
ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_note_check" CHECK (
  "status" <> 'changes_requested'
  OR ("note" IS NOT NULL AND btrim("note") <> '')
  OR ("reviewedByUserId" = 'deleted-user' AND "note" IS NULL)
) NOT VALID;
ALTER TABLE "ContentSubmission" VALIDATE CONSTRAINT "ContentSubmission_note_check";
