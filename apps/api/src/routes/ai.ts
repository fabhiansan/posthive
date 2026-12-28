import type { FastifyInstance } from "fastify";
import Anthropic from "@anthropic-ai/sdk";
import { withAuth, getUser, getWorkspaceId, getWorkspaceRole } from "../lib/auth/withAuth.js";
import { prisma } from "../lib/prisma.js";
import { userLimit } from "../lib/userRateLimit.js";
import { getAiConfig } from "../lib/ai/config.js";
import { createAiProvider } from "../lib/ai/provider.js";
import { generateSuggestions, generateTextSchema, mapAiError, requestProblem } from "../lib/ai/generateText.js";
import { MARKETING_FORBIDDEN } from "../lib/ai/marketingContext.js";
import { authorizeMarketingContext, mayEditContent } from "../lib/ai/marketingAccess.js";

const ACTIONS = {
  fix_grammar:        "Fix any grammar, spelling, and punctuation errors in this social media caption. Do not use em dashes. Return only the corrected caption with no explanation.",
  concise:            "Make this social media caption shorter and more concise while keeping the core message. Do not use em dashes. Return only the revised caption with no explanation.",
  expand:             "Expand this social media caption to be more detailed and engaging. Do not use em dashes. Return only the expanded caption with no explanation.",
  rephrase:           "Rephrase this social media caption in a fresh way while keeping the same meaning. Do not use em dashes. Return only the rephrased caption with no explanation.",
  improve_structure:  "Improve the structure and flow of this social media caption to make it more readable. Do not use em dashes. Return only the improved caption with no explanation.",
  simplify:           "Simplify the language in this social media caption so it's easy to understand. Do not use em dashes. Return only the simplified caption with no explanation.",
  polish:             "Polish this social media caption to make it compelling and professional. Do not use em dashes. Return only the polished caption with no explanation.",
} as const;

type Action = keyof typeof ACTIONS;

export async function aiRoutes(app: FastifyInstance) {
  app.post("/ai/caption", {
    preHandler: [withAuth],
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
  }, async (req, reply) => {
    getUser(req); // ensures authenticated

    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return reply.status(503).send({ error: "AI features not configured" });
    }

    const { text, action } = req.body as { text?: string; action?: string };
    if (!text?.trim()) return reply.status(400).send({ error: "text is required" });
    if (!action || !(action in ACTIONS)) return reply.status(400).send({ error: "invalid action" });

    const client = new Anthropic({ apiKey });
    const message = await client.messages.create({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1024,
      messages: [
        {
          role: "user",
          content: `${ACTIONS[action as Action]}\n\nCaption:\n${text}`,
        },
      ],
    });

    const result = message.content[0];
    if (result.type !== "text") return reply.status(500).send({ error: "Unexpected response" });

    return reply.send({ text: result.text.trim() });
  });

  // Canvas Studio "Generate text": stateless, three suggestions, nothing is stored or applied.
  app.post("/ai/generate-text", { preHandler: [withAuth], config: userLimit(20) }, async (req, reply) => {
    const userId = getUser(req).id;
    let workspaceId: string | null = null;
    try {
      workspaceId = getWorkspaceId(req);
    } catch {
      /* the person has no workspace */
    }
    // Membership is re-checked here, not trusted from the header alone.
    if (!workspaceId || !(await getWorkspaceRole(userId, workspaceId))) {
      return reply.status(403).send({ error: "You don't have access to this workspace.", code: "WORKSPACE_FORBIDDEN" });
    }

    const parsed = generateTextSchema.safeParse(req.body);
    if (!parsed.success) return reply.status(400).send({ error: requestProblem(parsed.error), code: "INVALID_REQUEST" });

    const state = getAiConfig(process.env, "generate_text");
    if (state.status === "disabled") {
      return reply.status(503).send({ error: "AI text generation is currently disabled.", code: "AI_DISABLED" });
    }
    if (state.status === "not_configured") {
      return reply.status(503).send({ error: "AI text generation is not configured yet.", code: "AI_NOT_CONFIGURED" });
    }

    // Marketing context and a text selection are only for the owner of an active Marketing design: checked here, before any
    // lookup or provider call, and never from a role the client sends. A selection without its context is refused the same way.
    // The legacy `context.post` (the post's platform and caption) is the same kind of data: it needs a content editor, and no more
    // than that (it names no design). Valid `marketing` replaces it in the prompt, so it is the one that is checked then.
    const marketing = parsed.data.context?.marketing;
    const legacyPost = !marketing && parsed.data.context?.post;
    if (marketing || parsed.data.context?.selection || legacyPost) {
      const allowed = marketing
        ? await authorizeMarketingContext(userId, workspaceId, marketing)
        : !parsed.data.context?.selection && (await mayEditContent(userId, workspaceId));
      if (!allowed) {
        req.log.warn({ code: MARKETING_FORBIDDEN.code }, "AI marketing context refused"); // never the context itself
        return reply.status(403).send(MARKETING_FORBIDDEN);
      }
    }

    // Brand context comes from the authorized workspace only, never from the request; optional, so a failure just drops it.
    const workspace = await prisma.workspace
      .findUnique({ where: { id: workspaceId }, select: { name: true } })
      .catch(() => null);

    try {
      const suggestions = await generateSuggestions(
        createAiProvider(state.config),
        parsed.data,
        workspace?.name ? { workspaceName: workspace.name } : null,
      );
      return reply.send({ suggestions });
    } catch (err) {
      const mapped = mapAiError(err);
      req.log.warn({ code: mapped.code }, "AI text generation failed"); // never the error object: it could carry provider text
      return reply.status(mapped.status).send({ error: mapped.error, code: mapped.code });
    }
  });
}
