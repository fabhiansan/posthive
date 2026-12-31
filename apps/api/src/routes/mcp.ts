/**
 * Lilt MCP — HTTP/SSE connector endpoint
 *
 * Implements the MCP Streamable HTTP transport so Claude.ai custom connectors,
 * Cursor, and any HTTP-capable MCP client can drive Lilt without a local
 * binary.
 *
 * Endpoint: POST /mcp
 * Auth:     Authorization: Bearer ph_...  (same API key as REST API)
 *
 * All agent-created posts default to draft=true. Nothing publishes without
 * the user's explicit approval in the Lilt review queue.
 */

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { prisma } from "../lib/prisma.js";
import { schedulePostJob } from "../lib/queue.js";
import { withApiKey, canUseApi } from "../lib/auth/withApiKey.js";
import { isManageRole, isContentEditorRole, isDraftVisibleTo, jobVisibilityWhere, CONTENT_EDITOR_FORBIDDEN_MSG, CONTENT_ROLE_FORBIDDEN_MSG, type DraftVisibilityJob } from "../lib/auth/withAuth.js";
import { isPastQuarter, pastQuarterMessage } from "../lib/quarter.js";
import { designReference, findExternalTemplate, listExternalTemplates } from "../lib/templates.js";
import { firstSubmission } from "../lib/submitStamp.js";
import { attachUploads, lockForCopy, lockUploads, MediaUnavailable, withUploads } from "../lib/mediaDelete.js";
import { contentMediaUrls, mediaUrlList } from "../lib/mediaUrl.js";
import { CANVAS_COPY_REFUSED, CLEARED_REVIEW, POST_CHANGED, PostChanged, hasStaleReview, sameContent, withoutCanvasKeys } from "../lib/jobEditRules.js";
import { isCanvasJob } from "../runner/submissionMedia.js";
import { approvePost } from "../lib/approvePost.js";
import { isRefusal } from "../lib/canvasHttp.js";
import { APPROVAL_DISABLED_MESSAGE, hasValidPublishBinding } from "../lib/canvasApproval.js";
import { canvasDesignMetadataProblem, isCanvasDesignUploadPath } from "../lib/designImage.js";
import { deletionRows, notify } from "../lib/notifications.js";
import { editEntry, logActivity } from "../lib/postActivity.js";
import { deleteRevisionStudioForPosts } from "../lib/revisionStudio.js";
import { ACCOUNT_NOT_ALLOWED, accountsNotAllowed } from "../lib/accountAccess.js";
import { MAX_POST_FILES } from "../lib/plans.js";

async function withMcpGate(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const user = req.apiKeyUser!;
  if (!canUseApi(user.plan, user.planStatus)) {
    return reply.status(403).send({
      error: "MCP access requires a Pro or Team plan. Upgrade at posthive.co/billing",
    });
  }
}

// ─── Tools ────────────────────────────────────────────────────────────────────

