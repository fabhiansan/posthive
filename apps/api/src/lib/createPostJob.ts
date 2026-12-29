// The creation of a post (POST /jobs): validation, account access, media, plan limits and the transaction that stores it.
// Shared by the route and by Plan the Quarter (lib/planQuarter), so a draft made from a plan item passes the SAME rules as one made
// in the editor. It answers a refusal as data ({ status, body }); the caller decides how to send it. The caller owns the role check.
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./prisma.js";
import { getWorkspaceAccess, isManageRole } from "./auth/withAuth.js";
import { enforcePlan } from "./enforcePlan.js";
import { MAX_POST_FILES, getPlan } from "./plans.js";
import type { StorageAdapter } from "./storage.js";
import { schedulePostJob } from "./queue.js";
import { attachUploads, mediaProblem } from "./mediaDelete.js";
import { mediaUrlList, toStoredUrl } from "./mediaUrl.js";
import { normalizeVideoPosters } from "./videoPosters.js";
import { CATEGORIES, PILLARS, pillarFor, type Category, type Pillar } from "./contentTypes.js";
import { safeLink } from "./contentList.js";
import { LIMITS } from "./canvas.js";
import { isRefusal } from "./canvasHttp.js";
import { resolveDesigns } from "./canvasDesigns.js";
import { canvasDesignMetadataProblem } from "./designImage.js";
import { ACCOUNT_NOT_ALLOWED, accountsNotAllowed } from "./accountAccess.js";
import { logActivity } from "./postActivity.js";
import { postCopywritingSchema } from "./copywriting.js";
import { newSupportingAssetsSchema } from "./supportingAssets.js";
import { TARGET_SELECT, incompatible } from "./approvePost.js";

// The approved Canvas designs on a post (T7): only the id of the approved submission and the picture's address are read from the client.
// What is stored (and the size in bytes) comes from the server's own records, see lib/canvasDesigns.ts. It is NOT in CONTENT_KEYS: PATCH
// resolves it together with mediaUrls so that it can never name a picture the post no longer has.
// video address -> the still the web captured at upload (the bell and lists draw it); checked against mediaUrls by normalizeVideoPosters
export const videoPostersBody = z.record(z.string().max(2048), z.string().max(2048));
export const canvasDesignsBody = z.array(z.object({ submissionId: z.string().regex(LIMITS.id), mediaUrl: z.string().max(2048) })).max(10);

export const perAccountOverrideSchema = z.object({
  text: z.string().optional(),
  commentText: z.string().optional(),
});

// Content type (docs/content-types.md). The pillar always follows the category; a
// pillar alone is allowed while the category is still undecided.
type ContentType = { pillar: Pillar | null; category: Category | null };

export function contentType(pillar: Pillar | null | undefined, category: Category | null | undefined): ContentType | { error: string } {
  if (!category) return { pillar: pillar ?? null, category: null };
  const derived = pillarFor(category);
  if (pillar !== undefined && pillar !== derived) return { error: `${category} belongs to ${derived ?? "no pillar"}` };
  return { pillar: derived, category };
}

// The Figma (or any https) link to the customised design, or the copywriting / supporting-assets link; "" clears it
export const designLink = z.string().trim().max(500).refine((v) => v === "" || (v.startsWith("https://") && safeLink(v) !== null), "Use an https link");

// The editor's explicit "direct upload" marker (Path A, own media, no template): never inferred, never backfilled
export const designSourceBody = z.literal("direct_upload").optional();
export const designSourceInvalid = (error: string) => ({ error, code: "DESIGN_SOURCE_INVALID" });
export const hasMedia = (urls: unknown): boolean => Array.isArray(urls) && urls.some((u) => typeof u === "string" && u.trim() !== "");
/** A plain content object that names a template or Canvas design (a non-empty id or a non-empty canvasDesigns list). */
export const hasCanvasLink = (c: unknown): boolean => {
  if (!c || typeof c !== "object") return false;
  const o = c as Record<string, unknown>;
  return ["canvasInstanceId", "canvasTemplateId"].some((k) => typeof o[k] === "string" && (o[k] as string).trim() !== "") ||
    (Array.isArray(o.canvasDesigns) && o.canvasDesigns.length > 0);
};

