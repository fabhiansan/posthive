import { describe, expect, it } from "vitest";
import { canAccessPage } from "@/lib/permissions";
import { ADD_ACCOUNT, DESIGN_GROUPS, FOOTER_ITEMS, MANAGE_GROUP, NAV_GROUPS, PROFILE_HREF, footerItemsFor, isActiveHref, manageGroupFor, navGroupsFor } from "./nav-config";

const ROLES = ["owner", "admin", "designer", "member"] as const;

const itemsOf = (role: string) => [...navGroupsFor(role).flatMap((g) => g.items), ...(manageGroupFor(role)?.items ?? []), ...footerItemsFor(role)];
const hrefsOf = (role: string) => itemsOf(role).map((i) => i.href).filter((h): h is string => h !== null);
const labelsOf = (role: string) => itemsOf(role).map((i) => i.label);
const ALL = [...NAV_GROUPS.flatMap((g) => g.items), ...MANAGE_GROUP.items, ...FOOTER_ITEMS];

describe("nav config", () => {
  it("has the groups and rows of the design, in order", () => {
    expect(NAV_GROUPS.map((g) => g.label)).toEqual(["Overview", "Content workspace", "Assets"]);
    expect(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.label))).toEqual([
      "Dashboard", "Import Plan Quartal", "Content list", "My task", "Analytics", "AI Assistant", "Templates", "Media library",
    ]);
  });

  it("AI Assistant sits directly below Analytics, in the Content workspace group", () => {
    const items = NAV_GROUPS.find((g) => g.label === "Content workspace")!.items;
    const at = items.findIndex((i) => i.label === "Analytics");
    expect(items[at + 1]).toMatchObject({ label: "AI Assistant", href: "/assistant" });
  });

  it("every row has a label and an icon, and no two rows share a label", () => {
    for (const i of ALL) {
      expect(i.label.length).toBeGreaterThan(0);
      expect(i.icon).toBeDefined();
    }
    expect(new Set(ALL.map((i) => i.label)).size).toBe(ALL.length);
  });

  it("the pages that do not exist yet are rows without a link", () => {
    const soon = ALL.filter((i) => i.href === null).map((i) => i.label);
    expect(soon).toEqual(["Media library", "Help & support"]); // every role has a My task page now
  });

  it("the footer holds only help and settings, so the links above stay on a laptop screen", () => {
    expect(FOOTER_ITEMS.map((i) => i.label)).toEqual(["Help & support", "Setting & integration"]);
  });

  it("billing is the workspace group: the accounts, groups and team are tabs of Workspace Settings", () => {
    expect(MANAGE_GROUP.label).toBe("Workspace");
    expect(MANAGE_GROUP.items.map((i) => i.label)).toEqual(["Billing"]);
  });
});

describe("AI Assistant access", () => {
  const hrefs = (role: string, approvalRequired?: boolean) => navGroupsFor(role, { approvalRequired }).flatMap((g) => g.items).map((i) => i.href);

  it("owner, admin and Marketing see it, with approval on or off (the approvers view only in Team Mode)", () => {
    for (const r of ["owner", "admin", "member"]) {
      expect(hrefs(r, true), r).toContain("/assistant");
      expect(hrefs(r, false), r).toContain("/assistant");
    }
  });

  it("a designer, and an unknown role, never see it and the guard refuses the page", () => {
    for (const r of ["designer", "nobody"]) {
      expect(hrefs(r), r).not.toContain("/assistant");
      expect(canAccessPage("/assistant", r), r).toBe(false);
    }
  });

  it("lights up on its own page only", () => {
    expect(isActiveHref("/assistant", "/assistant")).toBe(true);
    expect(isActiveHref("/assistant", "/analytics")).toBe(false);
  });
});

