-- The Content Library (drip posting from a stock of items) is removed. Irreversible.
--
-- Posts the drip already made stay as ordinary posts: LibraryItem.scheduledJobId was a plain text column, not a foreign key, so
-- nothing here touches PostJob. Library items that were not yet scheduled are lost with the tables. Files only a library item used
-- are no longer protected from the orphan cleaner (they are removed when it next runs).
-- Ship together with the code that stops reading these tables: the media reference check queried "LibraryItem".

DROP TABLE IF EXISTS "LibraryItem";
DROP TABLE IF EXISTS "ContentLibrary";

ALTER TABLE "Workspace"
  DROP COLUMN IF EXISTS "customMaxLibraries",
  DROP COLUMN IF EXISTS "customMaxDripPerDay",
  DROP COLUMN IF EXISTS "customMaxLibraryItems";