export const createJobBody = z.object({
  scheduledFor: z.string().datetime().optional(),
  draft: z.boolean().default(false),
  content: z.object({
    text: z.string().default(""),
    mediaUrls: z.array(z.string()).max(MAX_POST_FILES).default([]),
    altTexts: z.array(z.string()).optional(),
    mediaType: z.enum(["post", "reel", "story"]).optional(),
    youtubeType: z.enum(["short", "video"]).optional(),
    youtubeVideoMode: z.enum(["upload", "url"]).optional(),
    youtubeVideoUrl: z.string().optional(),
    youtubeThumbnailUrl: z.string().optional(),
    locationId: z.string().optional(),
    userTags: z.array(z.string()).optional(),
    collaborators: z.array(z.string()).optional(),
    pixelfedSensitive: z.boolean().optional(),
    pixelfedVisibility: z.enum(["public", "unlisted", "private"]).optional(),
    youtubeVisibility: z.enum(["public", "unlisted", "private"]).optional(),
    youtubeTags: z.array(z.string()).optional(),
    youtubeMadeForKids: z.boolean().optional(),
    linkedinVisibility: z.enum(["PUBLIC", "CONNECTIONS"]).optional(),
    blueskyLanguage: z.string().optional(),
    blueskyContentWarning: z.string().optional(),
    perAccount: z.record(z.string().cuid(), perAccountOverrideSchema).optional(),
    title: z.string().max(200).optional(),
    pillar: z.enum(PILLARS).nullable().optional(),
    category: z.enum(CATEGORIES).nullable().optional(),
    format: z.enum(["single", "carousel"]).nullable().optional(),
    designFigmaUrl: designLink.optional(),
    canvasDesigns: canvasDesignsBody.optional(),
    videoPosters: videoPostersBody.optional(),
    designCopy: designLink.optional(),
    assetNotes: designLink.optional(),
    // Structured Copywriting (Generate Design); the legacy designCopy above is kept as it is
    copywriting: postCopywritingSchema.optional(),
    // Supporting assets (Generate Design Step 3): uploaded files kept with the post, never publish media
    supportingAssets: newSupportingAssetsSchema.optional(),
  }),
  commentText: z.string().optional(),
  designSource: designSourceBody,
  // A draft may have no account yet (the Edit Content page saves one before a channel is picked); scheduling needs one
  accountIds: z.array(z.string().cuid()).default([]),
  dryRun: z.boolean().default(false),
  repeatInterval: z.enum(["daily", "weekly", "monthly"]).optional(),
  repeatEndsAt: z.string().datetime().optional(),
});

// Design-approval gate — in team mode (the workspace has Marketing: lib/auth/teamMode.ts) non-manage
// roles (marketing members) cannot schedule directly; their posts become
// drafts awaiting review instead of entering the queue.
const needsReviewGate = async (userId: string, workspaceId: string): Promise<boolean> => {
  const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
  return !isManageRole(role) && approvalRequired;
};

export type CreateJobResult = { ok: true; job: { id: string } & Record<string, unknown> } | { ok: false; status: number; body: Record<string, unknown> };

export interface CreateJobInput {
  userId: string;
  workspaceId: string;
  /** The raw request body: the schema strips unknown keys, so the raw one is read too (direct upload must name no Canvas link). */
  body: unknown;
  storage: StorageAdapter;
  /** A caller-chosen primary key (One Post marks its drafts with a prefix, lib/onePost/service.ts); left out, the database makes the cuid. */
  id?: string;
  /** Runs inside the transaction that stores the post (a throw rolls the post back): Plan the Quarter links its item here, so a draft and its link are one write. */
  onCreated?: (tx: Prisma.TransactionClient, job: { id: string }) => Promise<void>;
}

