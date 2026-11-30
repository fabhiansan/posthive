-- Marks the targets that an account group's mirroring added to a post, so a retry, a duplicate and the next repeat can leave them out.
-- Additive only: every existing target is a picked one (false).
ALTER TABLE "PostJobTarget" ADD COLUMN IF NOT EXISTS "mirrored" BOOLEAN NOT NULL DEFAULT false;
