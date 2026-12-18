-- Two more numbers per Instagram post (the Posts tab of Analytics). null = the platform does not give it (LinkedIn, a Reel, an old post).
-- Additive; safe to run twice.
ALTER TABLE "PostStats" ADD COLUMN IF NOT EXISTS "profileVisits" INTEGER;
ALTER TABLE "PostStats" ADD COLUMN IF NOT EXISTS "follows" INTEGER;
