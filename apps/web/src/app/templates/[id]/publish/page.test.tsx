// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DesignTemplate } from "@/lib/templates";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  role: "designer" as string,
  id: "case",
  toast: { toast: vi.fn(), success: vi.fn(), error: vi.fn(), danger: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { name: "Dewi Kusuma", role: h.role } }) }));
vi.mock("@/context/WorkspaceContext", () => ({
  useWorkspace: () => ({ activeWorkspace: { id: "ws-1", name: "Braga Tech", role: h.role, approvalRequired: true }, loading: false }),
}));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/components/TrialUrgentBanner", () => ({ TrialUrgentBanner: () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: vi.fn() }),
  useParams: () => ({ id: h.id }),
  usePathname: () => `/templates/${h.id}/publish`,
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));
vi.mock("@/lib/useNotifications", () => ({
  useNotifications: () => ({ unread: 0, items: null, loading: false, error: null, load: vi.fn(), markRead: vi.fn(), markAllRead: vi.fn() }),
}));

import PublishTemplatePage from "./page";

const CASE: DesignTemplate = {
  id: "case",
  name: "Case Study",
  pillar: "Promotional",
  category: "Case Study",
  linkUrl: "https://www.figma.com/design/AbC/Case-Study",
  previewUrl: null,
  published: false,
  format: "carousel",
  slides: 5,
  platforms: ["linkedin", "instagram"],
  slideImages: [],
  captionGuideline: null,
  createdAt: "2026-11-12T03:00:00.000Z",
  updatedAt: "2026-11-13T03:00:00.000Z",
  createdBy: "Dewi Kusuma",
};

const node = (id: string, type: string, permission: string) => ({ id, type, permission, name: id, parentId: null, visible: true });
const doc = (permissions: [string, string][]) => ({
  schemaVersion: 1,
  width: 1080,
  height: 1350,
  background: { color: "#ffffff" },
  nodes: permissions.map(([type, permission], i) => node(`n${i}`, type, permission)),
});
const EDITABLE = doc([["text", "text"], ["image", "image"], ["rect", "protected"], ["rect", "protected"]]);
const LOCKED = doc([["rect", "protected"], ["text", "protected"]]);

/** A design with its latest revision at `designVersion` (equal to `version`: nothing changed since). */
const design = (document: unknown, version = 3, designVersion = 3) => ({
  id: "d1",
  name: "Case design",
  version,
  updatedAt: "2026-11-14T00:00:00Z",
  template: { id: "case", category: "Case Study", published: false, format: "carousel", slides: 5 },
  latestRevision: { number: 1, designVersion, createdAt: "2026-11-14T00:00:00Z" },
  document,
});

let list: DesignTemplate[];
let stored: ReturnType<typeof design>;
const conflict = (code: string) => Object.assign(new Error("Nothing changed"), { status: 409, data: { code } });
let onPublish: () => unknown;
let onStatus: () => unknown;

let seq = 0;
const nextImportId = () => `imp-${++seq}`; // releaseFigSession caches one DELETE per id for the page's lifetime
const seedBundle = (designId: string, importId: string) =>
  sessionStorage.setItem(`posthive:fig-import-session:${designId}`, JSON.stringify({ designId, importId, opened: { importId, fileName: "deck.fig", pages: [] }, pageId: null, picked: [], version: 1 }));

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  h.role = "designer";
  h.id = "case";
  list = [{ ...CASE, designId: "d1", canvasRevision: 1 }];
  stored = design(EDITABLE);
  onPublish = () => ({ revision: { number: 2, designVersion: stored.version, createdAt: "2026-11-15T00:00:00Z" } });
  onStatus = () => ({ template: { ...list[0], published: true } });
  h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    if (path === "/templates" && !init) return { templates: list };
    if (path === "/canvas/designs/d1" && !init) return { design: stored };
    if (path === "/canvas/designs/d1/publish") return onPublish();
    if (path === "/templates/case/status") return onStatus();
    return { ok: true };
  });
});
afterEach(cleanup);

