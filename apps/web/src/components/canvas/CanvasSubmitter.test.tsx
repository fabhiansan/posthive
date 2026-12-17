// @vitest-environment jsdom
// The submitter draws the same files for both actions; only the last call differs: review (/submit) or the workspace without
// review (/schedule with the time). Drawing, uploading and the canvas are stubbed: this is about what is sent and what is cleaned up.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  fetchJob: vi.fn(),
  scheduleCanvasPost: vi.fn(),
  submitContent: vi.fn(),
  uploadDesignFile: vi.fn(),
  discardDesignFile: vi.fn(),
  packSubmission: vi.fn(),
  draw: vi.fn(),
}));

vi.mock("@/lib/canvas", () => ({ canvasProblem: (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback), editorFonts: () => [] }));
vi.mock("@/lib/designExport", () => ({ uploadDesignFile: h.uploadDesignFile, discardDesignFile: h.discardDesignFile }));
vi.mock("@/lib/jobActions", () => ({ fetchJob: h.fetchJob, scheduleCanvasPost: h.scheduleCanvasPost }));
vi.mock("@/lib/submissions", () => ({
  packSubmission: h.packSubmission,
  reviewPlatforms: (p: string[]) => p.filter((x) => x === "linkedin" || x === "instagram"),
  submissionRender: () => ({}),
  submitContent: h.submitContent,
}));
vi.mock("./CanvasEditor", () => ({ slugOf: (n: string) => n }));
vi.mock("./composeSlides", () => ({ composeSlides: () => [{ width: 1080, height: 1350 }] }));
vi.mock("./useCanvasBootstrap", () => ({
  instanceSource: {},
  useOpenedDesign: () => ({ engine: { applyOverrides: () => {} }, design: { name: "Deck", version: 7, overrides: { format: "carousel" }, images: [] }, problem: null, failure: null }),
}));
vi.mock("./SlideRasterizer", async () => {
  const React = await import("react");
  return {
    SlideRasterizer: React.forwardRef((_: unknown, ref: React.Ref<{ draw: typeof h.draw }>) => {
      React.useImperativeHandle(ref, () => ({ draw: h.draw }));
      return null;
    }),
  };
});

import { CanvasSubmitter } from "./CanvasSubmitter";

const ARTIFACT = { platform: "linkedin", format: "pdf", slides: 1, width: 1080, height: 1350 };

beforeEach(() => {
  Object.values(h).forEach((f) => f.mockReset());
  h.fetchJob.mockResolvedValue({ targets: [{ account: { platform: "linkedin" } }] });
  h.draw.mockResolvedValue(new Map([[0, new Blob(["x"])]]));
  h.packSubmission.mockResolvedValue({ artifact: ARTIFACT, files: [{ name: "d.pdf", blob: new Blob(["x"]) }] });
  h.uploadDesignFile.mockResolvedValue({ url: "/uploads/d.pdf" });
  h.discardDesignFile.mockResolvedValue(undefined);
  h.scheduleCanvasPost.mockResolvedValue({});
  h.submitContent.mockResolvedValue({});
});
afterEach(cleanup);

describe("CanvasSubmitter", () => {
  it("submit (the default) sends the drawn files for review, as before", async () => {
    const onDone = vi.fn();
    render(<CanvasSubmitter instanceId="i1" postId="p1" onDone={onDone} />);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ ok: true }));
    expect(h.submitContent).toHaveBeenCalledWith("p1", { instanceVersion: 7, artifacts: [{ ...ARTIFACT, files: ["/uploads/d.pdf"] }] });
    expect(h.scheduleCanvasPost).not.toHaveBeenCalled();
  });

  it("schedule sends the same files with the time and the design version, and never submits", async () => {
    const onDone = vi.fn();
    render(<CanvasSubmitter instanceId="i1" postId="p1" action="schedule" scheduledFor="2030-03-07T01:00:00.000Z" onDone={onDone} />);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ ok: true }));
    expect(h.scheduleCanvasPost).toHaveBeenCalledWith("p1", { scheduledFor: "2030-03-07T01:00:00.000Z", instanceVersion: 7, artifacts: [{ ...ARTIFACT, files: ["/uploads/d.pdf"] }] });
    expect(h.submitContent).not.toHaveBeenCalled();
  });

  it("a refused schedule removes only this attempt's files and says it was not scheduled", async () => {
    h.scheduleCanvasPost.mockRejectedValue("nope");
    const onDone = vi.fn();
    render(<CanvasSubmitter instanceId="i1" postId="p1" action="schedule" scheduledFor="2030-03-07T01:00:00.000Z" onDone={onDone} />);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalledWith({ ok: false, message: "The design could not be prepared, so the post was not scheduled." });
    expect(h.discardDesignFile).toHaveBeenCalledWith("/uploads/d.pdf");
  });

  it("a refused review send keeps the review wording", async () => {
    h.submitContent.mockRejectedValue("nope");
    const onDone = vi.fn();
    render(<CanvasSubmitter instanceId="i1" postId="p1" onDone={onDone} />);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ ok: false, message: "The design could not be sent for review." }));
    expect(h.discardDesignFile).toHaveBeenCalledWith("/uploads/d.pdf");
  });

  it("a server message (such as the design snapshot being required) is shown as it is", async () => {
    h.scheduleCanvasPost.mockRejectedValue(new Error("Send the design with the schedule."));
    const onDone = vi.fn();
    render(<CanvasSubmitter instanceId="i1" postId="p1" action="schedule" scheduledFor="2030-03-07T01:00:00.000Z" onDone={onDone} />);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ ok: false, message: "Send the design with the schedule." }));
  });

  it("schedule with no time draws and uploads nothing", async () => {
    const onDone = vi.fn();
    render(<CanvasSubmitter instanceId="i1" postId="p1" action="schedule" onDone={onDone} />);
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ ok: false, message: "Pick a publishing date and time first." }));
    expect(h.uploadDesignFile).not.toHaveBeenCalled();
    expect(h.scheduleCanvasPost).not.toHaveBeenCalled();
  });
});
