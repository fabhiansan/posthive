import { describe, expect, it } from "vitest";
import { isPathA, previewOf, previewSubmission, readArtifacts } from "./design-preview";

const art = (files: string[], format = "png") => ({ platform: "linkedin", format, slides: files.length, width: 1080, height: 1350, files });
const sub = (id: string, number: number, status: string, artifacts: unknown = [art(["/a.png"])]) => ({ id, number, status, artifacts, canvasInstanceId: null });

describe("isPathA", () => {
  it("is the flag, not the approved id", () => {
    expect(isPathA({ requiresApprovedSubmission: true })).toBe(true);
    expect(isPathA({ requiresApprovedSubmission: false })).toBe(false);
    expect(isPathA({})).toBe(false);
    expect(isPathA({ studio: true })).toBe(true);
    expect(isPathA({ requiresApprovedSubmission: false, studio: false })).toBe(false);
  });
});

describe("previewSubmission", () => {
  const rows = [sub("s1", 1, "approved"), sub("s3", 3, "pending"), sub("s2", 2, "changes_requested"), sub("s4", 4, "changes_requested")];

  it("approved: exactly the approved id, even unsorted with newer rows; a missing row is null", () => {
    expect(previewSubmission({ approvedSubmissionId: "s1", approvalStatus: "approved", submissions: rows })?.id).toBe("s1");
    expect(previewSubmission({ approvedSubmissionId: "nope", approvalStatus: "approved", submissions: rows })).toBeNull();
  });
  it("a pointer is strict about the row's status: an approved id on a pending row is null", () => {
    expect(previewSubmission({ approvedSubmissionId: "s3", approvalStatus: "approved", submissions: rows })).toBeNull();
  });
  it("publishing: exactly the publish_ready row the pointer names, never a newer, a pending or a wrong-status one", () => {
    const list = [sub("p1", 1, "publish_ready"), sub("p2", 2, "publish_ready"), sub("s3", 3, "pending")];
    expect(previewSubmission({ publishingSubmissionId: "p1", approvalStatus: null, submissions: list })?.id).toBe("p1");
    expect(previewSubmission({ publishingSubmissionId: "gone", approvalStatus: null, submissions: list })).toBeNull();
    expect(previewSubmission({ publishingSubmissionId: "s3", approvalStatus: null, submissions: list })).toBeNull();
    // no pointer: a publish_ready row is not picked on its own
    expect(previewSubmission({ approvalStatus: null, submissions: list })).toBeNull();
  });
  it("pending: the newest pending one", () => {
    expect(previewSubmission({ approvalStatus: "pending", submissions: [sub("a", 1, "pending"), sub("b", 2, "pending")] })?.id).toBe("b");
    expect(previewSubmission({ approvalStatus: "pending", submissions: [sub("a", 1, "approved")] })).toBeNull();
  });
  it("rejected: the newest changes_requested one", () => {
    expect(previewSubmission({ approvalStatus: "rejected", submissions: rows })?.id).toBe("s4");
  });
  it("approved with no id, a draft, or no list: null", () => {
    expect(previewSubmission({ approvalStatus: "approved", submissions: rows })).toBeNull();
    expect(previewSubmission({ approvalStatus: null, submissions: rows })).toBeNull();
    expect(previewSubmission({ approvalStatus: "pending" })).toBeNull();
  });
  it("does not reorder the caller's list", () => {
    const list = [sub("a", 1, "pending"), sub("b", 2, "pending")];
    previewSubmission({ approvalStatus: "pending", submissions: list });
    expect(list.map((s) => s.id)).toEqual(["a", "b"]);
  });
});

describe("readArtifacts", () => {
  it("keeps well formed artifacts and drops the rest", () => {
    const good = art(["/a.png", "/b.png"]);
    expect(readArtifacts([good, null, 3, { ...good, format: "gif" }, { ...good, files: [] }, { ...good, files: ["/a", 2] }, { ...good, width: "1" }, { ...good, platform: 1 }])).toEqual([good]);
    expect(readArtifacts("x")).toEqual([]);
    expect(readArtifacts(undefined)).toEqual([]);
  });
});

describe("previewOf", () => {
  const pending = (artifacts: unknown) => previewOf({ approvalStatus: "pending", submissions: [sub("s1", 1, "pending", artifacts)] });

  it("one image artifact, files in order", () => {
    expect(pending([art(["/2.png", "/1.png"])])).toEqual({ kind: "images", files: ["/2.png", "/1.png"], width: 1080, height: 1350 });
  });
  it("several image artifacts: the one with the most files, the first on a tie, never combined", () => {
    expect(pending([art(["/a.png"]), art(["/b1.png", "/b2.png"]), art(["/c1.png", "/c2.png"])])).toMatchObject({ files: ["/b1.png", "/b2.png"] });
    expect(pending([art(["/a.png"]), art(["/b.png"])])).toMatchObject({ files: ["/a.png"] });
  });
  it("an image beats a PDF; a PDF alone is a pdf preview", () => {
    expect(pending([art(["/d.pdf"], "pdf"), art(["/a.jpg"], "jpeg")])).toMatchObject({ kind: "images", files: ["/a.jpg"] });
    expect(pending([art(["/d.pdf"], "pdf")])).toEqual({ kind: "pdf", file: "/d.pdf", slides: 1 });
  });
  it("invalid artifacts or a missing row are unavailable; a post never submitted is empty", () => {
    expect(pending([{ nope: 1 }])).toEqual({ kind: "unavailable" });
    expect(pending("garbage")).toEqual({ kind: "unavailable" });
    expect(previewOf({ approvedSubmissionId: "x", approvalStatus: "approved", submissions: [] })).toEqual({ kind: "unavailable" });
    expect(previewOf({ approvalStatus: null, submissions: [] })).toEqual({ kind: "empty" });
    expect(previewOf({ publishingSubmissionId: "x", approvalStatus: null, submissions: [] })).toEqual({ kind: "unavailable" });
  });
  it("a no-approval post previews its publish_ready snapshot", () => {
    expect(previewOf({ publishingSubmissionId: "p1", approvalStatus: null, submissions: [sub("p1", 1, "publish_ready", [art(["/p.png"])])] })).toMatchObject({ kind: "images", files: ["/p.png"] });
  });
});
