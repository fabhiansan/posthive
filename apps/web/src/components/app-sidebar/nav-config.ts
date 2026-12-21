import {
  Bot,
  ChartColumn,
  CircleHelp,
  CreditCard,
  Download,
  Image as ImageIcon,
  LayoutGrid,
  LayoutTemplate,
  List,
  ListChecks,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { canAccessPage, normalizeRole } from "@/lib/permissions";

// The sidebar's links, as data (no JSX). Role filtering uses the same page map as RoleGuard, so
// the sidebar never links to a page the guard would bounce the person from.

export interface NavItem {
  label: string;
  /** null = the page does not exist yet: shown dimmed with "Soon", not a link. */
  href: string | null;
  icon: LucideIcon;
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

/** The middle of the sidebar: grouped links. */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Overview",
    items: [{ label: "Dashboard", href: "/dashboard", icon: LayoutGrid }],
  },
  {
    label: "Content workspace",
    items: [
      { label: "Import Plan Quartal", href: "/jobs/plans", icon: Download },
      { label: "Content list", href: "/jobs", icon: List },
      { label: "My task", href: "/tasks", icon: ListChecks },
      { label: "Analytics", href: "/analytics", icon: ChartColumn },
      { label: "AI Assistant", href: "/assistant", icon: Bot },
    ],
  },
  {
    label: "Assets",
    items: [
      { label: "Templates", href: "/templates", icon: LayoutTemplate },
      { label: "Media library", href: null, icon: ImageIcon },
    ],
  },
];

/**
 * The design team's sidebar (docs/design/designer): its dashboard, the Master Template library and its tasks (the design
 * requests Marketing sent it). Content list and Media library are not here.
 */
export const DESIGN_GROUPS: NavGroup[] = [
  {
    label: "Overview",
    items: [{ label: "Dashboard", href: "/dashboard", icon: LayoutGrid }],
  },
  {
    label: "Design workspace",
    items: [
      { label: "Master Template", href: "/templates", icon: LayoutTemplate },
      { label: "My task", href: "/tasks", icon: ListChecks },
    ],
  },
];

/** Billing: after "Add account", for the roles that may open it. The social accounts, groups and team are tabs of Workspace Settings. */
export const MANAGE_GROUP: NavGroup = {
  label: "Workspace",
  items: [{ label: "Billing", href: "/billing", icon: CreditCard }],
};

/** The bottom of the sidebar, above the user row. Kept short so the links above stay on screen. */
export const FOOTER_ITEMS: NavItem[] = [
  { label: "Help & support", href: null, icon: CircleHelp },
  { label: "Setting & integration", href: "/settings", icon: Settings },
];

/** Where "Setting & integration" goes for a role that may not open /settings: its own profile page. */
export const PROFILE_HREF = "/profile";

/** "Add account" button of the Channel active group: the Platform tab of Workspace Settings. */
export const ADD_ACCOUNT = { label: "Add account", href: "/settings?tab=platform", page: "/settings" } as const;

export interface NavOptions {
  /** The workspace needs approval: the approvers have no page to write a post (no import). */
  approvalRequired?: boolean;
}

const visible = (item: NavItem, role: string | null | undefined, options: NavOptions = {}) => item.href === null || canAccessPage(item.href, role, options);

/** The links a role may see. A group with nothing left is dropped. An unknown role has the narrowest view, a designer's. */
export function navGroupsFor(role: string | null | undefined, options: NavOptions = {}): NavGroup[] {
  const groups = normalizeRole(role) === "designer" ? DESIGN_GROUPS : NAV_GROUPS;
  return groups.map((g) => ({ ...g, items: g.items.filter((i) => visible(i, role, options)) })).filter((g) => g.items.length > 0);
}

/** The workspace group (team, billing), or null when the role may open neither. */
export function manageGroupFor(role: string | null | undefined): NavGroup | null {
  const items = MANAGE_GROUP.items.filter((i) => visible(i, role));
  return items.length > 0 ? { ...MANAGE_GROUP, items } : null;
}

/** The bottom links of a role. "Setting & integration" opens /settings for those who may, and My profile for the rest. */
export function footerItemsFor(role: string | null | undefined): NavItem[] {
  return FOOTER_ITEMS.map((i) => (i.href !== null && !canAccessPage(i.href, role) ? { ...i, href: PROFILE_HREF } : i));
}

// Pages with no link of their own that belong to one: the import wizard is reached from Plan Quartal and lights its row
const ALIASES: Record<string, readonly string[]> = { "/jobs/plans": ["/jobs/import"] };

const ALL_HREFS = [...NAV_GROUPS.flatMap((g) => g.items), ...DESIGN_GROUPS.flatMap((g) => g.items), ...MANAGE_GROUP.items, ...FOOTER_ITEMS, ADD_ACCOUNT]
  .map((i) => i.href)
  .concat(PROFILE_HREF, Object.values(ALIASES).flat())
  .filter((h): h is string => h !== null);

/**
 * Which link is "you are here". An exact match wins; otherwise the longest link the path sits
 * under, so /jobs/import lights up "Import Plan Quartal" and not also "Content list" (/jobs),
 * while /jobs/123 still lights up "Content list".
 */
export function isActiveHref(pathname: string, href: string | null, hrefs: readonly string[] = ALL_HREFS): boolean {
  if (href === null) return false;
  if (pathname === href) return true;
  if (ALIASES[href]?.some((a) => pathname === a || pathname.startsWith(a + "/"))) return true;
  if (!pathname.startsWith(href + "/")) return false;
  return !hrefs.some((other) => other !== href && other.length > href.length && (pathname === other || pathname.startsWith(other + "/")));
}
