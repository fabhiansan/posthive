// Revision Studio (Path A direct upload): the pictures of a rejected direct-upload post as Canvas pages, one image per page, so the
// Studio can open them next to the admin's comments. Pure helpers: the route owns assets, the database and who may do what.
import { createHash } from "node:crypto";
import { LIMITS, MAX_SLIDES, buildDeckManifest, buildManifest, canvasDeck, canvasDocument, type CanvasDeckJson, type CanvasDocumentJson, type DeckManifest, type FieldManifest } from "./canvas.js";
import type { Prisma, PrismaClient } from "@prisma/client";
import { isStoredUploadPath, toStoredUrl } from "./mediaUrl.js";

export const REVISION_STUDIO_UNSUPPORTED = "REVISION_STUDIO_UNSUPPORTED";

/** The pictures cannot become Canvas pages (the route answers 422 with this message). */
export class RevisionStudioUnsupported extends Error {}

const IMAGE_FILE = /\.(png|jpe?g)$/i;

/** Why these addresses cannot open in the Studio, or null. Only uploaded PNG/JPG files, 1 to 20 of them (videos, PDFs and outside links never). */
export function revisionMediaProblem(urls: unknown): string | null {
  if (!Array.isArray(urls) || urls.length === 0) return "This post has no pictures to open in the Studio.";
  if (urls.length > MAX_SLIDES) return `The Studio opens up to ${MAX_SLIDES} pages; this post has ${urls.length} files.`;
  if (!urls.every((u) => isStoredUploadPath(u) && IMAGE_FILE.test(u))) return "Only PNG or JPG files uploaded to this post can be opened in the Studio.";
  return null;
}

/** sha256 of the ordered addresses: the identity of "the pictures the pages were built from". */
export const mediaHash = (urls: readonly string[]): string => createHash("sha256").update(JSON.stringify(urls)).digest("hex");

export const sameUrls = (a: unknown, b: readonly string[]): boolean => Array.isArray(a) && a.length === b.length && a.every((u, i) => u === b[i]);

export interface PageAsset {
  assetId: string;
  width: number;
  height: number;
}

export interface RevisionArt {
  /** v1 document for one picture, v2 deck for 2 to 20. */
  art: CanvasDocumentJson | CanvasDeckJson;
  manifest: FieldManifest | DeckManifest;
  slideIds: string[];
}

/**
 * One full-page image per picture, in order (a repeated picture is its own page). Same size everywhere: the pages are the
 * pictures' own size, and when they differ one artboard (the widest by the tallest, at most 8192) holds each picture "contain"ed.
 * Each page image is a normal editable Image Layer so Marketing can replace it in the Studio; without a Marketing binding it is
 * not a Photo field. Its frame stays the full page.
 */
export function buildRevisionArt(pages: readonly PageAsset[]): RevisionArt {
  if (pages.length === 0 || pages.length > MAX_SLIDES) throw new RevisionStudioUnsupported(`The Studio opens 1 to ${MAX_SLIDES} pages.`);
  const width = Math.min(LIMITS.side.max, Math.max(...pages.map((p) => p.width)));
  const height = Math.min(LIMITS.side.max, Math.max(...pages.map((p) => p.height)));
  const slides = pages.map((p, i): CanvasDocumentJson => ({
    schemaVersion: 1,
    width,
    height,
    background: { color: "#FFFFFF" },
    nodes: [{ id: "page-image", name: `Page ${i + 1}`, parentId: null, x: 0, y: 0, width, height, rotation: 0, opacity: 1, visible: true, type: "image", permission: "image", assetId: p.assetId, fit: "contain" }],
  }));
  if (slides.length === 1) {
    const doc = canvasDocument.safeParse(slides[0]);
    if (!doc.success) throw new RevisionStudioUnsupported("These pictures cannot be opened in the Studio.");
    return { art: doc.data, manifest: buildManifest(doc.data).manifest, slideIds: ["slide-1"] };
  }
  const deck = canvasDeck.safeParse({ schemaVersion: 2, format: "carousel", slides, slideIds: slides.map((_, i) => `slide-${i + 1}`) });
  if (!deck.success) throw new RevisionStudioUnsupported("These pictures cannot be opened in the Studio.");
  return { art: deck.data, manifest: buildDeckManifest(deck.data).manifest, slideIds: deck.data.slideIds };
}

