// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  cancel: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("@/lib/canvas", async (orig) => ({ ...(await orig<typeof import("@/lib/canvas")>()), cancelFigImport: h.cancel }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, replace: h.replace }) }));

import { FigWorkflowGuard } from "./FigWorkflowGuard";

const DESCRIPTION = "Leaving this workflow will end your current Figma import session. You will no longer be able to return to the previous Review state, and you may need to import your Figma file again.";
const RELEASE_ERROR = "Couldn't end the Figma import session. Check your connection and try Leave Workflow again.";
const BUNDLE = (designId: string) => `posthive:fig-import-session:${designId}`;
const seed = (designId: string, importId: string) =>
  sessionStorage.setItem(BUNDLE(designId), JSON.stringify({ designId, importId, opened: { importId, fileName: "deck.fig", pages: [] }, pageId: null, picked: [], version: 1 }));

// releaseFigSession caches one promise per id for the page's lifetime: every test needs its own id.
let seq = 0;
const nextId = () => `imp-${++seq}`;

type Props = React.ComponentProps<typeof FigWorkflowGuard>;
function Harness({ links = ["/templates"], active = true, designId = "d1", importId, onReleased = () => undefined, ...rest }: Partial<Props> & { links?: string[]; importId: string }) {
  return (
    <>
      {links.map((href) => <a key={href} href={href}>{href}</a>)}
      <FigWorkflowGuard active={active} designId={designId} importId={importId} onReleased={onReleased} {...rest} />
      <StopNavigation />
    </>
  );
}

/** jsdom cannot follow a link; swallow the default after the guard's capture listener has run. */
function StopNavigation() {
  useEffect(() => {
    const stop = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("click", stop);
    return () => document.removeEventListener("click", stop);
  }, []);
  return null;
}