const calls = (path: string) => h.apiFetch.mock.calls.filter(([p, i]) => p === path && i);
const publishButton = () => screen.getByRole("button", { name: "Publish Template" }) as HTMLButtonElement;
const open = async () => {
  render(<PublishTemplatePage />);
  await screen.findByText("Template summary");
  await waitFor(() => expect(publishButton().disabled).toBe(false));
};
const confirm = async () => {
  await userEvent.click(publishButton());
  const dialog = await screen.findByRole("alertdialog", { name: "Publish this template?" });
  await userEvent.click(within(dialog).getByRole("button", { name: "Yes, publish" }));
};

describe("Publish Template: the page", () => {
  it("shows the summary, the real permission counts, the version, the checklist and the footer", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1, name: "Publish Template" })).toBeTruthy();
    expect(screen.getByText("Your template is ready to publish")).toBeTruthy();
    const summary = within(screen.getByRole("region", { name: "Template summary" }));
    expect(summary.getByText("Case Study", { selector: "p" })).toBeTruthy(); // the cover tile says it too, in a span
    expect(summary.getByText("Draft → Published")).toBeTruthy();
    expect(summary.getByText("Carousel · 5 slides")).toBeTruthy();
    expect(summary.getByText("1080 × 1350 px")).toBeTruthy();
    expect(summary.getByText("LinkedIn · Instagram")).toBeTruthy();
    expect(summary.getByText("Dewi K.")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Publishing destination" })).getAllByRole("listitem")).toHaveLength(2);

    const stats = within(screen.getByRole("region", { name: "Permission overview" }));
    expect(stats.getByText("Editable text").previousElementSibling!.textContent).toBe("1");
    expect(stats.getByText("Editable image").previousElementSibling!.textContent).toBe("1");
    expect(stats.getByText("Locked").previousElementSibling!.textContent).toBe("2");
    expect(stats.getByText("4 layers · across all 1 slide")).toBeTruthy();
    expect(stats.queryByText("Replaceable")).toBeNull();

    const version = within(screen.getByRole("region", { name: "Version information" }));
    expect(version.getByText("Revision 1")).toBeTruthy();
    expect(version.getByText("First publication")).toBeTruthy();
    expect(version.queryByText(/release notes/i)).toBeNull();

    const review = within(screen.getByRole("region", { name: "Review checklist" }));
    expect(review.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Design sourceThe linked Canvas design is published as revision 1.",
      "PreviewSlide previews are rendered from the design when it is published.",
      "Marketing accessMarketing sees the template right after publishing.",
      "Existing postsPosts already using an earlier revision keep their design.",
    ]);
    expect(screen.queryByRole("region", { name: "Template checklist" })).toBeNull();
    expect(screen.queryByText(/\d of \d ready/)).toBeNull();
    expect(screen.getByText("Ready to publish · 1 slide · 4 layers")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Save as Draft" }).getAttribute("href")).toBe("/templates/case");
  });

  it("a design with saved changes makes the next revision and says so; a later revision is an Update", async () => {
    stored = { ...design(EDITABLE, 5, 4), latestRevision: { number: 2, designVersion: 4, createdAt: "2026-11-14T00:00:00Z" } };
    await open();
    const version = within(screen.getByRole("region", { name: "Version information" }));
    expect(version.getByText("Revision 3")).toBeTruthy();
    expect(version.getByText("Update")).toBeTruthy();
    expect(version.getByText(/Open Canvas Studio and publish revision 3 before publishing the template/)).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Review checklist" })).getByText("The linked Canvas design is published as revision 3.")).toBeTruthy();
  });

  it("a template with no Canvas design shows the source instead of invented counts", async () => {
    list = [{ ...CASE }];
    render(<PublishTemplatePage />);
    const card = within(await screen.findByRole("region", { name: "Permission overview" }));
    expect(card.getByText(/shown from figma\.com\/design\/AbC\/Case-Study/)).toBeTruthy();
    expect(card.queryByText("Locked")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Version information" })).getByText("No Canvas revision")).toBeTruthy();
    const review = within(screen.getByRole("region", { name: "Review checklist" }));
    expect(review.getByText("The Figma link is attached.")).toBeTruthy();
    expect(review.getByText("Uses the uploaded preview image.")).toBeTruthy();
    expect(review.getByText("Marketing sees the template right after publishing.")).toBeTruthy();
    expect(review.queryByText(/Canvas design is published/)).toBeNull();
    expect(publishButton().disabled).toBe(false);
    expect(h.apiFetch.mock.calls.some(([p]) => String(p).startsWith("/canvas/"))).toBe(false);
  });

  it("a linked design with no revision yet: the page does not make one (Studio does); the server's TEMPLATE_INCOMPLETE rule decides", async () => {
    list = [{ ...CASE, linkUrl: null, designId: "d1", canvasRevision: null }];
    stored = { ...design(EDITABLE), latestRevision: null } as unknown as ReturnType<typeof design>;
    await open();
    expect(publishButton().disabled).toBe(false);
    expect(screen.getByText("Your template is ready to publish")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Version information" })).getByText("Revision 1")).toBeTruthy();
    const review = within(screen.getByRole("region", { name: "Review checklist" }));
    expect(review.getByText("The linked Canvas design is published as revision 1.")).toBeTruthy();
    expect(review.getByText("Marketing sees the template right after publishing.")).toBeTruthy();
    expect(screen.queryByText("0 of 5 ready")).toBeNull();
    expect(screen.queryByText(/No Figma link or Canvas revision yet/)).toBeNull();
  });

  it("a template that cannot be published has a disabled button, and the reason is visible and tied to it", async () => {
    list = [{ ...CASE, linkUrl: null, designId: null, canvasRevision: null }];
    render(<PublishTemplatePage />);
    await screen.findByText("Template summary");
    expect(publishButton().disabled).toBe(true);
    const reason = document.getElementById("publish-reason")!;
    expect(reason.textContent).toBe("Add a Figma link or publish a Canvas revision first.");
    expect(publishButton().getAttribute("aria-describedby")).toBe("publish-reason");
    expect(screen.getByText("This template is not ready to publish")).toBeTruthy();
    expect(screen.queryByText("Your template is ready to publish")).toBeNull();
  });

  it("no editable layer: the wizard's warning is shown, and Publish stays the primary action, last in the footer", async () => {
    stored = design(LOCKED);
    await open();
    expect(screen.getByText(/No layer is editable, so Marketing could only look at this revision/)).toBeTruthy();
    expect(publishButton().className).toContain("bg-primary");
    expect(screen.getByRole("link", { name: "Save as Draft" }).className).toContain("bg-surface");
    expect(publishButton().disabled).toBe(false);
  });

  it("with editable layers Publish is the primary action, after Save as Draft, and there is no warning", async () => {
    await open();
    expect(screen.queryByText(/No layer is editable/)).toBeNull();
    expect(publishButton().className).toContain("bg-primary");
    const draft = screen.getByRole("link", { name: "Save as Draft" });
    expect(draft.className).toContain("bg-surface");
    expect(draft.compareDocumentPosition(publishButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a design that cannot be read says so, can be retried, and the counts are not invented", async () => {
    let fail = true;
    h.apiFetch.mockImplementation(async (path: string, init?: unknown) => {
      if (path === "/templates" && !init) return { templates: list };
      if (path === "/canvas/designs/d1") {
        if (fail) throw new Error("Design not found");
        return { design: stored };
      }
      return { ok: true };
    });
    render(<PublishTemplatePage />);
    expect(await screen.findByText("We couldn't read the design")).toBeTruthy();
    expect(screen.queryByText("Locked")).toBeNull();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Locked")).toBeTruthy();
  });

  it("only the design team may publish: Marketing gets an explanation and no button", async () => {
    h.role = "member";
    render(<PublishTemplatePage />);
    expect(await screen.findByText("Only the design team can publish templates")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish Template" })).toBeNull();
  });

  it("an unknown template and an already published one have their own message", async () => {
    h.id = "gone";
    render(<PublishTemplatePage />);
    expect(await screen.findByText("Template not found")).toBeTruthy();
    cleanup();
    h.id = "case";
    list = [{ ...CASE, published: true }];
    render(<PublishTemplatePage />);
    expect(await screen.findByText("This template is already published")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Publish Template" })).toBeNull();
  });
});

describe("Publish Template: the dialogs", () => {
  it("Publish Template asks first; nothing is sent, and Cancel closes it", async () => {
    await open();
    await userEvent.click(publishButton());
    const dialog = await screen.findByRole("alertdialog", { name: "Publish this template?" });
    expect(within(dialog).getByText("Marketing will see and use it right away. You can unpublish it later.")).toBeTruthy();
    expect(dialog.classList.contains("theme-dashboard") && dialog.classList.contains("bg-surface")).toBe(true); // portaled: white panel, brand-500 accent
    expect(calls("/templates/case/status")).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls("/templates/case/status")).toHaveLength(0);
  });

  it("Escape closes the question too", async () => {
    await open();
    await userEvent.click(publishButton());
    await screen.findByRole("alertdialog");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("the steps advance with the real calls, the dialog cannot be closed meanwhile, and success opens the template", async () => {
    let finishStatus!: () => void;
    onStatus = () => new Promise((res) => { finishStatus = () => res({ template: {} }); });
    await open();
    await confirm();

    const dialog = await screen.findByRole("alertdialog", { name: "Publishing your template…" });
    expect(within(dialog).getByText("Please wait while we publish this template to the shared library.")).toBeTruthy();
    expect(dialog.classList.contains("theme-dashboard") && dialog.classList.contains("bg-surface")).toBe(true);
    expect(within(dialog).getByText(/You'll be notified once publishing finishes\./)).toBeTruthy();
    expect(within(dialog).getByText(/Keep this window open until then\./)).toBeTruthy();
    const bar = () => within(dialog).getByRole("progressbar");
    await waitFor(() => expect(bar().getAttribute("aria-valuetext")).toBe("2 of 3 steps done"));
    expect(within(dialog).getByText("Checking the design").textContent).toContain("done");
    expect(within(dialog).getByText("Publishing the revision").textContent).toContain("done");
    expect(within(dialog).getByText("Making it visible to Marketing").textContent).toContain("in progress");
    expect(dialog.querySelector("[role=status]")!.getAttribute("aria-live")).toBe("polite");

    await userEvent.keyboard("{Escape}"); // refused while publishing
    expect(screen.getByRole("alertdialog", { name: "Publishing your template…" })).toBeTruthy();
    const buttons = within(dialog).getAllByRole("button"); // only the disabled footer button: nothing to cancel or confirm
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe("Publishing…");
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);

    expect(calls("/canvas/designs/d1/publish")).toHaveLength(0);
    expect(h.push).not.toHaveBeenCalled();

    finishStatus();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/case"));
    expect(calls("/templates/case/status")[0][1]).toEqual({ method: "PATCH", body: JSON.stringify({ published: true }) });
    expect(h.toast.success).toHaveBeenCalledWith("Case Study published. Marketing can see it now.");
  });

  it("success flips the status only: no revision publish request, even with saved changes", async () => {
    stored = design(EDITABLE, 4, 3);
    await open();
    await confirm();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/case"));
    expect(calls("/canvas/designs/d1/publish")).toHaveLength(0);
    expect(calls("/templates/case/status")).toHaveLength(1);
  });

  it("a template with no Canvas design makes only the status call", async () => {
    list = [{ ...CASE }];
    await open();
    await confirm();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/case"));
    expect(h.apiFetch.mock.calls.filter(([p, i]) => i && p !== "/templates")).toEqual([["/templates/case/status", { method: "PATCH", body: JSON.stringify({ published: true }) }]]);
  });

  it("a failure closes the dialog, keeps the draft, shows the server's message and leaves Publish for a retry", async () => {
    let fail = true;
    onStatus = () => {
      if (fail) throw new Error("Templates are managed by the design team only.");
      return { template: {} };
    };
    await open();
    await confirm();
    expect(await screen.findByText(/Templates are managed by the design team only\./)).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(h.push).not.toHaveBeenCalled();
    expect(h.toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(publishButton().disabled).toBe(false));

    fail = false;
    await confirm();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/case"));
  });

});

describe("Publish Template: Figma import guard", () => {
  const breadcrumb = () => screen.getByRole("link", { name: "Templates" });
  const disk = () => sessionStorage.getItem("posthive:fig-import-session:d1");

  it("with a bundle the breadcrumb asks first; Stay sends no DELETE and stays", async () => {
    const id = nextImportId();
    seedBundle("d1", id);
    await open();
    await userEvent.click(breadcrumb());
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Leave Figma Import?")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls(`/canvas/imports/${id}`)).toHaveLength(0);
    expect(h.push).not.toHaveBeenCalled();
    expect(disk()).not.toBeNull();
  });

  it("Leave sends one DELETE, removes the bundle and navigates", async () => {
    const id = nextImportId();
    seedBundle("d1", id);
    await open();
    await userEvent.click(breadcrumb());
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Leave Workflow" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates"));
    expect(calls(`/canvas/imports/${id}`)).toHaveLength(1);
    expect(calls(`/canvas/imports/${id}`)[0][1]).toEqual({ method: "DELETE" });
    expect(disk()).toBeNull();
  });

  it("the link back to Template Information (this template) is internal: no dialog, no DELETE, bundle kept", async () => {
    const id = nextImportId();
    seedBundle("d1", id);
    await open();
    const stop = (e: MouseEvent) => e.preventDefault(); // jsdom cannot follow a link
    document.addEventListener("click", stop);
    try { await userEvent.click(screen.getByRole("link", { name: "Save as Draft" })); } finally { document.removeEventListener("click", stop); }
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls(`/canvas/imports/${id}`)).toHaveLength(0);
    expect(h.push).not.toHaveBeenCalled();
    expect(disk()).not.toBeNull();
  });

  it("a successful publish ends the import session once, then opens the template", async () => {
    const id = nextImportId();
    seedBundle("d1", id);
    await open();
    await confirm();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/case"));
    expect(calls(`/canvas/imports/${id}`)).toHaveLength(1);
    expect(calls(`/canvas/imports/${id}`)[0][1]).toEqual({ method: "DELETE" });
    expect(disk()).toBeNull();
    const order = (pred: (c: unknown[]) => boolean) => h.apiFetch.mock.invocationCallOrder[h.apiFetch.mock.calls.findIndex(pred)];
    expect(order(([p]) => p === "/templates/case/status")).toBeLessThan(order(([p]) => p === `/canvas/imports/${id}`));
    expect(order(([p]) => p === `/canvas/imports/${id}`)).toBeLessThan(h.push.mock.invocationCallOrder[0]);
    expect(h.toast.error).not.toHaveBeenCalled();
  });

  it("a failed publish releases nothing and keeps the bundle", async () => {
    const id = nextImportId();
    seedBundle("d1", id);
    onStatus = () => { throw new Error("Templates are managed by the design team only."); };
    await open();
    await confirm();
    expect(await screen.findByText(/Templates are managed by the design team only\./)).toBeTruthy();
    expect(calls(`/canvas/imports/${id}`)).toHaveLength(0);
    expect(disk()).not.toBeNull();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("a release that fails does not block the publish: it still navigates, keeps the bundle and warns in a toast", async () => {
    const id = nextImportId();
    seedBundle("d1", id);
    const base = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      if (path === `/canvas/imports/${id}`) throw Object.assign(new Error("boom"), { status: 500 });
      return base(path, init);
    });
    await open();
    await confirm();
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/templates/case"));
    expect(calls(`/canvas/imports/${id}`)).toHaveLength(1);
    expect(disk()).not.toBeNull();
    expect(h.toast.error).toHaveBeenCalledWith("The template is published, but the Figma import session could not be ended. It will be retried.");
    expect(h.toast.success).toHaveBeenCalled();
  });
});
