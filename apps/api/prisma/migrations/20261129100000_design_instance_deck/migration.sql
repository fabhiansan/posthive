-- Step 2: a carousel instance keeps a frozen clone of the published CanvasDeck in "document". The template rule is
-- unchanged; an instance still needs its pinned revision and overrides, while the cloned deck is optional (single images
-- have none). Existing rows already satisfy the new rule.
ALTER TABLE "Design" DROP CONSTRAINT IF EXISTS "Design_shape_check";
ALTER TABLE "Design" ADD CONSTRAINT "Design_shape_check" CHECK (
  ("kind" = 'template' AND "document" IS NOT NULL AND "baseRevisionId" IS NULL AND "overrides" IS NULL)
  OR ("kind" = 'instance' AND "baseRevisionId" IS NOT NULL AND "overrides" IS NOT NULL)
) NOT VALID;
