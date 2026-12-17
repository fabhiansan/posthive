import { describe, expect, it } from "vitest";
import { reconcileExternalId as id } from "./reconcileId.js";

describe("reconcileExternalId: LinkedIn keeps only a whole urn", () => {
  it.each([
    ["urn:li:share:7001", "urn:li:share:7001"],
    ["  urn:li:ugcPost:7002  ", "urn:li:ugcPost:7002"],
    ["URN:LI:ACTIVITY:7003", "urn:li:activity:7003"],
    ["https://www.linkedin.com/feed/update/urn:li:share:7001/", "urn:li:share:7001"],
    ["https://www.linkedin.com/feed/update/urn:li:activity:7001?utm_source=share", "urn:li:activity:7001"],
    ["https://www.linkedin.com/feed/update/urn%3Ali%3AugcPost%3A7004/", "urn:li:ugcPost:7004"],
    ["https://www.linkedin.com/posts/rina-x_launch-activity-7123456789012345678-AbCd?utm_source=share", "urn:li:activity:7123456789012345678"],
    ["https://www.linkedin.com/posts/rina-x_launch-ugcPost-7123456789012345678", "urn:li:ugcPost:7123456789012345678"],
  ])("%s -> %s", (pasted, urn) => expect(id("linkedin", pasted)).toBe(urn));

  it.each([
    "urn:li:share:7001abc", // digits then garbage
    "urn:li:share:7001 and more",
    "urn:li:share:7001/extra",
    "see urn:li:share:7001",
    "urn:li:person:7001",
    "https://www.linkedin.com/feed/update/urn:li:share:7001/extra/path",
    "https://www.linkedin.com/feed/update/urn:li:share:7001abc/",
    "https://www.linkedin.com/posts/rina-x_launch-activity-7123abc",
    "https://www.linkedin.com/feed/something",
    "https://example.com/feed/update/urn:li:share:7001/",
    "urn%3Ali%3Ashare%3A7001%20junk",
    "",
  ])("%j is not an id", (pasted) => expect(id("linkedin", pasted)).toBeNull());

  it("a malformed escape is used as it is, never thrown", () => {
    expect(id("linkedin", "urn:li:share:7001%E0%A4%A")).toBeNull();
    expect(id("linkedin", "%E0%A4%A urn:li:share:7001")).toBeNull();
  });
});

describe("reconcileExternalId: another platform keeps the id as typed", () => {
  it("trims, and refuses empty, over 200 characters and control characters", () => {
    expect(id("bluesky", "  at://x/3k ")).toBe("at://x/3k");
    expect(id("bluesky", "x".repeat(200))).toHaveLength(200);
    for (const bad of ["", "   ", "x".repeat(201), "a\nb", "a\tb", "a\u007fb"]) expect(id("bluesky", bad)).toBeNull();
  });
});
