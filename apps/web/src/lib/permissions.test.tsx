// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import {
  canAccessPage,
  canEditContent,
  canManageAccounts,
  canManageTemplates,
  canReview,
  isAdminRole,
  isOwnerRole,
  permissionsFor,
} from "./permissions";

// The matrix in docs/role-access-matrix.md: Admin = owner + admin, Marketing = member, Tim Desain = designer.
const ROLES = ["owner", "admin", "designer", "member"] as const;

afterEach(cleanup);

describe("role predicates (docs/role-access-matrix.md)", () => {
  it("who can make content: owner, admin and member, not the design team", () => {
    expect(ROLES.filter((r) => canEditContent(r))).toEqual(["owner", "admin", "member"]);
  });

  it("who can approve or reject: owner and admin only. The design team makes designs, marketing makes content", () => {
    expect(ROLES.filter(canReview)).toEqual(["owner", "admin"]);
  });

  it("who manages templates: the design team only", () => {
    expect(ROLES.filter(canManageTemplates)).toEqual(["designer"]);
  });

  it("isAdminRole is owner and admin; isOwnerRole is the owner alone", () => {
    expect(ROLES.filter(isAdminRole)).toEqual(["owner", "admin"]);
    expect(ROLES.filter(isOwnerRole)).toEqual(["owner"]);
  });

  it("no role at all is not an admin and not an owner", () => {
    for (const none of [undefined, null, ""]) {
      expect(isAdminRole(none)).toBe(false);
      expect(isOwnerRole(none)).toBe(false);
    }
  });

  // The API treats a missing membership as "no rights" (isManageRole / isContentEditorRole), so the
  // web must not show Approve, Reject or template buttons to a role it does not know.
  it("a missing or unknown role may do nothing", () => {
    for (const odd of [undefined, null, "", "superuser", "Owner"]) {
      expect(canReview(odd), String(odd)).toBe(false);
      expect(canEditContent(odd), String(odd)).toBe(false);
      expect(canManageTemplates(odd), String(odd)).toBe(false);
    }
  });
});

// Connect and disconnect accounts, change the account groups: the admins, and Marketing with access to all groups. Marketing limited to
// some groups only reads (it could put any account in its own group). The API says the same (mayManageAccounts).
describe("canManageAccounts", () => {
  it.each([
    ["owner", true, true],
    ["admin", true, true],
    ["admin", false, true],
    ["member", true, true],
    ["member", undefined, true],
    ["member", false, false],
    ["designer", true, false],
    [null, true, false],
    [undefined, true, false],
  ] as const)("%s (allGroups %s) -> %s", (role, allGroups, expected) => {
    expect(canManageAccounts(role, allGroups)).toBe(expected);
  });
});