const link = (href: string) => screen.getByRole("link", { name: href });
const dialog = () => screen.getByRole("alertdialog");
const leaveButton = () => within(dialog()).getByRole("button", { name: "Leave Workflow" });

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/"); // each test builds its own entries from here
  h.cancel.mockReset(); // drop any queued once-values from a previous test
  h.cancel.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FigWorkflowGuard: classification", () => {
  it("lets a return to this workflow's Review, Studio, Template Information or publish page go, with no dialog and no release", async () => {
    const hrefs = [
      "/templates/upload?design=d1&step=review",
      "/templates/upload?design=d1",
      "/canvas/d1",
      `/canvas/d1?returnTo=${encodeURIComponent("/templates/upload?design=d1&step=review")}`,
      "/templates/t9",
      "/templates/t9/publish",
    ];
    render(<Harness importId={nextId()} links={hrefs} templateId="t9" />);
    for (const href of hrefs) await userEvent.click(link(href));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("the bare Studio link is internal for this design only, with the bundle intact", async () => {
    const importId = nextId();
    seed("d1", importId);
    render(<Harness importId={importId} links={["/canvas/d1", "/canvas/d2"]} />);
    await userEvent.click(link("/canvas/d1"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(BUNDLE("d1"))).not.toBeNull();
    await userEvent.click(link("/canvas/d2"));
    expect(within(dialog()).getByText("Leave Figma Import?")).toBeTruthy();
  });

  it("a template page or its publish step is internal only for the template this workflow holds", async () => {
    render(<Harness importId={nextId()} links={["/templates/t8", "/templates/t8/publish", "/templates/t9?x=1"]} templateId="t9" />);
    for (const href of ["/templates/t8", "/templates/t8/publish", "/templates/t9?x=1"]) {
      await userEvent.click(link(href));
      expect(within(dialog()).getByText("Leave Figma Import?")).toBeTruthy();
      await userEvent.click(within(dialog()).getByRole("button", { name: "Stay" }));
    }
    expect(h.cancel).not.toHaveBeenCalled();
    cleanup();
    // with no template known, even the matching shape is a leave
    render(<Harness importId={nextId()} links={["/templates/t9", "/templates/t9/publish"]} />);
    for (const href of ["/templates/t9", "/templates/t9/publish"]) {
      await userEvent.click(link(href));
      expect(within(dialog()).getByText("Leave Figma Import?")).toBeTruthy();
      await userEvent.click(within(dialog()).getByRole("button", { name: "Stay" }));
    }
  });

  it("opens the dialog for another in-app route", async () => {
    render(<Harness importId={nextId()} />);
    await userEvent.click(link("/templates"));
    expect(within(dialog()).getByText("Leave Figma Import?")).toBeTruthy();
    expect(within(dialog()).getByText(DESCRIPTION)).toBeTruthy();
    expect(within(dialog()).getByRole("button", { name: "Stay" })).toBeTruthy();
    expect(leaveButton()).toBeTruthy();
  });

  it("treats the bare /templates/upload (and /templates/upload/publish) as a leave, not this workflow", async () => {
    render(<Harness importId={nextId()} links={["/templates/upload", "/templates/upload/publish"]} />);
    for (const href of ["/templates/upload", "/templates/upload/publish"]) {
      await userEvent.click(link(href));
      expect(within(dialog()).getByText("Leave Figma Import?")).toBeTruthy();
      await userEvent.click(within(dialog()).getByRole("button", { name: "Stay" }));
    }
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe("FigWorkflowGuard: link exit", () => {
  it("Stay releases nothing, keeps the bundle and does not navigate", async () => {
    const importId = nextId();
    seed("d1", importId);
    render(<Harness importId={importId} />);
    await userEvent.click(link("/templates"));
    await userEvent.click(within(dialog()).getByRole("button", { name: "Stay" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(h.push).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(BUNDLE("d1"))).not.toBeNull();
  });

  it("Leave Workflow sends one DELETE even on a double click, clears the bundle and then navigates", async () => {
    const importId = nextId();
    seed("d1", importId);
    const onReleased = vi.fn();
    render(<Harness importId={importId} onReleased={onReleased} />);
    await userEvent.click(link("/templates"));
    const button = leaveButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates"));
    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem(BUNDLE("d1"))).toBeNull();
    expect(onReleased).toHaveBeenCalledTimes(1);
  });

  it("a session already gone (404 or FIG_NOT_FOUND) counts as released", async () => {
    for (const err of [
      Object.assign(new Error("gone"), { status: 404 }),
      Object.assign(new Error("gone"), { data: { code: "FIG_NOT_FOUND" } }),
    ]) {
      const importId = nextId();
      h.cancel.mockRejectedValueOnce(err);
      render(<Harness importId={importId} links={["/canvas"]} />);
      await userEvent.click(link("/canvas"));
      await userEvent.click(leaveButton());
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas"));
      cleanup();
    }
  });

  it("a rejected release can be retried: the first confirm keeps the dialog open, the second DELETE navigates", async () => {
    const importId = nextId();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    h.cancel
      .mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }))
      .mockResolvedValueOnce(undefined);
    render(<Harness importId={importId} />);
    await userEvent.click(link("/templates"));

    await userEvent.click(leaveButton());
    await waitFor(() => expect(consoleError).toHaveBeenCalled()); // the failed release was handled
    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeTruthy();
    expect(within(dialog()).getByText(RELEASE_ERROR)).toBeTruthy();
    expect(h.push).not.toHaveBeenCalled();

    await userEvent.click(leaveButton());
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates"));
    expect(h.cancel).toHaveBeenCalledTimes(2);
  });
});

const INFO = "/templates/t9";
const PUBLISH = "/templates/t9/publish";
const REVIEW_URL = "/templates/upload?design=d1&step=review";

/** jsdom traverses its session history in two queued tasks (setImmediate): run the pop inside act and let them land. */
async function back(by = -1) {
  const turn = () => new Promise<void>((resolve) => { setImmediate(resolve); });
  await act(async () => {
    window.history.go(by);
    await turn();
    await turn();
  });
}

/** One page load of the guard at the current URL (each workflow step is its own page). */
const page = (importId: string) => render(<Harness importId={importId} />);

describe("FigWorkflowGuard: browser Back inside the workflow", () => {
  it("Template Information -> Review opens nothing, releases nothing and keeps the bundle", async () => {
    const importId = nextId();
    seed("d1", importId);
    window.history.replaceState(null, "", REVIEW_URL);
    page(importId).unmount(); // the Review page marked that entry
    window.history.pushState(null, "", INFO);
    page(importId); // Template Information marked this one

    const length = window.history.length;
    await back();
    expect(window.location.pathname + window.location.search).toBe(REVIEW_URL);
    expect(window.history.length).toBe(length); // nothing was re-pushed over the entry
    expect((window.history.state as Record<string, unknown> | null)?.__figWorkflow).toBe(importId); // this import's entry
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(BUNDLE("d1"))).not.toBeNull();
  });

  it("Publish Template -> Template Information opens nothing and releases nothing", async () => {
    const importId = nextId();
    seed("d1", importId);
    window.history.replaceState(null, "", INFO);
    page(importId).unmount();
    window.history.pushState(null, "", PUBLISH);
    page(importId);

    const length = window.history.length;
    await back();
    expect(window.location.pathname).toBe(INFO);
    expect(window.history.length).toBe(length);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(BUNDLE("d1"))).not.toBeNull();
  });
});

describe("FigWorkflowGuard: browser Back out of the workflow", () => {
  /** An outside entry, then one workflow page on top of it, guarded and marked. */
  const exitSetup = (href: string, importId: string) => {
    seed("d1", importId);
    window.history.replaceState({ outsideEntry: true }, "", "/templates");
    window.history.pushState(null, "", href);
    page(importId);
  };

  it("from Template Information: the dialog opens and the workflow URL is restored", async () => {
    const importId = nextId();
    exitSetup(INFO, importId);

    await back();
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(window.location.pathname).toBe(INFO); // the exit entry is put back for the decision
    // The workflow's own state comes back, marker included, and none of the outside entry's.
    const state = window.history.state as Record<string, unknown> | null;
    expect(state?.__figWorkflow).toBe(importId);
    expect(state?.outsideEntry).toBeUndefined();
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it.each([
    ["an entry left by another import", "imp-earlier"],
    ["an entry marked before any import existed", null],
  ])("%s is outside this workflow: the dialog opens", async (_label, marker) => {
    const importId = nextId();
    seed("d1", importId);
    window.history.replaceState({ __figWorkflow: marker }, "", REVIEW_URL);
    window.history.pushState(null, "", INFO);
    page(importId); // marks Template Information with THIS import only

    await back();
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(window.location.pathname).toBe(INFO); // restored, waiting for the decision
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("from Publish Template: the dialog opens and the workflow URL is restored", async () => {
    const importId = nextId();
    exitSetup(PUBLISH, importId);

    await back();
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    expect(window.location.pathname).toBe(PUBLISH);
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it("Stay: bundle intact, no DELETE, still on the workflow page", async () => {
    const importId = nextId();
    exitSetup(INFO, importId);
    await back();
    await userEvent.click(await screen.findByRole("button", { name: "Stay" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.cancel).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(BUNDLE("d1"))).not.toBeNull();
    expect(window.location.pathname).toBe(INFO);
  });

  it("Leave Workflow releases once, and only then continues the Back", async () => {
    const importId = nextId();
    exitSetup(INFO, importId);
    await back();
    const go = vi.spyOn(window.history, "go").mockImplementation(() => undefined);

    await userEvent.click(await screen.findByRole("button", { name: "Leave Workflow" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith(-1));
    expect(h.cancel).toHaveBeenCalledTimes(1);
    expect(go.mock.invocationCallOrder[0]).toBeGreaterThan(h.cancel.mock.invocationCallOrder[0]);
    expect(sessionStorage.getItem(BUNDLE("d1"))).toBeNull();
  });

  it("Leave Workflow after a Back lands on the outside page (one re-pushed entry above it)", async () => {
    const importId = nextId();
    exitSetup(INFO, importId);
    await back();

    await userEvent.click(await screen.findByRole("button", { name: "Leave Workflow" }));
    await waitFor(() => expect(window.location.pathname).toBe("/templates"));
    expect(sessionStorage.getItem(BUNDLE("d1"))).toBeNull();
  });

  it("a failed release keeps the dialog, the bundle and the page, shows the error, and a retry clears it and leaves", async () => {
    const importId = nextId();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    exitSetup(INFO, importId);
    await back();

    let finish!: () => void;
    h.cancel
      .mockRejectedValueOnce(Object.assign(new Error("boom 500 at https://api.example/fig"), { status: 500 }))
      .mockReturnValueOnce(new Promise<void>((resolve) => { finish = () => resolve(undefined); }));

    await userEvent.click(await screen.findByRole("button", { name: "Leave Workflow" }));
    await waitFor(() => expect(within(dialog()).getByRole("alert")).toBeTruthy());
    expect(within(dialog()).getByText(RELEASE_ERROR)).toBeTruthy();
    expect(screen.queryByText(/boom|https:\/\/api\.example|500/)).toBeNull(); // never the raw failure
    expect(screen.queryByRole("alertdialog")).toBeTruthy();
    expect(window.location.pathname).toBe(INFO); // still inside the workflow
    expect(sessionStorage.getItem(BUNDLE("d1"))).not.toBeNull();
    expect(consoleError).toHaveBeenCalled(); // handled, not surfaced

    await userEvent.click(within(dialog()).getByRole("button", { name: "Leave Workflow" }));
    expect(within(dialog()).queryByRole("alert")).toBeNull(); // the retry starts clean
    await act(async () => { finish(); });
    await waitFor(() => expect(window.location.pathname).toBe("/templates"));
    expect(h.cancel).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem(BUNDLE("d1"))).toBeNull();
  });
});

describe("FigWorkflowGuard: tab unload", () => {
  it("prompts on beforeunload while active and not after", () => {
    const { rerender } = render(<Harness importId={nextId()} />);
    let event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);

    rerender(<Harness importId={nextId()} active={false} />);
    event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});
