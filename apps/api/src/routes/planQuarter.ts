// Plan the Quarter with AI (docs/ai/plan-quarter): the plan of a quarter, its items, AI revisions and the drafts made from it.
// Designer: nothing. Owner/admin/Marketing: read. Write: Marketing, and owner/admin when the workspace is not in team mode.
// The routes only check who may do what and the shape of the request; the rules are in lib/planQuarter.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  CONTENT_EDITOR_FORBIDDEN_MSG, getUser, getWorkspaceAccess, getWorkspaceId, isContentEditorRole, isContentRole, withAuth,
} from "../lib/auth/withAuth.js";
import { userLimit } from "../lib/userRateLimit.js";
import { getAiConfig } from "../lib/ai/config.js";
import { AiProviderError, createAiProvider } from "../lib/ai/provider.js";
import { mapAiError, requestProblem } from "../lib/ai/generateText.js";
import { PLAN_AI_TIMEOUT_MS } from "../lib/ai/planQuarter.js";
import type { StorageAdapter } from "../lib/storage.js";
import { itemPatchSchema, settingsPatchSchema } from "../lib/planQuarter/core.js";
import { createDrafts } from "../lib/planQuarter/drafts.js";
import {
  PlanError, applyRevision, chat, confirm, context, createPlan, findPlan, fresh, generate, listPlans, patchItem, rejectRevision,
  requestRevision, saveSettings, type AiEnv, type Env,
} from "../lib/planQuarter/service.js";

const idParam = z.object({ id: z.string().min(1).max(40) });
const itemParams = idParam.extend({ itemId: z.string().min(1).max(40) });
const revisionParams = idParam.extend({ revisionId: z.string().min(1).max(40) });
const chatBody = z.object({ message: z.string().trim().min(1).max(2000) });
const confirmBody = z.object({ settings: settingsPatchSchema.optional() }).strict().nullish();
const revisionBody = z.object({ instruction: z.string().trim().min(1).max(1000) });
const applyBody = z.object({
  resolutions: z.array(z.object({ itemId: z.string().min(1).max(40), field: z.string().min(1).max(40), resolution: z.enum(["keep", "accept_ai"]) })).max(500).default([]),
});
const draftsBody = z.object({ itemIds: z.array(z.string().min(1).max(40)).min(1).max(50) });

interface Caller { env: Env; canManage: boolean }

