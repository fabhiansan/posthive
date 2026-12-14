-- The previews rendered for one published Canvas revision. Kept out of DesignRevision (immutable, and unique on
-- (designId, designVersion)) so a revision published before preview rendering existed can be repaired in place.
-- One row per revision; the library reads these urls before the older manifest.previews. Additive only.

-- CreateTable
CREATE TABLE "RevisionPreview" (
    "revisionId" TEXT NOT NULL,
    "urls" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RevisionPreview_pkey" PRIMARY KEY ("revisionId")
);

-- AddForeignKey
ALTER TABLE "RevisionPreview" ADD CONSTRAINT "RevisionPreview_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "DesignRevision"("id") ON DELETE CASCADE ON UPDATE CASCADE;
