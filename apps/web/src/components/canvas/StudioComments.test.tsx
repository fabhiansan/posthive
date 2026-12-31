// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const h = vi.hoisted(() => ({ fetchJob: vi.fn(), review: vi.fn() }));
vi.mock("@/lib/jobActions", async (orig) => ({ ...(await orig<typeof import("@/lib/jobActions")>()), fetchJob: h.fetchJob }));
vi.mock("@/lib/review", async (orig) => ({ ...(await orig<typeof import("@/lib/review")>()), fetchSubmissionReview: h.review }));

import { groupComments, hasDesignComments, StudioComments, useStudioFeedback, type StudioComment, type StudioFeedback } from "./StudioComments";

const c = (id: string, position: number, slideId: string | null, patch: Partial<StudioComment> = {}): StudioComment => ({
  id, targetId: `t${id}`, position, slideId, body: id, categories: ["design"], authorName: "A", createdAt: "", targetKind: "image", targetWidth: 100, targetHeight: 100, ...patch,
});
const shape = (g: ReturnType<typeof groupComments>) => g.map((x) => [x.label, x.index, x.comments.map((m) => m.id)]);

afterEach(cleanup);

describe("groupComments", () => {
  it("places a verified comment by its slide id, ignoring its old position", () => {
    expect(shape(groupComments([c("a", 1, "sa"), c("b", 2, "sb")], ["sb", "sa"]))).toEqual([["Slide 1", 0, ["b"]], ["Slide 2", 1, ["a"]]]);
  });

  it("a slide id that left the deck stays under its old position, marked removed, with no index", () => {
    expect(shape(groupComments([c("a", 1, "sa"), c("b", 2, "gone")], ["sa", "sc"]))).toEqual([["Slide 1", 0, ["a"]], ["Slide 2 (removed)", null, ["b"]]]);
  });

  it("a comment without a slide id is never mapped to a current slide by position, whatever the deck", () => {
    const legacy = [c("a", 2, null), c("b", 3, null), c("z", 0, null)];
    const expected = [["Slide 0 (legacy mapping unavailable)", null, ["z"]], ["Slide 2 (legacy mapping unavailable)", null, ["a"]], ["Slide 3 (legacy mapping unavailable)", null, ["b"]]];
    expect(shape(groupComments(legacy, ["sa", "sb"]))).toEqual(expected); // an unchanged deck
    expect(shape(groupComments(legacy, ["sb", "sa"]))).toEqual(expected); // a reordered deck
    expect(shape(groupComments(legacy, []))).toEqual(expected); // the original slide no longer exists
    expect(groupComments(legacy, ["sa", "sb", "sc", "sd"]).every((g) => g.index === null && g.key.startsWith("legacy:"))).toBe(true);
  });

  it("a legacy group is never merged with a verified or removed group of the same position", () => {
    const groups = groupComments([c("v", 2, "sb"), c("l", 2, null), c("r", 2, "gone"), c("l2", 2, null)], ["sa", "sb"]);
    expect(shape(groups)).toEqual([["Slide 2", 1, ["v"]], ["Slide 2 (removed)", null, ["r"]], ["Slide 2 (legacy mapping unavailable)", null, ["l", "l2"]]]);
    expect(groups.map((g) => g.key)).toEqual(["slide:1", "removed:gone:2", "legacy:2"]);
  });

  it("current slides come first, in order; removed and legacy ones after, by position", () => {
    expect(shape(groupComments([c("g", 9, "gone"), c("b", 2, "sb"), c("l", 1, null), c("a", 1, "sa")], ["sa", "sb"]))).toEqual([
      ["Slide 1", 0, ["a"]],
      ["Slide 2", 1, ["b"]],
      ["Slide 1 (legacy mapping unavailable)", null, ["l"]],
      ["Slide 9 (removed)", null, ["g"]],
    ]);
  });
});

