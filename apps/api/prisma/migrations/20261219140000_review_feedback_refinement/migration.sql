-- Admin review feedback refinement: what a Reject asks Marketing to revise, as FIELDS of the decided submission. Additive only: three NEW
-- columns on "ContentSubmission", their CHECKs and a replacement of the one guard function. No row is rewritten, no old migration is edited.
--
--   "revisionCategories"  [] | [text_data] | [design] | [text_data, design] (canonical order; the API canonicalizes before it writes)
--   "generalNote"         the Admin's trimmed free note, 1..2000 characters, or NULL
--   "textSuggestions"     NULL or a non-empty object { title?, text? } of strings: the title / caption the Admin suggests (only fields that
--                         differ from the submitted content; the API strips equal ones). The title is at most 200 characters, like a post's.
--
-- They are written ONCE, in the pending -> changes_requested update that decides the submission (same transaction as the post's reject and the
-- ReviewComment rows), and are immutable afterwards. Every other status (pending, approved, superseded, publish_ready) has the defaults, so a
-- legacy changes_requested row keeps [] / NULL / NULL and still reads as "no categories chosen".
--
-- "ContentSubmission_guard_update" is replaced with the body of 20261210100000_account_deletion_anonymize and these differences only:
--   * the anonymization branch also lets "generalNote" become NULL together with "note" (the reviewer is the sentinel 'deleted-user');
--     "revisionCategories" and "textSuggestions" stay byte-identical there, so they survive an Admin's account deletion;
--   * a decision to anything but changes_requested must carry no feedback (also a CHECK, below).
-- Everything else is unchanged: a non-pending row is frozen, a pending one can only be decided/superseded, and the snapshot columns never change.
-- A pending row's feedback can only appear in the same UPDATE that sets status = 'changes_requested' (a no-op UPDATE of a pending row is
-- refused as before, since "status" = 'pending' is refused). ReviewComment (categories, immutability, triggers) is untouched.
--
-- ROLLBACK (by hand; there is no automatic down migration): restore "ContentSubmission_guard_update" from 20261210100000_account_deletion_anonymize;
-- ALTER TABLE "ContentSubmission" DROP CONSTRAINT "ContentSubmission_feedback_check", DROP CONSTRAINT "ContentSubmission_revisionCategories_check",
-- DROP CONSTRAINT "ContentSubmission_generalNote_check", DROP CONSTRAINT "ContentSubmission_textSuggestions_check", then DROP the three columns.

-- AlterTable
ALTER TABLE "ContentSubmission" ADD COLUMN IF NOT EXISTS "revisionCategories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ContentSubmission" ADD COLUMN IF NOT EXISTS "generalNote" TEXT;
ALTER TABLE "ContentSubmission" ADD COLUMN IF NOT EXISTS "textSuggestions" JSONB;

-- AddCheck. Every existing row holds the defaults, so none can fail; NOT VALID then VALIDATE does not block writes while it scans.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_revisionCategories_check') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_revisionCategories_check" CHECK (
      "revisionCategories" IN (ARRAY[]::TEXT[], ARRAY['text_data']::TEXT[], ARRAY['design']::TEXT[], ARRAY['text_data','design']::TEXT[])
    ) NOT VALID;
  END IF;
  -- Postgres counts characters (code points). "Trimmed": no leading or trailing space, tab or line break (the API's JS trim() removes more).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_generalNote_check') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_generalNote_check" CHECK (
      "generalNote" IS NULL
      OR (char_length("generalNote") BETWEEN 1 AND 2000 AND "generalNote" = btrim("generalNote", E' \t\r\n'))
    ) NOT VALID;
  END IF;
  -- Only the keys the editor knows, both strings; a JSON null, an array, an empty object or a title over 200 characters is refused.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_textSuggestions_check') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_textSuggestions_check" CHECK (
      "textSuggestions" IS NULL
      OR (
        jsonb_typeof("textSuggestions") = 'object'
        AND "textSuggestions" <> '{}'::jsonb
        AND ("textSuggestions" - ARRAY['title', 'text']::TEXT[]) = '{}'::jsonb
        AND ("textSuggestions"->'title' IS NULL OR (jsonb_typeof("textSuggestions"->'title') = 'string' AND char_length("textSuggestions"->>'title') <= 200))
        AND ("textSuggestions"->'text' IS NULL OR jsonb_typeof("textSuggestions"->'text') = 'string')
      )
    ) NOT VALID;
  END IF;
  -- Feedback exists only on a sent-back decision.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_feedback_check') THEN
    ALTER TABLE "ContentSubmission" ADD CONSTRAINT "ContentSubmission_feedback_check" CHECK (
      "status" = 'changes_requested'
      OR ("revisionCategories" = ARRAY[]::TEXT[] AND "generalNote" IS NULL AND "textSuggestions" IS NULL)
    ) NOT VALID;
  END IF;
END $$;
ALTER TABLE "ContentSubmission" VALIDATE CONSTRAINT "ContentSubmission_revisionCategories_check";
ALTER TABLE "ContentSubmission" VALIDATE CONSTRAINT "ContentSubmission_generalNote_check";
ALTER TABLE "ContentSubmission" VALIDATE CONSTRAINT "ContentSubmission_textSuggestions_check";
ALTER TABLE "ContentSubmission" VALIDATE CONSTRAINT "ContentSubmission_feedback_check";

-- The guard. Body of 20261210100000_account_deletion_anonymize; see the header for the two differences.
CREATE OR REPLACE FUNCTION "ContentSubmission_guard_update"() RETURNS trigger AS $$
BEGIN
  -- Account deletion: submitter and reviewer become the sentinel (a pending row too: its submitter may leave); the reviewer's note and General
  -- Note may be erased together with the reviewer. Every other column, the categories and the suggestions included, stays identical.
  IF (to_jsonb(NEW) - ARRAY['submittedByUserId', 'reviewedByUserId', 'note', 'generalNote']::text[])::text = (to_jsonb(OLD) - ARRAY['submittedByUserId', 'reviewedByUserId', 'note', 'generalNote']::text[])::text
     AND (NEW."submittedByUserId" = OLD."submittedByUserId" OR NEW."submittedByUserId" = 'deleted-user')
     AND (NEW."reviewedByUserId" IS NOT DISTINCT FROM OLD."reviewedByUserId" OR (OLD."reviewedByUserId" IS NOT NULL AND NEW."reviewedByUserId" = 'deleted-user'))
     AND (NEW."note" IS NOT DISTINCT FROM OLD."note" OR (NEW."note" IS NULL AND NEW."reviewedByUserId" = 'deleted-user'))
     AND (NEW."generalNote" IS NOT DISTINCT FROM OLD."generalNote" OR (NEW."generalNote" IS NULL AND NEW."reviewedByUserId" = 'deleted-user'))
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
  -- Feedback belongs to a sent-back decision only (the CHECK says the same; this names the reason).
  IF NEW."status" <> 'changes_requested'
     AND (NEW."revisionCategories" IS DISTINCT FROM ARRAY[]::TEXT[] OR NEW."generalNote" IS NOT NULL OR NEW."textSuggestions" IS NOT NULL) THEN
    RAISE EXCEPTION 'Review feedback can only be set when a submission is sent back (submission %).', OLD."id"
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
