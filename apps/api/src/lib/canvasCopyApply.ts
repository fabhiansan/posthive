// Generate Design, the database side shared by the Generate route and the Canvas save: the post a design is linked to, and the pages
// of the instance's pinned revision. Nothing here writes. Every refusal is a status and a body, so a route can send it as it is.
import type { Prisma, PrismaClient } from "@prisma/client";
import { buildDeckManifest, deckManifestSchema, isCanvasDeck, validateInstanceDeck, validateInstanceOverrides, type CanvasDeckJson, type CopyApply, type InstanceOverrides } from "./canvas.js";
import { applyCopyEdits, applyPhotoEdits, buildCopyMapping, checkInstanceSlides, planCopyApply, planPhotoApply, type CopyMapping, type CopyPage, type CopyProblem } from "./canvasCopywriting.js";
import { canvasInstanceIdOf } from "./canvasInstanceId.js";
import { contentFields } from "./canvasSnapshot.js";
import { copywritingVersion, parseStoredCopywriting, readPostFormat, type PostCopywriting, type PostFormat } from "./copywriting.js";
import { canEditJob } from "./jobEditRules.js";
import { eligiblePhotos, supportingAssetsVersion, type SupportingAsset } from "./supportingAssets.js";
import { isDraftVisibleTo } from "./auth/withAuth.js";

export interface CopyRefusal {
  status: number;
  body: { error: string; code: string; problems?: CopyProblem[] };
}
const refuse = (status: number, code: string, error: string, problems?: CopyProblem[]): { ok: false; refusal: CopyRefusal } => ({ ok: false, refusal: { status, body: { error, code, ...(problems ? { problems } : {}) } } });

export interface LinkedPost {
  copywriting: PostCopywriting;
  version: string;
  /** The post's persisted format: it decides which saved Copywriting slides are active. */
  format: PostFormat;
  /** The post's PNG/JPG supporting assets stored by the app, in the order sent (a legacy PDF is not a photo). */
  photos: SupportingAsset[];
  /** A fingerprint of `photos`: a candidate made from another list is stale. */
  supportingAssetsVersion: string;
  /** The post's own title and caption, as saved (data for the Assistant chat; "" when none). */
  title: string;
  caption: string;
}

const FORMAT_WORD = { single: "a single image", carousel: "a carousel" } as const;

/**
 * The post a design is for, read fresh: in this workspace, visible to the person, still editable by them, and linked to THIS design
 * (`content.canvasInstanceId`, exactly). Its saved Copywriting is read fail-closed: a damaged value is refused, never guessed at.
 * Its persisted `content.format` must be present and equal the design's (`designFormat`): a single post never fills a carousel
 * template, and a carousel post never a single one (422 `FORMAT_MISMATCH`); a missing or invalid format is 422 `POST_FORMAT_INVALID`.
 */
export async function loadLinkedPost(
  db: Pick<PrismaClient, "postJob">,
  who: { workspaceId: string; userId: string; role: string | null; approvalRequired: boolean },
  postId: string,
  instanceId: string,
  designFormat: PostFormat,
): Promise<({ ok: true } & LinkedPost) | { ok: false; refusal: CopyRefusal }> {
  const post = await db.postJob.findFirst({ where: { id: postId, workspaceId: who.workspaceId }, select: { id: true, status: true, approvalStatus: true, userId: true, scheduledFor: true, content: true } });
  if (!post || !isDraftVisibleTo(who.role, who.userId, post, who.approvalRequired)) return refuse(404, "POST_NOT_FOUND", "Post not found.");
  const content = contentFields(post.content);
  if (canvasInstanceIdOf(content.canvasInstanceId) !== instanceId) return refuse(409, "POST_NOT_LINKED", "This design is not the one linked to this post.");
  const editable = canEditJob(who.role, post, who.approvalRequired);
  if (!editable.ok) return refuse(editable.status, editable.code ?? "FORBIDDEN", editable.error);
  const copy = parseStoredCopywriting(content.copywriting);
  if (!copy.ok) return refuse(422, "COPYWRITING_INVALID", copy.error);
  const format = readPostFormat(content.format);
  if (!format) return refuse(422, "POST_FORMAT_INVALID", "Choose this post's format (single image or carousel) and save the post, then try again.");
  if (format !== designFormat) {
    return refuse(422, "FORMAT_MISMATCH", `This post is ${FORMAT_WORD[format]} but the design is built from ${FORMAT_WORD[designFormat]} template. Change the post's format or start a design from a matching template.`);
  }
  const photos = eligiblePhotos(content.supportingAssets);
  return { ok: true, copywriting: copy.copywriting, version: copywritingVersion(copy.copywriting), format, photos, supportingAssetsVersion: supportingAssetsVersion(photos), title: typeof content.title === "string" ? content.title.trim() : "", caption: typeof content.text === "string" ? content.text.trim() : "" };
}

interface InstanceRow {
  document: unknown;
  baseRevision: { document: unknown; manifest: unknown } | null;
}

/** The deck an instance carries and the manifest it is checked against: the one published with it when it lines up, else rebuilt, like every save. */
export function cloneOf(row: InstanceRow): { deck: CanvasDeckJson; manifest: ReturnType<typeof buildDeckManifest>["manifest"] } | null {
  if (!isCanvasDeck(row.document)) return null;
  const deck = row.document;
  const published = deckManifestSchema.safeParse(row.baseRevision?.manifest);
  const manifest = published.success && published.data.slides.length === deck.slides.length && published.data.slideIds.every((id, i) => id === deck.slideIds[i]) ? published.data : buildDeckManifest(deck).manifest;
  return { deck, manifest };
}

