// Static checks of the review data foundation migration (no database needed): the constraints and triggers the data contract relies on.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const sql = readFileSync(new URL("../../prisma/migrations/20261218120000_review_data_foundation/migration.sql", import.meta.url), "utf8");
const schema = readFileSync(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");
const code = sql.replace(/^--.*$/gm, "");

describe("20261218120000_review_data_foundation", () => {
  it("is additive: it creates the two tables and touches no existing one", () => {
    expect([...code.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)"/g)].map((m) => m[1])).toEqual(["ReviewSlideTarget", "ReviewComment"]);
    expect(code).not.toMatch(/\bDROP TABLE\b|\bDROP COLUMN\b|\bINSERT INTO\b|\bDELETE FROM\b|ALTER TABLE "(ContentSubmission|PostJob|Workspace)"/i);
    expect(code).not.toMatch(/\bUPDATE "/); // no data is read or rewritten
  });

  it("has the unique keys and the composite FK that ties a comment to a target of its own submission", () => {
    for (const idx of ['"ReviewSlideTarget_submissionId_position_key"', '"ReviewSlideTarget_id_submissionId_key"', '"ReviewComment_targetId_key"']) expect(code).toContain(`CREATE UNIQUE INDEX IF NOT EXISTS ${idx}`);
    expect(code).toMatch(/FOREIGN KEY \("targetId", "submissionId"\) REFERENCES "ReviewSlideTarget"\("id", "submissionId"\) ON DELETE CASCADE/);
    expect(code).toMatch(/"ReviewSlideTarget" ADD CONSTRAINT "ReviewSlideTarget_submissionId_fkey" FOREIGN KEY \("submissionId"\) REFERENCES "ContentSubmission"\("id"\) ON DELETE CASCADE/);
    expect(code).toMatch(/"ReviewComment" ADD CONSTRAINT "ReviewComment_submissionId_fkey" FOREIGN KEY \("submissionId"\) REFERENCES "ContentSubmission"\("id"\) ON DELETE CASCADE/);
    expect(code).not.toMatch(/FOREIGN KEY \("authorId"\)/);
  });

  it("checks position, kind and the body length", () => {
    expect(code).toContain('CHECK ("position" >= 1)');
    expect(code).toContain(`CHECK ("kind" IN ('image', 'video', 'pdf_page'))`);
    expect(code).toContain('CHECK (char_length("body") BETWEEN 1 AND 2000 AND char_length(btrim("body")) >= 1)');
  });

  it("refuses UPDATE on both tables and a direct DELETE (cascade only, trigger depth >= 2)", () => {
    for (const t of ["ReviewSlideTarget", "ReviewComment"]) {
      expect(code).toMatch(new RegExp(`CREATE TRIGGER "${t}_immutable_update"\\s+BEFORE UPDATE ON "${t}"`));
      expect(code).toMatch(new RegExp(`CREATE TRIGGER "${t}_immutable_delete"\\s+BEFORE DELETE ON "${t}"`));
      expect(code).toContain(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY`);
    }
    expect(code.match(/IF pg_trigger_depth\(\) < 2 THEN/g)).toHaveLength(2);
    expect(code.match(/ERRCODE = 'integrity_constraint_violation'/g)!.length).toBeGreaterThanOrEqual(6);
  });

  it("the only allowed comment update is the author anonymization of account deletion", () => {
    const fn = code.slice(code.indexOf('FUNCTION "ReviewComment_refuse_update"'), code.indexOf('DROP TRIGGER IF EXISTS "ReviewComment_immutable_update"'));
    expect(fn).toContain("NEW.\"authorId\" = 'deleted-user'");
    expect(fn).toContain("(to_jsonb(NEW) - 'authorId')::text = (to_jsonb(OLD) - 'authorId')::text");
  });

  it("the Prisma models match: no status, reply, edit or anchor columns", () => {
    const model = (n: string) => schema.slice(schema.indexOf(`model ${n} {`), schema.indexOf("\n}", schema.indexOf(`model ${n} {`)));
    expect(model("ReviewComment")).not.toMatch(/\b(status|replyTo|parentId|editedAt|x|y|anchor)\s/);
    expect(model("ReviewSlideTarget")).toContain("@@unique([submissionId, position])");
    expect(model("ReviewSlideTarget")).toContain("@@unique([id, submissionId])");
  });
});

const catSql = readFileSync(new URL("../../prisma/migrations/20261219120000_review_comment_categories/migration.sql", import.meta.url), "utf8");
const catCode = catSql.replace(/^--.*$/gm, "");

describe("20261219120000_review_comment_categories", () => {
  it("is additive and idempotent: one guarded column, one guarded CHECK, nothing else", () => {
    expect(catCode).toContain(`ALTER TABLE "ReviewComment" ADD COLUMN IF NOT EXISTS "categories" TEXT[] NOT NULL DEFAULT ARRAY['text_data','design']::TEXT[];`);
    expect(catCode.match(/ALTER TABLE/g)).toHaveLength(2);
    expect(catCode).toMatch(/IF NOT EXISTS \(SELECT 1 FROM pg_constraint WHERE conname = 'ReviewComment_categories_check'\)/);
    expect(catCode).not.toMatch(/\bDROP\b|\bINSERT INTO\b|\bDELETE FROM\b|\bUPDATE\b|\bCREATE (TRIGGER|OR REPLACE)\b/i);
  });

  it("the CHECK accepts exactly the three canonical arrays (>= 1, valid values, no duplicates, canonical order)", () => {
    const check = catCode.slice(catCode.indexOf("CHECK ("));
    expect(check.match(/ARRAY\[[^\]]*\]::TEXT\[\]/g)).toEqual(["ARRAY['text_data']::TEXT[]", "ARRAY['design']::TEXT[]", "ARRAY['text_data','design']::TEXT[]"]);
    expect(check).toMatch(/"categories" IN \(/);
  });

  it("documents the legacy default and does not touch the applied migration's immutability trigger", () => {
    expect(catSql).toMatch(/LEGACY DEFAULT[\s\S]*BOTH categories/);
    expect(catSql).toMatch(/ROLLBACK/);
    expect(catCode).not.toContain("ReviewComment_refuse_update");
    // the applied trigger compares every column but the author through to_jsonb, so the new column is immutable without a change
    expect(sql).toContain("(to_jsonb(NEW) - 'authorId')::text = (to_jsonb(OLD) - 'authorId')::text");
  });

  it("the Prisma model matches: a required String[] with the same default", () => {
    const model = schema.slice(schema.indexOf("model ReviewComment {"), schema.indexOf("\n}", schema.indexOf("model ReviewComment {")));
    expect(model).toMatch(/categories\s+String\[\]\s+@default\(\["text_data", "design"\]\)/);
  });
});
const fbSql = readFileSync(new URL("../../prisma/migrations/20261219140000_review_feedback_refinement/migration.sql", import.meta.url), "utf8");
const fbCode = fbSql.replace(/^--.*$/gm, "");

describe("20261219140000_review_feedback_refinement", () => {
  it("is additive and idempotent: three guarded columns on ContentSubmission, guarded CHECKs, one replaced function", () => {
    expect(fbCode).toContain(`ALTER TABLE "ContentSubmission" ADD COLUMN IF NOT EXISTS "revisionCategories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];`);
    expect(fbCode).toContain(`ALTER TABLE "ContentSubmission" ADD COLUMN IF NOT EXISTS "generalNote" TEXT;`);
    expect(fbCode).toContain(`ALTER TABLE "ContentSubmission" ADD COLUMN IF NOT EXISTS "textSuggestions" JSONB;`);
    for (const c of ["revisionCategories_check", "generalNote_check", "textSuggestions_check", "feedback_check"]) {
      expect(fbCode).toContain(`IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ContentSubmission_${c}')`);
    }
    expect(fbCode.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    expect(fbCode).not.toMatch(/\bDROP\b|\bINSERT INTO\b|\bDELETE FROM\b|\bUPDATE "|\bCREATE TRIGGER\b|\bCREATE TABLE\b/i);
    expect(fbSql).toMatch(/ROLLBACK/);
  });

  it("revisionCategories accepts exactly [], [text_data], [design], [text_data, design]", () => {
    const check = fbCode.slice(fbCode.indexOf('"ContentSubmission_revisionCategories_check" CHECK ('), fbCode.indexOf('"ContentSubmission_generalNote_check"'));
    expect(check.match(/ARRAY\[[^\]]*\]::TEXT\[\]/g)).toEqual(["ARRAY[]::TEXT[]", "ARRAY['text_data']::TEXT[]", "ARRAY['design']::TEXT[]", "ARRAY['text_data','design']::TEXT[]"]);
  });

  it("generalNote is NULL or trimmed, 1..2000 characters; textSuggestions is NULL or a non-empty { title?, text? } object of strings", () => {
    expect(fbCode).toContain(`char_length("generalNote") BETWEEN 1 AND 2000 AND "generalNote" = btrim("generalNote", E' \\t\\r\\n')`);
    expect(fbCode).toContain(`jsonb_typeof("textSuggestions") = 'object'`);
    expect(fbCode).toContain(`("textSuggestions" - ARRAY['title', 'text']::TEXT[]) = '{}'::jsonb`);
    expect(fbCode).toContain(`char_length("textSuggestions"->>'title') <= 200`);
  });

  it("every status but changes_requested carries no feedback (CHECK and guard)", () => {
    expect(fbCode).toMatch(/"status" = 'changes_requested'\s+OR \("revisionCategories" = ARRAY\[\]::TEXT\[\] AND "generalNote" IS NULL AND "textSuggestions" IS NULL\)/);
    expect(fbCode).toContain(`NEW."status" <> 'changes_requested'`);
  });

  it("the guard keeps every earlier rule and lets generalNote go with the note on account deletion only", () => {
    const guard = fbCode.slice(fbCode.indexOf('FUNCTION "ContentSubmission_guard_update"'));
    const prev = readFileSync(new URL("../../prisma/migrations/20261210100000_account_deletion_anonymize/migration.sql", import.meta.url), "utf8");
    const prevGuard = prev.slice(prev.indexOf('FUNCTION "ContentSubmission_guard_update"'), prev.indexOf("$$ LANGUAGE plpgsql;", prev.indexOf('FUNCTION "ContentSubmission_guard_update"')));
    // every snapshot-column test of the applied guard is still there
    for (const line of prevGuard.split("\n").filter((l) => /OR NEW\."/.test(l) || /OLD\."status" <> 'pending'/.test(l))) expect(guard).toContain(line.trim());
    expect(guard).toContain(`['submittedByUserId', 'reviewedByUserId', 'note', 'generalNote']`);
    expect(guard).toContain(`(NEW."generalNote" IS NOT DISTINCT FROM OLD."generalNote" OR (NEW."generalNote" IS NULL AND NEW."reviewedByUserId" = 'deleted-user'))`);
    // the categories and the suggestions are never in the exclusion list: they stay identical on anonymization
    expect(guard).not.toMatch(/'revisionCategories'|'textSuggestions'/);
  });

  it("the Prisma model matches", () => {
    const model = schema.slice(schema.indexOf("model ContentSubmission {"), schema.indexOf("\n}", schema.indexOf("model ContentSubmission {")));
    expect(model).toMatch(/revisionCategories\s+String\[\]\s+@default\(\[\]\)/);
    expect(model).toMatch(/generalNote\s+String\?/);
    expect(model).toMatch(/textSuggestions\s+Json\?/);
  });
});