describe("page access", () => {
  const open = (path: string) => ROLES.filter((r) => canAccessPage(path, r));

  it("the full-page review is for owner and admin only", () => {
    expect(open("/review")).toEqual(["owner", "admin"]);
    expect(open("/review?job=p1")).toEqual(["owner", "admin"]);
    expect(canAccessPage("/review", "superuser")).toBe(false);
  });

  it("integrations, billing and the old team address are for owner and admin", () => {
    for (const p of ["/team", "/integrations", "/billing"]) {
      expect(open(p), p).toEqual(["owner", "admin"]);
    }
  });

  it("settings (and the old accounts and groups addresses that forward to it) are also Marketing's: its Platform and Account groups tabs", () => {
    for (const p of ["/accounts", "/groups", "/settings", "/settings?tab=groups"]) {
      expect(open(p), p).toEqual(["owner", "admin", "member"]);
    }
  });

  it("compose and import are for whoever makes content, not the design team", () => {
    expect(open("/compose")).toEqual(["owner", "admin", "member"]);
    expect(open("/jobs/import")).toEqual(["owner", "admin", "member"]);
    // Plan Quartal, the imported plans, is the same people's page
    expect(open("/jobs/plans")).toEqual(["owner", "admin", "member"]);
    expect(open("/analytics")).toEqual(["owner", "admin", "member"]);
    // AI Assistant: designers are turned away; the owner/admin view-only rule is the API's canManage, not a page rule
    expect(open("/assistant")).toEqual(["owner", "admin", "member"]);
  });

  it("the dashboard, the calendar and the template library open for everyone", () => {
    expect(open("/dashboard")).toEqual([...ROLES]);
    expect(open("/jobs")).toEqual([...ROLES]);
    expect(open("/templates")).toEqual([...ROLES]);
  });

  it("the edit page of a post is the editor: the design team is kept out, an unknown role too, and /jobs/<id> alone is open", () => {
    expect(open("/jobs/ckabc123/edit")).toEqual(["owner", "admin", "member"]);
    expect(open("/jobs/ckabc123/edit/")).toEqual(["owner", "admin", "member"]);
    expect(canAccessPage("/jobs/ckabc123/edit", "superuser")).toBe(false);
    expect(open("/jobs/ckabc123")).toEqual([...ROLES]);
    // only the edit page of one post: a longer path under it is not the editor
    expect(canAccessPage("/jobs/ckabc123/edit/more", "designer")).toBe(true);
  });

  it("the revision page of a post is Marketing's editor page: the design team is kept out, the approvers too with approval on", () => {
    expect(open("/jobs/ckabc123/revision")).toEqual(["owner", "admin", "member"]);
    expect(open("/jobs/ckabc123/revision/")).toEqual(["owner", "admin", "member"]);
    expect(canAccessPage("/jobs/ckabc123/revision", "superuser")).toBe(false);
    expect(canAccessPage("/jobs/ckabc123/revision?x=1", "member", { approvalRequired: true })).toBe(true);
    expect(canAccessPage("/jobs/ckabc123/revision", "admin", { approvalRequired: true })).toBe(false);
    expect(canAccessPage("/jobs/ckabc123/revision", "owner", { approvalRequired: true })).toBe(false);
  });

  it("with approval on the approvers have no Plan Quartal (it is where plans are imported), Marketing still does", () => {
    expect(canAccessPage("/jobs/plans", "admin", { approvalRequired: true })).toBe(false);
    expect(canAccessPage("/jobs/plans", "owner", { approvalRequired: true })).toBe(false);
    expect(canAccessPage("/jobs/plans", "admin", { approvalRequired: false })).toBe(true);
    expect(canAccessPage("/jobs/plans", "member", { approvalRequired: true })).toBe(true);
  });

  it("/jobs/import is not swallowed by /jobs (the longest prefix wins)", () => {
    expect(canAccessPage("/jobs/import", "designer")).toBe(false);
    expect(canAccessPage("/jobs/plans", "designer")).toBe(false);
    expect(canAccessPage("/jobs", "designer")).toBe(true);
  });

  it("a sub-path follows its parent, and a page that is not listed is open", () => {
    expect(canAccessPage("/accounts/anything", "designer")).toBe(false);
    expect(canAccessPage("/team/anything", "member")).toBe(false);
    expect(canAccessPage("/profile", "designer")).toBe(true);
  });

  it("a path that only starts with a prefix is not that page", () => {
    expect(canAccessPage("/accounts-old", "member")).toBe(true);
  });

  // RoleGuard redirects a blocked person to /jobs. If an unknown role could not open /jobs it would
  // be redirected from /jobs to /jobs forever, so the page guard gives it the narrowest view instead.
  it("an unknown role can open /jobs and /templates and nothing that needs a role", () => {
    for (const odd of [undefined, null, "superuser"]) {
      expect(canAccessPage("/jobs", odd)).toBe(true);
      expect(canAccessPage("/templates", odd)).toBe(true);
      expect(canAccessPage("/compose", odd)).toBe(false);
      expect(canAccessPage("/billing", odd)).toBe(false);
    }
  });
});

