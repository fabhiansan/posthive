-- The share of posts a workspace wants per pillar (Analytics > Pillar & format). null = no target set. Additive; safe to run twice.
ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "pillarTargets" JSONB;
