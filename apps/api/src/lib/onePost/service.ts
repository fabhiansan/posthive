// One post from scratch: the service behind /one-post. One Post has no database row of its own: the conversation and
// uncreated proposal live in the page session, and only "Create draft" writes a PostJob (through createPostJob).
// Every rule is checked here from the workspace's own records; nothing the client sends about accounts or templates is trusted.
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";
import { ACCOUNT_NOT_ALLOWED, accountsNotAllowed } from "../accountAccess.js";
import { pillarFor } from "../contentTypes.js";
import type { StorageAdapter } from "../storage.js";
import { AiProviderError, type AiTextProvider } from "../ai/provider.js";
import { fitCopywriting } from "../ai/assistantCopywriting.js";
import type { PostCopywriting } from "../copywriting.js";

import { buildOnePostPrompt, runOnePostStep, type OnePostChatMessage } from "../ai/onePost.js";
import { createPostJob } from "../createPostJob.js";
import { loadTemplates } from "../planQuarter/data.js";
import { PLATFORMS } from "../analyticsQuery.js";
import type { ContextTemplate } from "../planQuarter/core.js";
import {
  compatibleTemplates, refusal, snapshotTemplate, type OnePostChatInput, type OnePostDraftBody, type OnePostFailure,
  type OnePostField, type OnePostFormat, type OnePostProposalInput, type TemplateSnapshot,
} from "./core.js";

export interface Env {
  workspaceId: string;
  userId: string;
}

export interface AiEnv extends Env {
  ai: AiTextProvider;
}

export interface DraftEnv extends Env {
  storage: StorageAdapter;
}

export class OnePostError extends Error {
  constructor(readonly failure: OnePostFailure) {
    super(typeof failure.body.error === "string" ? failure.body.error : "One post request failed");
    this.name = "OnePostError";
  }
}

const fail = (status: number, code: string, error: string): never => {
  throw new OnePostError(refusal(status, code, error));
};

interface AccountSummary {
  id: string;
  platform: string;
  displayName: string;
  avatarUrl: string | null;
}

/** The workspace accounts this person may post to on the platforms the post editor supports, minus the ones outside their account groups. */
async function loadAccounts(env: Env): Promise<AccountSummary[]> {
  const rows = await prisma.account.findMany({
    where: { workspaceId: env.workspaceId, platform: { in: [...PLATFORMS] } },
    orderBy: [{ platform: "asc" }, { displayName: "asc" }, { id: "asc" }],
    take: 200,
    select: { id: true, platform: true, displayName: true, avatarUrl: true },
  });
  const blocked = new Set(await accountsNotAllowed(env.userId, env.workspaceId, rows.map((a) => a.id)));
  return rows.filter((a) => !blocked.has(a.id));
}

/** The selected accounts, checked to be in this workspace and allowed to this person. Duplicate ids are one account. */
async function selectedAccounts(env: Env, accountIds: readonly string[]): Promise<{ ids: string[]; platforms: string[] }> {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return { ids: [], platforms: [] };
  const rows = await prisma.account.findMany({
    where: { id: { in: ids }, workspaceId: env.workspaceId, platform: { in: [...PLATFORMS] } },
    select: { id: true, platform: true },
  });
  if (rows.length !== ids.length) fail(400, "INVALID_ACCOUNTS", "One or more selected accounts are not available in this workspace.");
  if ((await accountsNotAllowed(env.userId, env.workspaceId, ids)).length > 0) {
    throw new OnePostError({ status: 403, body: { ...ACCOUNT_NOT_ALLOWED } });
  }
  return { ids, platforms: [...new Set(rows.map((a) => a.platform))] };
}

export async function onePostContext(env: Env, access: { canManage: boolean }) {
  const [accounts, templates, workspace] = await Promise.all([
    loadAccounts(env),
    loadTemplates(env.workspaceId),
    prisma.workspace.findUnique({ where: { id: env.workspaceId }, select: { id: true, name: true } }),
  ]);
  return {
    canView: true,
    canManage: access.canManage,
    workspace: { id: env.workspaceId, name: workspace?.name ?? "" },
    accounts,
    templates,
  };
}

export interface OnePostProposal {
  title: string;
  pillar: string | null;
  category: string;
  format: OnePostFormat;
  caption: string;
  keyPoints: string[];
  photoSuggestions: string[];
  copywriting: PostCopywriting;
  suggestedTemplateId: string | null;
  suggestedTemplate: TemplateSnapshot | null;
}

