// A post's Content Format (single | carousel) must fit the format of the template it was made from (content.canvasTemplateId).
// Shared by PATCH /jobs/:id, submit, bulk submit and approve/schedule (lib/approvePost.ts), so an incompatible pair is never saved or sent on.
// The authoritative check runs on the transaction client, under the post's own lock, on the content as it is NOW (never a pre-transaction read).
// No template lock is taken: a template edit racing a check is the same as one made just after it (the post then holds a legacy mismatch,
// which PATCH leaves alone and submit/approve refuse), so every outcome is one a serial order could produce.
import type { prisma } from "./prisma.js";
import { readPostFormat, type PostFormat } from "./copywriting.js";
import type { Refusal } from "./canvasHttp.js";

type Db = Pick<typeof prisma, "template">;

/** A template's format as a post format; reel_cover, story, video, null or anything else puts no constraint on the post. */
export const postFormatOfTemplate = (templateFormat: unknown): PostFormat | null => readPostFormat(templateFormat);

const WORD: Record<PostFormat, string> = { single: "Single Image", carousel: "Carousel" };
export const FORMAT_MISMATCH_CODE = "FORMAT_MISMATCH";
const mismatch = (post: PostFormat, template: PostFormat): Refusal => ({
  status: 422,
  body: { error: `This post is ${WORD[post]} but its template is ${WORD[template]}. Change the Content Format or pick another template.`, code: FORMAT_MISMATCH_CODE },
});

/** Thrown inside a write transaction so everything it wrote rolls back; the route answers the refusal (or skips the post). */
export class FormatMismatch extends Error {
  constructor(readonly refusal: Refusal) { super(refusal.body.error); }
}

const templateIdOf = (c: Record<string, unknown>): string | null => (typeof c.canvasTemplateId === "string" && c.canvasTemplateId.trim() !== "" ? c.canvasTemplateId : null);

/**
 * The refusal (422 FORMAT_MISMATCH) for each post content whose format contradicts its template, else null, in the order given. ONE query for
 * the whole list, only for contents that name a template AND hold a single/carousel format. A template of another workspace, a deleted one
 * or one with no single/carousel format never blocks (older posts, Direct Upload with no template).
 */
export async function templateFormatRefusals(db: Db, workspaceId: string, contents: Array<Record<string, unknown>>): Promise<Array<Refusal | null>> {
  const checks = contents.map((c) => ({ post: readPostFormat(c.format), templateId: templateIdOf(c) }));
  const ids = [...new Set(checks.flatMap((c) => (c.post && c.templateId ? [c.templateId] : [])))];
  if (ids.length === 0) return contents.map(() => null);
  const rows = await db.template.findMany({ where: { id: { in: ids }, workspaceId }, select: { id: true, format: true } });
  const formats = new Map(rows.map((r) => [r.id, postFormatOfTemplate(r.format)]));
  return checks.map(({ post, templateId }) => {
    const template = post && templateId ? formats.get(templateId) ?? null : null;
    return post && template && post !== template ? mismatch(post, template) : null;
  });
}

/** Strict: any incompatible pair refuses. For submit and approve, which never exempt a legacy mismatch. */
export async function templateFormatRefusal(db: Db, workspaceId: string, content: Record<string, unknown>): Promise<Refusal | null> {
  return (await templateFormatRefusals(db, workspaceId, [content]))[0] ?? null;
}

/**
 * For an EDIT (PATCH): an incompatible pair is refused only when the edit makes it new, i.e. the effective format or template differs from
 * what the post stored. A post that already holds a mismatch (a template edited later, an old save) keeps it through unrelated edits and
 * can be fixed by any compatible pair; it is never moved to another incompatible one.
 */
export async function templateFormatEditRefusal(db: Db, workspaceId: string, stored: Record<string, unknown>, next: Record<string, unknown>): Promise<Refusal | null> {
  if (readPostFormat(stored.format) === readPostFormat(next.format) && templateIdOf(stored) === templateIdOf(next)) return null;
  return templateFormatRefusal(db, workspaceId, next);
}
