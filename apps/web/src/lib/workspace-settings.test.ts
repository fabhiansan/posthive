import { describe, expect, it } from "vitest";
import {
  approvalNote,
  groupLine,
  groupPill,
  groupsCell,
  groupSubtitle,
  invitedLine,
  pausedLine,
  platformCounts,
  platformState,
  reconnectBanner,
  tabFromQuery,
  tabsFor,
  tabSubtitle,
  teamCounts,
  type AccountGroup,
  type TeamData,
} from "./workspace-settings";
import type { ConnectedAccount } from "./platform-connect";

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const account = (id: string, platform: string, patch: Partial<ConnectedAccount> = {}): ConnectedAccount => ({ id, platform, displayName: `${platform}-name`, avatarUrl: null, createdAt: day(-30), expiresAt: null, ...patch });
const group = (patch: Partial<AccountGroup> = {}): AccountGroup => ({ id: "g1", name: "Braga Geo main", sourceAccountId: "ig", mirrorAccountIds: ["li"], accountIds: ["ig", "li"], state: "mirroring", blockedBy: [], ...patch });

describe("the tabs", () => {
  it("the one in the address, else Platform", () => {
    expect([tabFromQuery("groups"), tabFromQuery("team"), tabFromQuery("platform")]).toEqual(["groups", "team", "platform"]);
    expect([tabFromQuery(null), tabFromQuery(undefined), tabFromQuery("nope"), tabFromQuery("")]).toEqual(["platform", "platform", "platform", "platform"]);
  });

  it("Team is the admins' only: Marketing does not see the tab and ?tab=team falls back to Platform", () => {
    expect(tabsFor(true).map((t) => t.id)).toEqual(["platform", "groups", "team"]);
    expect(tabsFor(false).map((t) => t.id)).toEqual(["platform", "groups"]);
    expect(tabFromQuery("team", false)).toBe("platform");
    expect(tabFromQuery("groups", false)).toBe("groups");
    expect(tabFromQuery("team", true)).toBe("team");
  });

  it("each has its own line under the title", () => {
    expect(tabSubtitle("platform")).toMatch(/social accounts/);
    expect(tabSubtitle("groups")).toMatch(/mirrored/);
    expect(tabSubtitle("team")).toMatch(/account groups they can post to/);
  });
});

describe("Platform tab", () => {
  it("an account whose token ran out needs a reconnect; one that renews itself never does", () => {
    expect(platformState(account("a", "linkedin", { expiresAt: day(-1) }))).toBe("reconnect");
    expect(platformState(account("a", "linkedin", { expiresAt: day(20) }))).toBe("connected");
    expect(platformState(account("a", "instagram", { expiresAt: day(-9) }))).toBe("connected");
    expect(platformState(account("a", "instagram", { expiresAt: day(-1), shortLivedFallback: true }))).toBe("reconnect");
  });

  it("the cards: connected, needs reconnect, platforms still to connect, groups", () => {
    const accounts = [account("1", "instagram"), account("2", "linkedin", { expiresAt: day(-2) }), account("3", "linkedin")];
    expect(platformCounts(accounts, ["instagram", "linkedin", "facebook", "youtube", "x"], 2)).toEqual({ connected: 2, reconnect: 1, notConnected: 3, groups: 2 });
  });

  it("the banner names the platform and the date, and is gone with nothing to reconnect", () => {
    expect(reconnectBanner([account("1", "instagram")])).toBeNull();
    const one = reconnectBanner([account("1", "linkedin", { expiresAt: "2026-11-12T03:00:00.000Z" })], 2)!;
    expect(one.title).toBe("LinkedIn needs to be reconnected");
    expect(one.body).toBe("Access expired on 12 Nov 2026. 2 scheduled posts are paused until you reconnect the account.");
    expect(reconnectBanner([account("1", "linkedin", { expiresAt: day(-1) }), account("2", "mastodon", { expiresAt: day(-1) })])!.title).toBe("2 accounts need to be reconnected");
    expect(reconnectBanner([account("1", "linkedin", { expiresAt: "2026-11-12T03:00:00.000Z" })])!.body).toMatch(/Posts to it fail until you reconnect it\.$/);
  });

  it("an account's group line: source, mirror, or in no group", () => {
    const groups = [group(), group({ id: "g2", name: "Short video", sourceAccountId: "ig", accountIds: ["ig", "tt"], mirrorAccountIds: ["tt"] })];
    expect(groupLine("ig", groups)).toEqual({ head: "Source in 2 account groups", tail: "Its posts are mirrored to the group" });
    expect(groupLine("li", groups)).toEqual({ head: "Used in “Braga Geo main”", tail: "Receives mirrored posts" });
    expect(groupLine("ig", [group()]).head).toBe("Source of “Braga Geo main”");
    expect(groupLine("fb", groups)).toEqual({ head: "In no account group", tail: "Add it to a group to mirror posts" });
  });
});

