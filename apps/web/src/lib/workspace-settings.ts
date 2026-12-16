// Workspace Settings (docs/design/admin 9.7-9.10): one page, three tabs. Platform = the connected social accounts, Account groups =
// a source account mirrored to others, Team = people, their role and which groups they post to. The types of what the API sends,
// the calls, and the words of the page. The API sends data (who, which state); the sentences are written here.
import { apiFetch } from "./api";
import { formatPlanDate } from "./import-rows";
import { wibDateKey } from "./datetime";
import { PLATFORM_META, tokenStatus, type ConnectedAccount } from "./platform-connect";

export const SETTINGS_TABS = [
  { id: "platform", label: "Platform", subtitle: "Choose which social accounts this workspace publishes to and who can use them." },
  { id: "groups", label: "Account groups", subtitle: "Group accounts so one approved post is mirrored to every account in the group." },
  { id: "team", label: "Team", subtitle: "Invite people, set their role and choose which account groups they can post to." },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number]["id"];

/** The tabs a person sees: Team (people and roles) is the admins' only. */
export const tabsFor = (isAdmin: boolean) => SETTINGS_TABS.filter((t) => isAdmin || t.id !== "team");

/** The tab named by `?tab=`; anything else, or a tab the person may not see, is Platform, the first. */
export function tabFromQuery(value: string | null | undefined, isAdmin = true): SettingsTab {
  return tabsFor(isAdmin).some((t) => t.id === value) ? (value as SettingsTab) : "platform";
}

export const tabSubtitle = (tab: SettingsTab): string => SETTINGS_TABS.find((t) => t.id === tab)!.subtitle;

// ── Account groups ──────────────────────────────────────────────────────────

export type GroupState = "mirroring" | "paused" | "plain";

export interface AccountGroup {
  id: string;
  name: string;
  sourceAccountId: string | null;
  mirrorAccountIds: string[];
  accountIds: string[];
  state: GroupState;
  /** The accounts that stop it from mirroring right now. */
  blockedBy: string[];
}

export interface GroupStats {
  groups: number;
  mirroring: number;
  inGroups: number;
  ungrouped: number;
}

export interface GroupList {
  groups: AccountGroup[];
  stats: GroupStats;
}

export interface GroupInput {
  name: string;
  sourceAccountId: string | null;
  mirrorAccountIds: string[];
  mirroring: boolean;
}

export const fetchGroups = () => apiFetch<GroupList>("/account-groups");
export const createGroup = (input: GroupInput) => apiFetch<{ group: AccountGroup }>("/account-groups", { method: "POST", body: JSON.stringify(input) }).then((r) => r.group);
export const updateGroup = (id: string, input: Partial<GroupInput>) => apiFetch<{ group: AccountGroup }>(`/account-groups/${id}`, { method: "PATCH", body: JSON.stringify(input) }).then((r) => r.group);
export const deleteGroup = (id: string) => apiFetch(`/account-groups/${id}`, { method: "DELETE" });

// ── Team ────────────────────────────────────────────────────────────────────

export type RoleChoice = "admin" | "designer" | "member";

export interface TeamMember {
  id: string;
  userId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
  role: string;
  team: "Operations" | "Marketing" | "Design";
  allGroups: boolean;
  groupIds: string[];
  joinedAt: string;
  isCurrentUser: boolean;
}

export interface TeamInvite {
  id: string;
  email: string;
  role: string;
  team: "Operations" | "Marketing" | "Design";
  expiresAt: string;
  createdAt: string;
  allGroups: boolean;
  groupIds: string[];
}

export interface Seats {
  used: number;
  max: number;
  available: number;
}

export interface TeamData {
  members: TeamMember[];
  invites: TeamInvite[];
  /** null when the workspace has no seat limit (billing off). */
  seats: Seats | null;
}

export async function fetchTeam(workspaceId: string): Promise<TeamData> {
  const [m, i] = await Promise.all([
    apiFetch<{ members: TeamMember[]; seats: Seats | null }>(`/workspaces/${workspaceId}/members`),
    apiFetch<{ invites: TeamInvite[] }>(`/workspaces/${workspaceId}/invites`),
  ]);
  return { members: m.members ?? [], invites: i.invites ?? [], seats: m.seats ?? null };
}