export async function createPostJob({ userId, workspaceId, body, storage, id, onCreated }: CreateJobInput): Promise<CreateJobResult> {
  const refuse = (status: number, payload: object): CreateJobResult => ({ ok: false, status, body: payload as Record<string, unknown> });

  const parsed = createJobBody.safeParse(body);
  if (!parsed.success) return refuse(400, { error: parsed.error.flatten() });

  const { scheduledFor, draft, content, commentText, accountIds, dryRun, repeatInterval, repeatEndsAt, designSource } = parsed.data;

  if (!draft && !scheduledFor) {
    return refuse(400, { error: "scheduledFor is required when not saving as draft" });
  }
  if (!draft && accountIds.length === 0) {
    return refuse(400, { error: "Pick at least one account" });
  }
  // With approval on, Marketing never schedules a new post straight away: it goes out only after an admin approves it, and
  // Send for Approval (POST /jobs/:id/submit) is what keeps the snapshot and the Studio's files. Creating it here as "in
  // review" would leave a post in the admin's queue with neither.
  if (!draft && (await needsReviewGate(userId, workspaceId))) {
    return refuse(403, { error: "Save this post as a draft, then send it for approval. An admin schedules it.", code: "SUBMIT_REQUIRED" });
  }
  const { pillar, category, canvasDesigns: sentDesigns, ...postContent } = content;
  const type = pillar !== undefined || category !== undefined ? contentType(pillar, category) : null;
  if (type && "error" in type) return refuse(400, { error: type.error });
  // The address of an upload may arrive with the API's own origin in front (the docs show it): stored, it is always the path the upload gave
  const listed = mediaUrlList(postContent.mediaUrls ?? []);
  if (listed === null) return refuse(400, { error: "mediaUrls must be a list of addresses of at most 2048 characters", code: "INVALID_MEDIA_URL" });
  postContent.mediaUrls = listed;
  if (postContent.videoPosters) {
    const checked = normalizeVideoPosters(postContent.videoPosters, listed);
    if ("error" in checked) return refuse(400, { error: checked.error, code: "INVALID_VIDEO_POSTER" });
    if (Object.keys(checked.posters).length > 0) postContent.videoPosters = checked.posters;
    else delete postContent.videoPosters;
  }
  if (postContent.youtubeThumbnailUrl) postContent.youtubeThumbnailUrl = toStoredUrl(postContent.youtubeThumbnailUrl);
  if (postContent.youtubeVideoUrl) postContent.youtubeVideoUrl = toStoredUrl(postContent.youtubeVideoUrl);
  // Approved Canvas designs: checked on the server from its own records, and only for pictures the post really has (a subset of mediaUrls)
  const resolved = await resolveDesigns({ sent: sentDesigns ?? [], stored: [], mediaUrls: postContent.mediaUrls, userId, workspaceId, db: prisma, storage });
  if (isRefusal(resolved)) return refuse(resolved.status, resolved.body);
  // The schema strips unknown keys, so the raw body is checked too: a direct upload names no template and no Canvas design
  if (designSource === "direct_upload") {
    if (!hasMedia(postContent.mediaUrls)) return refuse(400, designSourceInvalid("A direct upload needs at least one uploaded file."));
    if (resolved.designs.length > 0 || hasCanvasLink((body as { content?: unknown } | null)?.content)) {
      return refuse(400, designSourceInvalid("A direct upload cannot be linked to a template or a Canvas design."));
    }
  }
  const storedContent = resolved.designs.length > 0 ? { ...postContent, canvasDesigns: resolved.designs } : postContent;
  const metadataProblem = canvasDesignMetadataProblem(storedContent);
  if (metadataProblem) return refuse(400, { error: metadataProblem, code: "DESIGN_METADATA_REQUIRED" });

  // Non-scheduling gates (reels, overrides, images) — no race risk, check outside tx
  if (content.mediaType === "reel" || content.mediaType === "story") {
    const reelBlocked = await enforcePlan(userId, workspaceId, "reels");
    if (reelBlocked) return refuse(402, reelBlocked);
  }
  if (content.perAccount && Object.keys(content.perAccount).length > 0) {
    const overrideBlocked = await enforcePlan(userId, workspaceId, "overrides");
    if (overrideBlocked) return refuse(402, overrideBlocked);
  }
  if (content.mediaUrls.length > 0) {
    const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { plan: true } });
    const planCfg = getPlan(ws?.plan ?? "cancelled");
    if (content.mediaUrls.length > planCfg.maxImagesPerPost) {
      return refuse(402, {
        error: `Your ${planCfg.name} plan does not allow posts with ${planCfg.maxImagesPerPost === 0 ? "files" : `more than ${planCfg.maxImagesPerPost} files`}.`,
        code: "PLAN_LIMIT",
        upgradeRequired: true,
      });
    }
  }

  // Verify accounts belong to this workspace
  const accounts = await prisma.account.findMany({
    where: { id: { in: accountIds }, workspaceId },
    select: { id: true, platform: true },
  });
  if (accounts.length !== accountIds.length) {
    return refuse(400, { error: "One or more accountIds not found" });
  }
  // A person limited to some account groups posts only to the accounts of those groups
  if ((await accountsNotAllowed(userId, workspaceId, accountIds)).length > 0) return refuse(403, ACCOUNT_NOT_ALLOWED);
  if (!draft) {
    const blocked = incompatible(storedContent, accounts.map((a) => a.platform));
    if (blocked) return refuse(blocked.status, blocked.body as Record<string, unknown>);
  }

  // Wrap plan-limit check + job creation in a transaction with an advisory lock
  // so concurrent bulk-CSV requests can't all pass the count check simultaneously.
  let planError: Awaited<ReturnType<typeof enforcePlan>> = null;
  // The pictures are locked, checked (each is an upload of this person that still exists, or the post is refused) and claimed in the
  // SAME transaction that stores the post, so a delete of the file cannot slip in between (lib/mediaDelete.ts)
  const attached = [...postContent.mediaUrls, ...Object.values(postContent.videoPosters ?? {}), ...(postContent.youtubeThumbnailUrl ? [postContent.youtubeThumbnailUrl] : [])];
  attached.push(...(postContent.supportingAssets ?? []).map((a) => a.url));
  const external = postContent.youtubeVideoUrl ? [postContent.youtubeVideoUrl] : [];
  let job;
  try {
    job = await prisma.$transaction(async (tx) => {
      await attachUploads(tx, [...attached, ...external], { userId, external });
      if (!draft) {
        // Lock per workspace — serializes concurrent scheduling requests (Postgres only)
        if (!process.env.DATABASE_URL?.startsWith("file:")) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}))`;
        }
        planError = await enforcePlan(userId, workspaceId, "scheduling", tx);
        if (planError) return null;
      }
      const created = await tx.postJob.create({
        data: {
          ...(id ? { id } : {}),
          scheduledFor: scheduledFor ? new Date(scheduledFor) : null,
          status: draft ? "draft" : "pending",
          // Pillar is derived from the category, never trusted from the client
          content: JSON.stringify(type ? { ...storedContent, ...type } : storedContent),
          commentText: commentText ?? null,
          dryRun,
          ...(designSource ? { designSource } : {}),
          userId,
          workspaceId,
          repeatInterval: repeatInterval ?? null,
          repeatEndsAt: repeatEndsAt ? new Date(repeatEndsAt) : null,
          targets: { create: accountIds.map((accountId) => ({ accountId })) },
        },
        include: { targets: { select: TARGET_SELECT } },
      });
      if (onCreated) await onCreated(tx, created);
      return created;
    }, { timeout: 30_000 });
  } catch (err) {
    const problem = mediaProblem(err);
    if (problem) return refuse(problem.status, problem.body as Record<string, unknown>);
    throw err;
  }

  if (planError) return refuse(402, planError);
  if (!job) return refuse(500, { error: "Failed to create job" });

  if (!draft) {
    await schedulePostJob(job.id, new Date(scheduledFor!));
  }
  await logActivity({ workspaceId, postJobId: job.id, actorId: userId, entries: [{ action: "created" }] });

  return { ok: true, job: job as unknown as { id: string } & Record<string, unknown> };
}