describe("Account groups tab", () => {
  it("the pill: Mirroring on, Paused, and none for a plain set", () => {
    expect([groupPill("mirroring"), groupPill("paused"), groupPill("plain")]).toEqual(["Mirroring on", "Paused", null]);
  });

  it("the subtitle counts accounts", () => {
    expect(groupSubtitle({ accountIds: ["a"] })).toBe("1 account");
    expect(groupSubtitle({ accountIds: ["a", "b"] })).toBe("2 accounts");
  });

  it("a paused group says which accounts to reconnect, and where", () => {
    const accounts = [account("ig", "instagram"), account("tt", "pinterest")];
    expect(pausedLine(group({ state: "paused", blockedBy: ["tt"] }), accounts)).toBe("Mirroring is paused until Pinterest is reconnected in the Platform tab.");
    expect(pausedLine(group({ state: "paused", blockedBy: ["tt", "ig"] }), accounts)).toMatch(/Pinterest and Instagram are reconnected/);
    expect(pausedLine(group({ state: "paused", blockedBy: ["gone"] }), accounts)).toMatch(/an account that was removed is reconnected/);
  });

  it("a group switched off by hand has nothing to reconnect, so no red line", () => {
    expect(pausedLine(group({ state: "paused", blockedBy: [] }), [])).toBeNull();
    expect(pausedLine(group(), [])).toBeNull();
  });
});

describe("Team tab", () => {
  const groups = [group(), group({ id: "g2", name: "Short video" })];

  it("what a person may post to: everything for an approver or all groups, else the names", () => {
    expect(groupsCell({ allGroups: true, groupIds: [], role: "member" }, groups)).toBe("All groups");
    expect(groupsCell({ allGroups: false, groupIds: [], role: "owner" }, groups)).toBe("All groups");
    expect(groupsCell({ allGroups: false, groupIds: [], role: "admin" }, groups)).toBe("All groups");
    expect(groupsCell({ allGroups: false, groupIds: ["g1", "g2"], role: "member" }, groups)).toBe("Braga Geo main, Short video");
    expect(groupsCell({ allGroups: false, groupIds: ["gone"], role: "member" }, groups)).toBe("No groups");
    expect(groupsCell({ allGroups: false, groupIds: [], role: "designer" }, groups)).toBe("No groups");
  });

  const team = (patch: Partial<TeamData> = {}): TeamData => ({
    members: [
      { id: "1", userId: "u1", name: "Dirga", email: "d@x", avatarUrl: null, role: "owner", team: "Operations", allGroups: true, groupIds: [], joinedAt: day(-90), isCurrentUser: true },
      { id: "2", userId: "u2", name: "Dewi", email: "w@x", avatarUrl: null, role: "admin", team: "Operations", allGroups: true, groupIds: [], joinedAt: day(-80), isCurrentUser: false },
      { id: "3", userId: "u3", name: "Putri", email: "p@x", avatarUrl: null, role: "member", team: "Marketing", allGroups: false, groupIds: ["g1"], joinedAt: day(-70), isCurrentUser: false },
    ],
    invites: [{ id: "i1", email: "rani@x", role: "designer", team: "Design", expiresAt: day(5), createdAt: day(-2), allGroups: true, groupIds: [] }],
    seats: { used: 3, max: 4, available: 1 },
    ...patch,
  });

  it("the cards: people, approvers (owner and admin), invites, seats left", () => {
    expect(teamCounts(team())).toEqual({ members: 3, admins: 2, invites: 1, seats: 1 });
    expect(teamCounts(team({ seats: null })).seats).toBeNull();
  });

  it("an invited address says when it was sent", () => {
    expect(invitedLine("2026-11-12T03:00:00.000Z")).toBe("Sent 12 Nov 2026");
  });
});

describe("approval follows the team", () => {
  it("a workspace with Marketing needs approval: the approvers only review, and the note says it cannot be switched", () => {
    const note = approvalNote(true);
    expect(note.title).toBe("Approval is on");
    expect(note.text).toMatch(/Marketing/);
    expect(note.text).toMatch(/view, approve and reject/i);
  });
  it("a workspace with no Marketing yet says what turns approval on", () => {
    const note = approvalNote(false);
    expect(note.title).toBe("Approval is off");
    expect(note.text).toMatch(/invite.*Marketing/i);
  });
});
