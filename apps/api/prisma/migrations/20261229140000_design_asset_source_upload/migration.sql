-- Generate Design: a post's supporting photo becomes ONE private Canvas asset per workspace, however many times it is asked for (the bridge
-- route and the AI route both go through lib/canvasSupportingAsset.ts). "sourceUploadUrl" is the stored /uploads/ address of the original
-- file; the unique index makes "convert it" idempotent under a race (the loser reads the winner's row). Additive only: ONE nullable column
-- and ONE unique index on "DesignAsset". No row is rewritten; every statement is safe to run twice. Assets made any other way keep NULL,
-- and PostgreSQL never treats two NULLs as equal, so they are not affected by the index.
--
-- ROLLBACK (by hand; there is no automatic down migration):
--   DROP INDEX "DesignAsset_workspaceId_sourceUploadUrl_key"; ALTER TABLE "DesignAsset" DROP COLUMN "sourceUploadUrl";

ALTER TABLE "DesignAsset" ADD COLUMN IF NOT EXISTS "sourceUploadUrl" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "DesignAsset_workspaceId_sourceUploadUrl_key" ON "DesignAsset"("workspaceId", "sourceUploadUrl");
