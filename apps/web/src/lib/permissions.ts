// Role-based access control — single source of truth for the web app.
// Maps to docs/role-access-matrix.md: Admin = owner/admin, Marketing = member, Tim Desain = designer.

export type AppRole = "owner" | "admin" | "designer" | "member";

// Approving is the owner's and the admin's. The design team makes the designs Marketing asks for (/tasks) and manages templates.
const REVIEW_ROLES: readonly AppRole[] = ["owner", "admin"];
const CONTENT_ROLES: readonly AppRole[] = ["owner", "admin", "member"];

function isAppRole(role: string | null | undefined): role is AppRole {
  return role === "owner" || role === "admin" || role === "designer" || role === "member";
}

// A missing or unknown role may do nothing that needs a role. This is the same as the API:
// isManageRole(null) and isContentEditorRole(null) are false there, and the server decides anyway.

/**
 * Can make content: create, edit, duplicate, reschedule, submit. (Matrix: Editor Konten, Planning Kalender)
 * When the workspace needs approval, the approvers (owner, admin) only review: Marketing writes, so nobody approves what they
 * wrote themselves. The API refuses them too (isContentEditorRole there).
 */
export function canEditContent(role: string | null | undefined, approvalRequired = false): boolean {
  if (!isAppRole(role) || !CONTENT_ROLES.includes(role)) return false;
  return !(approvalRequired && REVIEW_ROLES.includes(role));
}

/**
 * Works on existing content: delete a post, retry a failed one. The same people as canEditContent: with approval on the
 * approvers only approve or reject, so the Content List is read-only for them (the API refuses them too).
 */
export function canManagePosts(role: string | null | undefined, approvalRequired = false): boolean {
  return canEditContent(role, approvalRequired);
}

/** Can approve/reject content in review. (Matrix: Review dan Approval) */
export function canReview(role: string | null | undefined): boolean {
  return isAppRole(role) && REVIEW_ROLES.includes(role);
}

/** Can upload, replace and delete templates — Tim Desain only. (Matrix: Pustaka Template, US-07) */
export function canManageTemplates(role: string | null | undefined): boolean {
  return role === "designer";
}

/** Admin in the matrix (owner or admin): team and invitations, accounts, groups, integrations, settings. */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Connect, reconnect and disconnect social accounts and change the account groups (Workspace Settings > Platform, Account groups):
 * the admins, and Marketing with access to ALL groups. Marketing limited to some groups only reads, or they could put any account
 * in their own group. The same rule as the API (mayManageAccounts). `allGroups` unknown counts as all (an older answer).
 */
export function canManageAccounts(role: string | null | undefined, allGroups: boolean | undefined = true): boolean {
  return isAdminRole(role) || (role === "member" && allGroups);
}

/** Only the workspace owner: change roles, delete the workspace, cancel or change the plan. */
export function isOwnerRole(role: string | null | undefined): boolean {
  return role === "owner";
}

export interface Permissions {
  /** Creates and edits posts (not the approvers when the workspace needs approval). */
  canEditContent: boolean;
  /** Deletes posts and retries failed ones: Marketing (its own, the drawer checks the author), the approvers only with approval off. */
  canManagePosts: boolean;
  canReview: boolean;
  canManageTemplates: boolean;
  /**
   * The design-review flow applies to this person: the workspace requires approval, they make content and
   * they cannot approve. Their posts go "to review" instead of straight to the schedule.
   */
  canSubmitOwn: boolean;
}

/** What a role may do, computed once. The usePermissions hook wraps this with the current role. */
export function permissionsFor(
  role: string | null | undefined,
  { approvalRequired = false }: { approvalRequired?: boolean } = {}
): Permissions {
  return {
    canEditContent: canEditContent(role, approvalRequired),
    canManagePosts: canManagePosts(role, approvalRequired),
    canReview: canReview(role),
    canManageTemplates: canManageTemplates(role),
    canSubmitOwn: approvalRequired && canEditContent(role, approvalRequired) && !canReview(role),
  };
}

// Only for what a person may SEE (sidebar links, page guard): an unknown role gets the narrowest
// view, the same pages as a designer. It must not deny everything: RoleGuard sends a blocked
// person to /jobs, and a role that cannot open /jobs would redirect forever.
export function normalizeRole(role: string | null | undefined): AppRole {
  return isAppRole(role) ? role : "designer";
}

// ── Route access map (used by RoleGuard) ────────────────────────────────────

const PAGE_ACCESS: Record<string, readonly AppRole[]> = {
  "/dashboard": ["owner", "admin", "designer", "member"],
  "/jobs": ["owner", "admin", "designer", "member"],
  "/templates": ["owner", "admin", "designer", "member"],
  "/templates/upload": ["designer"],
  "/tasks": ["owner", "admin", "designer", "member"],
  // The Admin's full-page review (the API refuses the others too)
  "/review": ["owner", "admin"],
  "/compose": ["owner", "admin", "member"],
  "/jobs/import": ["owner", "admin", "member"],
  // Plan Quartal, the imported plans: Marketing's page, and the admins' when they write (approval off)
  "/jobs/plans": ["owner", "admin", "member"],
  "/analytics": ["owner", "admin", "member"],
  // Plan the Quarter with AI. Owner/admin always open it (view-only in Team Mode: the API's context says canManage, and WRITING_PAGES does not list it); designer never
  "/assistant": ["owner", "admin", "member"],
  // Marketing opens Workspace Settings for the Platform and Account groups tabs; its Team tab is the admins' only (the page hides it)
  "/accounts": ["owner", "admin", "member"],
  "/groups": ["owner", "admin", "member"],
  "/team": ["owner", "admin"],
  "/settings": ["owner", "admin", "member"],
  "/integrations": ["owner", "admin"],
  "/billing": ["owner", "admin"],
};

// Where the approvers write nothing when the workspace needs approval: Marketing makes the posts, so they have no editor,
// no new post and no import.
const WRITING_PAGES = [/^\/compose\/?$/, /^\/jobs\/import\/?$/, /^\/jobs\/plans\/?$/, /^\/jobs\/[^/]+\/(edit|revision)\/?$/];

/** Pages a role can open; unmatched routes fall through to allowed (own-profile pages etc). */
export function canAccessPage(address: string, role: string | null | undefined, { approvalRequired = false }: { approvalRequired?: boolean } = {}): boolean {
  const pathname = address.split(/[?#]/)[0]; // a link to a tab (/settings?tab=team) is the page
  const r = normalizeRole(role);
  if (r === "owner" || r === "admin") return !(approvalRequired && WRITING_PAGES.some((p) => p.test(pathname)));
  // One design task is the design team's page; Marketing's /tasks is the list only (the approvers pass above)
  if (/^\/tasks\/[^/]+/.test(pathname)) return r === "designer";
  // The edit page of a post is the editor, like /compose (and its revision page, Marketing's): the design team reads posts in the drawer and never edits
  if (/^\/jobs\/[^/]+\/(edit|revision)\/?$/.test(pathname)) return PAGE_ACCESS["/compose"].includes(r);
  // Longest matching prefix wins, so "/jobs/import" isn't swallowed by "/jobs"
  const match = Object.keys(PAGE_ACCESS)
    .filter(prefix => pathname === prefix || pathname.startsWith(prefix + "/"))
    .sort((a, b) => b.length - a.length)[0];
  if (!match) return true;
  return PAGE_ACCESS[match].includes(r);
}
