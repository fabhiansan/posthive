import { describe, expect, it } from "vitest";
import {
  allowedAccountIds,
  forbiddenAccounts,
  groupStats,
  isLimited,
  mirrorTargets,
  needsReconnect,
  teamOf,
  toGroupView,
  type AccountHealth,
  type GroupRecord,
  type GroupView,
} from "./accountGroups.js";

const NOW = new Date("2026-11-13T03:00:00Z");
const day = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

const group = (patch: Partial<GroupRecord> = {}): GroupRecord => ({
  id: "g1",
  name: "Braga Geo main",
  sourceAccountId: "ig",
  mirroring: true,
  members: [{ accountId: "ig" }, { accountId: "li" }],
  ...patch,
});
const healthy = (...ids: string[]) => new Map<string, AccountHealth>(ids.map((id) => [id, { platform: "linkedin", expiresAt: null }]));

describe("needsReconnect", () => {
  it("an account whose token ran out does, one that renews itself or has no expiry does not", () => {
    expect(needsReconnect({ platform: "tiktok-like", expiresAt: day(-1) }, NOW)).toBe(true);
    expect(needsReconnect({ platform: "linkedin", expiresAt: day(5) }, NOW)).toBe(false);
    expect(needsReconnect({ platform: "linkedin", expiresAt: null }, NOW)).toBe(false);
    for (const platform of ["threads", "instagram", "facebook", "youtube", "tiktok"]) {
      expect(needsReconnect({ platform, expiresAt: day(-30) }, NOW), platform).toBe(false);
    }
  });

  it("an expiry at this very moment is expired", () => {
    expect(needsReconnect({ platform: "linkedin", expiresAt: NOW }, NOW)).toBe(true);
  });
});

describe("toGroupView", () => {
  it("a group with a source, mirrors on and every account healthy is mirroring", () => {
    expect(toGroupView(group(), healthy("ig", "li"), NOW)).toMatchObject({
      state: "mirroring",
      sourceAccountId: "ig",
      mirrorAccountIds: ["li"],
      accountIds: ["ig", "li"],
      blockedBy: [],
    });
  });

  it("turned off is paused", () => {
    expect(toGroupView(group({ mirroring: false }), healthy("ig", "li"), NOW).state).toBe("paused");
  });

  it("a mirror that needs a reconnect pauses the whole group and is named", () => {
    const health = new Map<string, AccountHealth>([["ig", { platform: "instagram", expiresAt: null }], ["li", { platform: "linkedin", expiresAt: day(-1) }]]);
    expect(toGroupView(group(), health, NOW)).toMatchObject({ state: "paused", blockedBy: ["li"] });
  });

  it("an account that is gone blocks too", () => {
    expect(toGroupView(group(), healthy("ig"), NOW)).toMatchObject({ state: "paused", blockedBy: ["li"] });
  });

  it("a group with no source is a plain set: no mirrors, never paused", () => {
    expect(toGroupView(group({ sourceAccountId: null, mirroring: false }), healthy("ig", "li"), NOW)).toMatchObject({ state: "plain", mirrorAccountIds: [], blockedBy: [] });
  });
});

describe("groupStats", () => {
  it("counts groups, mirroring groups, accounts in a group and accounts in none", () => {
    const views = [toGroupView(group(), healthy("ig", "li"), NOW), toGroupView(group({ id: "g2", mirroring: false, members: [{ accountId: "ig" }, { accountId: "tt" }] }), healthy("ig", "tt"), NOW)];
    expect(groupStats(views, ["ig", "li", "tt", "fb"])).toEqual({ groups: 2, mirroring: 1, inGroups: 3, ungrouped: 1 });
  });
});

describe("mirrorTargets", () => {
  const views = [toGroupView(group(), healthy("ig", "li"), NOW), toGroupView(group({ id: "g2", sourceAccountId: "ig", members: [{ accountId: "ig" }, { accountId: "tt" }] }), healthy("ig", "tt"), NOW)];

  it("a post for the source also goes to the mirrors of every group it is the source of", () => {
    expect(mirrorTargets(["ig"], views)).toEqual(["li", "tt"]);
  });

  it("a post that is not for a source adds nothing: being a mirror is not being a source", () => {
    expect(mirrorTargets(["li"], views)).toEqual([]);
    expect(mirrorTargets([], views)).toEqual([]);
  });

  it("an account the post already has is not added twice, even from two groups", () => {
    expect(mirrorTargets(["ig", "li"], views)).toEqual(["tt"]);
    const twice = [views[0], toGroupView(group({ id: "g3", members: [{ accountId: "ig" }, { accountId: "li" }] }), healthy("ig", "li"), NOW)];
    expect(mirrorTargets(["ig"], twice)).toEqual(["li"]);
  });

  it("a paused group mirrors nothing", () => {
    const paused = toGroupView(group({ mirroring: false }), healthy("ig", "li"), NOW);
    expect(mirrorTargets(["ig"], [paused])).toEqual([]);
  });
});

describe("who may post to which account", () => {
  const views: GroupView[] = [
    toGroupView(group(), healthy("ig", "li"), NOW),
    toGroupView(group({ id: "plain", sourceAccountId: null, mirroring: false, members: [{ accountId: "fb" }, { accountId: "yt" }] }), healthy("fb", "yt"), NOW),
  ];

  it("owner and admin are never limited, whatever the flag says", () => {
    for (const role of ["owner", "admin"]) {
      expect(isLimited({ role, allGroups: false, groupIds: [] }), role).toBe(false);
      expect(allowedAccountIds({ role, allGroups: false, groupIds: [] }, views), role).toBeNull();
    }
  });

  it("a person with all groups is not limited", () => {
    expect(allowedAccountIds({ role: "member", allGroups: true, groupIds: [] }, views)).toBeNull();
  });

  it("a limited person gets the SOURCE of a mirroring group (the mirrors arrive by mirroring) and every account of a plain one", () => {
    expect([...allowedAccountIds({ role: "member", allGroups: false, groupIds: ["g1", "plain"] }, views)!].sort()).toEqual(["fb", "ig", "yt"]);
  });

  it("a PAUSED group is a plain set again: its mirrors are pickable while it does not mirror", () => {
    const paused = [toGroupView(group({ mirroring: false }), healthy("ig", "li"), NOW)];
    expect([...allowedAccountIds({ role: "member", allGroups: false, groupIds: ["g1"] }, paused)!].sort()).toEqual(["ig", "li"]);
  });

  it("a limited person with no group may post nowhere", () => {
    expect([...allowedAccountIds({ role: "member", allGroups: false, groupIds: [] }, views)!]).toEqual([]);
  });

  it("a group the person was not given adds nothing", () => {
    expect([...allowedAccountIds({ role: "designer", allGroups: false, groupIds: ["plain"] }, views)!].sort()).toEqual(["fb", "yt"]);
  });

  it("forbiddenAccounts lists what is not allowed, and nothing when the person is not limited", () => {
    const allowed = new Set(["ig"]);
    expect(forbiddenAccounts(["ig", "li", "fb"], allowed)).toEqual(["li", "fb"]);
    expect(forbiddenAccounts(["ig", "li"], null)).toEqual([]);
    expect(forbiddenAccounts([], allowed)).toEqual([]);
  });
});

describe("teamOf", () => {
  it("is the role's team: no field of its own", () => {
    expect([teamOf("owner"), teamOf("admin"), teamOf("member"), teamOf("designer")]).toEqual(["Operations", "Operations", "Marketing", "Design"]);
  });
});