describe("Setting & integration", () => {
  const setting = (role: string) => footerItemsFor(role).find((i) => i.label === "Setting & integration");

  it("opens /settings for an owner and an admin", () => {
    for (const r of ["owner", "admin"]) expect(setting(r)!.href).toBe("/settings");
  });

  it("opens /settings for Marketing too (its Platform and Account groups tabs)", () => {
    expect(setting("member")!.href).toBe("/settings");
  });

  it("opens My profile for the roles that may not open /settings, so the row is still there", () => {
    for (const r of ["designer", "nobody"]) expect(setting(r)!.href, r).toBe(PROFILE_HREF);
    expect(PROFILE_HREF).toBe("/profile");
  });

  it("/profile is open to every role, so the row never bounces anyone", () => {
    for (const r of ROLES) expect(canAccessPage(PROFILE_HREF, r), r).toBe(true);
  });

  it("the row lights up on /profile", () => {
    expect(isActiveHref("/profile", PROFILE_HREF)).toBe(true);
    expect(isActiveHref("/settings", PROFILE_HREF)).toBe(false);
  });

  it("the footer keeps its two rows for every role", () => {
    for (const r of ROLES) expect(footerItemsFor(r).map((i) => i.label), r).toEqual(["Help & support", "Setting & integration"]);
  });
});

describe("navGroupsFor / footerItemsFor", () => {
  it("owner and admin see every page", () => {
    for (const r of ["owner", "admin"]) {
      expect(hrefsOf(r)).toEqual(expect.arrayContaining(["/dashboard", "/jobs", "/jobs/plans", "/analytics", "/templates", "/settings", "/billing"]));
      expect(labelsOf(r)).toHaveLength(ALL.length);
    }
  });

  it("a link is never shown to a role the page guard would bounce", () => {
    for (const r of ROLES) for (const href of hrefsOf(r)) expect(canAccessPage(href, r), `${r} ${href}`).toBe(true);
  });

  it("a designer has the design team's sidebar: Dashboard, then Master Template and My task, then help and settings", () => {
    expect(navGroupsFor("designer").map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      ["Overview", ["Dashboard"]],
      ["Design workspace", ["Master Template", "My task"]],
    ]);
    expect(hrefsOf("designer")).toEqual(["/dashboard", "/templates", "/tasks", "/profile"]);
    expect(labelsOf("designer")).toEqual(["Dashboard", "Master Template", "My task", "Help & support", "Setting & integration"]);
  });

  it("a designer's sidebar leaves out the Content list and the Media library, which the design does not have", () => {
    expect(labelsOf("designer")).not.toContain("Content list");
    expect(labelsOf("designer")).not.toContain("Media library");
    expect(hrefsOf("designer")).not.toContain("/jobs");
  });

  it("every role's My task is a link to /tasks: the design requests, the approval queue, Marketing's to-do list", () => {
    expect(DESIGN_GROUPS.flatMap((g) => g.items).find((i) => i.label === "My task")?.href).toBe("/tasks");
    expect(NAV_GROUPS.flatMap((g) => g.items).find((i) => i.label === "My task")?.href).toBe("/tasks");
    const myTask = (role: string) => navGroupsFor(role).flatMap((g) => g.items).find((i) => i.label === "My task");
    for (const r of ["owner", "admin", "member", "designer"]) expect(myTask(r)?.href, r).toBe("/tasks");
  });

  it("with approval on, the approvers have no page to write a post: no quarter-plan import in their sidebar", () => {
    const hrefs = (role: string, approvalRequired: boolean) => navGroupsFor(role, { approvalRequired }).flatMap((g) => g.items).map((i) => i.href);
    for (const r of ["owner", "admin"]) {
      expect(hrefs(r, true), r).not.toContain("/jobs/plans");
      expect(hrefs(r, false), r).toContain("/jobs/plans");
    }
    expect(hrefs("member", true)).toContain("/jobs/plans");
  });

  it("/tasks is every role's page; the approvers' editor, new post and import close when the workspace needs approval", () => {
    expect(canAccessPage("/tasks", "designer")).toBe(true);
    expect(canAccessPage("/tasks/ckabc123", "designer")).toBe(true);
    expect(canAccessPage("/tasks", "member")).toBe(true);
    for (const r of ["owner", "admin"]) {
      for (const p of ["/compose", "/jobs/import", "/jobs/plans", "/jobs/ckabc123/edit"]) {
        expect(canAccessPage(p, r, { approvalRequired: true }), `${r} ${p} (approval on)`).toBe(false);
        expect(canAccessPage(p, r, { approvalRequired: false }), `${r} ${p} (approval off)`).toBe(true);
        expect(canAccessPage(p, r), `${r} ${p} (unknown)`).toBe(true);
      }
      expect(canAccessPage("/jobs", r, { approvalRequired: true })).toBe(true);
      expect(canAccessPage("/tasks", r, { approvalRequired: true })).toBe(true);
    }
    expect(isActiveHref("/tasks/ckabc123", "/tasks")).toBe(true);
  });

  it("only a designer, and an unknown role, gets the design team's groups; the others keep theirs", () => {
    for (const r of ["owner", "admin", "member"]) expect(navGroupsFor(r).map((g) => g.label), r).not.toContain("Design workspace");
    expect(navGroupsFor("designer")).toEqual(DESIGN_GROUPS);
  });

  it("a member also gets import, analytics and the settings, but not the admin pages", () => {
    expect(hrefsOf("member")).toEqual(["/dashboard", "/jobs/plans", "/jobs", "/tasks", "/analytics", "/assistant", "/templates", "/settings"]);
    for (const p of ["/library", "/integrations", "/groups", "/team", "/billing"]) expect(hrefsOf("member"), p).not.toContain(p);
  });

  it("a group with nothing left is dropped", () => {
    for (const r of ROLES) for (const g of navGroupsFor(r)) expect(g.items.length).toBeGreaterThan(0);
    expect(navGroupsFor("designer").map((g) => g.label)).not.toContain("Channel");
    expect(navGroupsFor("designer").map((g) => g.label)).not.toContain("Assets");
    expect(manageGroupFor("designer")).toBeNull();
    expect(manageGroupFor("member")).toBeNull();
    expect(manageGroupFor("owner")!.items.map((i) => i.label)).toEqual(["Billing"]);
  });

  it("an unknown role gets the narrowest view and cannot reach the owner pages", () => {
    for (const odd of [undefined, null, "superuser"]) {
      expect(hrefsOf(odd as string)).toEqual(["/dashboard", "/templates", "/tasks", "/profile"]);
    }
  });

  it("Add account points at a page with its own guard", () => {
    expect(ADD_ACCOUNT.href).toBe("/settings?tab=platform");
    expect(canAccessPage(ADD_ACCOUNT.page, "designer")).toBe(false);
    expect(canAccessPage(ADD_ACCOUNT.page, "admin")).toBe(true);
    expect(canAccessPage(ADD_ACCOUNT.href, "designer")).toBe(false); // a link with a query is judged by its page
  });
});