/**
 * The template's pages the instance's slides must match one to one, each with what the person has changed on it. A deck is the
 * revision's pages in order; a single image, or an old carousel (one document repeated), is the revision's one document.
 */
export function instancePages(row: InstanceRow, stored: InstanceOverrides): { ok: true; pages: CopyPage[] } | { ok: false; problems: CopyProblem[] } {
  if (!row.baseRevision) throw new Error("An instance has no base revision.");
  const clone = cloneOf(row);
  const problems = checkInstanceSlides(stored, clone ? clone.deck.slides.length : stored.slides, clone ? clone.deck.slideIds : null);
  if (problems.length) return { ok: false, problems };
  const pages = clone
    ? clone.deck.slides.map((document, i) => ({ document, manifest: clone.manifest.slides[i], overrides: stored.fields[i] }))
    : stored.fields.map((overrides) => ({ document: row.baseRevision!.document, manifest: row.baseRevision!.manifest, overrides }));
  return { ok: true, pages };
}

/** The mapping of a post's saved Copywriting onto an instance, or why it cannot be made. */
export function mapInstance(row: InstanceRow, stored: InstanceOverrides, post: Pick<LinkedPost, "copywriting" | "format">): { ok: true; mapping: CopyMapping } | { ok: false; problems: CopyProblem[] } {
  const base = instancePages(row, stored);
  if (!base.ok) return base;
  return buildCopyMapping({ format: post.format, copywriting: post.copywriting, pages: base.pages });
}

export const mappingRefusal = (problems: CopyProblem[]): CopyRefusal => ({
  status: 422,
  body: { error: problems[0]?.message ?? "The Copywriting does not fit this design.", code: "COPY_MAPPING_INVALID", problems },
});

/**
 * `copyApply` of a save: the stored deck plus the text changes, and nothing else. It is checked against the post's CURRENT saved
 * Copywriting (its version must be the one the candidates were made from), the template's pages and the layers' current text. The
 * result goes through the same validation as any save, so a protected layer, a limit or a wrong kind can never get through.
 *
 * Call it INSIDE the transaction that also writes the design: it takes the post's row lock first (the post is the first lock of that
 * transaction and the design row is only locked later, by its version-guarded update; nothing locks a Design row and then a PostJob
 * row, and account deletion also goes post, then design, so there is no cycle). A save of the post's Copywriting running right now
 * holds that lock, so this waits for it to commit and then reads the NEW text: a stale candidate can never be applied.
 */
export async function resolveCopyApply(
  db: Pick<Prisma.TransactionClient, "postJob" | "designAsset" | "$queryRaw">,
  input: { who: { workspaceId: string; userId: string; role: string | null; approvalRequired: boolean }; instanceId: string; row: InstanceRow; stored: InstanceOverrides; apply: CopyApply },
): Promise<{ ok: true; overrides: InstanceOverrides } | { ok: false; refusal: CopyRefusal }> {
  await db.$queryRaw`SELECT "id" FROM "PostJob" WHERE "id" = ${input.apply.postId} AND "workspaceId" = ${input.who.workspaceId} FOR UPDATE`;
  const post = await loadLinkedPost(db, input.who, input.apply.postId, input.instanceId, input.stored.format);
  if (!post.ok) return post;
  if (post.version !== input.apply.copywritingVersion) return refuse(409, "COPYWRITING_CHANGED", "The Copywriting was saved again since these candidates were made. Generate again.");

  const mapped = mapInstance(input.row, input.stored, post);
  if (!mapped.ok) return { ok: false, refusal: mappingRefusal(mapped.problems) };
  const plan = planCopyApply(mapped.mapping, input.apply.targets);
  if (!plan.ok) return refuse(422, "COPY_APPLY_INVALID", plan.problems[0]?.message ?? "These changes do not match the design.", plan.problems);

  let next = applyCopyEdits(input.stored, plan.edits);
  const { photos } = input.apply;
  if (photos) {
    // The photos were chosen from the post's photo list as it was: another list (added, removed, reordered) makes them stale.
    if (post.supportingAssetsVersion !== input.apply.supportingAssetsVersion) return refuse(409, "SUPPORTING_ASSETS_CHANGED", "The post's photos changed since these candidates were made. Generate again.");
    const base = instancePages(input.row, input.stored);
    if (!base.ok) return { ok: false, refusal: mappingRefusal(base.problems) };
    const photoPlan = planPhotoApply(mapped.mapping, base.pages, photos);
    if (!photoPlan.ok) return refuse(422, "COPY_APPLY_INVALID", photoPlan.problems[0]?.message ?? "These photos do not match the design.", photoPlan.problems);
    // Only an asset made from one of THIS post's photos, in this workspace: never an arbitrary asset id or address.
    const to = [...new Set(photos.map((p) => p.toAssetId))];
    const owned = to.length === 0 ? 0 : await db.designAsset.count({ where: { id: { in: to }, workspaceId: input.who.workspaceId, sourceUploadUrl: { in: post.photos.map((p) => p.url) } } });
    if (owned !== to.length) return refuse(422, "COPY_APPLY_INVALID", "A photo in this request is not one of this post's photos in this workspace.");
    next = applyPhotoEdits(next, photoPlan.edits);
  }
  const clone = cloneOf(input.row);
  const checked = clone ? validateInstanceDeck(clone.deck, clone.manifest, next) : validateInstanceOverrides(input.row.baseRevision!, next);
  if (!checked.ok) return refuse(422, "COPY_APPLY_INVALID", checked.error);
  return { ok: true, overrides: checked.overrides };
}
