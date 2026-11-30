// Which accounts a person may post to: owner, admin and a person who was never limited are not touched; a limited person gets only
// the accounts of the groups they were given.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  member: null as null | { role: string; allGroups: boolean; groups: { groupId: string }[] },
  groups: [] as unknown[],
  groupReads: 0,
}));

vi.mock("./prisma.js", () => ({
  prisma: {
    workspaceMember: { findUnique: vi.fn(async () => h.member) },
    accountGroup: { findMany: vi.fn(async () => { h.groupReads++; return h.groups; }) },
  },
}));

import { accountsNotAllowed } from "./accountAccess.js";

const group = (id: string, source: string | null, accounts: string[]) => ({ id, name: id, sourceAccountId: source, mirroring: true, members: accounts.map((accountId) => ({ accountId })) });

beforeEach(() => {
  h.member = { role: "member", allGroups: false, groups: [{ groupId: "g1" }] };
  h.groups = [group("g1", "ig", ["ig", "li"])];
  h.groupReads = 0;
});

describe("accountsNotAllowed", () => {
  it("a limited person may post to the source of their group and not to another account", async () => {
    expect(await accountsNotAllowed("u", "ws", ["ig"])).toEqual([]);
    expect(await accountsNotAllowed("u", "ws", ["ig", "fb"])).toEqual(["fb"]);
  });

  it("a mirror cannot be picked on its own: it arrives by mirroring", async () => {
    expect(await accountsNotAllowed("u", "ws", ["li"])).toEqual(["li"]);
  });

  it.each([["owner", false], ["admin", false], ["member", true], ["designer", true]])("%s with allGroups=%s…", async (role, allGroups) => {
    h.member = { role, allGroups, groups: [] };
    expect(await accountsNotAllowed("u", "ws", ["anything"])).toEqual([]);
    expect(h.groupReads).toBe(0); // the groups are not even read for someone who is not limited
  });

  it("a limited person with no group may post nowhere", async () => {
    h.member = { role: "member", allGroups: false, groups: [] };
    h.groups = [];
    expect(await accountsNotAllowed("u", "ws", ["ig"])).toEqual(["ig"]);
  });

  it("a person who is not in the workspace may use nothing", async () => {
    h.member = null;
    expect(await accountsNotAllowed("u", "ws", ["ig", "li"])).toEqual(["ig", "li"]);
  });

  it("no accounts asked is nothing to refuse, and nothing is read", async () => {
    expect(await accountsNotAllowed("u", "ws", [])).toEqual([]);
    expect(h.groupReads).toBe(0);
  });
});