describe("isActiveHref", () => {
  it("an exact match is active", () => {
    expect(isActiveHref("/dashboard", "/dashboard")).toBe(true);
    expect(isActiveHref("/jobs", "/jobs")).toBe(true);
  });

  it("a sub-page lights up its parent", () => {
    expect(isActiveHref("/jobs/123", "/jobs")).toBe(true);
    expect(isActiveHref("/team/invite", "/team")).toBe(true);
  });

  it("/jobs/plans and the import wizard light up Import Plan Quartal, NOT content list as well", () => {
    expect(isActiveHref("/jobs/plans", "/jobs/plans")).toBe(true);
    expect(isActiveHref("/jobs/import", "/jobs/plans")).toBe(true);
    expect(isActiveHref("/jobs/plans", "/jobs")).toBe(false);
    expect(isActiveHref("/jobs/import", "/jobs")).toBe(false);
  });

  it("a path that only starts with the same letters is not that page", () => {
    expect(isActiveHref("/jobsearch", "/jobs")).toBe(false);
    expect(isActiveHref("/accounts-old", "/accounts")).toBe(false);
  });

  it("a row without a link is never active", () => {
    expect(isActiveHref("/dashboard", null)).toBe(false);
  });

  it("exactly one row is active on every page the sidebar links to", () => {
    const rows = ALL.filter((i) => i.href !== null);
    for (const probe of rows) {
      const active = rows.filter((r) => isActiveHref(probe.href as string, r.href));
      expect(active.map((r) => r.label), probe.href as string).toEqual([probe.label]);
    }
  });
});
