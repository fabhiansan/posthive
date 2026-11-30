// Mirroring at publish time: the mirror accounts of a post's source accounts become targets, once, and a failure never stops the post.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  groups: [] as unknown[],
  accounts: [] as Array<{ id: string; platform: string; expiresAt: Date | null }>,
  created: [] as Array<{ postJobId: string; accountId: string }>,
  fail: false,
}));

vi.mock("./prisma.js", () => ({
  prisma: {
    accountGroup: {
      findMany: vi.fn(async (a: { where: { sourceAccountId: { in: string[] } } }) => {
        if (h.fail) throw new Error("db down");
        return (h.groups as Array<{ sourceAccountId: string | null }>).filter((g) => g.sourceAccountId !== null && a.where.sourceAccountId.in.includes(g.sourceAccountId));
      }),
    },
    account: { findMany: vi.fn(async () => h.accounts) },
    postJobTarget: {
      createMany: vi.fn(async (a: { data: Array<{ postJobId: string; accountId: string }> }) => void h.created.push(...a.data)),
      findMany: vi.fn(async (a: { where: { accountId: { in: string[] } } }) => a.where.accountId.in.map((accountId) => ({ id: `t-${accountId}`, accountId, status: "pending", mirrored: true, account: { id: accountId, platform: "linkedin" } }))),
    },
  },
}));

import { withMirrorTargets, type TargetWithAccount } from "./mirroring.js";

const target = (accountId: string, mirrored = false) => ({ id: `t-${accountId}`, accountId, postJobId: "p1", status: "pending", mirrored, account: { id: accountId, platform: "instagram" } }) as unknown as TargetWithAccount;
const group = (patch: Record<string, unknown> = {}) => ({ id: "g1", name: "G", sourceAccountId: "ig", mirroring: true, members: [{ accountId: "ig" }, { accountId: "li" }], ...patch });

beforeEach(() => {
  h.groups = [group()];
  h.accounts = [{ id: "ig", platform: "instagram", expiresAt: null }, { id: "li", platform: "linkedin", expiresAt: null }];
  h.created = [];
  h.fail = false;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("withMirrorTargets", () => {
  it("adds the mirror of a source account as a target of the post, and says which targets are new", async () => {
    const out = await withMirrorTargets("p1", "ws-1", [target("ig")]);
    expect(h.created).toEqual([{ postJobId: "p1", accountId: "li", mirrored: true }]);
    expect(out.targets.map((t) => t.accountId)).toEqual(["ig", "li"]);
    expect([...out.added]).toEqual(["t-li"]);
  });

  it("marks what it adds as mirrored, so a retry, a duplicate and the next repeat can leave it out", async () => {
    const calls: unknown[] = [];
    const { prisma } = await import("./prisma.js");
    (prisma.postJobTarget.createMany as unknown as { mockImplementationOnce: (f: (a: unknown) => unknown) => void }).mockImplementationOnce(async (a) => void calls.push(a));
    await withMirrorTargets("p1", "ws-1", [target("ig")]);
    expect(calls[0]).toEqual({ data: [{ postJobId: "p1", accountId: "li", mirrored: true }] });
  });

  it("a retry does not chain: a mirror added by an earlier run is not a source, so a second group does not pull a third account in", async () => {
    h.groups = [group({ id: "g1", sourceAccountId: "ig", members: [{ accountId: "ig" }, { accountId: "li" }] }), group({ id: "g2", sourceAccountId: "li", members: [{ accountId: "li" }, { accountId: "fb" }] })];
    h.accounts = [{ id: "ig", platform: "instagram", expiresAt: null }, { id: "li", platform: "linkedin", expiresAt: null }, { id: "fb", platform: "facebook", expiresAt: null }];
    const out = await withMirrorTargets("p1", "ws-1", [target("ig"), target("li", true)]);
    expect(h.created).toEqual([]); // li is already there as a mirror, and it is not a source: fb is not added
    expect(out.targets).toHaveLength(2);
  });

  it("changes nothing when no group has the post's account as its source", async () => {
    h.groups = [];
    const out = await withMirrorTargets("p1", "ws-1", [target("li")]);
    expect(h.created).toEqual([]);
    expect(out.targets).toHaveLength(1);
    expect(out.added.size).toBe(0);
  });

  it("a mirror that needs a reconnect pauses the group: nothing is added (the post goes out to its own accounts)", async () => {
    h.accounts = [{ id: "ig", platform: "instagram", expiresAt: null }, { id: "li", platform: "linkedin", expiresAt: new Date(Date.now() - 1000) }];
    const out = await withMirrorTargets("p1", "ws-1", [target("ig")]);
    expect(h.created).toEqual([]);
    expect(out.targets).toHaveLength(1);
  });

  it("an account the post already has is not added again (a retry reads the targets it already got)", async () => {
    const out = await withMirrorTargets("p1", "ws-1", [target("ig"), target("li")]);
    expect(h.created).toEqual([]);
    expect(out.targets).toHaveLength(2);
  });

  it("a post with no workspace or no target is left alone", async () => {
    expect((await withMirrorTargets("p1", null, [target("ig")])).targets).toHaveLength(1);
    expect((await withMirrorTargets("p1", "ws-1", [])).targets).toHaveLength(0);
    expect(h.created).toEqual([]);
  });

  it("a failure to look up the groups never stops the post: it goes out as it is", async () => {
    h.fail = true;
    const out = await withMirrorTargets("p1", "ws-1", [target("ig")]);
    expect(out.targets).toHaveLength(1);
    expect(out.added.size).toBe(0);
  });
});
