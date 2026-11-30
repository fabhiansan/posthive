-- An approver can delete a post, and Marketing is told. The post is gone, so a notification cannot point at it (the foreign key
-- cascades): the row keeps its own copy of the title and the reason. Additive only, both columns are nullable.

ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "note" TEXT;
