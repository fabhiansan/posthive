-- Explicit design source of a post: only the editor writes it ("direct_upload": Path A, Marketing's own uploaded media, no template).
-- Additive and nullable: no backfill, existing rows stay NULL, safe to run twice.
ALTER TABLE "PostJob" ADD COLUMN IF NOT EXISTS "designSource" TEXT;
