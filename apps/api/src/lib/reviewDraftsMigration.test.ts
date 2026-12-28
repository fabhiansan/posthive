// Static checks of the review comment drafts migration (no database needed). The real behavior is in routes/reviewDraftsDb.test.ts.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(new URL("../../prisma/migrations/20261228100000_review_comment_drafts/migration.sql", import.meta.url), "utf8");
const schema = readFileSync(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");
const code = sql.replace(/^--.*$/gm, "");

describe("20261228100000_review_comment_drafts", () => {
  it("is additive and safe to run twice: one new table, no existing table touched, no data rewritten", () => {
    expect([...code.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)].map((m) => m[1])).toEqual(["ReviewCommentDraft"]);
    expect(code).not.toMatch(/\bDROP TABLE\b|\bDROP COLUMN\b|\bINSERT INTO\b|\bDELETE FROM\b|\bUPDATE "|ALTER TABLE "(ContentSubmission|PostJob|ReviewComment|ReviewSlideTarget)"/i);
    expect(code.match(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/g)).toBeNull();
  });

  it("ties a draft to a target of its own submission, keys it by clientKey, and bounds text, anchors and version", () => {
    expect(code).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "ReviewCommentDraft_submissionId_clientKey_key"');
    expect(code).toMatch(/FOREIGN KEY \("targetId", "submissionId"\) REFERENCES "ReviewSlideTarget"\("id", "submissionId"\) ON DELETE CASCADE/);
    expect(code).toMatch(/FOREIGN KEY \("submissionId"\) REFERENCES "ContentSubmission"\("id"\) ON DELETE CASCADE/);
    expect(code).not.toMatch(/FOREIGN KEY \("authorId"\)/);
    expect(code).toContain('CHECK (char_length("body") BETWEEN 1 AND 2000 AND char_length(btrim("body")) >= 1)');
    expect(code).toContain('"anchorX" >= 0 AND "anchorX" <= 1');
    expect(code).toContain('CHECK ("version" >= 1)');
  });

  it("is mutable (no immutability trigger), has RLS with no policy and one scope guard on insert and update", () => {
    expect(code).toContain('ALTER TABLE "ReviewCommentDraft" ENABLE ROW LEVEL SECURITY');
    expect(code).not.toMatch(/CREATE POLICY/i);
    expect(code).not.toMatch(/_immutable_/);
    expect(code).toMatch(/CREATE TRIGGER "ReviewCommentDraft_guard"\s+BEFORE INSERT OR UPDATE ON "ReviewCommentDraft"/);
    expect(code).toContain("'deleted-user'");
  });

  it("matches the Prisma model", () => {
    const model = schema.match(/model ReviewCommentDraft \{[\s\S]*?\n\}/)![0];
    for (const col of ["workspaceId", "postJobId", "submissionId", "targetId", "authorId", "clientKey", "body", "anchorX", "anchorY", "version", "createdAt", "updatedAt"]) expect(model).toContain(col);
    expect(model).toContain("@@unique([submissionId, clientKey])");
  });
});
