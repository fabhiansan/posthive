// How many files one post takes: the platform decides (an Instagram carousel is 20 slides), not the plan.
import { describe, expect, it } from "vitest";
import { MAX_POST_FILES, PLANS } from "./plans.js";

describe("files per post", () => {
  it("is 20, Instagram's carousel limit", () => {
    expect(MAX_POST_FILES).toBe(20);
  });

  it("is the same for the trial and every paid plan; only a cancelled workspace posts nothing", () => {
    for (const id of ["trialing", "creator", "pro", "team"] as const) expect(PLANS[id].maxImagesPerPost, id).toBe(MAX_POST_FILES);
    expect(PLANS.cancelled.maxImagesPerPost).toBe(0);
  });
});
