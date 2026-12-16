import { afterEach, describe, expect, it, vi } from "vitest";
import { CONNECT, PLATFORM_META, PLATFORM_ORDER, RECONNECT_URLS, VISIBLE_PLATFORMS, canRefreshProfile, connectTarget, reconnectUrlOf, connectBlockedReason, needsReconnectNow, tokenStatus, type PlanStatus } from "./platform-connect";

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const plan = (patch: Partial<PlanStatus> = {}): PlanStatus => ({ plan: "creator", maxAccounts: 3, accountsUsed: 1, planStatus: "active", twitterPostsThisMonth: 0, maxTwitterPostsPerMonth: null, ...patch });

afterEach(() => vi.unstubAllEnvs());

describe("the platforms", () => {
  it("every platform of the page has a label and a way to connect", () => {
    expect(PLATFORM_ORDER).toHaveLength(17);
    for (const p of PLATFORM_ORDER) {
      expect(PLATFORM_META[p], p).toBeDefined();
      expect(CONNECT[p], p).toBeDefined();
    }
  });

  it("an OAuth platform goes to its own address; a login or token goes through a dialog", () => {
    expect(CONNECT.linkedin).toEqual({ kind: "dialog", dialog: "linkedin" });
    expect(CONNECT.bluesky).toEqual({ kind: "dialog", dialog: "bluesky" });
    expect(CONNECT.mastodon).toEqual({ kind: "dialog", dialog: "mastodon" });
    expect(CONNECT.googlebusiness.kind).toBe("unavailable");
  });

  it("only Instagram and LinkedIn are offered to connect for now, Instagram through its OAuth, LinkedIn through a dialog", () => {
    expect(VISIBLE_PLATFORMS).toEqual(["instagram", "linkedin"]);
    expect(CONNECT.instagram).toMatchObject({ kind: "oauth", url: expect.stringMatching(/\/auth\/instagram$/) });
    expect(CONNECT.linkedin).toEqual({ kind: "dialog", dialog: "linkedin" });
  });

  it("Connect account opens the first platform with no account; with both connected, LinkedIn stays open for one more profile or Page", () => {
    expect(connectTarget(VISIBLE_PLATFORMS, new Set())).toBe("instagram");
    expect(connectTarget(VISIBLE_PLATFORMS, new Set(["instagram"]))).toBe("linkedin");
    expect(connectTarget(VISIBLE_PLATFORMS, new Set(["linkedin"]))).toBe("instagram");
    expect(connectTarget(VISIBLE_PLATFORMS, new Set(["instagram", "linkedin"]))).toBe("linkedin");
    expect(connectTarget(["instagram"], new Set(["instagram"]))).toBeNull(); // a platform that takes one account has no second Connect
  });

  it("a platform that renews its token has a reconnect address for when it does not", () => {
    for (const p of ["instagram", "threads"]) expect(RECONNECT_URLS[p], p).toMatch(new RegExp(`/auth/${p}$`));
    // LinkedIn connects and reconnects a Company Page
    expect(RECONNECT_URLS.linkedin).toMatch(/\/auth\/linkedin\/org$/);
  });
});

describe("reconnecting a LinkedIn account", () => {
  it("a Company Page reconnects through the Pages flow, a personal profile through its own", () => {
    expect(reconnectUrlOf({ platform: "linkedin", linkedinPage: true })).toMatch(/\/auth\/linkedin\/org$/);
    expect(reconnectUrlOf({ platform: "linkedin" })).toMatch(/\/auth\/linkedin$/);
    expect(reconnectUrlOf({ platform: "instagram" })).toMatch(/\/auth\/instagram$/);
    expect(reconnectUrlOf({ platform: "bluesky" })).toBeUndefined();
  });

  it("a Company Page has no profile to read again; a personal profile does", () => {
    expect(canRefreshProfile({ platform: "linkedin", linkedinPage: true })).toBe(false);
    expect(canRefreshProfile({ platform: "linkedin" })).toBe(true);
    expect(canRefreshProfile({ platform: "nostr" })).toBe(true);
    expect(canRefreshProfile({ platform: "telegram" })).toBe(false);
  });
});

describe("tokenStatus", () => {
  it("is fine with no expiry or a platform the cron renews", () => {
    expect(tokenStatus("linkedin", null)).toBe("ok");
    for (const p of ["threads", "instagram", "facebook", "youtube", "tiktok"]) expect(tokenStatus(p, day(-30)), p).toBe("ok");
  });

  it("soon inside a week, expired once it has passed", () => {
    expect(tokenStatus("linkedin", day(3))).toBe("soon");
    expect(tokenStatus("linkedin", day(20))).toBe("ok");
    expect(tokenStatus("linkedin", day(-1))).toBe("expired");
  });

  it("Instagram's short-lived fallback lasts about an hour and is not renewed", () => {
    expect(tokenStatus("instagram", day(0.01), true)).toBe("soon");
    expect(tokenStatus("instagram", day(-0.01), true)).toBe("expired");
  });

  it("needsReconnectNow is the expired case", () => {
    expect(needsReconnectNow({ platform: "linkedin", expiresAt: day(-1) })).toBe(true);
    expect(needsReconnectNow({ platform: "linkedin", expiresAt: day(2) })).toBe(false);
  });
});

describe("connectBlockedReason", () => {
  const ok = { canManage: true, planStatus: plan(), accountCount: 1, platform: "linkedin" };

  it("nothing blocks an admin with room left", () => {
    expect(connectBlockedReason(ok)).toBeNull();
  });

  it("only an admin connects", () => {
    expect(connectBlockedReason({ ...ok, canManage: false })).toBe("Only admins and Marketing with access to all groups can connect accounts.");
  });

  it("a cancelled subscription and the plan's account limit, in the old words", () => {
    expect(connectBlockedReason({ ...ok, planStatus: plan({ planStatus: "cancelled" }) })).toMatch(/Resubscribe/);
    expect(connectBlockedReason({ ...ok, accountCount: 3 })).toBe("You've reached your 3-account limit. Disconnect an account or upgrade your plan.");
  });

  it("a platform that is not available says why", () => {
    expect(connectBlockedReason({ ...ok, platform: "googlebusiness" })).toMatch(/awaiting Google Business Profile API approval/);
  });

  it("X is for Pro and Team when billing is on, for everyone when it is off", () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_BILLING", "true");
    expect(connectBlockedReason({ ...ok, platform: "twitter" })).toMatch(/Pro and Team/);
    expect(connectBlockedReason({ ...ok, platform: "twitter", planStatus: plan({ plan: "pro" }) })).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ENABLE_BILLING", "false");
    expect(connectBlockedReason({ ...ok, platform: "twitter" })).toBeNull();
  });
});