export interface InviteInput {
  email: string;
  role: RoleChoice;
  allGroups: boolean;
  groupIds: string[];
}

export const inviteMember = (workspaceId: string, input: InviteInput) => apiFetch(`/workspaces/${workspaceId}/invite`, { method: "POST", body: JSON.stringify(input) });
export const resendInvite = (workspaceId: string, inviteId: string) => apiFetch(`/workspaces/${workspaceId}/invites/${inviteId}/resend`, { method: "POST" });
export const cancelInvite = (workspaceId: string, inviteId: string) => apiFetch(`/workspaces/${workspaceId}/invites/${inviteId}`, { method: "DELETE" });
export const removeMember = (workspaceId: string, memberId: string) => apiFetch(`/workspaces/${workspaceId}/members/${memberId}`, { method: "DELETE" });
export const updateMember = (workspaceId: string, memberId: string, patch: { role?: RoleChoice; allGroups?: boolean; groupIds?: string[] }) =>
  apiFetch(`/workspaces/${workspaceId}/members/${memberId}`, { method: "PATCH", body: JSON.stringify(patch) });

// ── Words ───────────────────────────────────────────────────────────────────

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Marketing", designer: "Designer" };
export const roleLabel = (role: string): string => ROLE_LABEL[role] ?? role;

/** What each role does, under the table (the design's three cards). */
export const ROLE_NOTES: { role: "Admin" | "Marketing" | "Designer"; text: string }[] = [
  { role: "Admin", text: "Approves or rejects posts, manages members, platforms and groups." },
  { role: "Marketing", text: "Plans and writes posts, then submits them for approval." },
  { role: "Designer", text: "Creates templates and designs for requested posts." },
];

// Platform tab -------------------------------------------------------------

export type PlatformState = "connected" | "reconnect" | "not_connected";

/** An account is "needs reconnect" when its token ran out (the same rule as the server's mirroring). */
export function platformState(account: Pick<ConnectedAccount, "platform" | "expiresAt" | "shortLivedFallback">): PlatformState {
  return tokenStatus(account.platform, account.expiresAt, account.shortLivedFallback === true) === "expired" ? "reconnect" : "connected";
}

export interface PlatformCounts {
  connected: number;
  reconnect: number;
  notConnected: number;
  groups: number;
}

/** The four cards of the Platform tab. `platforms` is every platform the page offers; a platform counts as connected once. */
export function platformCounts(accounts: ConnectedAccount[], platforms: readonly string[], groups: number): PlatformCounts {
  const connected = accounts.filter((a) => platformState(a) === "connected").length;
  const reconnect = accounts.length - connected;
  const have = new Set(accounts.map((a) => a.platform));
  return { connected, reconnect, notConnected: platforms.filter((p) => !have.has(p)).length, groups };
}

/** "TikTok needs to be reconnected" / "2 accounts need to be reconnected": the red banner, or null with nothing to reconnect. */
export function reconnectBanner(accounts: ConnectedAccount[], postsPaused: number | null = null): { title: string; body: string } | null {
  const bad = accounts.filter((a) => platformState(a) === "reconnect");
  if (bad.length === 0) return null;
  const label = (a: ConnectedAccount) => PLATFORM_META[a.platform]?.label ?? a.platform;
  const first = bad[0];
  const title = bad.length === 1 ? `${label(first)} needs to be reconnected` : `${plural(bad.length, "account needs", "accounts need")} to be reconnected`;
  const when = first.expiresAt ? `Access expired on ${formatPlanDate(wibDateKey(new Date(first.expiresAt)))}. ` : "";
  const paused = postsPaused ? `${plural(postsPaused, "scheduled post is", "scheduled posts are")} paused until you reconnect the account.` : "Posts to it fail until you reconnect it.";
  return { title, body: `${when}${paused}` };
}

/** The line under an account's name: its handle, or the kind of account the platform offers. */
export const accountHandle = (a: Pick<ConnectedAccount, "platform" | "displayName">): string =>
  a.platform === "threads" || a.platform === "instagram" ? `@${a.displayName.replace(/^@/, "")}` : a.displayName;