const TOOLS = [
  {
    name: "list_accounts",
    description:
      "List all connected social media accounts for this Lilt workspace. " +
      "Returns account IDs, platforms, and display names. Use these IDs when creating posts.",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
    outputSchema: {
      type: "object" as const,
      properties: {
        accounts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id:          { type: "string" },
              platform:    { type: "string" },
              displayName: { type: "string" },
              avatarUrl:   { type: ["string", "null"] },
              createdAt:   { type: "string" },
            },
          },
        },
      },
    },
    annotations: { title: "List Accounts", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "create_post",
    description:
      "Create a post in Lilt. " +
      "BY DEFAULT posts are saved as DRAFTS and require manual approval in the Lilt review queue before anything is published. " +
      "Nothing is published automatically unless schedule_directly is explicitly set to true with a future scheduled_time. " +
      "Use list_accounts to get valid account IDs before calling this tool.",
    inputSchema: {
      type: "object" as const,
      properties: {
        content: { type: "string", description: "The post text content." },
        account_ids: {
          type: "array",
          items: { type: "string" },
          description: "Array of account IDs. Use list_accounts to get IDs.",
        },
        media_urls: {
          type: "array",
          items: { type: "string" },
          description: "Array of already-uploaded media URLs (images or video). Upload via POST /api/v1/upload first to get URLs.",
        },
        media_type: {
          type: "string",
          enum: ["post", "reel", "story"],
          description: "Instagram media type. 'post' = feed image/carousel, 'reel' = video reel, 'story' = story. Only relevant for Instagram accounts.",
        },
        youtube_type: {
          type: "string",
          enum: ["short", "video"],
          description: "YouTube video type. 'short' = YouTube Short (vertical, ≤60s), 'video' = standard upload. Only relevant for YouTube accounts.",
        },
        first_comment: { type: "string", description: "Optional first comment to fire after the post goes live." },
        scheduled_time: {
          type: "string",
          description: "ISO 8601 datetime for publish time. Required when schedule_directly is true.",
        },
        schedule_directly: {
          type: "boolean",
          description:
            "When true, post is scheduled directly and publishes at scheduled_time without manual approval. " +
            "Requires scheduled_time. Defaults to false (saves as draft).",
        },
        per_account: {
          type: "object",
          description: "Per-account content overrides. Keys are account IDs.",
          additionalProperties: {
            type: "object",
            properties: { text: { type: "string" }, commentText: { type: "string" } },
          },
        },
        dry_run: { type: "boolean", description: "Full pipeline test without real API calls." },
        repeat_interval: {
          type: "string",
          enum: ["daily", "weekly", "monthly"],
          description: "Repeat this post automatically after each successful publish. Spawns the next occurrence at the same time.",
        },
        repeat_ends_at: {
          type: "string",
          description: "ISO 8601 datetime after which no more repeat occurrences are created. Omit for indefinite repeating.",
        },
      },
      required: ["content", "account_ids"],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        id:          { type: "string" },
        status:      { type: "string", enum: ["draft", "pending", "done", "failed"] },
        draft:       { type: "boolean" },
        scheduledFor:{ type: ["string", "null"] },
        targets:     { type: "array", items: { type: "object", properties: { id: { type: "string" }, accountId: { type: "string" }, status: { type: "string" } } } },
        _note:       { type: "string" },
      },
    },
    annotations: { title: "Create Post", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "get_post",
    description: "Get full details of a single post by ID, including per-platform publish status.",
    inputSchema: {
      type: "object" as const,
      properties: {
        post_id: { type: "string", description: "Post ID from list_scheduled_posts or create_post." },
      },
      required: ["post_id"],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        id:          { type: "string" },
        status:      { type: "string" },
        draft:       { type: "boolean" },
        scheduledFor:{ type: ["string", "null"] },
        content:     { type: "string" },
        firstComment:{ type: ["string", "null"] },
        perAccount:  { type: ["object", "null"] },
        createdAt:   { type: "string" },
        targets: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id:          { type: "string" },
              platform:    { type: "string" },
              displayName: { type: "string" },
              status:      { type: "string" },
              error:       { type: ["string", "null"] },
            },
          },
        },
      },
    },
    annotations: { title: "Get Post", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "list_scheduled_posts",
    description: "List upcoming scheduled posts and drafts in the queue.",
    inputSchema: {
      type: "object" as const,
      properties: {
        status: {
          type: "string",
          enum: ["pending", "draft", "done", "failed"],
          description: "Filter by status. Omit to return all.",
        },
        limit: { type: "number", description: "Max results (default 20, max 100)." },
      },
      required: [],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        posts: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id:          { type: "string" },
              status:      { type: "string" },
              scheduledFor:{ type: ["string", "null"] },
              draft:       { type: "boolean" },
              content:     { type: "string" },
              platforms:   { type: "array", items: { type: "string" } },
            },
          },
        },
      },
    },
    annotations: { title: "List Scheduled Posts", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "approve_draft",
    description:
      "Approve a draft post and schedule it for publishing at a specific time. " +
      "This promotes a draft to the scheduled queue — it will publish at scheduled_time without further approval needed. " +
      "Only works on posts with status 'draft'.",
    inputSchema: {
      type: "object" as const,
      properties: {
        post_id: { type: "string", description: "Post ID of the draft to approve." },
        scheduled_time: { type: "string", description: "ISO 8601 datetime when to publish. Must be in the future." },
      },
      required: ["post_id", "scheduled_time"],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        id:          { type: "string" },
        status:      { type: "string" },
        scheduledFor:{ type: "string" },
        _note:       { type: "string" },
      },
    },
    annotations: { title: "Approve Draft", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "update_post",
    description: "Update content or scheduled time of a queued or draft post. Only pending/draft posts can be updated.",
    inputSchema: {
      type: "object" as const,
      properties: {
        post_id: { type: "string", description: "Post ID from list_scheduled_posts." },
        content: { type: "string" },
        scheduled_time: { type: "string", description: "New scheduled time (ISO 8601)." },
        first_comment: { type: "string" },
        per_account: {
          type: "object",
          additionalProperties: {
            type: "object",
            properties: { text: { type: "string" }, commentText: { type: "string" } },
          },
        },
      },
      required: ["post_id"],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        id:          { type: "string" },
        status:      { type: "string" },
        scheduledFor:{ type: ["string", "null"] },
      },
    },
    annotations: { title: "Update Post", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: "duplicate_post",
    description: "Clone an existing post as a new draft. Copies content, accounts, and per-account overrides.",
    inputSchema: {
      type: "object" as const,
      properties: {
        post_id: { type: "string", description: "Post ID to duplicate." },
      },
      required: ["post_id"],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        id:          { type: "string" },
        status:      { type: "string" },
        draft:       { type: "boolean" },
        scheduledFor:{ type: "null" },
        targets:     { type: "array", items: { type: "object", properties: { id: { type: "string" }, accountId: { type: "string" }, status: { type: "string" } } } },
        _note:       { type: "string" },
      },
    },
    annotations: { title: "Duplicate Post", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "delete_post",
    description: "Delete a pending or draft post from the queue.",
    inputSchema: {
      type: "object" as const,
      properties: {
        post_id: { type: "string", description: "Post ID from list_scheduled_posts." },
      },
      required: ["post_id"],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        ok:      { type: "boolean" },
        deleted: { type: "string" },
      },
    },
    annotations: { title: "Delete Post", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
  {
    name: "list_templates",
    description:
      "List the published design templates in this Lilt workspace — one reference design per content category " +
      "(pillar + category), with a Figma file and/or link. Templates carry no caption or post media.",
    inputSchema: { type: "object" as const, properties: {}, required: [] },
    outputSchema: {
      type: "object" as const,
      properties: {
        templates: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id:           { type: "string" },
              name:         { type: "string" },
              pillar:       { type: ["string", "null"] },
              category:     { type: "string" },
              linkUrl:      { type: ["string", "null"] },
              previewUrl:   { type: ["string", "null"] },
              createdAt:    { type: "string" },
              updatedAt:    { type: "string" },
            },
          },
        },
      },
    },
    annotations: { title: "List Templates", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "create_from_template",
    description:
      "Create a draft post for a template's content type: the post gets the template's pillar and category, " +
      "and the template's design file/link is returned as a reference. Design files are never attached to the post. " +
      "Use list_templates to get template IDs.",
    inputSchema: {
      type: "object" as const,
      properties: {
        template_id: { type: "string", description: "Template ID from list_templates." },
        account_ids: {
          type: "array",
          items: { type: "string" },
          description: "Account IDs to post to. Use list_accounts to get IDs.",
        },
        content_override: { type: "string", description: "The post caption. Required when schedule_directly is true." },
        first_comment_override: { type: "string", description: "First comment for the post." },
        schedule_directly: {
          type: "boolean",
          description: "When true, schedule immediately instead of saving as draft. Requires scheduled_time and content_override.",
        },
        scheduled_time: { type: "string", description: "ISO 8601 publish time. Required when schedule_directly is true." },
      },
      required: ["template_id", "account_ids"],
    },
    outputSchema: {
      type: "object" as const,
      properties: {
        id:           { type: "string" },
        status:       { type: "string" },
        draft:        { type: "boolean" },
        scheduledFor: { type: ["string", "null"] },
        templateUsed: { type: "string" },
        pillar:       { type: ["string", "null"] },
        category:     { type: "string" },
        designReference: {
          type: "object",
          properties: {
            linkUrl:    { type: ["string", "null"] },
            previewUrl: { type: ["string", "null"] },
          },
        },
        targets:      { type: "array", items: { type: "object", properties: { id: { type: "string" }, accountId: { type: "string" }, status: { type: "string" } } } },
        _note:        { type: "string" },
      },
    },
    annotations: { title: "Create from Template", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
];

// ─── Tool handler ─────────────────────────────────────────────────────────────

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

/** Exported for the tests of who may do what; the HTTP routes below are the only caller. */
export async function handleTool(
  name: string,
  args: Record<string, unknown>,
  userId: string,
  workspaceId: string,
  ctx: { role: string | null; approvalRequired: boolean }
) {
  // Design-approval gate — member API keys in approval-enabled workspaces
  // cannot schedule directly or approve drafts; everything goes to review.
  const forcedDraft = !isManageRole(ctx.role) && ctx.approvalRequired;
  // Draft visibility — admins/designers see others' drafts only when in review
  const visibleWhere = jobVisibilityWhere(ctx.role, userId, ctx.approvalRequired);

  switch (name) {
    case "list_accounts": {
      const accounts = await prisma.account.findMany({
        where: { workspaceId },
        select: { id: true, platform: true, displayName: true, avatarUrl: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      });
      return ok({ accounts });
    }

    case "create_post": {
      // Content creation is Admin + Marketing (designer is read-only)
      if (!isContentEditorRole(ctx.role, ctx.approvalRequired)) throw new Error(CONTENT_EDITOR_FORBIDDEN_MSG);
      const scheduleDirectly = args.schedule_directly === true;
      const scheduledTimeStr = args.scheduled_time as string | undefined;

      if (scheduleDirectly && !scheduledTimeStr) {
        throw new Error("scheduled_time is required when schedule_directly is true");
      }

      let scheduledFor: Date;
      if (scheduleDirectly && scheduledTimeStr) {
        scheduledFor = new Date(scheduledTimeStr);
        if (isNaN(scheduledFor.getTime()) || scheduledFor <= new Date()) {
          throw new Error("scheduled_time must be a future ISO date string");
        }
      } else {
        scheduledFor = new Date(0);
      }

      const accountIds = args.account_ids as string[];
      const accounts = await prisma.account.findMany({
        where: { id: { in: accountIds }, workspaceId },
        select: { id: true },
      });
      if (accounts.length !== accountIds.length) {
        throw new Error("One or more account_ids are invalid or do not belong to your workspace");
      }
      if ((await accountsNotAllowed(userId, workspaceId, accountIds)).length > 0) throw new Error(ACCOUNT_NOT_ALLOWED.error);

      const isDraft = !scheduleDirectly || forcedDraft;
      // Only files uploaded through POST /api/v1/upload by this key's owner may be attached (the tool says so); a failure here is thrown and
      // the wrapper below turns it into the tool's error text
      const mediaUrls = args.media_urls === undefined ? [] : mediaUrlList(args.media_urls);
      if (mediaUrls === null || mediaUrls.length > MAX_POST_FILES) throw new Error(`media_urls must be an array of at most ${MAX_POST_FILES} uploaded file URLs`);
      const metadataProblem = canvasDesignMetadataProblem({ mediaUrls });
      if (metadataProblem) throw new Error(metadataProblem);
      const contentPayload = JSON.stringify({
        text: args.content,
        mediaUrls,
        ...(args.media_type ? { mediaType: args.media_type } : {}),
        ...(args.youtube_type ? { youtubeType: args.youtube_type } : {}),
        ...(args.per_account ? { perAccount: args.per_account } : {}),
      });

      // locked, checked (an upload of this key's owner that still exists) and CLAIMED in the transaction that stores the post: before this, a
      // picture attached through MCP was never claimed and the 24 h orphan cleaner deleted it from under the post
      const job = await withUploads(mediaUrls, (tx) => attachUploads(tx, mediaUrls, { userId }), (db) => db.postJob.create({
        data: {
          userId,
          workspaceId,
          scheduledFor,
          status: isDraft ? "draft" : "pending",
          approvalStatus: forcedDraft ? "pending" : null,
          ...(forcedDraft ? firstSubmission(userId) : {}),
          content: contentPayload,
          commentText: (args.first_comment as string | undefined) ?? null,
          dryRun: args.dry_run === true,
          repeatInterval: (args.repeat_interval as string | undefined) ?? null,
          repeatEndsAt: args.repeat_ends_at ? new Date(args.repeat_ends_at as string) : null,
          targets: { create: accountIds.map((accountId) => ({ accountId })) },
        },
        include: { targets: { select: { id: true, accountId: true, status: true } } },
      }));

      if (!isDraft) await schedulePostJob(job.id, scheduledFor);
      await logActivity({ workspaceId, postJobId: job.id, actorId: userId, entries: [{ action: "created" }] });

      return ok({
        id: job.id,
        status: job.status,
        draft: isDraft,
        pendingReview: forcedDraft,
        scheduledFor: isDraft ? null : job.scheduledFor,
        targets: job.targets,
        _note: isDraft
          ? forcedDraft
            ? "Post saved as DRAFT awaiting review. Workspace approval is required — a designer must promote it before it publishes."
            : "Post saved as DRAFT. Open Lilt → Posts to review and schedule, or use approve_draft to schedule it now."
          : "Post scheduled — will publish at scheduled_time.",
      });
    }

    case "get_post": {
      const postId = args.post_id as string;
      const job = await prisma.postJob.findUnique({
        where: { id: postId },
        include: {
          targets: {
            select: {
              id: true,
              status: true,
              error: true,
              account: { select: { platform: true, displayName: true } },
            },
          },
        },
      });
      if (!job || job.workspaceId !== workspaceId) throw new Error("Post not found");
      if (!isDraftVisibleTo(ctx.role, userId, job as DraftVisibilityJob, ctx.approvalRequired)) throw new Error("Post not found");

      const parsed = (() => { try { return JSON.parse(job.content) as Record<string, unknown>; } catch { return {}; } })();
      return ok({
        id: job.id,
        status: job.status,
        draft: job.status === "draft",
        scheduledFor: job.status === "draft" ? null : job.scheduledFor,
        content: (parsed.text as string) ?? "",
        firstComment: job.commentText,
        perAccount: parsed.perAccount ?? null,
        createdAt: job.createdAt,
        targets: job.targets.map((t) => ({
          id: t.id,
          platform: t.account.platform,
          displayName: t.account.displayName,
          status: t.status,
          error: t.error ?? null,
        })),
      });
    }

    case "list_scheduled_posts": {
      const status = args.status as string | undefined;
      const take = Math.min(Number(args.limit ?? 20), 100);
      const jobs = await prisma.postJob.findMany({
        where: {
          workspaceId,
          ...(status ? { status } : {}),
          ...(visibleWhere.OR ? { AND: [{ OR: visibleWhere.OR }] } : {}),
        },
        orderBy: { scheduledFor: "desc" },
        take,
        include: {
          targets: {
            select: {
              id: true, status: true,
              account: { select: { platform: true, displayName: true } },
            },
          },
        },
      });
      return ok({
        posts: jobs.map((j) => ({
          id: j.id,
          status: j.status,
          scheduledFor: j.status === "draft" ? null : j.scheduledFor,
          draft: j.status === "draft",
          content: (() => { try { return (JSON.parse(j.content) as { text?: string }).text ?? ""; } catch { return ""; } })(),
          platforms: j.targets.map((t) => t.account.platform),
          targets: j.targets,
        })),
      });
    }

    case "approve_draft": {
      const postId = args.post_id as string;
      const scheduledTimeStr = args.scheduled_time as string;

      const scheduledFor = new Date(scheduledTimeStr);
      if (isNaN(scheduledFor.getTime()) || scheduledFor <= new Date()) {
        throw new Error("scheduled_time must be a future ISO date string");
      }

      if (forcedDraft) {
        throw new Error("Approval required — only workspace owners and admins can approve drafts in this workspace.");
      }

      const job = await prisma.postJob.findUnique({ where: { id: postId }, select: { workspaceId: true, status: true, userId: true } });
      if (!job || job.workspaceId !== workspaceId) throw new Error("Post not found");
      if (job.status !== "draft") {
        throw new Error(`Post status is '${job.status}' — only drafts can be approved`);
      }
      if (!isManageRole(ctx.role) && job.userId !== userId) {
        throw new Error("You can only approve your own drafts.");
      }
      // The same approval the app runs (visibility, design request, plan, design/channel fit, the exact pending submission bound with
      // the draft -> pending change); the caller never names a submission
      const result = await approvePost(userId, workspaceId, ctx.role, ctx.approvalRequired, postId, scheduledFor);
      if (isRefusal(result)) throw new Error(result.body.error);
      const updated = result.job as { id: string; status: string; scheduledFor: Date | null };

      return ok({
        id: updated.id,
        status: updated.status,
        scheduledFor: updated.scheduledFor,
        ...(result.queued ? {} : { queued: false }),
        _note: result.queued
          ? "Draft approved and scheduled. It will publish at the specified time."
          : "Draft approved, but it could not be queued right now. It will be queued again automatically.",
      });
    }

    case "update_post": {
      const postId = args.post_id as string;
      const job = await prisma.postJob.findUnique({ where: { id: postId } });
      if (!job || job.workspaceId !== workspaceId) throw new Error("Post not found");
      if (job.status !== "pending" && job.status !== "draft") {
        throw new Error(`Cannot update a post with status '${job.status}'. Only pending or draft posts can be updated.`);
      }
      // Tim Desain (and unknown roles) cannot edit content
      if (!isContentEditorRole(ctx.role, ctx.approvalRequired)) {
        throw new Error(CONTENT_EDITOR_FORBIDDEN_MSG);
      }
      // A quarter that is over: the post can be read, no longer changed (the editor and PATCH /jobs/:id say the same)
      if (isPastQuarter(job.scheduledFor)) throw new Error(pastQuarterMessage(job.scheduledFor as Date));

      // Design-approval gate — member keys may only edit their own drafts,
      // and editing resets the review when the draft was pending/rejected.
      // A draft is kept by the team (a plan is imported by one person and maintained by others), so any member may
      // edit it; a scheduled post stays with the person who made it.
      if (forcedDraft && job.status !== "draft") throw new Error("Approved posts are frozen for member keys — duplicate the post instead.");
      if (!forcedDraft && ctx.role === "member" && job.status !== "draft" && job.userId !== userId) {
        throw new Error("You can only edit your own posts.");
      }

      const existing = (() => { try { return JSON.parse(job.content) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
      const updateData: Record<string, unknown> = {};

      if (args.content !== undefined) {
        updateData.content = JSON.stringify({ ...existing, text: args.content });
      }
      if (args.per_account !== undefined) {
        const parsed = (() => { try { return JSON.parse(job.content) as Record<string, unknown>; } catch { return {} as Record<string, unknown>; } })();
        updateData.content = JSON.stringify({ ...parsed, perAccount: args.per_account });
      }
      if (args.first_comment !== undefined) updateData.commentText = args.first_comment;
      if (args.scheduled_time !== undefined) {
        const d = new Date(args.scheduled_time as string);
        if (isNaN(d.getTime()) || d <= new Date()) throw new Error("scheduled_time must be a future date");
        updateData.scheduledFor = d;
      }

      if (Object.keys(updateData).length === 0) {
        throw new Error("Provide at least one field to update");
      }

      const finalContent = (updateData.content as string | undefined) ?? job.content;
      const metadataProblem = canvasDesignMetadataProblem(finalContent);
      if (metadataProblem) throw new Error(metadataProblem);
      const publishChanged =
        (updateData.content !== undefined && !sameContent(updateData.content as string, job.content)) ||
        (updateData.commentText !== undefined && updateData.commentText !== job.commentText);
      // Approval OFF, a scheduled Canvas post: a change cannot be approved again, so it is refused; a date-only edit needs the approved submission it holds
      if (!ctx.approvalRequired && job.status === "pending" && isCanvasJob(job) && (publishChanged || !(await hasValidPublishBinding(job)))) {
        throw new Error(APPROVAL_DISABLED_MESSAGE);
      }
      const held = new Set(contentMediaUrls(job.content));
      const finalMedia = contentMediaUrls(finalContent);
      const canvasUrls = finalMedia.filter(isCanvasDesignUploadPath);
      const updated = await withUploads(
        canvasUrls.length > 0 ? finalMedia : [],
        async (tx) => {
          await attachUploads(tx, finalMedia, { userId, keep: held });
          if (canvasUrls.length > 0) {
            const rows = await lockUploads(tx, canvasUrls);
            if (canvasUrls.some((url) => !rows.has(url))) throw new MediaUnavailable();
          }
        },
        async (db) => {
          // The write carries the state this edit was checked in: someone who approved, sent or moved the post meanwhile makes it find no row
          const written = await db.postJob.updateMany({
            where: { id: postId, workspaceId, status: job.status, approvalStatus: job.approvalStatus },
            data: {
              ...updateData,
              // A real change of what gets published voids the review decision and the approved snapshot the post holds
              ...(publishChanged && hasStaleReview(job) ? CLEARED_REVIEW : {}),
            },
          });
          if (written.count !== 1) throw new PostChanged();
          return db.postJob.findUniqueOrThrow({ where: { id: postId } });
        },
      ).catch((err) => {
        if (err instanceof PostChanged) throw new Error(POST_CHANGED.error);
        throw err;
      });
      const contentOf = (json: string): Record<string, unknown> => { try { return JSON.parse(json) as Record<string, unknown>; } catch { return {}; } };
      const wasContent = contentOf(job.content);
      const nowContent = contentOf(finalContent);
      await logActivity({
        workspaceId,
        postJobId: postId,
        actorId: userId,
        entries: [editEntry({
          before: wasContent,
          after: Object.fromEntries(["text", "perAccount"].filter((k) => k in nowContent || k in wasContent).map((k) => [k, nowContent[k]])),
          scheduledFor: updateData.scheduledFor ? { from: job.scheduledFor, to: updateData.scheduledFor as Date } : undefined,
          commentText: updateData.commentText !== undefined ? { from: job.commentText, to: (updateData.commentText as string | null) || null } : undefined,
        })],
      });
      return ok({ id: updated.id, status: updated.status, scheduledFor: updated.scheduledFor });
    }

    case "duplicate_post": {
      const postId = args.post_id as string;
      // Content creation is Admin + Marketing (Tim Desain is read-only)
      if (!isContentEditorRole(ctx.role, ctx.approvalRequired)) {
        throw new Error(CONTENT_EDITOR_FORBIDDEN_MSG);
      }
      const job = await prisma.postJob.findUnique({
        where: { id: postId },
        include: { targets: { select: { accountId: true, mirrored: true } } },
      });
      if (!job || job.workspaceId !== workspaceId) throw new Error("Post not found");
      if (!isDraftVisibleTo(ctx.role, userId, job as DraftVisibilityJob, ctx.approvalRequired)) throw new Error("Post not found");
      // A Canvas design belongs to the post it was submitted for: a copy would carry none of it
      if (isCanvasJob(job)) throw new Error(CANVAS_COPY_REFUSED);
      // the copy goes to the same accounts: a person limited to some account groups cannot copy a post onto the others
      if ((await accountsNotAllowed(userId, workspaceId, job.targets.filter((t) => !t.mirrored).map((t) => t.accountId))).length > 0) throw new Error(ACCOUNT_NOT_ALLOWED.error);

      // the copy shares the source's files: locked, and the source must still exist once they are (a delete of the source may have just run)
      const duplicate = await withUploads(
        contentMediaUrls(job.content),
        (tx) => lockForCopy(tx, contentMediaUrls(job.content), async (t) => !!(await t.postJob.findFirst({ where: { id: job.id }, select: { id: true } }))),
        (db) =>
          db.postJob.create({
            data: {
              userId,
              workspaceId,
              scheduledFor: new Date(0),
              status: "draft",
              content: withoutCanvasKeys(job.content),
              commentText: job.commentText,
              dryRun: false,
              targets: { create: job.targets.filter((t) => !t.mirrored).map((t) => ({ accountId: t.accountId })) },
            },
            include: { targets: { select: { id: true, accountId: true, status: true } } },
          }),
      );

      await logActivity({ workspaceId, postJobId: duplicate.id, actorId: userId, entries: [{ action: "created" }] });
      return ok({
        id: duplicate.id,
        status: duplicate.status,
        draft: true,
        scheduledFor: null,
        targets: duplicate.targets,
        _note: "Post duplicated as a new draft. Use approve_draft to schedule it.",
      });
    }

    case "delete_post": {
      const postId = args.post_id as string;
      const job = await prisma.postJob.findUnique({ where: { id: postId }, include: { designRequest: { select: { status: true, assigneeId: true } } } });
      if (!job || job.workspaceId !== workspaceId) throw new Error("Post not found");
      if (job.status !== "pending" && job.status !== "draft") {
        throw new Error(`Cannot delete a post with status '${job.status}'. Only pending or draft posts can be deleted.`);
      }
      if (!isContentEditorRole(ctx.role, ctx.approvalRequired)) throw new Error(CONTENT_ROLE_FORBIDDEN_MSG);
      // Design-approval gate — member keys may only delete their own drafts
      if (forcedDraft && (job.userId !== userId || job.status !== "draft")) {
        throw new Error("Member API keys can only delete their own drafts.");
      }
      if (ctx.role === "member" && job.userId !== userId) {
        throw new Error("You can only delete your own posts.");
      }
      // The hidden Revision Studio design of a sent-back draft goes first (see DELETE /jobs/:id)
      if ((await deleteRevisionStudioForPosts(prisma, [postId])).size) throw new Error("This post's revision pages are part of a design review, so the post cannot be deleted.");
      await prisma.postJob.delete({ where: { id: postId } });
      await logActivity({ workspaceId, postJobId: postId, actorId: userId, entries: [{ action: "deleted" }] });
      if (isManageRole(ctx.role)) await notify(deletionRows(workspaceId, userId, job, null));
      return ok({ ok: true, deleted: postId });
    }

    case "list_templates": {
      const templates = await listExternalTemplates(workspaceId); // published Figma references only, as before
      return ok({
        templates: templates.map((t) => ({
          id: t.id,
          name: t.name,
          pillar: t.pillar,
          category: t.category,
          ...designReference(t),
          createdAt: t.createdAt,
          updatedAt: t.updatedAt,
        })),
      });
    }

    case "create_from_template": {
      if (!isContentEditorRole(ctx.role, ctx.approvalRequired)) throw new Error(CONTENT_EDITOR_FORBIDDEN_MSG);
      const templateId = args.template_id as string;
      const template = await findExternalTemplate(templateId, workspaceId);
      if (!template) throw new Error("Template not found");

      const scheduleDirectly = args.schedule_directly === true;
      const scheduledTimeStr = args.scheduled_time as string | undefined;
      const text = (args.content_override as string | undefined) ?? "";

      if (scheduleDirectly && !scheduledTimeStr) {
        throw new Error("scheduled_time is required when schedule_directly is true");
      }
      if (scheduleDirectly && !text.trim()) {
        throw new Error("content_override is required when schedule_directly is true — a template is a design reference and has no caption.");
      }

      let scheduledFor: Date;
      if (scheduleDirectly && scheduledTimeStr) {
        scheduledFor = new Date(scheduledTimeStr);
        if (isNaN(scheduledFor.getTime()) || scheduledFor <= new Date()) {
          throw new Error("scheduled_time must be a future ISO date string");
        }
      } else {
        scheduledFor = new Date(0);
      }

      const accountIds = args.account_ids as string[];
      const accounts = await prisma.account.findMany({
        where: { id: { in: accountIds }, workspaceId },
        select: { id: true },
      });
      if (accounts.length !== accountIds.length) {
        throw new Error("One or more account_ids are invalid or do not belong to your workspace");
      }
      if ((await accountsNotAllowed(userId, workspaceId, accountIds)).length > 0) throw new Error(ACCOUNT_NOT_ALLOWED.error);

      const isDraft = !scheduleDirectly || forcedDraft;
      const commentText = (args.first_comment_override as string | undefined) ?? null;

      // Only the content type comes from the template — never its design files
      const contentPayload = JSON.stringify({ text, mediaUrls: [], pillar: template.pillar, category: template.category });

      const job = await prisma.postJob.create({
        data: {
          userId,
          workspaceId,
          scheduledFor,
          status: isDraft ? "draft" : "pending",
          approvalStatus: forcedDraft ? "pending" : null,
          ...(forcedDraft ? firstSubmission(userId) : {}),
          content: contentPayload,
          commentText,
          dryRun: false,
          targets: { create: accountIds.map((accountId) => ({ accountId })) },
        },
        include: { targets: { select: { id: true, accountId: true, status: true } } },
      });

      if (!isDraft) await schedulePostJob(job.id, scheduledFor);
      await logActivity({ workspaceId, postJobId: job.id, actorId: userId, entries: [{ action: "created" }] });

      return ok({
        id: job.id,
        status: job.status,
        draft: isDraft,
        pendingReview: forcedDraft,
        scheduledFor: isDraft ? null : job.scheduledFor,
        templateUsed: template.name,
        pillar: template.pillar,
        category: template.category,
        designReference: designReference(template),
        targets: job.targets,
        _note: (isDraft
          ? forcedDraft
            ? "Post created as DRAFT awaiting review. A designer must promote it before it publishes."
            : "Post created as DRAFT. Add the caption and design, then use approve_draft to schedule it."
          : "Post created and scheduled.") +
          " The template's design file/link is a reference only; attach the finished design yourself.",
      });
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ─── Shared MCP handler ───────────────────────────────────────────────────────

async function serveMcp(req: FastifyRequest, reply: FastifyReply, userId: string, workspaceId: string) {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  // Design-approval context from the API key owner
  const approvalCtx = {
    role: req.apiKeyUser?.role ?? null,
    approvalRequired: req.apiKeyUser?.approvalRequired ?? false,
  };

  const server = new Server(
    { name: "posthive", version: "0.1.0" },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (mcpReq) => {
    const { name, arguments: args } = mcpReq.params;
    const a = (args ?? {}) as Record<string, unknown>;
    try {
      return await handleTool(name, a, userId, workspaceId, approvalCtx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text" as const, text: `Error: ${message}` }],
        isError: true,
      };
    }
  });

  // Some MCP clients (e.g. Glama health check) omit Accept header.
  // StreamableHTTPServerTransport requires application/json or text/event-stream — inject if missing.
  if (!req.raw.headers["accept"]) {
    req.raw.headers["accept"] = "application/json, text/event-stream";
  }

  reply.hijack();
  await server.connect(transport);
  await transport.handleRequest(req.raw, reply.raw, req.body);
}

// ─── Routes ───────────────────────────────────────────────────────────────────

export async function mcpRoutes(app: FastifyInstance): Promise<void> {
  // ── POST /mcp — Bearer token auth (used by Claude.ai OAuth connector) ────────
  // Unauthenticated tools/list is allowed so OpenAI's scanner bot (which doesn't
  // forward the Bearer token) can discover tools without hitting a 401.
  app.post(
    "/mcp",
    { config: { rawBody: true, rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const body = req.body as Record<string, unknown> | null;
      const method = body?.method as string | undefined;
      const hasAuth = !!req.headers.authorization;

      // Allow unauthenticated initialize + tools/list — OpenAI scanner doesn't forward Bearer tokens.
      // Scanner must complete initialize → tools/list handshake before auth gate.
      if (!hasAuth) {
        if (method === "initialize") {
          return reply.send({
            jsonrpc: "2.0",
            id: body?.id ?? null,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "posthive", version: "0.1.0" },
            },
          });
        }
        if (method === "tools/list") {
          return reply.send({
            jsonrpc: "2.0",
            id: body?.id ?? null,
            result: { tools: TOOLS },
          });
        }
      }

      await withApiKey(req, reply);
      if (reply.sent) return;
      await withMcpGate(req, reply);
      if (reply.sent) return;
      await serveMcp(req, reply, req.apiKeyUser!.id, req.apiKeyUser!.workspaceId);
    }
  );

  // ── POST /mcp/:apiKey — key-in-URL (Cursor, Claude Code, any HTTP MCP client)
  // One URL to copy-paste — no headers, no config files beyond the URL itself.
  app.post(
    "/mcp/:apiKey",
    { config: { rawBody: true, rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req: FastifyRequest, reply: FastifyReply) => {
      const { apiKey } = req.params as { apiKey: string };

      // Reuse withApiKey logic by injecting the key as a Bearer header on the raw request
      req.headers.authorization = `Bearer ${apiKey}`;
      await withApiKey(req, reply);
      if (reply.sent) return; // withApiKey already replied with 401

      await withMcpGate(req, reply);
      if (reply.sent) return;

      await serveMcp(req, reply, req.apiKeyUser!.id, req.apiKeyUser!.workspaceId);
    }
  );

  app.get("/mcp", async (_req, reply) => {
    return reply.send({
      name: "Lilt MCP",
      transport: "streamable-http",
      endpoints: {
        bearer: "POST /mcp  (Authorization: Bearer ph_...)",
        url_key: "POST /mcp/:apiKey",
      },
      docs: "https://posthive.co/docs#mcp-overview",
    });
  });

  app.get("/mcp/:apiKey", async (_req, reply) => {
    return reply.send({
      name: "Lilt MCP",
      transport: "streamable-http",
      endpoint: "POST /mcp/:apiKey",
      docs: "https://posthive.co/docs#mcp-overview",
    });
  });
}
