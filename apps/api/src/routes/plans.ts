import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { getUser, getWorkspaceAccess, getWorkspaceId, isContentRole, jobVisibilityWhere, withAuth } from "../lib/auth/withAuth.js";
import { STATUS_GROUPS } from "../lib/jobFilters.js";
import { filterPlans, planFacets, type PlanRow } from "../lib/contentPlans.js";

const PAGE_SIZE = 10;
// shortcut: every plan of the workspace is read and filtered here; a team imports a few a quarter. Move the filters into the query at thousands.
const PLANS_MAX = 1000;
const PUBLISHED: readonly string[] = STATUS_GROUPS.done;

export async function planRoutes(app: FastifyInstance): Promise<void> {
  // Plan Quartal: every plan imported into the workspace, with how many of its posts this person sees and how many went out.
  // The filters and the page are applied here; the facets (the numbers beside the dropdown options) count all the plans.
  app.get(
    "/plans",
    { preHandler: [withAuth], config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const { id: userId } = getUser(req);
      const workspaceId = getWorkspaceId(req);
      const query = req.query as Record<string, string | undefined>;

      const { role, approvalRequired } = await getWorkspaceAccess(userId, workspaceId);
      if (!isContentRole(role)) return reply.status(403).send({ error: "Plan Quartal is for Admin and Marketing.", code: "FORBIDDEN" });

      const visible: Prisma.PostJobWhereInput = { workspaceId, AND: [jobVisibilityWhere(role, userId, approvalRequired)] };
      const [plans, groups] = await Promise.all([
        prisma.contentPlan.findMany({
          where: { workspaceId },
          orderBy: { importedAt: "desc" },
          take: PLANS_MAX,
          select: { id: true, name: true, fileName: true, importedAt: true, importedBy: { select: { id: true, name: true, avatarUrl: true } } },
        }),
        prisma.postJob.groupBy({ by: ["planId", "status"], where: { AND: [visible, { planId: { not: null } }] }, _count: true }),
      ]);

      const total = new Map<string, number>();
      const published = new Map<string, number>();
      for (const g of groups) {
        if (!g.planId) continue;
        total.set(g.planId, (total.get(g.planId) ?? 0) + g._count);
        if (PUBLISHED.includes(g.status)) published.set(g.planId, (published.get(g.planId) ?? 0) + g._count);
      }
      // a plan none of whose posts this person may see is not theirs to list
      const rows: PlanRow[] = plans
        .filter((p) => (total.get(p.id) ?? 0) > 0)
        .map((p) => ({ ...p, count: total.get(p.id) ?? 0, published: published.get(p.id) ?? 0 }));

      const year = Number(query.year);
      const filtered = filterPlans(rows, {
        q: query.q,
        status: query.status,
        by: query.by ? query.by.split(",").filter(Boolean).slice(0, 50) : undefined,
        year: Number.isInteger(year) && year > 0 ? year : undefined,
        on: query.on,
        from: query.from,
        to: query.to,
      });

      const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
      const page = Math.min(Math.max(Math.trunc(Number(query.page)) || 1, 1), pageCount);
      return reply.send({
        items: filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((p) => ({ ...p, importedAt: p.importedAt.toISOString() })),
        total: filtered.length,
        page,
        pageSize: PAGE_SIZE,
        pageCount,
        facets: planFacets(rows),
      });
    },
  );
}