/** "Source in 2 account groups" / "Used in “Braga Geo main”" / "In no account group": the middle of an account row. */
export function groupLine(accountId: string, groups: AccountGroup[]): { head: string; tail: string } {
  const asSource = groups.filter((g) => g.sourceAccountId === accountId);
  const asMirror = groups.filter((g) => g.sourceAccountId !== accountId && g.accountIds.includes(accountId));
  if (asSource.length > 0) return { head: asSource.length === 1 ? `Source of “${asSource[0].name}”` : `Source in ${asSource.length} account groups`, tail: asMirror.length > 0 ? `Also mirrored in ${plural(asMirror.length, "group", "groups")}` : "Its posts are mirrored to the group" };
  if (asMirror.length > 0) return { head: asMirror.length === 1 ? `Used in “${asMirror[0].name}”` : `Used in ${asMirror.length} account groups`, tail: "Receives mirrored posts" };
  return { head: "In no account group", tail: "Add it to a group to mirror posts" };
}

/** "Not linked yet" lines for the platforms nobody connected, from the page's own list. */
export const NOT_CONNECTED_LINE = "Not linked yet";

// Groups tab ---------------------------------------------------------------

export const MIRRORING_HELP = "Pick one source account per group. When its post is approved and published, the same caption and media go to the mirrored accounts at the same time.";

/** The pill of a group: Mirroring on, Paused, or nothing for a plain set. */
export const groupPill = (state: GroupState): string | null => (state === "mirroring" ? "Mirroring on" : state === "paused" ? "Paused" : null);

/** "Company updates · 2 accounts": the line under a group's name. */
export const groupSubtitle = (g: Pick<AccountGroup, "accountIds">): string => plural(g.accountIds.length, "account", "accounts");

/** The red line under a paused group: which accounts to reconnect, and where. */
export function pausedLine(g: AccountGroup, accounts: ConnectedAccount[]): string | null {
  if (g.state !== "paused" || g.blockedBy.length === 0) return null;
  const names = g.blockedBy.map((id) => {
    const a = accounts.find((x) => x.id === id);
    return a ? PLATFORM_META[a.platform]?.label ?? a.platform : "an account that was removed";
  });
  return `Mirroring is paused until ${names.join(" and ")} ${names.length === 1 ? "is" : "are"} reconnected in the Platform tab.`;
}

// Team tab -----------------------------------------------------------------

/** "All groups", "Braga Geo main, Short video", or "No groups": what a person may post to. */
export function groupsCell(m: Pick<TeamMember, "allGroups" | "groupIds" | "role"> | Pick<TeamInvite, "allGroups" | "groupIds" | "role">, groups: AccountGroup[]): string {
  if (m.allGroups || m.role === "owner" || m.role === "admin") return "All groups";
  const names = m.groupIds.flatMap((id) => groups.find((g) => g.id === id)?.name ?? []);
  return names.length > 0 ? names.join(", ") : "No groups";
}

/** The four cards of the Team tab. Members count people in the workspace; "Admin" is owners and admins. */
export function teamCounts(data: TeamData): { members: number; admins: number; invites: number; seats: number | null } {
  return {
    members: data.members.length,
    admins: data.members.filter((m) => m.role === "owner" || m.role === "admin").length,
    invites: data.invites.length,
    seats: data.seats ? data.seats.available : null,
  };
}

/** "Sent 12 Nov 2026" under an invited address. */
export const invitedLine = (createdAt: string): string => `Sent ${formatPlanDate(wibDateKey(new Date(createdAt)))}`;

/**
 * Approval is not a switch: a workspace with at least one Marketing member needs it (the API works that out on every request).
 * The note on the Team tab says which one this workspace is in, and why.
 */
export const approvalNote = (approvalRequired: boolean): { title: string; text: string } =>
  approvalRequired
    ? { title: "Approval is on", text: "This workspace has Marketing, so its posts go to an owner or an admin before they are scheduled. Owners and admins view, approve and reject; they do not write or edit posts." }
    : { title: "Approval is off", text: "Approval starts when a person joins as Marketing. Until then the owner writes and schedules posts. Invite someone as Marketing to turn it on." };