const proposalOf = (
  p: Pick<OnePostProposalInput, "title" | "category" | "format" | "caption" | "keyPoints" | "photoSuggestions" | "copywriting">,
  template: ContextTemplate | null,
): OnePostProposal => {
  const snap = template ? snapshotTemplate(template) : null;
  return {
    title: p.title,
    pillar: pillarFor(p.category),
    category: p.category,
    format: p.format,
    caption: p.caption,
    keyPoints: p.keyPoints,
    photoSuggestions: p.photoSuggestions,
    copywriting: p.copywriting,
    suggestedTemplateId: snap?.id ?? null,
    suggestedTemplate: snap,
  };
};

export type OnePostChatResponse =
  | { status: "need_more_info"; reply: string }
  | { status: "proposed"; reply: string; proposal: OnePostProposal; preserved: OnePostField[] };

/** One chat turn: collects the brief or revises the current proposal, never creates a draft. */
export async function chatOnePost(env: AiEnv, input: OnePostChatInput): Promise<OnePostChatResponse> {
  const selected = await selectedAccounts(env, input.accountIds);
  const templates = await loadTemplates(env.workspaceId);
  const manual = new Set(input.manualFields);
  const messages: OnePostChatMessage[] = input.messages.map((m) => ({ role: m.role, content: m.content }));
  const ai = await runOnePostStep(env.ai, buildOnePostPrompt({
    messages,
    proposal: input.proposal ?? null,
    manualFields: input.manualFields,
    platforms: selected.platforms,
  }));
  if (ai.status === "need_more_info") return { status: ai.status, reply: ai.reply };

  const current = input.proposal ?? null;
  const preserved: OnePostField[] = [];
  const keep = <T>(field: OnePostField, next: T): T => {
    if (!current || !manual.has(field)) return next;
    const kept = (current as unknown as Record<string, unknown>)[field] as T;
    if (JSON.stringify(kept) !== JSON.stringify(next)) preserved.push(field);
    return kept;
  };

  const title = keep("title", ai.proposal.title);
  const category = keep("category", ai.proposal.category);
  const format = keep("format", ai.proposal.format);
  const caption = keep("caption", ai.proposal.caption);
  const keyPoints = keep("keyPoints", ai.proposal.keyPoints);
  const photoSuggestions = keep("photoSuggestions", ai.proposal.photoSuggestions);
  // The person's own Copywriting is kept as typed (a count that does not fit their format is theirs to fix before Create draft); the
  // model's is already fitted to ITS format, so it must still fit the final one (e.g. the person kept "carousel" but the model wrote one slide).
  const kept = keep("copywriting", ai.proposal.copywriting);
  const fitted = fitCopywriting(format, kept);
  if (!fitted && !(current && manual.has("copywriting"))) throw new AiProviderError("invalid_response");
  const copywriting = fitted ?? kept;

  // The server owns the suggestion (the first compatible template); the model never names one.
  const compatible = compatibleTemplates(templates, selected.platforms, category, format);
  const auto = compatible[0] ?? null;
  let chosen: ContextTemplate | null = auto;
  if (current && manual.has("suggestedTemplateId")) {
    // The person's choice is kept when it still fits (null is "No template"); a chosen template that stopped fitting is cleared, never recommended.
    const wanted = current.suggestedTemplateId;
    chosen = wanted ? compatible.find((t) => t.id === wanted) ?? null : null;
    const stale = !!wanted && !chosen;
    if (!stale && chosen?.id !== auto?.id) preserved.push("suggestedTemplateId");
  }

  return {
    status: ai.status,
    reply: ai.reply,
    proposal: proposalOf({ title, category, format, caption, keyPoints, photoSuggestions, copywriting }, chosen),
    preserved,
  };
}