describe("duplicate comments", () => {
  it("groupComments shows a comment id once, even when the same comment arrives under two targets", () => {
    const groups = groupComments([c("a", 1, "sa"), c("a", 1, "sa", { targetId: "t-other" }), c("a", 2, "sb"), c("l", 1, null), c("l", 1, null)], ["sa", "sb"]);
    expect(shape(groups)).toEqual([["Slide 1", 0, ["a"]], ["Slide 1 (legacy mapping unavailable)", null, ["l"]]]);
  });

  it("the pinned submission is read once per load, deduped by id after a retry, and nothing is ever written", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    h.fetchJob.mockReset().mockResolvedValue({ id: "p1", status: "draft", approvalStatus: "rejected", content: "{}", targets: [], submissions: [{ id: "s2", status: "changes_requested" }] });
    const raw = (id: string, targetId: string) => ({ id, targetId, position: 1, body: id, categories: ["design"], authorName: "A", createdAt: "" });
    h.review.mockReset().mockResolvedValue({
      submission: { note: null },
      targets: [{ id: "t1", position: 1, kind: "image", slideId: "other" }, { id: "t2", position: 1, kind: "image", slideId: null }],
      comments: [raw("c1", "t1"), raw("c1", "t2"), raw("c2", "t2"), raw("c2", "t2")],
    });
    const link = { postJobId: "p1", submissionId: "s1", slideByTargetId: { t1: "sa" } };
    const { result } = renderHook(() => useStudioFeedback("p1", link));
    const ids = () => (result.current.feedback.state === "ready" ? result.current.feedback.comments.map((m) => `${m.id}:${m.slideId}`) : null);
    await waitFor(() => expect(ids()).toEqual(["c1:sa", "c2:null"])); // first copy wins; the unmapped target stays legacy
    act(() => result.current.retry());
    await waitFor(() => expect(h.review).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(ids()).toEqual(["c1:sa", "c2:null"]));
    expect(h.review.mock.calls).toEqual([["p1", "s1"], ["p1", "s1"]]); // the exact pinned submission, never the newest s2
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("hasDesignComments", () => {
  it("requires actual comments: a general note or suggestions alone do not show the tab", () => {
    expect(hasDesignComments({ state: "ready", note: "Only a note", comments: [] })).toBe(false);
    expect(hasDesignComments({ state: "ready", note: null, comments: [] })).toBe(false);
    expect(hasDesignComments({ state: "loading" })).toBe(false);
    expect(hasDesignComments({ state: "error" })).toBe(false);
    expect(hasDesignComments({ state: "none" })).toBe(false);
    expect(hasDesignComments({ state: "ready", note: "Also a note", comments: [c("a", 1, "sa")] })).toBe(true);
  });
});

describe("StudioComments list", () => {
  const comments: StudioComment[] = [
    c("c1", 1, "sa", { anchorX: 0.25, anchorY: 0.6, body: "Spatial one", authorName: "Admin Ana", categories: ["design"] }),
    c("c2", 1, "sa", { anchorX: null, anchorY: null, body: "Plain note", categories: ["text_data"] }),
    c("c3", 1, "sa", { anchorX: 0.5, anchorY: 0.5, body: "Size changed", targetWidth: 200, targetHeight: 100 }),
    c("c4", 2, "sb", { anchorX: 0.4, anchorY: 0.5, body: "Second slide pin" }),
    c("c5", 2, "gone", { anchorX: 0.5, anchorY: 0.5, body: "Removed one" }),
    c("c6", 3, null, { anchorX: 0.2, anchorY: 0.2, body: "Legacy one" }),
  ];
  const feedback: StudioFeedback = { state: "ready", note: "Please fix", comments };
  const sizes = [{ width: 100, height: 100 }, { width: 100, height: 100 }];

  function renderList(props: Partial<React.ComponentProps<typeof StudioComments>> = {}) {
    const onSelectSlide = vi.fn();
    const onSelectComment = vi.fn();
    const result = render(
      <StudioComments feedback={feedback} slideIds={["sa", "sb"]} slideSizes={sizes} activeSlide={0} onSelectSlide={onSelectSlide} onRetry={() => {}} onSelectComment={onSelectComment} {...props} />,
    );
    return { ...result, onSelectSlide, onSelectComment };
  }

  it("shows spatial and non-spatial comments together, numbered via the shared pins, with mapping-unavailable labels", () => {
    renderList();
    const spatial = screen.getByRole("button", { name: "Pin 1, comment by Admin Ana: Spatial one; Categories: Design" });
    expect(within(spatial).getByText("Pin 1")).toBeTruthy();
    expect(spatial.getAttribute("aria-pressed")).toBe("false");
    expect(spatial.className).toContain("focus-visible:ring-neutral-950");
    expect(spatial.className).toContain("cursor-pointer");
    expect(within(spatial).getByText("Admin Ana")).toBeTruthy();
    expect(within(spatial).getByText("Design")).toBeTruthy();

    const plain = screen.getByRole("button", { name: "Comment by A: Plain note; Categories: Text / data" });
    expect(within(plain).queryByText(/Pin /)).toBeNull();
    expect(within(plain).getByText("Text / data")).toBeTruthy();

    const mismatch = screen.getByRole("button", { name: "Comment by A: Size changed; Mapping unavailable: slide size changed; Categories: Design" });
    expect(within(mismatch).queryByText(/Pin /)).toBeNull();
    expect(within(mismatch).getByText("Mapping unavailable: slide size changed")).toBeTruthy();

    const removed = screen.getByRole("region", { name: "Slide 2 (removed)" });
    expect(within(removed).getByText("Removed one")).toBeTruthy();
    expect(within(removed).queryByRole("button", { name: /^Slide 2/ })).toBeNull(); // no heading/navigation button
    expect(within(removed).queryByText(/Pin /)).toBeNull();

    const legacy = screen.getByRole("region", { name: "Slide 3 (legacy mapping unavailable)" });
    expect(within(legacy).getByText("Legacy one")).toBeTruthy();
    expect(within(legacy).queryByRole("button", { name: /^Slide/ })).toBeNull();
    expect(within(legacy).queryByText(/Pin /)).toBeNull();

    // Slide 2's own pin is numbered from its verified slide; removed/legacy comments never leak onto it.
    const second = screen.getByRole("region", { name: "Slide 2" });
    expect(within(second).getByRole("button", { name: "Pin 1, comment by A: Second slide pin; Categories: Design" })).toBeTruthy();
    expect(within(second).queryByText("Removed one")).toBeNull();
  });

  it("maps by verified slide id through a reordered deck, never by position", () => {
    renderList({ slideIds: ["sb", "sa"] });
    expect(within(screen.getByRole("region", { name: "Slide 1" })).getByText("Second slide pin")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Slide 2" })).getByText("Spatial one")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Slide 2 (removed)" })).getByText("Removed one")).toBeTruthy();
  });

  it("makes every item a read-only selection button and reports callbacks without navigating removed/legacy comments", async () => {
    const { onSelectComment, onSelectSlide } = renderList();
    await userEvent.click(screen.getByRole("button", { name: "Pin 1, comment by Admin Ana: Spatial one; Categories: Design" }));
    expect(onSelectComment).toHaveBeenLastCalledWith("c1");
    expect(onSelectSlide).not.toHaveBeenCalled(); // click does not bubble to the group's navigation

    await userEvent.click(screen.getByRole("button", { name: "Comment by A: Removed one; Categories: Design" }));
    expect(onSelectComment).toHaveBeenLastCalledWith("c5");
    expect(onSelectSlide).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Comment by A: Legacy one; Categories: Design" }));
    expect(onSelectComment).toHaveBeenLastCalledWith("c6");
    expect(onSelectSlide).not.toHaveBeenCalled();

    const heading = within(screen.getByRole("region", { name: "Slide 1" })).getByRole("button", { name: "Slide 1" });
    expect(heading.className).toContain("focus-visible:ring-brand-800");
    expect(heading.className).toContain("cursor-pointer");
    await userEvent.click(heading);
    expect(onSelectSlide).toHaveBeenLastCalledWith(0);
    // Read only: only slide headings and comment selection buttons exist.
    const panel = screen.getByRole("button", { name: "Pin 1, comment by Admin Ana: Spatial one; Categories: Design" }).closest<HTMLElement>("div")!;
    expect(within(panel).queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /\b(Reply|Resolve|Delete|Edit|Remove)\b/i })).toBeNull();
  });

  it("highlights the selected comment item without a redundant li aria-current, and focuses only on a new focus signal", async () => {
    renderList({ selectedCommentId: "c4" });
    const selected = screen.getByRole("button", { name: "Pin 1, comment by A: Second slide pin; Categories: Design" });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    const li = selected.closest("li")!;
    expect(li.getAttribute("aria-current")).toBeNull();
    expect(li.className).toContain("border-brand-700");
    expect(li.className).toContain("ring-brand-700");
    expect(document.activeElement).not.toBe(selected); // manual reopen of Comments must not steal focus

    cleanup();
    const onFocusHandled = vi.fn();
    renderList({ selectedCommentId: "c4", focusCommentSignal: 1, handledFocusSignal: 0, onFocusHandled });
    const focused = screen.getByRole("button", { name: "Pin 1, comment by A: Second slide pin; Categories: Design" });
    expect(document.activeElement).toBe(focused);
    await waitFor(() => expect(onFocusHandled).toHaveBeenCalledWith(1));

    cleanup();
    renderList({ selectedCommentId: "c4", focusCommentSignal: 1, handledFocusSignal: 1 });
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Pin 1, comment by A: Second slide pin; Categories: Design" }));
  });

  it("keeps removed and legacy comments selectable even when no slide navigation callback is supplied", async () => {
    const onSelectSlide = vi.fn();
    render(<StudioComments feedback={feedback} slideIds={["sa", "sb"]} slideSizes={sizes} activeSlide={0} onSelectSlide={onSelectSlide} onRetry={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Comment by A: Plain note; Categories: Text / data" }));
    expect(onSelectSlide).toHaveBeenLastCalledWith(0);
    await userEvent.click(screen.getByRole("button", { name: "Comment by A: Removed one; Categories: Design" }));
    expect(onSelectSlide).toHaveBeenCalledTimes(1);
  });
});