export async function planQuarterRoutes(app: FastifyInstance, opts: { storage: StorageAdapter }) {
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
      reply.status(403).send({ error: "Planning is not available for your role.", code: "FORBIDDEN" });
      return null;
    }
    const canManage = isContentEditorRole(access.role, access.approvalRequired);
    if (write && !canManage) {
      reply.status(403).send({ error: CONTENT_EDITOR_FORBIDDEN_MSG, code: "FORBIDDEN" });
      return null;
    }
    return { env: { workspaceId, userId, now: new Date() }, canManage };
  }

  /** The AI provider, or the 503 that says why there is none. */
  function ai(reply: FastifyReply, env: Env): AiEnv | null {
    const state = getAiConfig(process.env, "plan_quarter");
    if (state.status !== "ready") {
      const disabled = state.status === "disabled";
      reply.status(503).send({
        error: disabled ? "AI planning is currently disabled." : "AI planning is not configured yet.",
        code: disabled ? "AI_DISABLED" : "AI_NOT_CONFIGURED",
      });
      return null;
    }
    return { ...env, ai: createAiProvider(state.config, { timeoutMs: PLAN_AI_TIMEOUT_MS }) };
  }

  /** Runs a handler and turns a refusal or an AI failure into its answer. Anything else is a real error (500). */
  async function guard(req: FastifyRequest, reply: FastifyReply, run: () => Promise<unknown>, status = 200, writesItems = false) {
    try {
      return reply.status(status).send(await run());
    } catch (err) {
      if (err instanceof PlanError) return reply.status(err.refusal.status).send({ ...err.refusal.body, ...err.extra });
      if (err instanceof AiProviderError) {
        const m = { ...mapAiError(err) };
        // writing the plan's items: a half-usable answer says what to change, not the generic sentence
        if (writesItems && err.kind === "invalid_response") m.error = "The AI returned an incomplete or unusable plan answer. Try again, or lower posts per week or choose fewer platforms.";
        req.log.warn({ code: m.code }, "AI planning failed"); // never the error object: it could carry provider text
        return reply.status(m.status).send({ error: m.error, code: m.code });
      }
      throw err;
    }
  }

  const bad = (reply: FastifyReply, error: z.ZodError) => reply.status(400).send({ error: requestProblem(error), code: "INVALID_REQUEST" });
  const read = { preHandler: [withAuth], config: userLimit(120) };
  const write = { preHandler: [withAuth], config: userLimit(60) };
  const heavy = { preHandler: [withAuth], config: userLimit(10) };

  app.get("/plan-quarter/context", read, async (req, reply) => {
    const c = await caller(req, reply, false);
    if (!c) return reply;
    return guard(req, reply, () => context(c.env, { canManage: c.canManage }));
  });

  app.get("/plan-quarter/plans", read, async (req, reply) => {
    const c = await caller(req, reply, false);
    if (!c) return reply;
    return guard(req, reply, async () => ({ plans: await listPlans(c.env.workspaceId) }));
  });

  app.post("/plan-quarter/plans", write, async (req, reply) => {
    const c = await caller(req, reply, true);
    if (!c) return reply;
    return guard(req, reply, async () => ({ plan: await createPlan(c.env) }), 201);
  });

  app.get("/plan-quarter/plans/:id", read, async (req, reply) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) return bad(reply, p.error);
    const c = await caller(req, reply, false);
    if (!c) return reply;
    return guard(req, reply, async () => ({ plan: await fresh(c.env.workspaceId, p.data.id) }));
  });

  app.patch("/plan-quarter/plans/:id/settings", write, async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const b = settingsPatchSchema.safeParse(req.body ?? {});
    if (!p.success || !b.success) return bad(reply, (p.success ? b.error : p.error) as z.ZodError);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    return guard(req, reply, async () => ({ plan: await saveSettings(await findPlan(c.env.workspaceId, p.data.id), b.data) }));
  });

  app.post("/plan-quarter/plans/:id/chat", heavy, async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const b = chatBody.safeParse(req.body);
    if (!p.success || !b.success) return bad(reply, (p.success ? b.error : p.error) as z.ZodError);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    const env = ai(reply, c.env);
    if (!env) return reply;
    return guard(req, reply, async () => ({ plan: await chat(env, await findPlan(c.env.workspaceId, p.data.id), b.data.message) }));
  });

  app.post("/plan-quarter/plans/:id/confirm", heavy, async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const b = confirmBody.safeParse(req.body);
    if (!p.success || !b.success) return bad(reply, (p.success ? b.error : p.error) as z.ZodError);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    const env = ai(reply, c.env);
    if (!env) return reply;
    return guard(req, reply, async () => ({ plan: await confirm(env, await findPlan(c.env.workspaceId, p.data.id), b.data?.settings) }), 200, true);
  });

  app.post("/plan-quarter/plans/:id/generate", heavy, async (req, reply) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) return bad(reply, p.error);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    const env = ai(reply, c.env);
    if (!env) return reply;
    return guard(req, reply, async () => ({ plan: await generate(env, await findPlan(c.env.workspaceId, p.data.id)) }), 200, true);
  });

  app.patch("/plan-quarter/plans/:id/items/:itemId", write, async (req, reply) => {
    const p = itemParams.safeParse(req.params);
    const b = itemPatchSchema.safeParse(req.body);
    if (!p.success || !b.success) return bad(reply, (p.success ? b.error : p.error) as z.ZodError);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    return guard(req, reply, async () => ({ plan: await patchItem(c.env, await findPlan(c.env.workspaceId, p.data.id), p.data.itemId, b.data) }));
  });

  app.post("/plan-quarter/plans/:id/revisions", heavy, async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const b = revisionBody.safeParse(req.body);
    if (!p.success || !b.success) return bad(reply, (p.success ? b.error : p.error) as z.ZodError);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    const env = ai(reply, c.env);
    if (!env) return reply;
    return guard(req, reply, async () => requestRevision(env, await findPlan(c.env.workspaceId, p.data.id), b.data.instruction));
  });

  app.post("/plan-quarter/plans/:id/revisions/:revisionId/apply", write, async (req, reply) => {
    const p = revisionParams.safeParse(req.params);
    const b = applyBody.safeParse(req.body ?? {});
    if (!p.success || !b.success) return bad(reply, (p.success ? b.error : p.error) as z.ZodError);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    return guard(req, reply, async () => applyRevision(c.env, await findPlan(c.env.workspaceId, p.data.id), p.data.revisionId, b.data.resolutions));
  });

  app.post("/plan-quarter/plans/:id/revisions/:revisionId/reject", write, async (req, reply) => {
    const p = revisionParams.safeParse(req.params);
    if (!p.success) return bad(reply, p.error);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    return guard(req, reply, async () => rejectRevision(c.env, await findPlan(c.env.workspaceId, p.data.id), p.data.revisionId));
  });

  app.post("/plan-quarter/plans/:id/drafts", heavy, async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const b = draftsBody.safeParse(req.body);
    if (!p.success || !b.success) return bad(reply, (p.success ? b.error : p.error) as z.ZodError);
    const c = await caller(req, reply, true);
    if (!c) return reply;
    const env = ai(reply, c.env);
    if (!env) return reply;
    return guard(req, reply, async () => createDrafts({ ...env, storage: opts.storage }, await findPlan(c.env.workspaceId, p.data.id), b.data.itemIds));
  });
}