/** Creates exactly ONE plain draft for all selected accounts through the shared createPostJob service. */
export async function createOnePostDraft(env: DraftEnv, body: OnePostDraftBody) {
  const selected = await selectedAccounts(env, body.accountIds);
  if (selected.ids.length === 0) fail(400, "INVALID_REQUEST", "Choose at least one account.");

  if (body.suggestedTemplateId) {
    const templates = await loadTemplates(env.workspaceId, [body.suggestedTemplateId]);
    const template = templates.find((t) => t.id === body.suggestedTemplateId);
    const fits = !!template &&
      template.category === body.category &&
      template.format === body.format &&
      selected.platforms.every((p) => template.platforms.includes(p));
    if (!fits) fail(400, "TEMPLATE_UNAVAILABLE", "The suggested template is no longer available for these accounts. Choose another template or none.");
  }

  // A single image keeps its first slide; a carousel needs 2 to 20 (a draft is never created with Copywriting its format cannot use).
  const copywriting = fitCopywriting(body.format, body.copywriting);
  if (!copywriting) fail(400, "INVALID_REQUEST", "A carousel needs 2 to 20 slides of Copywriting.");

  // Key points, photo suggestions and the template are guidance only; the PostJob stores the common post fields and the Copywriting per Slide.
  const content = {
    title: body.title,
    text: body.caption,
    pillar: pillarFor(body.category),
    category: body.category,
    format: body.format,
    copywriting: copywriting as PostCopywriting,
  };
  const id = newDraftId();
  let made;
  try {
    made = await createPostJob({
      id,
      userId: env.userId,
      workspaceId: env.workspaceId,
      storage: env.storage,
      body: { draft: true, accountIds: selected.ids, content },
      onCreated: (tx) => rejectDuplicate(tx, env, id, content, selected.ids),
    });
  } catch (err) {
    // A retry or a double click: the transaction rolled back, nothing was stored or logged, and the person gets the draft they already have.
    if (err instanceof DuplicateDraft) return { draft: { id: err.draftId, editUrl: `/jobs/${err.draftId}/edit` } };
    throw err;
  }
  if (!made.ok) throw new OnePostError({ status: made.status, body: made.body });
  return { draft: { id: made.job.id, editUrl: `/jobs/${made.job.id}/edit` } };
}

class DuplicateDraft extends Error {
  constructor(readonly draftId: string) {
    super("Duplicate One Post draft");
  }
}

// A One Post draft is marked by its PostJob id (no column for it): the prefix starts with "c" and has no dash so the bulk routes, which
// validate ids as cuids, accept it; 4 + 32 hex = 36 characters, inside every route's id limit. Other workflows never use it.
const ONE_POST_ID_PREFIX = "cop_";
const newDraftId = () => ONE_POST_ID_PREFIX + randomBytes(16).toString("hex");

// shortcut: this is NOT request idempotency (no client key in the schema). Only drafts created by One Post (the id prefix) of the same
// person and workspace are candidates, so a manual, Plan the Quarter, imported or duplicated draft is never returned. Within 2 minutes a
// One Post draft with the same title, caption, category, format, Copywriting and accounts counts as a retry: an identical one made ON PURPOSE in that
// window returns the first. Upgrade to a client-supplied key if that bites.
const DUPLICATE_WINDOW_MS = 2 * 60_000;

/**
 * Runs inside createPostJob's transaction, after the new row exists. A per-person advisory lock (Postgres only, like the scheduling lock)
 * makes concurrent identical requests take turns, so the second one sees the first one's committed draft and throws to roll its own row back.
 */
async function rejectDuplicate(
  tx: Prisma.TransactionClient,
  env: Env,
  newId: string,
  content: { title: string; text: string; category: string; format: string; copywriting: PostCopywriting },
  accountIds: readonly string[],
): Promise<void> {
  if (!process.env.DATABASE_URL?.startsWith("file:")) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`one-post:${env.workspaceId}:${env.userId}`}))`;
  }
  const recent = await tx.postJob.findMany({
    where: {
      workspaceId: env.workspaceId, userId: env.userId, status: "draft", id: { startsWith: ONE_POST_ID_PREFIX, not: newId },
      createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
    },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: { id: true, content: true, targets: { select: { accountId: true } } },
  });
  const wanted = [...accountIds].sort().join(",");
  const same = recent.find((p) => {
    if (p.targets.map((t) => t.accountId).sort().join(",") !== wanted) return false;
    try {
      const c = JSON.parse(p.content) as Record<string, unknown>;
      return c.title === content.title && c.text === content.text && c.category === content.category && c.format === content.format &&
        JSON.stringify(c.copywriting) === JSON.stringify(content.copywriting);
    } catch {
      return false;
    }
  });
  if (same) throw new DuplicateDraft(same.id);
}