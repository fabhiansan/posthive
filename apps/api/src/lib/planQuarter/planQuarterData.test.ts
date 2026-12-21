// Plan the Quarter: which platforms the workspace offers. A platform is offered only when a published template a plan item can use exists.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ templates: [] as Array<Record<string, unknown>> }));

vi.mock("../prisma.js", () => ({
  prisma: {
    account: { findMany: vi.fn(async () => [{ id: "a1", platform: "instagram", displayName: "IG", avatarUrl: null, credentials: "", expiresAt: null }]) },
    template: { findMany: vi.fn(async () => h.templates) },
  },
}));
vi.mock("../../adapters/index.js", () => ({ adapters: [{ name: "instagram" }] }));
vi.mock("../analyticsQuery.js", () => ({ PLATFORMS: ["instagram"], inspectAccount: () => ({ canRead: true }) }));
vi.mock("../accountGroups.js", () => ({ needsReconnect: () => false }));
vi.mock("../accountAccess.js", () => ({ accountsNotAllowed: async () => [] }));

import { loadEligible } from "./data.js";

const tpl = (over: Record<string, unknown>) => ({ id: "t", name: "T", pillar: null, category: "Tips/How To", format: "single", platforms: ["instagram"], previewUrl: null, linkUrl: null, designId: null, design: null, ...over });
const NOW = new Date("2026-12-21T05:00:00Z");

describe("loadEligible", () => {
  beforeEach(() => { h.templates = []; });

  it("offers a platform that has a usable single or carousel template", async () => {
    h.templates = [tpl({})];
    expect((await loadEligible("ws", "u", NOW)).platforms.map((p) => p.platform)).toEqual(["instagram"]);
  });

  it("does not offer a platform whose templates can never fit a plan item", async () => {
    h.templates = [tpl({ id: "1", format: null }), tpl({ id: "2", format: "reel_cover" }), tpl({ id: "3", format: "story" }), tpl({ id: "4", format: "video" }), tpl({ id: "5", category: "Ask Me Anything" })];
    const out = await loadEligible("ws", "u", NOW);
    expect(out.platforms).toEqual([]);
    expect(out.templates).toHaveLength(5); // still listed: only the platform offer is refused
  });

  it("can skip the template rule (draft creation only needs the accounts)", async () => {
    h.templates = [];
    expect((await loadEligible("ws", "u", NOW, false)).platforms.map((p) => p.platform)).toEqual(["instagram"]);
  });
});
