// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBasicInfoSnapshot, marketingFromSnapshot, publishBasicInfo, snapshotFromJob, subscribeBasicInfo } from "./basicInfoContext";
import { EMPTY_FORM } from "./post-editor";

const form = { ...EMPTY_FORM, title: "Spring sale", text: "  Fresh deals\nthis week ", pillar: "Promo", category: "Offer", format: "carousel" as const, accountIds: ["a1", "a2", "a3", "gone"], designCopy: "https://copy", assetNotes: "use blue" };
const accounts = [{ id: "a1", platform: "linkedin" }, { id: "a2", platform: "instagram" }, { id: "a3", platform: "linkedin" }];

describe("buildBasicInfoSnapshot", () => {
  it("takes the raw current form (nothing trimmed) and the selected accounts' unique platforms", () => {
    expect(buildBasicInfoSnapshot({ postId: "p1", form, accounts })).toEqual({
      postId: "p1", title: "Spring sale", caption: "  Fresh deals\nthis week ", pillar: "Promo", category: "Offer", format: "carousel",
      platforms: ["linkedin", "instagram"], designCopy: "https://copy", assetNotes: "use blue",
    });
  });
  it("an empty form is empty strings and no platforms", () => {
    expect(buildBasicInfoSnapshot({ postId: "p1", form: EMPTY_FORM, accounts })).toEqual({ postId: "p1", title: "", caption: "", pillar: "", category: "", format: "", platforms: [], designCopy: "", assetNotes: "" });
  });
});

describe("marketingFromSnapshot", () => {
  it("maps to the server's shape: empty values out, the instance and post in", () => {
    const s = buildBasicInfoSnapshot({ postId: "p1", form: { ...form, category: "", designCopy: "" }, accounts });
    expect(marketingFromSnapshot("i1", "p1", s)).toEqual({ instanceId: "i1", postId: "p1", title: "Spring sale", caption: "  Fresh deals\nthis week ", pillar: "Promo", format: "carousel", platforms: ["linkedin", "instagram"], assetNotes: "use blue" });
  });
  it("refuses a snapshot of another post, and any snapshot when no post is open", () => {
    const s = buildBasicInfoSnapshot({ postId: "p1", form, accounts });
    expect(marketingFromSnapshot("i1", "p2", s)).toEqual({ instanceId: "i1", postId: "p2" });
    expect(marketingFromSnapshot("i1", null, s)).toEqual({ instanceId: "i1" });
  });
  it("with no snapshot, or no post, it is just the instance (and the post when there is one)", () => {
    expect(marketingFromSnapshot("i1", null, null)).toEqual({ instanceId: "i1" });
    expect(marketingFromSnapshot("i1", "p1", null)).toEqual({ instanceId: "i1", postId: "p1" });
  });
});

describe("snapshotFromJob", () => {
  it("reads the saved post, with the platforms of its targets", () => {
    const job = { scheduledFor: null, content: JSON.stringify({ title: "Saved", text: "Saved caption", format: "single" }), targets: [{ accountId: "a1", account: { platform: "linkedin" } }, { accountId: "a2", account: { platform: "linkedin" } }] };
    expect(snapshotFromJob("p1", job as never)).toMatchObject({ postId: "p1", title: "Saved", caption: "Saved caption", format: "single", platforms: ["linkedin"] });
  });
});

// Two "tabs" in one process: a stand-in BroadcastChannel that delivers to every OTHER channel of the same name.
class FakeChannel {
  static all: FakeChannel[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(public name: string) { FakeChannel.all.push(this); }
  postMessage(data: unknown) { if (!FakeChannel.all.includes(this)) return; /* a channel of an earlier test */ for (const c of FakeChannel.all) if (c !== this && c.name === this.name) c.onmessage?.({ data }); }
  close() { FakeChannel.all = FakeChannel.all.filter((c) => c !== this); }
}

describe("publish / subscribe", () => {
  const snap = (over: Record<string, unknown> = {}) => buildBasicInfoSnapshot({ postId: "p1", form: { ...form, ...over }, accounts });
  beforeEach(() => {
    FakeChannel.all = [];
    vi.stubGlobal("BroadcastChannel", FakeChannel);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("the Studio asks and gets the form as it is now, then every change", () => {
    let current: ReturnType<typeof snap> | null = snap();
    const pub = publishBasicInfo("p1", () => current);
    const got: string[] = [];
    subscribeBasicInfo("p1", (s) => got.push(s.title));
    expect(got).toEqual(["Spring sale"]);
    pub.push(snap({ title: "Edited" }));
    expect(got).toEqual(["Spring sale", "Edited"]);
  });

  it("answers nothing while the form is not ready (never an empty form posing as the person's words)", () => {
    publishBasicInfo("p1", () => null);
    const got: unknown[] = [];
    subscribeBasicInfo("p1", (s) => got.push(s));
    expect(got).toEqual([]);
  });

  it("ignores the other post's requests and snapshots", () => {
    const pub = publishBasicInfo("p1", () => snap());
    const got: unknown[] = [];
    subscribeBasicInfo("p2", (s) => got.push(s));
    pub.push(snap({ title: "x" }));
    expect(got).toEqual([]);
  });

  it("stops: a closed page answers nobody and a closed Studio hears nothing", () => {
    const pub = publishBasicInfo("p1", () => snap());
    pub.stop();
    const got: unknown[] = [];
    const stop = subscribeBasicInfo("p1", (s) => got.push(s));
    expect(got).toEqual([]);
    stop();
    expect(FakeChannel.all).toEqual([]);
  });

  it("says closed once when the page stops, and a Studio of that post drops its snapshot; another post's Studio does not", () => {
    const pub = publishBasicInfo("p1", () => snap());
    const log: string[] = [];
    subscribeBasicInfo("p1", (s) => log.push(`snap:${s.title}`), () => log.push("closed"));
    subscribeBasicInfo("p2", () => {}, () => log.push("closed-p2"));
    pub.stop();
    pub.stop(); // no second "closed"
    expect(log).toEqual(["snap:Spring sale", "closed"]);
  });

  it("pagehide says closed once; a later change (a restored page) is live again and closes again", () => {
    const pub = publishBasicInfo("p1", () => snap());
    const log: string[] = [];
    subscribeBasicInfo("p1", (s) => log.push(`snap:${s.title}`), () => log.push("closed"));
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new Event("pagehide"));
    pub.push(snap({ title: "Back" }));
    window.dispatchEvent(new Event("pagehide"));
    expect(log).toEqual(["snap:Spring sale", "closed", "snap:Back", "closed"]);
    pub.stop(); // already closed since the last snapshot: not said again
    expect(log).toEqual(["snap:Spring sale", "closed", "snap:Back", "closed"]);
  });

  it("is a no-op where BroadcastChannel does not exist", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("BroadcastChannel", undefined);
    const pub = publishBasicInfo("p1", () => snap());
    expect(() => { pub.push(snap()); pub.stop(); subscribeBasicInfo("p1", () => {})(); }).not.toThrow();
  });
});