describe("permissionsFor", () => {
  it("gives all of it for each role", () => {
    expect(permissionsFor("owner")).toEqual({ canEditContent: true, canManagePosts: true, canReview: true, canManageTemplates: false, canSubmitOwn: false });
    expect(permissionsFor("admin")).toEqual({ canEditContent: true, canManagePosts: true, canReview: true, canManageTemplates: false, canSubmitOwn: false });
    expect(permissionsFor("designer")).toEqual({ canEditContent: false, canManagePosts: false, canReview: false, canManageTemplates: true, canSubmitOwn: false });
    expect(permissionsFor("member")).toEqual({ canEditContent: true, canManagePosts: true, canReview: false, canManageTemplates: false, canSubmitOwn: false });
  });

  it("with approval on, the approvers only review: they cannot write, delete or retry (the Content List is read-only); Marketing writes", () => {
    for (const r of ["owner", "admin"]) {
      expect(permissionsFor(r, { approvalRequired: true }), r).toEqual({ canEditContent: false, canManagePosts: false, canReview: true, canManageTemplates: false, canSubmitOwn: false });
      expect(permissionsFor(r, { approvalRequired: false }), r).toMatchObject({ canEditContent: true, canManagePosts: true });
    }
    expect(permissionsFor("member", { approvalRequired: true })).toMatchObject({ canEditContent: true, canManagePosts: true });
    expect(permissionsFor("designer", { approvalRequired: true }).canManagePosts).toBe(false);
  });

  it("canSubmitOwn: only when the workspace needs approval AND the person makes content but cannot approve", () => {
    const flag = (role: string | undefined, approvalRequired?: boolean) => permissionsFor(role, { approvalRequired }).canSubmitOwn;
    expect(flag("member", true)).toBe(true);
    expect(flag("member", false)).toBe(false);
    expect(flag("member")).toBe(false);
    for (const r of ["owner", "admin", "designer"]) expect(flag(r, true), r).toBe(false);
  });

  // the server decides too: isContentEditorRole(null) is false there, so a role that is not a content editor makes no post to send
  it("an unknown role makes no content, so it has no review to go through; the design team never submits", () => {
    for (const role of [undefined, "superuser", "designer"]) {
      expect(permissionsFor(role, { approvalRequired: true }).canSubmitOwn, String(role)).toBe(false);
    }
    expect(permissionsFor("member", { approvalRequired: true }).canSubmitOwn).toBe(true);
  });
});

// ── the hook ────────────────────────────────────────────────────────────────

const auth = vi.hoisted(() => ({ user: null as { role?: string } | null }));
const ws = vi.hoisted(() => ({
  activeWorkspace: null as { role: string; approvalRequired?: boolean } | null,
  loading: false,
}));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock("../context/WorkspaceContext", () => ({ useWorkspace: () => ws }));

import { usePermissions } from "./usePermissions";

function as(role: string | null, opts: { approvalRequired?: boolean; sessionRole?: string; loading?: boolean } = {}) {
  ws.activeWorkspace = role ? { role, approvalRequired: opts.approvalRequired } : null;
  auth.user = opts.sessionRole ? { role: opts.sessionRole } : null;
  ws.loading = opts.loading ?? false;
  return renderHook(() => usePermissions()).result.current;
}

describe("usePermissions", () => {
  it("reads the workspace role", () => {
    expect(as("designer")).toMatchObject({ canReview: false, canEditContent: false, canManageTemplates: true });
  });

  it("falls back to the session role when there is no workspace yet", () => {
    const p = as(null, { sessionRole: "admin" });
    // the approval flag is not known yet: an approver is treated as in an approval workspace, so no write button flashes up
    expect(p).toMatchObject({ canReview: true, canEditContent: false, canManagePosts: false });
    expect(p.canAccess("/billing")).toBe(true);
    expect(p.canAccess("/compose")).toBe(false);
  });

  it("the workspace role wins over the session role", () => {
    const p = as("member", { sessionRole: "owner" });
    expect(p).toMatchObject({ canReview: false, canEditContent: true });
    expect(p.canAccess("/billing")).toBe(false);
  });

  it("passes the workspace's approvalRequired through to canSubmitOwn", () => {
    expect(as("member", { approvalRequired: true }).canSubmitOwn).toBe(true);
    expect(as("member", { approvalRequired: false }).canSubmitOwn).toBe(false);
    expect(as("admin", { approvalRequired: true }).canSubmitOwn).toBe(false);
  });

  it("reports loading, so a page can wait before deciding", () => {
    expect(as("owner", { loading: true }).loading).toBe(true);
    expect(as("owner").loading).toBe(false);
  });

  it("with no role anywhere: may do nothing, and can only open the narrowest pages", () => {
    const p = as(null);
    expect(p).toMatchObject({ canReview: false, canEditContent: false, canManageTemplates: false });
    expect(p.canAccess("/jobs")).toBe(true);
    expect(p.canAccess("/billing")).toBe(false);
  });

  it("gives the page check for its role", () => {
    const member = as("member");
    expect(member.canAccess("/billing")).toBe(false);
    expect(member.canAccess("/compose")).toBe(true);
    expect(as("owner").canAccess("/billing")).toBe(true);
  });
});