/**
 * Review target id -> Studio slide id, by position order (a direct upload's targets carry no slide key). A comment is mapped only when
 * its target's picture IS the picture the page at that position was built from (`pageUrls`): a replaced, reordered or dropped picture
 * is left out, so its comment shows as unmapped instead of pointing at the wrong page. Targets past the last page are left out too.
 */
export function slideByTarget(
  targetsByPosition: readonly { id: string; mediaUrl: string }[],
  slideIds: readonly string[],
  pageUrls: readonly string[],
): Record<string, string> {
  const map: Record<string, string> = {};
  targetsByPosition.forEach((t, i) => {
    if (i < slideIds.length && i < pageUrls.length && toStoredUrl(t.mediaUrl) === toStoredUrl(pageUrls[i])) map[t.id] = slideIds[i];
  });
  return map;
}

type Db = Pick<Prisma.TransactionClient, "revisionStudioLink" | "designSubmission" | "design">;

/**
 * Removes the hidden Revision Studio rows of the links matching `where` (a post, a person, a stale link): the instance first (its link
 * goes with it), then the hidden base, whose revisions go with it. Call BEFORE the post is deleted: the post's cascade would otherwise
 * delete only the link and leave the hidden base and instance visible in the designer's list and in My designs.
 * An instance that has a Canvas submission cannot be hard-deleted (NO ACTION foreign key) and its base is pinned by that submission: it
 * is archived, its link is kept (so the base stays hidden) and the post ids are returned, for the caller to refuse the delete.
 * Never touches DesignAsset rows or files (they are shared, and owned by the upload clean-up).
 */
export async function removeRevisionStudio(db: Db, where: Prisma.RevisionStudioLinkWhereInput): Promise<Set<string>> {
  const pinnedPosts = new Set<string>();
  // Pages of 500 by id: a pinned link stays and still matches `where`, so the loop moves past it instead of reading it again.
  for (let after = ""; ; ) {
    const links = await db.revisionStudioLink.findMany({ where: { AND: [where, { id: { gt: after } }] }, orderBy: { id: "asc" }, select: { id: true, instanceId: true, baseDesignId: true, postJobId: true }, take: 500 });
    if (links.length === 0) return pinnedPosts;
    after = links[links.length - 1].id;
    await removeLinks(db, links, pinnedPosts);
  }
}

async function removeLinks(db: Db, links: { instanceId: string; baseDesignId: string; postJobId: string }[], pinnedPosts: Set<string>): Promise<void> {
  const submitted = new Set((await db.designSubmission.findMany({ where: { instanceId: { in: links.map((l) => l.instanceId) } }, select: { instanceId: true } })).map((s) => s.instanceId));
  const pinned = links.filter((l) => submitted.has(l.instanceId));
  const free = links.filter((l) => !submitted.has(l.instanceId));
  if (pinned.length) {
    await db.design.updateMany({ where: { id: { in: pinned.map((l) => l.instanceId) }, archivedAt: null }, data: { archivedAt: new Date() } });
    for (const l of pinned) pinnedPosts.add(l.postJobId);
  }
  if (free.length) {
    await db.design.deleteMany({ where: { id: { in: free.map((l) => l.instanceId) }, kind: "instance" } }); // the link cascades
    await db.design.deleteMany({ where: { id: { in: free.map((l) => l.baseDesignId) }, kind: "template" } }); // its revisions cascade
  }
}

/** `removeRevisionStudio` for the links matching `where`, in ONE transaction when `db` is a client (a half-removed pair would leave a visible base). */
export async function deleteRevisionStudio(db: Db | (Db & Pick<PrismaClient, "$transaction">), where: Prisma.RevisionStudioLinkWhereInput): Promise<Set<string>> {
  return "$transaction" in db ? db.$transaction((tx) => removeRevisionStudio(tx, where), { timeout: 30_000 }) : removeRevisionStudio(db, where);
}

/** The same for these posts (call before deleting them). The returned ids are posts whose pages a Canvas submission pins: keep those posts. */
export async function deleteRevisionStudioForPosts(db: Db | (Db & Pick<PrismaClient, "$transaction">), postIds: readonly string[]): Promise<Set<string>> {
  return postIds.length === 0 ? new Set() : deleteRevisionStudio(db, { postJobId: { in: [...postIds] } });
}
