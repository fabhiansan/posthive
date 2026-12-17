// Approving a post is the owner's and the admin's. The design team makes designs (routes/designTasks.ts) and manages
// templates; it does not approve content, over the web, the public REST API or MCP (every one of them asks isManageRole).
import { describe, expect, it, vi } from "vitest";

vi.mock("../prisma.js", () => ({ prisma: {} }));

import { MANAGE_ROLES, isDraftVisibleTo, isManageRole, jobVisibilityWhere, mayManageAccounts } from "./withAuth.js";

// Accounts and groups: the admins, and Marketing with access to all groups. A limited Marketing person could put any account
// in their own group, so they only read.
describe("mayManageAccounts", () => {
  it.each([
    ["owner", true, true],
    ["admin", true, true],
    ["admin", false, true],
    ["member", true, true],
    ["member", false, false],
    ["designer", true, false],
    [null, true, false],
    [undefined, true, false],
  ] as const)("%s (allGroups %s) -> %s", (role, allGroups, expected) => {
    expect(mayManageAccounts(role, allGroups)).toBe(expected);
  });
});

describe("isManageRole", () => {
  it.each(["owner", "admin"])("%s approves", (role) => {
    expect(isManageRole(role)).toBe(true);
  });

  it.each(["designer", "member", "", "Owner", null, undefined])("%s does not", (role) => {
    expect(isManageRole(role as string | null | undefined)).toBe(false);
  });

  it("the list has no designer in it", () => {
    expect([...MANAGE_ROLES]).toEqual(["owner", "admin"]);
  });
});

// A post sent back stays visible to the approver who answered it (My Task's Rejected tab), and to nobody on the design team.
describe("a rejected draft of someone else", () => {
  const rejected = { status: "draft", approvalStatus: "rejected", userId: "marketing" };
  it.each(["owner", "admin", "member"])("%s sees it", (role) => {
    expect(isDraftVisibleTo(role, "viewer", rejected)).toBe(true);
  });
  it("the designer does not", () => {
    expect(isDraftVisibleTo("designer", "viewer", rejected)).toBe(false);
  });
  it("a plain draft of someone else stays Marketing-only", () => {
    const plain = { status: "draft", approvalStatus: null, userId: "marketing" };
    expect(isDraftVisibleTo("admin", "viewer", plain)).toBe(false);
    expect(isDraftVisibleTo("member", "viewer", plain)).toBe(true);
  });
  it("the list filter adds rejected for owner and admin only", () => {
    const has = (role: string) => JSON.stringify(jobVisibilityWhere(role, "v")).includes('"rejected"');
    expect(has("owner")).toBe(true);
    expect(has("admin")).toBe(true);
    expect(has("designer")).toBe(false);
    expect(jobVisibilityWhere("member", "v")).toEqual({});
  });
});

// With approval off (no Marketing member) the owner and admin are the only content editors and hold drafts another person wrote
// (legacy Marketing drafts, a stale sent-back draft they corrected): they see all of them. Approval on is the rule above, unchanged.
describe("draft visibility with approval off", () => {
  const plain = { status: "draft", approvalStatus: null, userId: "marketing" };
  it.each(["owner", "admin"])("%s sees another person's plain draft, and the list filter adds nothing", (role) => {
    expect(isDraftVisibleTo(role, "viewer", plain, false)).toBe(true);
    expect(jobVisibilityWhere(role, "viewer", false)).toEqual({});
  });
  it.each(["owner", "admin"])("%s with approval on (the default) still does not", (role) => {
    expect(isDraftVisibleTo(role, "viewer", plain)).toBe(false);
    expect(isDraftVisibleTo(role, "viewer", plain, true)).toBe(false);
    expect(jobVisibilityWhere(role, "viewer")).toEqual(jobVisibilityWhere(role, "viewer", true));
    expect(jobVisibilityWhere(role, "viewer", true)).not.toEqual({});
  });
  it.each(["designer", "stranger", null, undefined])("%s stays out with approval off", (role) => {
    expect(isDraftVisibleTo(role as string | null | undefined, "viewer", plain, false)).toBe(false);
    expect(jobVisibilityWhere(role as string | null | undefined, "viewer", false)).not.toEqual({});
  });
  it("a member still sees it, with either setting", () => {
    expect(isDraftVisibleTo("member", "viewer", plain, false)).toBe(true);
    expect(jobVisibilityWhere("member", "viewer", false)).toEqual({});
  });
});
