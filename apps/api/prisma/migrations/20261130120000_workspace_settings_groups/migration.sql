-- Workspace Settings: account groups mirror a source account to other accounts, and a member may be limited to some groups.
-- Additive only. Everything that exists keeps working: a group with no source is a plain set, a member with allGroups = true (the
-- default, so every existing member and every owner/admin) may post to every account, as before.

ALTER TABLE "AccountGroup" ADD COLUMN IF NOT EXISTS "sourceAccountId" TEXT;
ALTER TABLE "AccountGroup" ADD COLUMN IF NOT EXISTS "mirroring" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "AccountGroupMember_accountId_idx" ON "AccountGroupMember"("accountId");

ALTER TABLE "WorkspaceMember" ADD COLUMN IF NOT EXISTS "allGroups" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "WorkspaceInvite" ADD COLUMN IF NOT EXISTS "allGroups" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "WorkspaceInvite" ADD COLUMN IF NOT EXISTS "groupIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "WorkspaceMemberGroup" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    CONSTRAINT "WorkspaceMemberGroup_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WorkspaceMemberGroup_memberId_groupId_key" ON "WorkspaceMemberGroup"("memberId", "groupId");
CREATE INDEX IF NOT EXISTS "WorkspaceMemberGroup_groupId_idx" ON "WorkspaceMemberGroup"("groupId");
ALTER TABLE "WorkspaceMemberGroup" ADD CONSTRAINT "WorkspaceMemberGroup_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "WorkspaceMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkspaceMemberGroup" ADD CONSTRAINT "WorkspaceMemberGroup_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "AccountGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
