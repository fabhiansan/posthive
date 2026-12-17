// @vitest-environment jsdom
// The approver's LinkedIn preview of a carousel is a document named after the post, not the "Carousel" fallback.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReviewDialog } from "./ReviewDialog";
import type { Job } from "../lib/jobTypes";

vi.mock("./MediaStage", () => ({ MediaStage: () => null, toMediaItems: (urls: string[]) => urls.map((url) => ({ url, previewUrl: url, name: url })) }));

afterEach(cleanup);

const job = {
  id: "j1",
  scheduledFor: null,
  status: "draft",
  commentText: null,
  dryRun: false,
  createdAt: "2026-01-01T00:00:00Z",
  content: JSON.stringify({ text: "Caption", title: "Q4 launch", mediaUrls: ["/u/1.png", "/u/2.png"] }),
  targets: [{ accountId: "a1", account: { platform: "linkedin", displayName: "Acme", avatarUrl: null } }],
} as unknown as Job;

describe("ReviewDialog LinkedIn preview", () => {
  it("names the carousel document after the post's title", () => {
    render(<ReviewDialog job={job} onClose={() => {}} onApprove={async () => {}} onReject={async () => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Platform preview" }));
    expect(screen.getByText("PDF · 2 pages")).toBeTruthy();
    expect(screen.queryByText("Carousel")).toBeNull();
    expect(screen.getAllByText("Q4 launch")).toHaveLength(2); // the dialog heading and the document title
  });
});
