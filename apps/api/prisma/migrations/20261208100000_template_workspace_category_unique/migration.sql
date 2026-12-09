-- One template per workspace + category, enforced by the database (the routes' pre-check alone loses a race).
-- NULLs are distinct in a PostgreSQL unique index, so legacy rows with no category or workspace are not affected.
-- No dedupe: if a database holds two templates of one category in a workspace this fails loudly; resolve them by hand first.
CREATE UNIQUE INDEX IF NOT EXISTS "Template_workspaceId_category_key" ON "Template"("workspaceId", "category");
