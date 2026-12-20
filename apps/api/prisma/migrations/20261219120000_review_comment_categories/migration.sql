-- Marketing Revision Workflow: what a Review comment asks Marketing to revise. Additive only: ONE new column and ONE CHECK on "ReviewComment";
-- no row is rewritten and no trigger is touched.
--
-- "categories" is a non-empty subset of {text_data, design}, always stored in that canonical order (the API canonicalizes before it writes;
-- the CHECK accepts exactly the three valid arrays, so no duplicate, no unknown value, no empty array and no other order can be saved).
-- LEGACY DEFAULT: a comment written before this migration (and any raw insert that names no categories) gets BOTH categories, the
-- conservative reading of "revise everything" for feedback that never chose.
--
-- Immutability needs no change: "ReviewComment_refuse_update" (20261218120000) allows only the authorId anonymization and compares every
-- other column through to_jsonb(NEW) - 'authorId', so a changed "categories" is refused like a changed body, and account deletion still
-- anonymizes the author with the categories untouched.
--
-- ROLLBACK (by hand; there is no automatic down migration): ALTER TABLE "ReviewComment" DROP CONSTRAINT "ReviewComment_categories_check";
-- ALTER TABLE "ReviewComment" DROP COLUMN "categories";

-- AlterTable
ALTER TABLE "ReviewComment" ADD COLUMN IF NOT EXISTS "categories" TEXT[] NOT NULL DEFAULT ARRAY['text_data','design']::TEXT[];

-- AddCheck
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ReviewComment_categories_check') THEN
    ALTER TABLE "ReviewComment" ADD CONSTRAINT "ReviewComment_categories_check" CHECK (
      "categories" IN (ARRAY['text_data']::TEXT[], ARRAY['design']::TEXT[], ARRAY['text_data','design']::TEXT[])
    );
  END IF;
END $$;
