// The pure rules behind the reload banner (F4.3). No DOM, no timers: the polling itself is wired in the provider.
import { describe, expect, it } from "vitest";
import { bannerReason, buildMismatch, OPTIMISTIC, type Health } from "./capabilities";

const health = (over: Partial<Health> = {}): Health => ({ ok: true, build: null, paintWrite: true, deckWrite: true, ...over });

describe("buildMismatch", () => {
  it("is a mismatch only when both builds are known and differ", () => {
    expect(buildMismatch("b2", "b1")).toBe(true);
    expect(buildMismatch("b1", "b1")).toBe(false);
    expect(buildMismatch(null, "b1")).toBe(false); // this deploy was never stamped with a build id
    expect(buildMismatch("b2", undefined)).toBe(false); // the tab's build lane does not pass one yet
  });
});

describe("bannerReason", () => {
  it("stays quiet until a health answer arrives, whatever the tab has seen", () => {
    expect(bannerReason(null, null, "b1")).toBeNull();
    expect(bannerReason(OPTIMISTIC, null, "b2")).toBeNull();
  });

  it("asks for a reload when the server's build differs from the tab's", () => {
    expect(bannerReason(OPTIMISTIC, health({ build: "b2" }), "b1")).toBe("build");
    expect(bannerReason(OPTIMISTIC, health({ build: "b1" }), "b1")).toBeNull();
    expect(bannerReason(OPTIMISTIC, health({ build: "b2" }), undefined)).toBeNull(); // no build id inlined: nothing to compare
  });

  it("asks for a reload when paint changed after the tab's first answer", () => {
    expect(bannerReason(OPTIMISTIC, health({ paintWrite: false }), "b1")).toBe("paint-off"); // rollback
    expect(bannerReason({ ...OPTIMISTIC, paintWrite: false }, health({ paintWrite: true }), "b1")).toBe("paint-on"); // Stage 2
    expect(bannerReason(OPTIMISTIC, health({ paintWrite: true }), "b1")).toBeNull();
  });

  it("says nothing about paint while the capabilities are still optimistic (no answer yet)", () => {
    expect(bannerReason(null, health({ paintWrite: false }), "b1")).toBeNull();
    expect(bannerReason(null, health({ paintWrite: true }), "b1")).toBeNull();
  });

  it("the build check wins when both apply (one reload fixes both)", () => {
    expect(bannerReason({ ...OPTIMISTIC, paintWrite: false }, health({ build: "b9", paintWrite: true }), "b1")).toBe("build");
  });
});
