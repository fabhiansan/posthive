// One post from scratch (One Post API): context of accounts/templates, a chat turn (collect or revise) and Create draft.
// The routes only check who may do what and the request shape; the rules are in lib/onePost. The conversation and the
// uncreated proposal stay in the page session; only Create draft stores a PostJob, through createPostJob.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  CONTENT_EDITOR_FORBIDDEN_MSG, getUser, getWorkspaceAccess, getWorkspaceId, isContentEditorRole, isContentRole, withAuth,
} from "../lib/auth/withAuth.js";
import { userLimit } from "../lib/userRateLimit.js";
import { getAiConfig } from "../lib/ai/config.js";
import { AiProviderError, createAiProvider } from "../lib/ai/provider.js";
import { mapAiError, requestProblem } from "../lib/ai/generateText.js";
import { ONE_POST_AI_TIMEOUT_MS } from "../lib/ai/onePost.js";
import type { StorageAdapter } from "../lib/storage.js";
import { onePostChatSchema, onePostDraftBodySchema } from "../lib/onePost/core.js";
import { OnePostError, chatOnePost, createOnePostDraft, onePostContext, type AiEnv, type Env } from "../lib/onePost/service.js";

interface Caller { env: Env; canManage: boolean }

export async function onePostRoutes(app: FastifyInstance, opts: { storage: StorageAdapter }) {
  /** Who is asking, or the answer that refuses them (sent already). */
  async function caller(req: FastifyRequest, reply: FastifyReply, write: boolean): Promise<Caller | null> {
    const userId = getUser(req).id;
    let workspaceId: string | null = null;
    try {
      workspaceId = getWorkspaceId(req);
    } catch {
      /* the person has no workspace */
    }
    // Membership is re-checked here, not trusted from the header alone.
    const access = workspaceId ? await getWorkspaceAccess(userId, workspaceId) : null;
    if (!workspaceId || !access?.role) {
      reply.status(403).send({ error: "You don't have access to this workspace.", code: "WORKSPACE_FORBIDDEN" });
      return null;
    }
    if (!isContentRole(access.role)) {
      reply.status(403).send({ error: "One post from scratch is not available for your role.", code: "FORBIDDEN" });
      return null;
    }
    const canManage = isContentEditorRole(access.role, access.approvalRequired);
    if (write && !canManage) {
      reply.status(403).send({ error: CONTENT_EDITOR_FORBIDDEN_MSG, code: "FORBIDDEN" });
      return null;
    }
    return { env: { workspaceId, userId }, canManage };
  }

  /** The AI provider, or the 503 that says why there is none. */
  function ai(reply: FastifyReply, env: Env): AiEnv | null {
    const state = getAiConfig(process.env, "one_post");
    if (state.status !== "ready") {
      const disabled = state.status === "disabled";
      reply.status(503).send({
        error: disabled ? "AI drafting is currently disabled." : "AI drafting is not configured yet.",
        code: disabled ? "AI_DISABLED" : "AI_NOT_CONFIGURED",
      });
      return null;
    }
    return { ...env, ai: createAiProvider(state.config, { timeoutMs: ONE_POST_AI_TIMEOUT_MS }) };
  }

  /** Runs a handler and turns a refusal or an AI failure into its answer. Anything else is a real error (500). */
  async function guard(req: FastifyRequest, reply: FastifyReply, run: () => Promise<unknown>, status = 200) {
    try {
      return reply.status(status).send(await run());
    } catch (err) {
      if (err instanceof OnePostError) return reply.status(err.failure.status).send(err.failure.body);
      if (err instanceof AiProviderError) {
        const m = mapAiError(err);
        req.log.warn({ code: m.code }, "One post AI step failed"); // never the error object: it could carry provider text
        return reply.status(m.status).send({ error: m.error, code: m.code });
      }
      throw err;
    }
  }

  const bad = (reply: FastifyReply, error: Parameters<typeof requestProblem>[0]) =>
    reply.status(400).send({ error: requestProblem(error), code: "INVALID_REQUEST" });
  const read = { preHandler: [withAuth], config: userLimit(120) };
  const write = { preHandler: [withAuth], config: userLimit(60) };
  const heavy = { preHandler: [withAuth], config: userLimit(10) };

  app.get("/one-post/context", read, async (req, reply) => {
    const c = await caller(req, reply, false);
    if (!c) return reply;
    return guard(req, reply, () => onePostContext(c.env, { canManage: c.canManage }));
  });

  app.post("/one-post/chat", heavy, async (req, reply) => {
    const c = await caller(req, reply, true);
    if (!c) return reply;
    const b = onePostChatSchema.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    const env = ai(reply, c.env);
    if (!env) return reply;
    return guard(req, reply, () => chatOnePost(env, b.data));
  });

  app.post("/one-post/drafts", write, async (req, reply) => {
    const c = await caller(req, reply, true);
    if (!c) return reply;
    const b = onePostDraftBodySchema.safeParse(req.body);
    if (!b.success) return bad(reply, b.error);
    return guard(req, reply, () => createOnePostDraft({ ...c.env, storage: opts.storage }, b.data));
  });
}
