// @vitest-environment jsdom
// The Edit Content page, driven as a person would: what a save SENDS (only what changed), what is blocked while a design
// request is with the designer, and who sees which buttons. The API is faked by path; the canvas and the toast are stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DesignRequestView } from "@/lib/jobTypes";
import { permissionsFor } from "@/lib/permissions";
import { PATH_PROBLEM } from "@/lib/post-editor";
import type { DesignTemplate } from "@/lib/templates";

const h = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  push: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), danger: vi.fn() },
  perms: { canEditContent: true, canReview: false, canManageTemplates: false, canSubmitOwn: true, loading: false },
  workspace: { id: "ws-1", name: "Braga Geo", role: "member", approvalRequired: true },
  createInstance: vi.fn(),
  getInstance: vi.fn(),
}));

vi.mock("@/lib/api", () => ({ apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "http://api" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: h.push, replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
vi.mock("@/lib/usePermissions", () => ({ usePermissions: () => h.perms }));
vi.mock("@/context/WorkspaceContext", () => ({ useWorkspace: () => ({ activeWorkspace: h.workspace, loading: false }) }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => ({ user: { name: "Putri Anggraini", avatarUrl: null } }) }));
vi.mock("@/components/Toast", () => ({ useToast: () => h.toast }));
vi.mock("@/components/TrialUrgentBanner", () => ({ TrialUrgentBanner: () => null }));
vi.mock("@/components/templates/TemplatesHeader", () => ({ TemplatesHeader: ({ title }: { title: string }) => <h1>{title}</h1> }));
vi.mock("@/lib/canvas", () => ({ createInstance: h.createInstance, getInstance: h.getInstance }));
vi.mock("@/lib/track", () => ({ trackEvent: vi.fn() }));
// The real submitter draws in a canvas; the page's job is only to mount it, stay put and react to its outcome.
vi.mock("@/components/canvas/CanvasSubmitter", () => ({
  CanvasSubmitter: ({ instanceId, postId, action = "submit", scheduledFor, onDone }: { instanceId: string; postId: string; action?: string; scheduledFor?: string; onDone: (o: { ok: true } | { ok: false; message: string }) => void }) => (
    <div data-testid="canvas-submitter" data-instance={instanceId} data-post={postId} data-action={action} data-scheduled={scheduledFor ?? ""}>
      <button type="button" onClick={() => onDone({ ok: false, message: "The design could not be drawn." })}>fail the send</button>
      <button type="button" onClick={() => onDone({ ok: true })}>finish the send</button>
    </div>
  ),
}));
// The picker is no longer offered in Compose (Path A attaches the Studio export); only its disclosure text is still read.
vi.mock("./ApprovedDesignPicker", () => ({
  DESIGN_DISCLOSURE: "DISCLOSURE: the picture itself cannot be checked.",
}));

import { PostEditor } from "./PostEditor";

const ACCOUNTS = [
  { id: "acc-li", platform: "linkedin", displayName: "Braga LinkedIn", avatarUrl: null },
  { id: "acc-ig", platform: "instagram", displayName: "@braga.geo", avatarUrl: null },
  { id: "acc-bs", platform: "bluesky", displayName: "braga.bsky", avatarUrl: null },
];

const TEMPLATE: DesignTemplate = {
  id: "ckbbbbbbbbbbbbbbbbbbbbbbb", name: "Case Study", pillar: "Promotional", category: "Case Study", linkUrl: "https://www.figma.com/design/AbC/Case",
  previewUrl: null, published: true, format: "carousel", slides: 5, platforms: ["linkedin"], slideImages: [], captionGuideline: null,
  canvasRevision: 2, createdAt: "2026-11-12T03:00:00.000Z", createdBy: "Dewi Kusuma",
};

const STORED = { title: "When Data Leads", text: "Caption here.", pillar: "Educational", category: "Blog Post", format: "single", mediaUrls: ["/uploads/a.png"], youtubeTags: ["geo"], sourceRow: 1 };

const request = (patch: Partial<DesignRequestView> = {}): DesignRequestView => ({
  id: "dr1", status: "sent", assignee: { id: "ckaaaaaaaaaaaaaaaaaaaaaaa", name: "Rina Sari", avatarUrl: null, active: true },
  deadline: "2030-03-04T10:00:00.000Z", brief: "Five slides, serious tone.", referenceUrl: null, sentAt: "2030-03-01T01:00:00.000Z", updatedAt: "2030-03-01T01:00:00.000Z", doneAt: null, figmaUrl: null, designerNote: null, ...patch,
});

const job = (patch: Record<string, unknown> = {}) => ({
  id: "p1", status: "draft", approvalStatus: null, scheduledFor: "2030-03-07T01:00:00.000Z", commentText: null, dryRun: false, createdAt: "2030-01-01T00:00:00.000Z", updatedAt: "2030-01-02T04:00:00.000Z",
  content: JSON.stringify(STORED), targets: [{ id: "t1", accountId: "acc-li", status: "pending", platformPostId: null, error: null, attempts: 0, account: null }], designRequest: null, ...patch,
});

let current: ReturnType<typeof job>;
let templates: DesignTemplate[];
let designers: { id: string; name: string; avatarUrl: null }[];

type StoredAsset = { url: string; name: string; size: number; type: string };
const storedAssets = () => ((JSON.parse(current.content) as { supportingAssets?: StoredAsset[] }).supportingAssets ?? []);
const setStoredAssets = (list: StoredAsset[]) => {
  current = { ...current, content: JSON.stringify({ ...JSON.parse(current.content), supportingAssets: list }) };
  return { supportingAssets: list };
};

function serve() {
  h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? "GET";
    if (path === "/accounts") return ACCOUNTS;
    if (path === "/templates") return { templates };
    if (path === "/design-requests/designers") return { designers };
    if (path === "/jobs/p1" && method === "GET") return current;
    if (path === "/jobs/p1" && method === "PATCH") return {};
    if (path === "/upload?keep=1") return { url: `/uploads/up-${((init as unknown as { body: FormData }).body.get("file") as File).name}` };
    if (path === "/upload" && method === "DELETE") return {};
    if (path === "/jobs/p1/supporting-assets" && (method === "DELETE" || method === "POST")) {
      // the server holds the list: it answers the WHOLE stored list after its own change
      const body = JSON.parse(init!.body!) as { url?: string; assets?: StoredAsset[] };
      const have = storedAssets();
      return setStoredAssets(method === "DELETE" ? have.filter((a) => a.url !== body.url) : [...have, ...body.assets!.filter((a) => !have.some((h) => h.url === a.url))]);
    }
    if (path === "/jobs/p1/submit") return {};
    if (path === "/jobs/p1/schedule") return {};
    if (path === "/jobs" && method === "POST") return { id: "p1" };
    if (path === "/jobs/p1/design-request" && method === "PUT") {
      const body = JSON.parse(init!.body!) as { send: boolean; brief: string; deadline: string; assigneeId: string };
      return { request: request({ status: body.send ? "sent" : "draft", brief: body.brief, deadline: body.deadline }) };
    }
    if (path === "/jobs/p1/design-request/cancel") return { request: request({ status: "draft" }) };
    throw new Error(`unexpected ${method} ${path}`);
  });
}

const calls = (path: string, method?: string) =>
  h.apiFetch.mock.calls.filter((c) => c[0] === path && (method ? (c[1]?.method ?? "GET") === method : true));
const bodyOf = (path: string, method: string) => JSON.parse(calls(path, method)[0][1].body);
const formatSelect = () => screen.getByRole("combobox", { name: /^Content format/, hidden: true }) as HTMLSelectElement;
const ready = async () => screen.findByRole("heading", { name: "Edit Content" });
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
// A category never picks a template or a path: Marketing chooses Path A, then the Case Study template
const pickCaseStudy = async () => {
  await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
  await userEvent.click(screen.getByRole("radio", { name: /Use a template/ }));
  await userEvent.click(await screen.findByRole("button", { name: /Case Study/ }));
};
// Path A has two workflows: the Direct Upload one opens no template and no Studio
const pickDirect = async () => {
  await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
  await userEvent.click(screen.getByRole("radio", { name: /Direct Upload/ }));
};
const CASE = { ...STORED, category: "Case Study", pillar: "Promotional", format: "carousel", mediaUrls: [] };
/** The pop-up that lists every reason the pressed button could not go on. Null while it is closed. */
const problemsBox = () => screen.queryByRole("dialog", { name: "Finish these first" });
const closeProblems = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Show me" }));
  await waitFor(() => expect(problemsBox()).toBeNull());
};

beforeEach(() => {
  window.history.replaceState(null, "", "/"); // Add mode moves the address to /jobs/<id>/edit?new=1
  h.apiFetch.mockReset();
  h.push.mockReset();
  Object.values(h.toast).forEach((f) => f.mockReset());
  h.perms = { canEditContent: true, canReview: false, canManageTemplates: false, canSubmitOwn: true, loading: false };
  h.workspace = { id: "ws-1", name: "Braga Geo", role: "member", approvalRequired: true };
  current = job();
  templates = [TEMPLATE];
  designers = [{ id: "ckaaaaaaaaaaaaaaaaaaaaaaa", name: "Rina Sari", avatarUrl: null }];
  h.getInstance.mockReset();
  h.getInstance.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 })); // a design that is not there (or not theirs)
  h.createInstance.mockReset();
  serve();
});
afterEach(cleanup);

describe("Edit Content: the live form for the Studio's AI Generate", () => {
  class Tab {
    static all: Tab[] = [];
    onmessage: ((e: { data: unknown }) => void) | null = null;
    constructor(public name: string) { Tab.all.push(this); }
    postMessage(data: unknown) { for (const c of Tab.all) if (c !== this && c.name === this.name) c.onmessage?.({ data }); }
    close() { Tab.all = Tab.all.filter((c) => c !== this); }
    addEventListener() {} // the page's own design-export channel listens this way
    removeEventListener() {}
  }
  beforeEach(() => { Tab.all = []; vi.stubGlobal("BroadcastChannel", Tab); });
  afterEach(() => vi.unstubAllGlobals());

  it("answers the Studio with the UNSAVED title and pushes every change; nothing is saved by it", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    const studio = new Tab("ph:basic-info");
    const heard: string[] = [];
    studio.onmessage = (e) => { const m = e.data as { type: string; snapshot?: { postId: string; title: string } }; if (m.type === "snapshot") heard.push(`${m.snapshot!.postId}:${m.snapshot!.title}`); };
    fireEvent.change(screen.getByLabelText(/Content title/), { target: { value: "Typed, not saved" } });
    heard.length = 0;
    studio.postMessage({ type: "request", postId: "p1" });
    expect(heard).toEqual(["p1:Typed, not saved"]);
    fireEvent.change(screen.getByLabelText(/Content title/), { target: { value: "Typed, not saved!" } });
    expect(heard.at(-1)).toBe("p1:Typed, not saved!");
    studio.postMessage({ type: "request", postId: "other" });
    expect(heard.at(-1)).toBe("p1:Typed, not saved!"); // another post's request is not answered
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("says closed when the page goes away, once, so the Studio drops the unsaved title", async () => {
    const view = render(<PostEditor jobId="p1" />);
    await ready();
    const studio = new Tab("ph:basic-info");
    const heard: string[] = [];
    studio.onmessage = (e) => heard.push((e.data as { type: string }).type);
    view.unmount();
    expect(heard).toEqual(["closed"]);
  });
});

describe("Edit Content: what a save sends", () => {
  it("only what the person changed: a new title sends the title and nothing else, so the old settings stay as stored", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.clear(screen.getByLabelText(/Content title/));
    await userEvent.type(screen.getByLabelText(/Content title/), "A better title");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "A better title" });
  });

  it("nothing changed sends nothing at all", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("a channel the page does not show (Bluesky) stays ticked and is not sent when another field changes", async () => {
    current = job({ targets: [{ id: "t1", accountId: "acc-li" }, { id: "t2", accountId: "acc-bs" }] });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText(/also goes to Bluesky/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/Content description/), " More.");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ text: "Caption here. More." });
  });
});

// A button is never silently off. It stays pressable; pressing it says every reason, marks the field each reason belongs to, and
// scrolls to the first one. Nothing is sent until nothing is wrong. The marks appear only after the first press and go one by one as
// the fields are filled.
describe("Edit Content: a button that cannot go on says why when it is pressed", () => {
  const withFields = (patch: Record<string, unknown>) => ({ ...STORED, ...patch });
  const alertBox = () => problemsBox() as HTMLElement;

  it("Send for Approval stays pressable while fields are empty, and nothing is marked before it is pressed", async () => {
    current = job({ content: JSON.stringify(withFields({ title: "", format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(button("Send for Approval").disabled).toBe(false);
    expect(screen.queryByText("Add a content title.")).toBeNull();
    expect(screen.getByLabelText(/Content title/).getAttribute("aria-invalid")).toBeNull();
  });

  it("pressing it lists EVERY empty field, marks each one, and sends nothing", async () => {
    current = job({ content: JSON.stringify(withFields({ title: "", format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    const box = within(alertBox());
    expect(box.getByText("Add a content title.")).toBeTruthy();
    expect(box.getByText("Choose a format.")).toBeTruthy();
    expect(screen.getByLabelText(/Content title/).getAttribute("aria-invalid")).toBe("true");
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
  });

  it("each mark and each line of the box goes as its field is filled; when none is left the box is gone and the next press sends", async () => {
    current = job({ designSource: "direct_upload", content: JSON.stringify(withFields({ title: "", format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    await closeProblems();
    await userEvent.type(screen.getByLabelText(/Content title/), "A title");
    expect(screen.getByLabelText(/Content title/).getAttribute("aria-invalid")).toBeNull(); // the mark goes as the field is filled
    expect(formatSelect().getAttribute("aria-invalid")).toBe("true");
    await userEvent.selectOptions(formatSelect(), "single");
    expect(formatSelect().getAttribute("aria-invalid")).toBeNull();
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
    expect(problemsBox()).toBeNull();
  });

  it("a reason that is about the whole post (the design is with the designer) is listed too, with no field to mark", async () => {
    current = job({ designRequest: request() });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(button("Send for Approval").disabled).toBe(false);
    await userEvent.click(button("Send for Approval"));
    expect(within(alertBox()).getByText(/Waiting for the design from Rina S\./)).toBeTruthy();
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
  });

  it("Save as Draft is pressable with a design link that is not a link: pressing says so on that field, and saves nothing", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByPlaceholderText("Paste a Figma frame link"), "nope");
    expect(button("Save as Draft").disabled).toBe(false);
    await userEvent.click(button("Save as Draft"));
    expect(within(alertBox()).getByText(/Fix the design link first/)).toBeTruthy();
    expect(screen.getByPlaceholderText("Paste a Figma frame link").getAttribute("aria-invalid")).toBe("true");
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("Schedule Post (no review step) says the missing date and channel when it is pressed", async () => {
    h.workspace = { ...h.workspace, approvalRequired: false };
    h.perms = { ...h.perms, canSubmitOwn: false };
    current = job({ scheduledFor: null, targets: [] });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(button("Schedule Post").disabled).toBe(false);
    await userEvent.click(button("Schedule Post"));
    const box = within(alertBox());
    expect(box.getByText("Pick a publishing date.")).toBeTruthy();
    expect(box.getByText("Pick at least one channel.")).toBeTruthy();
    expect(calls("/jobs/p1/schedule")).toHaveLength(0);
  });

  it("the reasons are in a small pop-up you can close, never a box that stays on the page", async () => {
    current = job({ content: JSON.stringify(withFields({ title: "", format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(button("Send for Approval"));
    const dialog = screen.getByRole("dialog", { name: "Finish these first" });
    expect(within(dialog).getByText("Add a content title.")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Show me" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // nothing of it is left on the page, but the marks stay
    expect(document.getElementById("action-problems")).toBeNull();
    expect(screen.getByLabelText(/Content title/).getAttribute("aria-invalid")).toBe("true");
  });

  it.each([
    ["Show me", async () => userEvent.click(screen.getByRole("button", { name: "Show me" }))],
    ["the X", async () => userEvent.click(screen.getByRole("button", { name: "Close" }))],
    ["Esc", async () => userEvent.keyboard("{Escape}")],
  ])("closing it with %s takes the person to the first field that is empty", async (_how, close) => {
    current = job({ content: JSON.stringify(withFields({ title: "", format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByLabelText(/Content title/)).not.toBe(document.activeElement); // nothing moves while the pop-up is open
    await close();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByLabelText(/Content title/)).toBe(document.activeElement));
  });

  it("it opens again on every press while something is still missing, with the list as it is now", async () => {
    current = job({ content: JSON.stringify(withFields({ title: "", format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    await userEvent.click(screen.getByRole("button", { name: "Show me" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.type(screen.getByLabelText(/Content title/), "A title");
    await userEvent.click(button("Send for Approval"));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryByText("Add a content title.")).toBeNull();
    expect(within(dialog).getByText("Choose a format.")).toBeTruthy();
  });

  it("a reason that is not a field opens the pop-up too, and closing it moves nothing", async () => {
    current = job({ designRequest: request() });
    render(<PostEditor jobId="p1" />);
    await ready();
    const before = document.activeElement;
    await userEvent.click(button("Send for Approval"));
    expect(within(screen.getByRole("dialog")).getByText(/Waiting for the design from Rina S\./)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Show me" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).not.toBe(screen.getByLabelText(/Content title/));
    expect(document.activeElement === before || document.activeElement === document.body || document.activeElement?.tagName === "BUTTON").toBe(true);
  });

  it("a button stays pressable after the pop-up was closed, so the person can press again after fixing one", async () => {
    current = job({ content: JSON.stringify(withFields({ title: "", format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    await closeProblems();
    expect(button("Send for Approval").disabled).toBe(false);
    expect(button("Save as Draft").disabled).toBe(false);
  });

  it("the date, the channel and the design (media) fields are marked too, each by its own mark", async () => {
    h.workspace = { ...h.workspace, approvalRequired: false };
    h.perms = { ...h.perms, canSubmitOwn: false };
    current = job({ scheduledFor: null, targets: [], content: JSON.stringify(withFields({ mediaUrls: [] })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    const dateBox = () => document.getElementById("field-date")!;
    const channelBox = () => document.getElementById("field-accounts")!;
    const pathBox = () => document.getElementById("field-designPath")!;
    const mediaBox = () => document.getElementById("field-media")!;
    expect(dateBox().className).not.toContain("ring-red-400");
    await userEvent.click(button("Schedule Post"));
    expect(dateBox().className).toContain("ring-red-400");
    expect(channelBox().className).toContain("ring-red-400");
    // Upload design is hidden until a way to make the design is chosen: the missing file is marked on the Design Path card
    expect(document.getElementById("field-media")).toBeNull();
    expect(pathBox().className).toContain("ring-red-400");
    await closeProblems();
    await pickDirect();
    await userEvent.click(button("Schedule Post"));
    expect(mediaBox().getAttribute("aria-invalid")).toBe("true");
    expect(mediaBox().className).toContain("border-red-400");
  });

  it("the content type and the format are marked too, each on its own select", async () => {
    current = job({ content: JSON.stringify(withFields({ category: null, pillar: null, format: undefined })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    const category = () => document.getElementById("editor-category")!;
    const format = () => document.getElementById("field-format")!;
    expect(category().getAttribute("aria-invalid")).toBeNull();
    expect(format().getAttribute("aria-invalid")).toBeNull();
    await userEvent.click(button("Send for Approval"));
    expect(category().getAttribute("aria-invalid")).toBe("true");
    expect(format().getAttribute("aria-invalid")).toBe("true");
    await userEvent.selectOptions(format(), "single");
    expect(format().getAttribute("aria-invalid")).toBeNull();
    expect(category().getAttribute("aria-invalid")).toBe("true");
  });

  it("a mark is only on the field that is still wrong: filling the caption clears its mark, not the others", async () => {
    current = job({ content: JSON.stringify(withFields({ title: "", text: "" })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    await closeProblems();
    expect(screen.getByLabelText(/Content title/).getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText(/Content description/).getAttribute("aria-invalid")).toBe("true");
    await userEvent.type(screen.getByLabelText(/Content description/), "Hello");
    expect(screen.getByLabelText(/Content description/).getAttribute("aria-invalid")).toBeNull();
    expect(screen.getByLabelText(/Content title/).getAttribute("aria-invalid")).toBe("true");
  });

  it("a button is off only while the page is working", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(button("Send for Approval").disabled).toBe(false);
    expect(button("Save as Draft").disabled).toBe(false);
  });
});

describe("Edit Content: Submit for Review", () => {
  it("with a format missing it still presses, and says what to add", async () => {
    current = job({ content: JSON.stringify({ ...STORED, format: undefined }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(button("Send for Approval").disabled).toBe(false);
    await userEvent.click(button("Send for Approval"));
    expect(problemsBox()!.textContent).toContain("Choose a format.");
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
  });

  it("a complete post: saves its change, sends it for review, and goes back to the list", async () => {
    current = job({ designSource: "direct_upload", targets: [{ id: "t1", accountId: "acc-li" }] });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content description/), "!");
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(1);
    expect(calls("/jobs/p1/submit")).toHaveLength(1);
  });

  it("sent back for changes: Submit for Review again, and it submits rather than schedules", async () => {
    current = job({ approvalStatus: "rejected", designSource: "direct_upload" });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content description/), "!");
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
    expect(calls("/jobs/p1/schedule")).toHaveLength(0);
  });

  it("offers Submit for Review after a send-back even when this tab never loaded the workspace's approval flag", async () => {
    h.perms = { ...h.perms, canSubmitOwn: false };
    current = job({ approvalStatus: "rejected" });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content description/), "!");
    expect(screen.queryByRole("button", { name: "Schedule Post" })).toBeNull();
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
  });

  it("a Studio post with no manual media is sent from this page: the design is drawn in the background", async () => {
    // The real derivation, not a hand-set boolean: a member in an approval-required workspace may submit.
    h.perms = { ...permissionsFor("member", { approvalRequired: true }), loading: false };
    current = job({
      content: JSON.stringify({
        ...STORED, category: "Case Study", format: "carousel", mediaUrls: [],
        canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id,
      }),
      targets: [{ id: "t1", accountId: "acc-li" }],
    });
    render(<PostEditor jobId="p1" />);
    await ready();
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
    expect(screen.queryByText(/Add media/)).toBeNull();
    await userEvent.click(button("Send for Approval"));
    // Content Detail draws and sends; the Studio route is never opened for it (it stays the editor).
    const submitter = await screen.findByTestId("canvas-submitter");
    expect(submitter.getAttribute("data-instance")).toBe("ckcccccccccccccccccccccc");
    expect(submitter.getAttribute("data-post")).toBe("p1");
    expect(h.push).not.toHaveBeenCalledWith(expect.stringContaining("/canvas/"));
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
  });

  it("says Working… while the design is being drawn, so a second click cannot send again", async () => {
    h.perms = { ...permissionsFor("member", { approvalRequired: true }), loading: false };
    current = job({
      content: JSON.stringify({ ...STORED, category: "Case Study", format: "carousel", mediaUrls: [], canvasInstanceId: "ckcccccccccccccccccccccc" }),
      targets: [{ id: "t1", accountId: "acc-li" }],
    });
    render(<PostEditor jobId="p1" />);
    await ready();
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
    await userEvent.click(button("Send for Approval"));
    const working = await screen.findByRole("button", { name: "Working…" });
    expect((working as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Send for Approval" })).toBeNull();
    expect(screen.getAllByTestId("canvas-submitter")).toHaveLength(1);
  });

  it("a Studio post that was sent goes back to the Content List, like any other submit", async () => {
    h.perms = { ...permissionsFor("member", { approvalRequired: true }), loading: false };
    current = job({
      content: JSON.stringify({ ...STORED, category: "Case Study", format: "carousel", mediaUrls: [], canvasInstanceId: "ckcccccccccccccccccccccc" }),
      targets: [{ id: "t1", accountId: "acc-li" }],
    });
    render(<PostEditor jobId="p1" />);
    await ready();
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
    await userEvent.click(button("Send for Approval"));
    await userEvent.click(await screen.findByRole("button", { name: "finish the send" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
  });

  it("a failed send says why, keeps the content editable and offers Submit for Review again", async () => {
    h.perms = { ...permissionsFor("member", { approvalRequired: true }), loading: false };
    current = job({
      content: JSON.stringify({ ...STORED, category: "Case Study", format: "carousel", mediaUrls: [], canvasInstanceId: "ckcccccccccccccccccccccc" }),
      targets: [{ id: "t1", accountId: "acc-li" }],
    });
    render(<PostEditor jobId="p1" />);
    await ready();
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
    await userEvent.click(button("Send for Approval"));
    await userEvent.click(await screen.findByRole("button", { name: "fail the send" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The design could not be drawn."));
    await waitFor(() => expect(button("Send for Approval")).toBeTruthy());
    expect(screen.queryByTestId("canvas-submitter")).toBeNull();
    expect((button("Send for Approval") as HTMLButtonElement).disabled).toBe(false);
  });

  it("while the design is with the designer, pressing names them, and the Path A cards are off", async () => {
    current = job({ designRequest: request() });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    expect(problemsBox()!.textContent).toContain("Waiting for the design from Rina S.");
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    await closeProblems();
    expect((screen.getByRole("radio", { name: /Path A/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(/Design requested · Rina S\./).length).toBeGreaterThan(0);
  });
});

describe("Edit Content: who sees which buttons", () => {
  it("an admin schedules a draft: it saves, then schedules, and the onboarding hears about it", async () => {
    h.perms = { canEditContent: true, canReview: true, canManageTemplates: false, canSubmitOwn: false, loading: false };
    h.workspace = { ...h.workspace, role: "admin" };
    current = job({ userId: "me" });
    const heard = vi.fn();
    window.addEventListener("ph:post-scheduled", heard);
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByRole("button", { name: "Send for Approval" })).toBeNull();
    await userEvent.type(screen.getByLabelText(/Content description/), "!");
    await userEvent.click(button("Schedule Post"));
    await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(1);
    expect(heard).toHaveBeenCalled();
    window.removeEventListener("ph:post-scheduled", heard);
  });

  describe("a workspace with no approval", () => {
    const noApproval = () => {
      h.perms = { canEditContent: true, canReview: true, canManageTemplates: false, canSubmitOwn: false, loading: false };
      h.workspace = { ...h.workspace, role: "owner", approvalRequired: false };
    };
    const canvasPost = () =>
      job({
        content: JSON.stringify({ ...STORED, category: "Case Study", format: "carousel", mediaUrls: [], canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }),
        targets: [{ id: "t1", accountId: "acc-li" }],
      });

    it("a Canvas post: Schedule Post draws the design here and does not call the schedule route itself", async () => {
      noApproval();
      current = canvasPost();
      const heard = vi.fn();
      window.addEventListener("ph:post-scheduled", heard);
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.type(screen.getByLabelText(/Content description/), "!");
      await userEvent.click(button("Schedule Post"));
      const submitter = await screen.findByTestId("canvas-submitter");
      expect(submitter.getAttribute("data-action")).toBe("schedule");
      expect(submitter.getAttribute("data-instance")).toBe("ckcccccccccccccccccccccc");
      expect(submitter.getAttribute("data-post")).toBe("p1");
      expect(submitter.getAttribute("data-scheduled")).toBe("2030-03-07T01:00:00.000Z");
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(1); // the edit is saved first
      expect(calls("/jobs/p1/schedule")).toHaveLength(0);
      expect(calls("/jobs/p1/submit")).toHaveLength(0);
      expect(screen.getByRole("button", { name: "Working…" }).hasAttribute("disabled")).toBe(true);
      expect(screen.getByText("Preparing the design to schedule…")).toBeTruthy();

      await userEvent.click(screen.getByRole("button", { name: "finish the send" }));
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
      expect(h.toast.success).toHaveBeenCalledWith("Post scheduled.");
      expect(h.toast.success).not.toHaveBeenCalledWith("Sent to the admin for approval.");
      expect(heard).toHaveBeenCalled();
      window.removeEventListener("ph:post-scheduled", heard);
    });

    it("a failed draw says why, schedules nothing and offers Schedule Post again", async () => {
      noApproval();
      current = canvasPost();
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.click(button("Schedule Post"));
      await userEvent.click(await screen.findByRole("button", { name: "fail the send" }));
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The design could not be drawn."));
      expect(screen.queryByTestId("canvas-submitter")).toBeNull();
      expect(h.push).not.toHaveBeenCalled();
      expect(button("Schedule Post").disabled).toBe(false);
    });

    it("a Canvas post that misses a required field says so before anything is drawn or uploaded", async () => {
      noApproval();
      const base = canvasPost();
      current = { ...base, content: JSON.stringify({ ...JSON.parse(base.content), text: "" }) };
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.click(button("Schedule Post"));
      expect(problemsBox()!.textContent).toContain("Write the caption.");
      expect(screen.queryByTestId("canvas-submitter")).toBeNull();
    });

    it("a scheduled Canvas post tells the person that only the date can change; a plain draft and an approval workspace do not", async () => {
      noApproval();
      const base = canvasPost();
      current = { ...base, status: "pending" };
      const { unmount } = render(<PostEditor jobId="p1" />);
      await ready();
      expect(screen.getByText("Only the publishing date can change")).toBeTruthy();
      unmount();
      current = canvasPost();
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(screen.queryByText("Only the publishing date can change")).toBeNull();
    });

    it("a post without a Canvas design (Path B, upload) still schedules straight through the route", async () => {
      noApproval();
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.click(button("Schedule Post"));
      await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
      expect(bodyOf("/jobs/p1/schedule", "POST")).toEqual({ scheduledFor: "2030-03-07T01:00:00.000Z" });
      expect(screen.queryByTestId("canvas-submitter")).toBeNull();
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
    });

    // The server refuses a plain (Path B) draft that was sent back until its content is edited (409 CHANGES_REQUESTED): say so first
    for (const who of ["owner", "admin", "member"] as const) {
      it(`a plain draft still sent back (${who}) says Revision requested and blocks Schedule Post until the content changes`, async () => {
        noApproval();
        h.perms = { ...permissionsFor(who, { approvalRequired: false }), loading: false };
        h.workspace = { ...h.workspace, role: who };
        current = job({ approvalStatus: "rejected", reviewNote: "Use the new logo." });
        render(<PostEditor jobId="p1" />);
        await ready();
        expect(screen.getByText("Approval: Revision requested")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Send for Approval" })).toBeNull();
        await userEvent.click(button("Schedule Post"));
        expect(problemsBox()!.textContent).toContain("Sent back for changes. Edit the post to schedule it.");
        expect(calls("/jobs/p1/schedule")).toHaveLength(0);
        await closeProblems();

        // only the date or time moved: not a content change, so pressing again says the same
        await userEvent.selectOptions(screen.getByLabelText("Publishing hour"), "10");
        await userEvent.click(button("Schedule Post"));
        expect(problemsBox()!.textContent).toContain("Sent back for changes. Edit the post to schedule it.");
        await closeProblems();

        // a real edit clears the reason, and the schedule goes through the same save-then-schedule route
        await userEvent.type(screen.getByLabelText(/Content description/), "!");
        await userEvent.click(button("Schedule Post"));
        expect(problemsBox()).toBeNull();
        await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
        expect(bodyOf("/jobs/p1", "PATCH")).toMatchObject({ text: "Caption here.!" });
        await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
      });
    }

    it("a plain draft with a stale pending review still schedules straight away, as a clean draft", async () => {
      noApproval();
      current = job({ approvalStatus: "pending", reviewNote: "old note" });
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(screen.getByText("Approval: Not required")).toBeTruthy();
      expect(button("Schedule Post").disabled).toBe(false);
      await userEvent.click(button("Schedule Post"));
      await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
    });

    it("with approval on, a sent-back post is still sent again with Send for Approval (unchanged)", async () => {
      h.perms = { ...h.perms, canSubmitOwn: true };
      current = job({ approvalStatus: "rejected" });
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(screen.getByText("Approval: Revision requested")).toBeTruthy();
      await userEvent.click(button("Send for Approval"));
      expect(problemsBox()!.textContent).toContain("Sent back for changes. Edit the post to send it again.");
      expect(problemsBox()!.textContent).not.toContain("Edit the post to schedule it");
    });

    it("a Canvas post with requiresApprovedSubmission and a stale sent-back mark is a clean Schedule Post page too", async () => {
      noApproval();
      current = { ...job({ approvalStatus: "rejected", targets: [{ id: "t1", accountId: "acc-li" }] }), requiresApprovedSubmission: true } as unknown as ReturnType<typeof job>;
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(screen.getByText("Approval: Not required")).toBeTruthy();
      expect(screen.queryByText(/Sent back for changes/)).toBeNull();
      expect(button("Schedule Post").disabled).toBe(false);
    });

    it("does not tell the person to submit to an admin, and shows no approval status field", async () => {
      noApproval();
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(screen.queryByText(/Admin/)).toBeNull();
      expect(screen.queryByText("Approval status")).toBeNull();
      expect(screen.getByRole("heading", { name: "Publishing workflow" })).toBeTruthy();
      expect(screen.getByText("Approval: Not required")).toBeTruthy();
      expect(screen.getByText(/required to schedule/)).toBeTruthy();
      expect(screen.getByText("Choose one before scheduling")).toBeTruthy();
      // the template path stays available
      expect(screen.getByRole("radio", { name: /Use a template/ })).toBeTruthy();
    });

    it("a locked scheduled post says Scheduled, not Approved", async () => {
      noApproval();
      h.perms = { ...h.perms, canEditContent: false };
      current = job({ status: "pending" });
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(button("Scheduled").disabled).toBe(true);
      expect(screen.queryByRole("button", { name: "Approved" })).toBeNull();
    });

    // old review fields from before review was turned off: the policy of the workspace decides, not the post
    for (const [approvalStatus, who] of [["pending", "member"], ["rejected", "member"], ["pending", "owner"], ["rejected", "owner"]] as const) {
      it(`a Canvas draft with a stale "${approvalStatus}" review (${who}) is a Schedule Post page, not a review one`, async () => {
        noApproval();
        h.perms = { ...permissionsFor(who, { approvalRequired: false }), loading: false };
        h.workspace = { ...h.workspace, role: who };
        current = { ...canvasPost(), approvalStatus, reviewNote: "old note" } as unknown as ReturnType<typeof job>;
        render(<PostEditor jobId="p1" />);
        await ready();
        expect(screen.getByText("Approval: Not required")).toBeTruthy();
        expect(screen.getByText("Content: Draft")).toBeTruthy();
        expect(screen.queryByText(/In Review|Revision Required|Review workflow/)).toBeNull();
        expect(screen.queryByText(/in review/i)).toBeNull();
        expect(screen.queryByRole("button", { name: /In Review|Send for Approval|Save changes/ })).toBeNull();
        expect(screen.getByRole("heading", { name: "Publishing workflow" })).toBeTruthy();
        expect(screen.queryByText("Approval status")).toBeNull();
        expect(button("Save as Draft").disabled).toBe(false);

        await userEvent.click(button("Schedule Post"));
        const submitter = await screen.findByTestId("canvas-submitter");
        expect(submitter.getAttribute("data-action")).toBe("schedule");
        expect(calls("/jobs/p1/submit")).toHaveLength(0);
        expect(calls("/jobs/p1/schedule")).toHaveLength(0); // CanvasSubmitter makes the call with the drawn files
        await userEvent.click(screen.getByRole("button", { name: "finish the send" }));
        await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
        expect(h.toast.success).toHaveBeenCalledWith("Post scheduled.");
        expect(h.toast.success).not.toHaveBeenCalledWith("Sent to the admin for approval.");
      });
    }

    it("a locked scheduled post with a stale approved mark still says Scheduled", async () => {
      noApproval();
      h.perms = { ...h.perms, canEditContent: false };
      current = job({ status: "pending", approvalStatus: "approved" });
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(button("Scheduled").disabled).toBe(true);
      expect(screen.queryByRole("button", { name: /Approved|In Review/ })).toBeNull();
    });
  });

  it("with approval on the page still speaks of Admin approval", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByText("Choose one before sending to Admin")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Review workflow" })).toBeTruthy();
    expect(screen.getByText("Approval status")).toBeTruthy();
    expect(screen.getByText("Approval: Not submitted")).toBeTruthy();
  });

  it("a post of a quarter that is over is a View Content page: the title says so, nothing can be changed or sent", async () => {
    current = job({ scheduledFor: "2020-03-07T01:00:00.000Z" });
    render(<PostEditor jobId="p1" />);
    expect(await screen.findByRole("heading", { name: "View Content" })).toBeTruthy();
    expect(screen.getAllByText(/can be read but no longer changed/).length).toBeGreaterThan(0);
    expect(button("Read-only").disabled).toBe(true);
    for (const name of ["Send for Approval", "Schedule Post", "Save as Draft"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByLabelText(/Content title/).matches(":disabled")).toBe(true);
    expect(screen.getByLabelText(/Content description/).matches(":disabled")).toBe(true);
    // the two design paths are shown, not pickable
    expect(screen.getByRole("radio", { name: /Path A/ }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("radio", { name: /Path B/ }).matches(":disabled")).toBe(true);
  });

  it("Marketing on an approved post sees the reason and no buttons that save", async () => {
    current = job({ status: "pending", approvalStatus: "approved" });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect((await screen.findAllByText(/Approved posts are locked/)).length).toBeGreaterThan(0);
    expect(button("Approved").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Send for Approval" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Schedule Post" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save as Draft" })).toBeNull();
    // a disabled fieldset disables what is in it (jsdom answers through :disabled, not the property)
    expect(screen.getByLabelText(/Content title/).matches(":disabled")).toBe(true);
  });

  it("Marketing while the post is in review gets one disabled In Review, and no way to submit or schedule", async () => {
    current = job({ approvalStatus: "pending" });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(button("In Review").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Send for Approval" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Schedule Post" })).toBeNull();
  });

  it("a post that is not there says so and offers the list", async () => {
    h.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/jobs/p1") throw Object.assign(new Error("Job not found"), { status: 404 });
      if (path === "/accounts") return [];
      return { templates: [] };
    });
    render(<PostEditor jobId="p1" />);
    expect(await screen.findByText("Post not found")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to Content List" }).getAttribute("href")).toBe("/jobs");
  });
});

// Path B: the finished design comes from the designer, so Upload design stays hidden until the request is Done
describe("Edit Content: Upload design and the design path", () => {
  const UPLOAD = "C · Upload design";

  it("hides Upload design while the design is with the designer", async () => {
    current = job({ designRequest: request() });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Path B · Design request sent")).toBeTruthy();
    expect(screen.queryByText(UPLOAD)).toBeNull();
  });

  it("hides it on a saved brief too, and when Path B is picked on a post with no request", async () => {
    current = job({ designRequest: request({ status: "draft" }) });
    const { unmount } = render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByText(UPLOAD)).toBeNull();
    unmount();
    current = job();
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByText(UPLOAD)).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: /Path B/ }));
    expect(screen.queryByText(UPLOAD)).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
    expect(screen.getByText(UPLOAD)).toBeTruthy();
  });

  it("shows it once the designer is done, so Marketing can check the post and add the media", async () => {
    current = job({ designRequest: request({ status: "done", doneAt: "2030-03-03T08:00:00.000Z", figmaUrl: "https://www.figma.com/design/Xk3aPq/env" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Path B · Design done")).toBeTruthy();
    expect(screen.getByText(UPLOAD)).toBeTruthy();
  });
});

describe("Edit Content: nothing goes out while the designer has the design to make", () => {
  it("a saved brief on Path B blocks Submit for Review, and picking Path A lifts the block", async () => {
    current = job({ designRequest: request({ status: "draft" }), targets: [{ id: "t1", accountId: "acc-li" }] });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content description/), "!");
    await userEvent.click(button("Send for Approval"));
    expect(problemsBox()!.textContent).toContain("Send the design request to a designer, or pick Path A to add the design yourself.");
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    await closeProblems();
    await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
    await userEvent.click(button("Send for Approval"));
    expect(problemsBox()).toBeNull(); // the reason is gone with the path that caused it
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
  });
});

describe("a Studio design wins over a cancelled brief", () => {
  it("back from the Studio, a post whose request was cancelled (a saved brief) is on Path A and can be sent", async () => {
    current = job({
      designRequest: request({ status: "draft" }),
      content: JSON.stringify({ ...STORED, canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }),
    });
    render(<PostEditor jobId="p1" startedNew />);
    await screen.findByRole("heading", { name: "Add Content" });
    await waitFor(() => expect(button("Send for Approval").disabled).toBe(false));
    expect(screen.getByRole("radio", { name: /Path A/ }).getAttribute("aria-checked")).toBe("true");
  });
});

describe("Add Content: a member with approval on sees Send for Approval, never Schedule Post", () => {
  it("has no Schedule Post and the sending button is Send for Approval", async () => {
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    expect(screen.queryByRole("button", { name: "Schedule Post" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send for Approval" })).toBeTruthy();
  });
});

describe("Add Content: the Studio comes back to Add Content whatever else is in the address", () => {
  it("a post opened at /jobs/p1/edit?new=1&utm=x still carries returnTo, with only ?new=1 (the one address the Studio accepts)", async () => {
    h.createInstance.mockResolvedValue({ instance: { id: "ckcccccccccccccccccccccc" } });
    current = job({ content: JSON.stringify(CASE) });
    window.history.replaceState(null, "", "/jobs/p1/edit?new=1&utm=x");
    render(<PostEditor jobId="p1" startedNew />);
    await screen.findByRole("heading", { name: "Add Content" });
    await pickCaseStudy();
    await userEvent.click(await screen.findByRole("button", { name: "Continue in Studio" }));
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    expect(h.push.mock.calls[0][0]).toBe("/canvas/ckcccccccccccccccccccccc?post=p1&returnTo=%2Fjobs%2Fp1%2Fedit%3Fnew%3D1");
  });
});

describe("Edit Content: Path B, the design request", () => {
  const PATH_B = /Path B · Assign to Designer/;

  // "now" is fixed (only Date, so the timers of the page and of userEvent still run): the post goes out on 7 Mar 2030, 08:00 WIB,
  // and the deadline rules do not depend on the day the tests run
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-03-01T03:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function openPathB() {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: PATH_B }));
    await screen.findByText("Path B · Design request");
  }

  const fillDesignerAndBrief = async () => {
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: /Designer/ }), "ckaaaaaaaaaaaaaaaaaaaaaaa");
    await userEvent.type(screen.getByLabelText(/Brief for designer/), "Five slides, serious tone.");
  };
  // the calendar opens on the month of "now" (March 2030); a picked day starts at 09:00 WIB
  const pickDeadlineDay = async (day: RegExp) => {
    await userEvent.click(screen.getByRole("button", { name: "Pick a deadline" }));
    await userEvent.click(await screen.findByRole("button", { name: day }));
  };

  it("Save brief needs a designer and a brief; Send Design Request also needs a deadline", async () => {
    await openPathB();
    expect(button("Save brief").disabled).toBe(true);
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: /Designer/ }), "ckaaaaaaaaaaaaaaaaaaaaaaa");
    expect(button("Save brief").disabled).toBe(true); // still no brief
    await userEvent.type(screen.getByLabelText(/Brief for designer/), "Five slides, serious tone.");
    expect(button("Save brief").disabled).toBe(false);
    expect(button("Send Design Request").disabled).toBe(true); // no deadline yet
    await pickDeadlineDay(/March 4th, 2030/);
    await waitFor(() => expect(button("Send Design Request").disabled).toBe(false));
    expect(button("Save brief").disabled).toBe(false);
  });

  it("a brief can be saved with no deadline (it sends deadline: null); the deadline is marked as needed to send", async () => {
    await openPathB();
    await fillDesignerAndBrief();
    expect(screen.getByText(/Needed to send it\. It must be before the post goes out: Thu, 7 Mar 2030, 08:00 WIB\./)).toBeTruthy();
    expect(screen.getByText("Design deadline").textContent).toContain("*");
    expect(screen.queryByLabelText("Deadline hour")).toBeNull(); // the time shows once a day is picked

    await userEvent.click(button("Save brief"));
    await waitFor(() => expect(calls("/jobs/p1/design-request", "PUT")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/design-request", "PUT")).toEqual({ assigneeId: "ckaaaaaaaaaaaaaaaaaaaaaaa", deadline: null, brief: "Five slides, serious tone.", referenceUrl: "", send: false });
    expect(h.toast.success).toHaveBeenCalledWith("Brief saved.");
  });

  it("with a deadline Send Design Request sends the request, and the form becomes the locked summary", async () => {
    await openPathB();
    await fillDesignerAndBrief();
    await pickDeadlineDay(/March 4th, 2030/);
    await userEvent.click(button("Send Design Request"));
    await waitFor(() => expect(calls("/jobs/p1/design-request", "PUT")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/design-request", "PUT")).toMatchObject({ send: true, deadline: "2030-03-04T02:00:00.000Z" });
    expect(await screen.findByText("Path B · Design request sent")).toBeTruthy();
  });

  it("a picked day shows the time and sends the WIB date and time as one ISO instant; Clear takes the deadline away again", async () => {
    await openPathB();
    await fillDesignerAndBrief();
    await pickDeadlineDay(/March 4th, 2030/);
    expect((screen.getByLabelText("Deadline hour") as HTMLSelectElement).value).toBe("09");
    await userEvent.selectOptions(screen.getByLabelText("Deadline hour"), "17");
    await userEvent.selectOptions(screen.getByLabelText("Deadline minute"), "30");
    await userEvent.click(button("Save brief"));
    await waitFor(() => expect(calls("/jobs/p1/design-request", "PUT")).toHaveLength(1));
    // 4 Mar 2030, 17:30 WIB is 10:30 UTC
    expect(bodyOf("/jobs/p1/design-request", "PUT").deadline).toBe("2030-03-04T10:30:00.000Z");
  });

  it("the deadline is checked against the publishing TIME: the publishing day passes only before the hour, and Clear removes the error", async () => {
    await openPathB();
    await fillDesignerAndBrief();
    await pickDeadlineDay(/March 7th, 2030/); // 09:00 WIB, an hour after the post goes out at 08:00
    expect((await screen.findByRole("alert")).textContent).toContain("before the publishing date and time");
    expect(button("Save brief").disabled).toBe(true);
    expect(button("Send Design Request").disabled).toBe(true);

    await userEvent.selectOptions(screen.getByLabelText("Deadline hour"), "07");
    await waitFor(() => expect(button("Save brief").disabled).toBe(false));
    expect(screen.queryByText(/before the publishing date and time/)).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText("Deadline hour"), "08"); // 08:00: the same moment as the post
    await waitFor(() => expect(button("Save brief").disabled).toBe(true));

    // Clear is in the calendar's panel: open the picker again (its button now shows the picked day)
    // (the publishing date is also 7 Mar and comes first on the page; the deadline's button is the last one)
    await userEvent.click(screen.getAllByRole("button", { name: /Mar 7, 2030|7 Mar 2030/ }).at(-1)!);
    await userEvent.click(await screen.findByRole("button", { name: "Clear" }));
    await waitFor(() => expect(button("Save brief").disabled).toBe(false));
    expect(screen.queryByLabelText("Deadline hour")).toBeNull();
  });

  it("a deadline already gone is refused: today, before now", async () => {
    await openPathB();
    await fillDesignerAndBrief();
    await pickDeadlineDay(/March 1st, 2030/); // now is 10:00 WIB; the day starts at 09:00
    expect((await screen.findByRole("alert")).textContent).toContain("later than now");
    expect(button("Save brief").disabled).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText("Deadline hour"), "12");
    await waitFor(() => expect(button("Save brief").disabled).toBe(false));
  });

  it("a saved brief shows its deadline back in WIB, and a change of only the time is an unsaved change", async () => {
    current = job({ designRequest: request({ status: "draft", deadline: "2030-03-04T10:30:00.000Z" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Path B · Design request")).toBeTruthy();
    expect((screen.getByLabelText("Deadline hour") as HTMLSelectElement).value).toBe("17");
    expect((screen.getByLabelText("Deadline minute") as HTMLSelectElement).value).toBe("30");
    expect(screen.getByRole("button", { name: /Mar 4, 2030|4 Mar 2030/ })).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("Deadline minute"), "45");
    await userEvent.click(button("Save brief"));
    await waitFor(() => expect(calls("/jobs/p1/design-request", "PUT")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/design-request", "PUT").deadline).toBe("2030-03-04T10:45:00.000Z");
  });

  it("moving only the deadline's hour of a saved brief is an unsaved change: Cancel asks first, and not once it is back", async () => {
    // (the bar's one line is taken by why Submit is off on Path B, so the unsaved state shows in what Cancel does)
    current = job({ designRequest: request({ status: "draft", deadline: "2030-03-04T10:30:00.000Z" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await screen.findByText("Path B · Design request");
    await userEvent.selectOptions(screen.getByLabelText("Deadline hour"), "18");
    await userEvent.click(button("Cancel"));
    expect(await screen.findByRole("alertdialog")).toBeTruthy();
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Keep editing" }));
    await userEvent.selectOptions(screen.getByLabelText("Deadline hour"), "17"); // back to what is saved
    h.push.mockClear();
    await userEvent.click(button("Cancel"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
  });

  it("a sent request with no deadline says so, and a publishing time before a deadline shows the warning", async () => {
    current = job({ designRequest: request({ deadline: null }) });
    const { unmount } = render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Path B · Design request sent")).toBeTruthy();
    expect(screen.getAllByText(/Rina S\. · no deadline/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/publishing time is now before the design deadline/)).toBeNull();
    unmount();

    // the post goes out on 7 Mar 08:00 WIB; the deadline of the sent request is later than that
    current = job({ designRequest: request({ deadline: "2030-03-07T05:00:00.000Z" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText(/publishing time is now before the design deadline/)).toBeTruthy();
  });

  it("a request the designer answered shows the Figma link and the note, is locked, and has no Cancel; Submit is not blocked by it", async () => {
    current = job({
      designRequest: request({ status: "done", doneAt: "2030-03-03T08:00:00.000Z", figmaUrl: "https://www.figma.com/design/Xk3aPq/env", designerNote: "Slide 3 uses the new map" }),
      content: JSON.stringify({ ...STORED, designFigmaUrl: "https://www.figma.com/design/Xk3aPq/env" }),
    });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Path B · Design done")).toBeTruthy();
    const link = screen.getByRole("link", { name: /figma\.com\/design\/Xk3aPq\/env/ });
    expect(link.getAttribute("href")).toBe("https://www.figma.com/design/Xk3aPq/env");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.getByText("Slide 3 uses the new map")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel request" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send Design Request" })).toBeNull();
    expect(screen.getAllByText(/Design done · Rina S\./).length).toBeGreaterThan(0);
    expect(button("Send for Approval").disabled).toBe(false);
  });

  const PHOTO = { url: "/uploads/old.jpg", name: "old.jpg", size: 2_400_000, type: "image/jpeg" };

  it("Supporting assets are uploaded files: the old copywriting and assets links have no field and are left as stored; the files save in order, only when changed, and never become pictures", async () => {
    current = job({ content: JSON.stringify({ ...STORED, designCopy: "https://docs.google.com/doc", assetNotes: "ask Rina on Slack", supportingAssets: [PHOTO] }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByLabelText(/Copywriting link/)).toBeNull();
    expect(screen.queryByLabelText(/Supporting assets link/)).toBeNull();
    expect(screen.getByText("old.jpg")).toBeTruthy();
    expect(screen.getByText("2.4 MB · Ready")).toBeTruthy();

    await userEvent.upload(screen.getByLabelText("Choose supporting files"), [new File(["a"], "one.png", { type: "image/png" }), new File(["bb"], "two.jpg", { type: "image/jpeg" })]);
    await screen.findByText("two.jpg");
    expect(within(screen.getByRole("list", { name: "Uploaded supporting assets" })).getAllByRole("listitem")).toHaveLength(3);
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
    // only the NEW files are appended (the stored one is not resent), and nothing else is PATCHed: no mediaUrls, no designCopy, no assetNotes
    expect(calls("/jobs/p1/supporting-assets", "POST")).toHaveLength(1);
    expect(bodyOf("/jobs/p1/supporting-assets", "POST")).toEqual({
      assets: [{ url: "/uploads/up-one.png", name: "one.png", size: 1, type: "image/png" }, { url: "/uploads/up-two.jpg", name: "two.jpg", size: 2, type: "image/jpeg" }],
    });
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
    expect(storedAssets().map((a) => a.name)).toEqual(["old.jpg", "one.png", "two.jpg"]);
  });

  it("a legacy PDF stays visible and openable, is resent unchanged with a new photo, and a new PDF is refused before any upload", async () => {
    const LEGACY = { url: "/uploads/old.pdf", name: "old.pdf", size: 800_000, type: "application/pdf" };
    current = job({ content: JSON.stringify({ ...STORED, supportingAssets: [LEGACY] }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByRole("link", { name: "old.pdf" }).getAttribute("href")).toContain("/uploads/old.pdf");
    await userEvent.upload(screen.getByLabelText("Choose supporting files"), new File(["x"], "new.pdf", { type: "application/pdf" }), { applyAccept: false });
    expect((await screen.findByRole("alert")).textContent).toContain("new.pdf is not a PNG or JPG file.");
    expect(calls("/upload?keep=1")).toHaveLength(0);
    await userEvent.upload(screen.getByLabelText("Choose supporting files"), new File(["a"], "one.png", { type: "image/png" }));
    await screen.findByText("one.png");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1/supporting-assets", "POST")).toHaveLength(1));
    expect(bodyOf("/jobs/p1/supporting-assets", "POST")).toEqual({ assets: [{ url: "/uploads/up-one.png", name: "one.png", size: 1, type: "image/png" }] });
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
    expect(storedAssets()).toEqual([LEGACY, { url: "/uploads/up-one.png", name: "one.png", size: 1, type: "image/png" }]); // the legacy PDF and the order stay
  });

  it("a save that does not touch the files never sends them (or the old link)", async () => {
    current = job({ content: JSON.stringify({ ...STORED, assetNotes: "ask Rina on Slack", supportingAssets: [PHOTO] }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "When Data Leads!" });
  });

  describe("removing a supporting asset", () => {
    const SECOND = { url: "/uploads/second.png", name: "second.png", size: 5, type: "image/png" };
    const rows = () => within(screen.getByRole("list", { name: "Uploaded supporting assets" })).queryAllByRole("listitem").map((r) => r.textContent);
    const upload = (name: string) => userEvent.upload(screen.getByLabelText("Choose supporting files"), new File(["a"], name, { type: "image/png" }));
    const CONCURRENT = { url: "/uploads/concurrent.png", name: "concurrent.png", size: 7, type: "image/png" };
    const ONE = { url: "/uploads/up-one.png", name: "one.png", size: 1, type: "image/png" };
    /** Runs `before` right before the server handles a supporting-assets call (someone else's change), optionally holding the answer until released. */
    const onAssets = (method: string, before: () => void, gate?: Promise<void>) => {
      const base = h.apiFetch.getMockImplementation()!;
      h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
        if (path === "/jobs/p1/supporting-assets" && init?.method === method) {
          before();
          await gate;
        }
        return base(path, init);
      });
    };
    const failAssets = (method: string) => {
      const base = h.apiFetch.getMockImplementation()!;
      h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
        if (path === "/jobs/p1/supporting-assets" && init?.method === method) throw new Error("The server is down.");
        return base(path, init);
      });
    };

    it("Edit Content: the file leaves the page at once and is removed with ONE DELETE of that url, without pressing Save; a file added meanwhile stays, unsaved edits stay unsaved and a later Save only appends the new upload", async () => {
      current = job({ content: JSON.stringify({ ...STORED, supportingAssets: [PHOTO, SECOND] }) });
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      onAssets("DELETE", () => setStoredAssets([...storedAssets(), CONCURRENT]), gate);
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.type(screen.getByLabelText(/Content title/), "!");
      await upload("one.png");
      await screen.findByText("one.png");
      await userEvent.click(screen.getByRole("button", { name: "Remove old.jpg" }));
      expect(rows()).toEqual(["second.png1 KB · Ready", "one.png1 KB · Ready"]); // gone before the server answered
      expect(calls("/jobs/p1/supporting-assets", "DELETE")).toHaveLength(1);
      expect(bodyOf("/jobs/p1/supporting-assets", "DELETE")).toEqual({ url: PHOTO.url });
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0); // never the whole list
      release();
      // the server's list (with the file added meanwhile) plus the upload that is not stored yet
      await waitFor(() => expect(rows()).toEqual(["second.png1 KB · Ready", "concurrent.png1 KB · Ready", "one.png1 KB · Ready"]));
      expect(calls("/jobs/p1", "GET")).toHaveLength(1); // no reload: nothing unsaved was wiped
      expect((screen.getByLabelText(/Content title/) as HTMLInputElement).value).toBe("When Data Leads!");

      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
      expect(bodyOf("/jobs/p1/supporting-assets", "POST")).toEqual({ assets: [ONE] }); // not the server's file, not the second one
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(1);
      expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "When Data Leads!" });
      expect(storedAssets().map((a) => a.name)).toEqual(["second.png", "concurrent.png", "one.png"]);
      expect(rows()).toEqual(["second.png1 KB · Ready", "concurrent.png1 KB · Ready", "one.png1 KB · Ready"]);
    });

    it("a Save after a removal that changed nothing else sends nothing", async () => {
      current = job({ content: JSON.stringify({ ...STORED, supportingAssets: [PHOTO, SECOND] }) });
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.click(screen.getByRole("button", { name: "Remove second.png" }));
      await waitFor(() => expect(calls("/jobs/p1/supporting-assets", "DELETE")).toHaveLength(1));
      expect(bodyOf("/jobs/p1/supporting-assets", "DELETE")).toEqual({ url: SECOND.url });
      await waitFor(() => expect(screen.queryByRole("button", { name: "Remove second.png" })).toBeNull());
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
      expect(calls("/jobs/p1/supporting-assets", "POST")).toHaveLength(0);
    });

    it("a legacy PDF is removed the same way, and its last removal leaves an empty list", async () => {
      const LEGACY = { url: "/uploads/old.pdf", name: "old.pdf", size: 800_000, type: "application/pdf" };
      current = job({ content: JSON.stringify({ ...STORED, supportingAssets: [LEGACY] }) });
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(screen.getByRole("link", { name: "old.pdf" })).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Remove old.pdf" }));
      await waitFor(() => expect(calls("/jobs/p1/supporting-assets", "DELETE")).toHaveLength(1));
      expect(bodyOf("/jobs/p1/supporting-assets", "DELETE")).toEqual({ url: LEGACY.url });
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
      expect(screen.queryByRole("link", { name: "old.pdf" })).toBeNull();
      expect(storedAssets()).toEqual([]);
    });

    it("a failed removal puts the file back in its place and says so", async () => {
      current = job({ content: JSON.stringify({ ...STORED, supportingAssets: [PHOTO, SECOND] }) });
      render(<PostEditor jobId="p1" />);
      await ready();
      failAssets("DELETE");
      await userEvent.click(screen.getByRole("button", { name: "Remove old.jpg" }));
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The server is down."));
      expect(rows()).toEqual(["old.jpg2.4 MB · Ready", "second.png1 KB · Ready"]);
      expect((screen.getByRole("button", { name: "Remove old.jpg" }) as HTMLButtonElement).disabled).toBe(false);
      // the form is as stored again: a Save sends nothing about the files
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
      expect(calls("/jobs/p1/supporting-assets", "POST")).toHaveLength(0);
    });

    it("a file uploaded in this session and not saved yet is deleted through /upload, with no supporting-assets call", async () => {
      render(<PostEditor jobId="p1" />);
      await ready();
      await upload("one.png");
      await userEvent.click(await screen.findByRole("button", { name: "Remove one.png" }));
      await waitFor(() => expect(calls("/upload", "DELETE")).toHaveLength(1));
      expect(bodyOf("/upload", "DELETE")).toEqual({ url: "/uploads/up-one.png" });
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
      expect(calls("/jobs/p1/supporting-assets")).toHaveLength(0);
      expect(screen.queryByText("one.png")).toBeNull();
    });

    it("Add Content before any draft exists: the form drops it, the upload is discarded through /upload, and the draft is created without it", async () => {
      render(<PostEditor />);
      await screen.findByRole("heading", { name: "Add Content" });
      await upload("one.png");
      await upload("two.png");
      await screen.findByText("two.png");
      await userEvent.click(screen.getByRole("button", { name: "Remove one.png" }));
      await waitFor(() => expect(calls("/upload", "DELETE")).toHaveLength(1));
      expect(bodyOf("/upload", "DELETE")).toEqual({ url: "/uploads/up-one.png" });
      expect(rows()).toEqual(["two.png1 KB · Ready"]);
      expect(calls("/jobs", "POST")).toHaveLength(0);
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);

      await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
      expect(bodyOf("/jobs", "POST").content.supportingAssets).toEqual([{ url: "/uploads/up-two.png", name: "two.png", size: 1, type: "image/png" }]);
    });

    it("Add Content with a draft already created saves the removal on that draft", async () => {
      const ONE = { url: "/uploads/up-one.png", name: "one.png", size: 1, type: "image/png" };
      current = job({ content: JSON.stringify({ ...STORED, supportingAssets: [ONE] }) });
      render(<PostEditor />);
      await screen.findByRole("heading", { name: "Add Content" });
      await upload("one.png");
      await screen.findByText("one.png");
      await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
      await userEvent.click(screen.getByRole("button", { name: "Remove one.png" }));
      await waitFor(() => expect(calls("/jobs/p1/supporting-assets", "DELETE")).toHaveLength(1));
      expect(bodyOf("/jobs/p1/supporting-assets", "DELETE")).toEqual({ url: ONE.url });
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
      expect(calls("/upload", "DELETE")).toHaveLength(0);
      expect(screen.queryByText("one.png")).toBeNull();
    });
  });

  describe("saving supporting assets", () => {
    const rows = () => within(screen.getByRole("list", { name: "Uploaded supporting assets" })).queryAllByRole("listitem").map((r) => r.textContent);
    const upload = (name: string) => userEvent.upload(screen.getByLabelText("Choose supporting files"), new File(["a"], name, { type: "image/png" }));
    const ONE = { url: "/uploads/up-one.png", name: "one.png", size: 1, type: "image/png" };
    const CONCURRENT = { url: "/uploads/concurrent.png", name: "concurrent.png", size: 7, type: "image/png" };
    const withAssets = (before: (method: string, path: string) => void | Promise<void>) => {
      const base = h.apiFetch.getMockImplementation()!;
      h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
        await before(init?.method ?? "GET", path);
        return base(path, init);
      });
    };

    it("appends only the new files, then PATCHes only the other changed fields; the server's concurrent file is adopted and a second Save sends nothing", async () => {
      current = job({ content: JSON.stringify({ ...STORED, supportingAssets: [PHOTO] }) });
      withAssets((method, path) => {
        if (method === "POST" && path === "/jobs/p1/supporting-assets") setStoredAssets([...storedAssets(), CONCURRENT]); // someone else appended first
      });
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.type(screen.getByLabelText(/Content title/), "!");
      await upload("one.png");
      await screen.findByText("one.png");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
      expect(bodyOf("/jobs/p1/supporting-assets", "POST")).toEqual({ assets: [ONE] });
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(1);
      expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "When Data Leads!" }); // no supportingAssets key
      const order = h.apiFetch.mock.calls.map((c) => `${c[1]?.method ?? "GET"} ${c[0]}`);
      expect(order.indexOf("POST /jobs/p1/supporting-assets")).toBeLessThan(order.indexOf("PATCH /jobs/p1"));
      expect(rows()).toEqual(["old.jpg2.4 MB · Ready", "concurrent.png1 KB · Ready", "one.png1 KB · Ready"]); // the server's order; nothing silently lost

      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledTimes(2));
      expect(calls("/jobs/p1/supporting-assets", "POST")).toHaveLength(1); // not appended again
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(1);
    });

    it("a failed append stops the save: no PATCH, the error is shown and the upload stays on the page", async () => {
      withAssets((method, path) => {
        if (method === "POST" && path === "/jobs/p1/supporting-assets") throw new Error("The post changed.");
      });
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.type(screen.getByLabelText(/Content title/), "!");
      await upload("one.png");
      await screen.findByText("one.png");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The post changed."));
      expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
      expect(h.toast.success).not.toHaveBeenCalled();
      expect(rows()).toEqual(["one.png1 KB · Ready"]);
      expect((screen.getByLabelText(/Content title/) as HTMLInputElement).value).toBe("When Data Leads!");
    });

    it("when the append went through but the PATCH failed, a retry PATCHes again without appending the files twice", async () => {
      let failPatch = true;
      withAssets((method, path) => {
        if (failPatch && method === "PATCH" && path === "/jobs/p1") throw new Error("The server is down.");
      });
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.type(screen.getByLabelText(/Content title/), "!");
      await upload("one.png");
      await screen.findByText("one.png");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("The server is down."));
      expect(rows()).toEqual(["one.png1 KB · Ready"]);
      failPatch = false;
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
      expect(calls("/jobs/p1/supporting-assets", "POST")).toHaveLength(1);
      expect(calls("/jobs/p1", "PATCH").map((c) => JSON.parse(c[1].body))).toEqual([{ title: "When Data Leads!" }, { title: "When Data Leads!" }]);
    });

    it("Add mode still creates the post with its Supporting assets in the create body", async () => {
      render(<PostEditor />);
      await screen.findByRole("heading", { name: "Add Content" });
      await upload("one.png");
      await screen.findByText("one.png");
      await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
      expect(bodyOf("/jobs", "POST").content.supportingAssets).toEqual([ONE]);
      expect(calls("/jobs/p1/supporting-assets")).toHaveLength(0);
    });
  });

  it("a file the card refuses is never sent and the page is not busy", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.upload(screen.getByLabelText("Choose supporting files"), new File(["x"], "clip.gif", { type: "image/gif" }), { applyAccept: false });
    expect((await screen.findByRole("alert")).textContent).toContain("clip.gif is not a PNG or JPG file.");
    expect(calls("/upload?keep=1")).toHaveLength(0);
    expect(screen.queryByText("Uploading…")).toBeNull();
  });

  it("Copywriting per slide: a single image has one slide; text is saved exactly (nothing trimmed) as the whole value, and nothing unsaved leaves the page", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    expect((screen.getByRole("button", { name: "Add Slide" }) as HTMLButtonElement).disabled).toBe(true); // STORED is a single image
    expect(screen.getByLabelText("Body").tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("Description").tagName).toBe("TEXTAREA");
    expect(screen.getByRole("group", { name: "Slide 1" })).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Headline"), "x");
    expect(screen.getByText("1 character")).toBeTruthy();
    await userEvent.clear(screen.getByLabelText("Headline"));
    await userEvent.type(screen.getByLabelText("Headline"), " Big ");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ copywriting: { version: 1, slides: [{ headline: " Big ", body: "", description: "" }] } });
  });

  it("Copywriting per slide: a carousel adds slides one by one and keeps what was written on each", async () => {
    current = job({ content: JSON.stringify({ ...STORED, format: "carousel", copywriting: { version: 1, slides: [{ headline: "One", body: "", description: "" }] } }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect((screen.getByLabelText("Headline") as HTMLInputElement).value).toBe("One");
    await userEvent.click(screen.getByRole("button", { name: "Add Slide" }));
    expect((screen.getByLabelText("Headline") as HTMLInputElement).value).toBe(""); // the new slide is shown, empty
    await userEvent.type(screen.getByLabelText("Description"), "Second");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({
      copywriting: { version: 1, slides: [{ headline: "One", body: "", description: "" }, { headline: "", body: "", description: "Second" }] },
    });
  });

  describe("a draft made from a Plan Quarter item", () => {
    const slide = (n: number) => ({ headline: `Headline ${n}`, body: `Body ${n}`, description: `Description ${n}` });
    const planDraft = (format: "single" | "carousel", slides: number) =>
      job({ content: JSON.stringify({ title: "Why data leads", text: "Plan caption.", pillar: "Educational", category: "Blog Post", format, copywriting: { version: 1, slides: Array.from({ length: slides }, (_, i) => slide(i + 1)) } }) });

    it("opens a single post with its title, caption, format and the one slide of copy, and saves a hand edit as the whole copywriting value", async () => {
      current = planDraft("single", 1);
      render(<PostEditor jobId="p1" />);
      await ready();
      expect((screen.getByLabelText(/Content title/) as HTMLInputElement).value).toBe("Why data leads");
      expect((screen.getByLabelText(/Content description \/ caption/) as HTMLTextAreaElement).value).toBe("Plan caption.");
      expect(formatSelect().value).toBe("single");
      expect(screen.getByText("One slide")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Slide 2" })).toBeNull();
      expect((screen.getByLabelText("Headline") as HTMLInputElement).value).toBe("Headline 1");
      expect((screen.getByLabelText("Body") as HTMLTextAreaElement).value).toBe("Body 1");
      expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe("Description 1");

      await userEvent.type(screen.getByLabelText("Headline"), "!");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
      expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ copywriting: { version: 1, slides: [{ ...slide(1), headline: "Headline 1!" }] } });
    });

    it("opens a carousel with every sequential slide, and editing slide 2 saves all three in order", async () => {
      current = planDraft("carousel", 3);
      render(<PostEditor jobId="p1" />);
      await ready();
      expect(formatSelect().value).toBe("carousel");
      expect(screen.getByText("3 slides")).toBeTruthy();
      const chips = within(screen.getByRole("group", { name: "Slides" })).getAllByRole("button").map((b) => b.textContent?.trim());
      expect(chips.slice(0, 3)).toEqual(["Slide 1", "Slide 2", "Slide 3"]);
      for (const n of [1, 2, 3]) {
        await userEvent.click(screen.getByRole("button", { name: `Slide ${n}` }));
        expect((screen.getByLabelText("Headline") as HTMLInputElement).value).toBe(`Headline ${n}`);
        expect((screen.getByLabelText("Body") as HTMLTextAreaElement).value).toBe(`Body ${n}`);
        expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe(`Description ${n}`);
      }

      await userEvent.click(screen.getByRole("button", { name: "Slide 2" }));
      await userEvent.clear(screen.getByLabelText("Body"));
      await userEvent.type(screen.getByLabelText("Body"), "Edited");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
      expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ copywriting: { version: 1, slides: [slide(1), { ...slide(2), body: "Edited" }, slide(3)] } });
    });
  });

  describe("a draft made by Import Plan Quartal (one Post Key = one draft, one slide per row)", () => {
    const imported = (format: "single" | "carousel", slides: Array<{ headline: string; body: string; description: string }>) =>
      job({ content: JSON.stringify({ title: "5 Habits", text: "Imported caption.", pillar: "Educational", category: "Blog Post", format, copywriting: { version: 1, slides }, importSource: "plan.xlsx", sourceRow: 2 }) });
    const three = [
      { headline: "Stop chasing", body: "Body A", description: "Desc A" },
      { headline: "Approve in one place", body: "Body B", description: "Desc B" },
      { headline: "Ship on time", body: "Body C", description: "Desc C" },
    ];

    it("a 3-slide carousel shows Basic Information and every slide in order, and a hand edit keeps the other slides", async () => {
      current = imported("carousel", three);
      render(<PostEditor jobId="p1" />);
      await ready();
      expect((screen.getByLabelText(/Content title/) as HTMLInputElement).value).toBe("5 Habits");
      expect((screen.getByLabelText(/Content description \/ caption/) as HTMLTextAreaElement).value).toBe("Imported caption.");
      expect((document.getElementById("editor-category") as HTMLSelectElement).value).toBe("Blog Post");
      expect(formatSelect().value).toBe("carousel");
      expect(screen.getByText("3 slides")).toBeTruthy();
      for (const [i, s] of three.entries()) {
        await userEvent.click(screen.getByRole("button", { name: `Slide ${i + 1}` }));
        expect((screen.getByLabelText("Headline") as HTMLInputElement).value).toBe(s.headline);
        expect((screen.getByLabelText("Body") as HTMLTextAreaElement).value).toBe(s.body);
        expect((screen.getByLabelText("Description") as HTMLTextAreaElement).value).toBe(s.description);
      }

      await userEvent.type(screen.getByLabelText("Headline"), "!");
      await userEvent.click(button("Save as Draft"));
      await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
      expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ copywriting: { version: 1, slides: [three[0], three[1], { ...three[2], headline: "Ship on time!" }] } });
    });

    it("a single post shows its one slide next to Basic Information", async () => {
      current = imported("single", [three[0]]);
      render(<PostEditor jobId="p1" />);
      await ready();
      expect((screen.getByLabelText(/Content title/) as HTMLInputElement).value).toBe("5 Habits");
      expect(formatSelect().value).toBe("single");
      expect(screen.getByText("One slide")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Slide 2" })).toBeNull();
      expect((screen.getByLabelText("Headline") as HTMLInputElement).value).toBe("Stop chasing");
    });
  });

  it("an empty designer list says so and Send stays off", async () => {
    designers = [];
    await openPathB();
    expect(await screen.findByText("No designer in this workspace yet")).toBeTruthy();
    expect(button("Send Design Request").disabled).toBe(true);
  });

  it("a request already sent shows its brief read-only, and Cancel request (red) asks first, then cancels and unlocks", async () => {
    current = job({ designRequest: request() });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Path B · Design request sent")).toBeTruthy();
    expect(screen.getByText("Five slides, serious tone.")).toBeTruthy();
    const cancel = button("Cancel request");
    expect(cancel.className).toContain("text-red-600");
    await userEvent.click(cancel);
    const dialog = await screen.findByRole("alertdialog");
    expect(calls("/jobs/p1/design-request/cancel")).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel request" }));
    await waitFor(() => expect(calls("/jobs/p1/design-request/cancel", "POST")).toHaveLength(1));
    await waitFor(() => expect(h.toast.danger).toHaveBeenCalled());
  });

  it("Keep request closes the dialog and cancels nothing", async () => {
    current = job({ designRequest: request() });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(await screen.findByRole("button", { name: "Cancel request" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep request" }));
    expect(calls("/jobs/p1/design-request/cancel")).toHaveLength(0);
  });

  it("a designer who left the design team is flagged, and the request still blocks until it is cancelled", async () => {
    current = job({ designRequest: request({ assignee: { id: "u9", name: "Rina Sari", avatarUrl: null, active: false } }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText(/is no longer in the design team/)).toBeTruthy();
    await userEvent.click(button("Send for Approval"));
    expect(problemsBox()!.textContent).toContain("Waiting for the design from");
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
  });
});

describe("Edit Content: Path A, the template and the Studio", () => {
  it("a category with a template does not pick it or a path: Path A then the template does, and shows it as picked", async () => {
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByRole("radio", { name: /Path A/ }).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("Your template design")).toBeNull();
    await pickCaseStudy();
    expect(await screen.findByText("Your template design")).toBeTruthy();
    expect(screen.getByText("This post uses the Case Study template. Fields are still empty.")).toBeTruthy();
    expect(screen.getByText("Promotional · Carousel · 5 slides")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change template" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue in Studio" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Studio Editor" })).toBeNull();
    expect(screen.queryByLabelText("Search template")).toBeNull();
  });

  it("the card says what the AI can start from: slides with copy and uploaded photos (a legacy PDF is not a photo), plural or not", async () => {
    const asset = (name: string, type: string) => ({ url: `/uploads/${name}`, name, size: 1000, type });
    const slide = (headline: string) => ({ headline, body: "", description: "" });
    const base = CASE;
    current = job({ content: JSON.stringify(base) });
    const view = render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(await screen.findByText("Not ready for AI yet: add copy per slide or photos above.")).toBeTruthy();
    view.unmount();

    current = job({ content: JSON.stringify({ ...base, copywriting: { version: 1, slides: [slide("Hello")] }, supportingAssets: [asset("a.png", "image/png"), asset("b.pdf", "application/pdf")] }) });
    const second = render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(await screen.findByText("Ready for AI: copy for 1 slide and 1 photo. The Studio can fill the template from them.")).toBeTruthy();
    second.unmount();

    current = job({ content: JSON.stringify({ ...base, format: "carousel", copywriting: { version: 1, slides: [slide("One"), slide(""), slide("Three")] }, supportingAssets: [asset("a.png", "image/png"), asset("b.jpg", "image/jpeg"), asset("c.pdf", "application/pdf")] }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(await screen.findByText("Ready for AI: copy for 2 slides and 2 photos. The Studio can fill the template from them.")).toBeTruthy();
  });

  it("Change template opens the grid on this post's template, and picking another one closes it and shows that template's card", async () => {
    const second: DesignTemplate = { ...TEMPLATE, id: "ckdddddddddddddddddddddd", category: "Blog Post", pillar: "Educational" };
    templates = [TEMPLATE, second];
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await userEvent.click(await screen.findByRole("button", { name: "Change template" }));
    expect(screen.getByLabelText("Search template")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Case Study/, pressed: true })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /Blog Post/ }));
    expect(screen.queryByLabelText("Search template")).toBeNull();
    expect(screen.getByText("This post uses the Blog Post template. Fields are still empty.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue in Studio" })).toBeTruthy();
  });

  it("Continue in Studio saves the files and the copy first, then makes the design, saves its ids and opens the Studio", async () => {
    h.createInstance.mockResolvedValue({ instance: { id: "ckcccccccccccccccccccccc" } });
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await userEvent.type(screen.getByLabelText("Headline"), "Big");
    await userEvent.upload(screen.getByLabelText("Choose supporting files"), new File(["a"], "one.png", { type: "image/png" }));
    expect(await screen.findByText("Ready for AI: copy for 1 slide and 1 photo. The Studio can fill the template from them.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Continue in Studio" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/ckcccccccccccccccccccccc?post=p1"));
    expect(bodyOf("/jobs/p1/supporting-assets", "POST")).toEqual({ assets: [{ url: "/uploads/up-one.png", name: "one.png", size: 1, type: "image/png" }] });
    expect(calls("/jobs/p1", "PATCH").map((c) => JSON.parse(c[1].body))).toEqual([
      { copywriting: { version: 1, slides: [{ headline: "Big", body: "", description: "" }] } },
      { canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id },
    ]);
  });

  it("in Add mode the Studio first creates the draft with everything typed, so returning from it loses nothing", async () => {
    h.createInstance.mockResolvedValue({ instance: { id: "ckcccccccccccccccccccccc" } });
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
    await userEvent.type(screen.getByLabelText(/Content description/), "A caption for the deck.");
    await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
    await userEvent.click(screen.getByRole("radio", { name: /Use a template/ }));
    await userEvent.click(await screen.findByRole("button", { name: /Case Study/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Continue in Studio" }));
    await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
    expect(bodyOf("/jobs", "POST")).toMatchObject({
      draft: true,
      content: { title: "New idea", text: "A caption for the deck.", pillar: "Promotional", category: "Case Study" },
    });
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/ckcccccccccccccccccccccc?post=p1&returnTo=%2Fjobs%2Fp1%2Fedit%3Fnew%3D1"));
    // the draft exists now, but the page is still Add Content: it stays that until the post is sent
    expect(window.location.pathname + window.location.search).toBe("/jobs/p1/edit?new=1");
    expect(screen.getByRole("heading", { name: "Add Content" })).toBeTruthy();
  });

  it("back from the Studio (?new=1) a post started in Add Content is still Add Content and can be sent for approval", async () => {
    render(<PostEditor jobId="p1" startedNew />);
    await ready();
    expect(screen.getByRole("heading", { name: "Add Content" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send for Approval" })).toBeTruthy();
  });

  it("an existing draft opened from the list is Edit Content", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByRole("heading", { name: "Edit Content" })).toBeTruthy();
  });

  it("saves what was typed first, makes the design, saves it on the post and opens the Studio in this tab", async () => {
    current = job({ content: JSON.stringify(CASE) });
    h.createInstance.mockResolvedValue({ instance: { id: "ckcccccccccccccccccccccc" } });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(await screen.findByRole("button", { name: "Continue in Studio" }));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/ckcccccccccccccccccccccc?post=p1"));
    const patch = calls("/jobs/p1", "PATCH");
    expect(patch.map((c) => JSON.parse(c[1].body))).toEqual([{ title: "When Data Leads!" }, { canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }]);
    expect(h.createInstance).toHaveBeenCalledWith(TEMPLATE.id);
    const patchAt = h.apiFetch.mock.calls.findIndex((c) => c[0] === "/jobs/p1" && c[1]?.method === "PATCH");
    expect(h.apiFetch.mock.invocationCallOrder[patchAt]).toBeLessThan(h.createInstance.mock.invocationCallOrder[0]);
  });

  it("the second time it saves and opens the same design, in this tab, and nothing is created", async () => {
    current = job({ content: JSON.stringify({ ...CASE, canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }) });
    h.getInstance.mockResolvedValue({ instance: {} });
    render(<PostEditor jobId="p1" />);
    await ready();
    await waitFor(() => expect(button("Continue in Studio").disabled).toBe(false));
    await userEvent.click(button("Continue in Studio"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/canvas/ckcccccccccccccccccccccc?post=p1"));
    expect(h.createInstance).not.toHaveBeenCalled();
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("a post that already has its design shows that design, not the choice of templates; Change template opens the grid and back returns", async () => {
    current = job({ content: JSON.stringify({ ...CASE, canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }) });
    h.getInstance.mockResolvedValue({ instance: {} });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Your template design")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Case Study/, pressed: true })).toBeNull();
    expect(screen.queryByLabelText("Search template")).toBeNull();

    await userEvent.click(button("Change template"));
    expect(screen.getByLabelText("Search template")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Case Study/, pressed: true })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Back to my design" }));
    expect(screen.getByText("Your template design")).toBeTruthy();
    expect(screen.queryByLabelText("Search template")).toBeNull();
  });

  it("a post with no template picked yet still shows the grid of templates", async () => {
    current = job({ content: JSON.stringify({ ...STORED, mediaUrls: [] }) });
    render(<PostEditor jobId="p1" />); // STORED: the category Blog Post has no template
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
    expect(screen.queryByLabelText("Search template")).toBeNull(); // no workflow yet: no grid, no Upload design
    await userEvent.click(screen.getByRole("radio", { name: /Use a template/ }));
    expect(await screen.findByLabelText("Search template")).toBeTruthy();
    expect(screen.queryByText("Your template design")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue in Studio" })).toBeNull();
  });

  it("the saved design's card tells only what is stored: its version and the formats exported, never AI claims; Continue and Change template stay", async () => {
    const saved = { instanceId: "ckcccccccccccccccccccccc", version: 3, format: "carousel", slides: 2, files: [{ format: "pdf", mediaUrl: "/uploads/d.pdf" }, { format: "jpeg", mediaUrl: "/uploads/d1.jpg", slide: 1 }, { format: "jpeg", mediaUrl: "/uploads/d2.jpg", slide: 2 }] };
    current = job({ content: JSON.stringify({ ...CASE, canvasInstanceId: saved.instanceId, canvasTemplateId: TEMPLATE.id, canvasExport: saved }) });
    h.getInstance.mockResolvedValue({ instance: {} });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Saved from the Studio. Version 3 of your design.")).toBeTruthy();
    expect(screen.getByText("2 slides · PDF / JPG exported")).toBeTruthy();
    expect(screen.queryByText(/Ready for AI|Filled with AI|Copy placed as written|shortened/)).toBeNull();
    expect(screen.getByRole("button", { name: "Continue in Studio" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change template" })).toBeTruthy();
  });

  it("Path B says the designer gets the same copy and assets", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByText("No template yet? The designer gets the same copy and assets.")).toBeTruthy();
  });

  it("a design made from another template is not reopened for this one", async () => {
    current = job({ content: JSON.stringify({ ...CASE, canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: "ckdddddddddddddddddddddd" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(await screen.findByRole("button", { name: "Continue in Studio" })).toBeTruthy();
    expect(h.getInstance).not.toHaveBeenCalled();
  });

  it("a template with no Canvas design but a Figma link opens that link instead", async () => {
    templates = [{ ...TEMPLATE, canvasRevision: null }];
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    const link = await screen.findByRole("link", { name: /Open in Figma/ });
    expect(link.getAttribute("href")).toBe(TEMPLATE.linkUrl);
  });
});

describe("Edit Content: what the review found", () => {
  it("a brief the person typed survives a save of the post (the reload hands back the same request as a new object)", async () => {
    current = job({ designRequest: request({ status: "draft" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: /Path B/ }));
    const brief = await screen.findByLabelText(/Brief for designer/);
    await userEvent.clear(brief);
    await userEvent.type(brief, "Five slides, blue palette");
    // another field changes and the post is saved: the page reloads the post, and its request comes back as a new object
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    current = job({ designRequest: request({ status: "draft" }) });
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Draft saved."));
    expect((screen.getByLabelText(/Brief for designer/) as HTMLTextAreaElement).value).toBe("Five slides, blue palette");
  });

  it("a design link the server would refuse stops the save and says why, instead of failing with the title and caption", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Figma link to your customised design/), "figma.com/design/abc");
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    expect(button("Save as Draft").disabled).toBe(false);
    await userEvent.click(button("Save as Draft"));
    expect(problemsBox()!.textContent).toContain("Fix the design link first.");
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("a request is checked against the date the person sees: Save brief saves the post first when its date changed", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: /Path B/ }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: /Designer/ }), "ckaaaaaaaaaaaaaaaaaaaaaaa");
    await userEvent.type(screen.getByLabelText(/Brief for designer/), "Five slides");
    // the person also changed the title, which is unsaved: the request must see the post as saved
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(button("Save brief"));
    await waitFor(() => expect(calls("/jobs/p1/design-request", "PUT")).toHaveLength(1));
    const patchIndex = h.apiFetch.mock.calls.findIndex((c) => c[0] === "/jobs/p1" && c[1]?.method === "PATCH");
    const putIndex = h.apiFetch.mock.calls.findIndex((c) => c[0] === "/jobs/p1/design-request" && c[1]?.method === "PUT");
    expect(patchIndex).toBeGreaterThan(-1);
    expect(patchIndex).toBeLessThan(putIndex);
  });

  it("two things that need the new post at once (Save brief, then Save as Draft) make ONE draft", async () => {
    designers = [{ id: "ckaaaaaaaaaaaaaaaaaaaaaaa", name: "Rina Sari", avatarUrl: null }];
    let release!: () => void;
    const slow = new Promise<{ id: string }>((resolve) => (release = () => resolve({ id: "p1" })));
    const base = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) =>
      path === "/jobs" && init?.method === "POST" ? slow : base(path, init as never)
    );
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await userEvent.type(screen.getByLabelText(/Content title/), "T");
    await userEvent.click(screen.getByRole("radio", { name: /Path B/ }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: /Designer/ }), "ckaaaaaaaaaaaaaaaaaaaaaaa");
    await userEvent.type(screen.getByLabelText(/Brief for designer/), "Five slides");
    // the creation of the draft is still in flight (slow) when the second action asks for the post
    await userEvent.click(button("Save brief"));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
    release();
    await waitFor(() => expect(calls("/jobs/p1/design-request", "PUT")).toHaveLength(1));
    expect(calls("/jobs", "POST")).toHaveLength(1);
  });

  it("the Studio, while it opens, holds every other save (the page and the Studio would both write the post's JSON)", async () => {
    templates = [{ ...TEMPLATE, canvasRevision: 2 }];
    current = job({ content: JSON.stringify(CASE) });
    let release!: () => void;
    h.createInstance.mockReturnValue(new Promise((resolve) => (release = () => resolve({ instance: { id: "ckcccccccccccccccccccccc" } }))));
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(await screen.findByRole("button", { name: "Continue in Studio" }));
    await waitFor(() => expect(button("Save as Draft").disabled).toBe(true));
    expect(screen.getByRole("status", { name: "" }).textContent).toContain("Opening the Studio…");
    release();
    await waitFor(() => expect(button("Save as Draft").disabled).toBe(false));
    expect(h.push).toHaveBeenCalledWith("/canvas/ckcccccccccccccccccccccc?post=p1");
  });

  it("a post takes twenty files at most: the rest are refused with the number, and nothing more is uploaded", async () => {
    current = job({ content: JSON.stringify({ ...STORED, format: "carousel", mediaUrls: Array.from({ length: 19 }, (_, i) => `/uploads/${i}.png`) }) });
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
      if (path === "/upload?keep=1") return { url: `/uploads/new-${Math.random()}.png` };
      if (path === "/jobs/p1" && (init?.method ?? "GET") === "GET") return current;
      if (path === "/accounts") return ACCOUNTS;
      if (path === "/templates") return { templates };
      throw new Error(`unexpected ${path}`);
    });
    render(<PostEditor jobId="p1" />);
    await ready();
    const files = [1, 2, 3].map((n) => new File(["x"], `f${n}.png`, { type: "image/png" }));
    await userEvent.upload(screen.getByLabelText("Choose design files"), files);
    expect(await screen.findByText("A post takes 20 files at most. Only the first 1 are used.")).toBeTruthy();
    expect(calls("/upload?keep=1")).toHaveLength(1);
  });
});

describe("an approved Canvas design on the post", () => {
  const DESIGN = { submissionId: "sub1", mediaUrl: "/uploads/canvas-designs/sub1/p.png" };
  const withDesign = (bytes = 2_000_000, extra: Record<string, unknown> = {}) =>
    job({ content: JSON.stringify({ ...STORED, mediaUrls: [DESIGN.mediaUrl], canvasDesigns: [{ ...DESIGN, bytes }] }), ...extra });

  it("marks the picture as a Canvas design and no longer offers the approved-design picker", async () => {
    current = withDesign();
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByText("Canvas")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Use approved design/ })).toBeNull();
  });

  it("removing the design's picture sends the pictures and an EMPTY design list, so no stale reference is left", async () => {
    current = withDesign();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(screen.getByRole("button", { name: "Remove file 1" }));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ mediaUrls: [], canvasDesigns: [] });
  });

  it("a post that already holds a design saves an unrelated edit WITHOUT resending it", async () => {
    current = withDesign();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(Object.keys(bodyOf("/jobs/p1", "PATCH"))).toEqual(["title"]);
  });

  it("says before publishing that Instagram cannot take it, names the reason, and the warning goes away with the channel", async () => {
    current = withDesign(2_000_000, { targets: [{ id: "t1", accountId: "acc-ig", status: "pending", platformPostId: null, error: null, attempts: 0, account: null }] });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("An approved design can't go to every channel you picked")).toBeTruthy();
    expect(screen.getByText(/Instagram publishes JPEG pictures only.*does not convert/)).toBeTruthy();
    expect(screen.getByText(/DISCLOSURE/)).toBeTruthy();
    await userEvent.click(screen.getByRole("checkbox", { name: "Instagram: @braga.geo" }));
    expect(screen.queryByText("An approved design can't go to every channel you picked")).toBeNull();
  });

  it("no warning for a channel with no known problem, and none without a design", async () => {
    current = withDesign(); // LinkedIn, 2 MB: under its 5 MB
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByText("An approved design can't go to every channel you picked")).toBeNull();
  });

  it("after a save it adopts the size the SERVER measured, so a warning cannot depend on a number the browser made up", async () => {
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string }) => {
      const method = init?.method ?? "GET";
      if (path === "/accounts") return ACCOUNTS;
      if (path === "/templates") return { templates };
      if (path === "/jobs/p1" && method === "GET") return current;
      if (path === "/jobs/p1" && method === "PATCH") {
        // a server that stores what it measured: the save answers with it AND the reload that follows reads it back
        const content = JSON.stringify({ ...STORED, mediaUrls: [DESIGN.mediaUrl], canvasDesigns: [{ ...DESIGN, bytes: 6_000_000 }] });
        current = job({ content });
        return { content };
      }
      throw new Error(`unexpected ${method} ${path}`);
    });
    current = withDesign(); // LinkedIn: 5 MB limit, the browser's 2 MB is under it
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByText("An approved design can't go to every channel you picked")).toBeNull();
    await userEvent.type(screen.getByLabelText(/Content title/), "!"); // a real change, so the save sends a PATCH
    await userEvent.click(button("Save as Draft"));
    expect(await screen.findByText(/LinkedIn accepts pictures up to 5\.00 MB.*6\.00 MB/)).toBeTruthy(); // the server measured 6 MB
  });
});

describe("the Studio's generated export on the draft", () => {
  const EXPORT = {
    instanceId: "i1",
    version: 3,
    format: "carousel",
    slides: 2,
    files: [{ format: "pdf", mediaUrl: "/uploads/d.pdf" }, { format: "jpeg", mediaUrl: "/uploads/d1.jpg", slide: 1 }, { format: "jpeg", mediaUrl: "/uploads/d2.jpg", slide: 2 }],
  };
  const withExport = () => job({ content: JSON.stringify({ ...STORED, canvasExport: EXPORT }) });

  it("shows the saved preview read-only, apart from the manual uploads", async () => {
    current = withExport();
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("Latest saved design")).toBeTruthy();
    expect(screen.getByText(/saved from the Studio, read-only/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /PDF/ }).getAttribute("href")).toBe("/uploads/d.pdf");
    expect(screen.getByAltText("Saved slide 1")).toBeTruthy();
    expect(screen.getByAltText("Saved slide 2")).toBeTruthy();
    expect(screen.getAllByText("Slide 1").length).toBeGreaterThan(0); // also the Copywriting card's slide chip
    expect(screen.getAllByText("Slide 2").length).toBeGreaterThan(0);
    // one action for the whole saved design: no slide carries its own removal control
    expect(screen.getByRole("button", { name: "Detach Preview" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Remove saved slide/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove the saved PDF" })).toBeNull();
  });

  it("keeps each template's own preview when another template is selected", async () => {
    const second: DesignTemplate = { ...TEMPLATE, id: "ckdddddddddddddddddddddd", category: "Blog Post", pillar: "Educational", previewUrl: "/uploads/b.png" };
    templates = [TEMPLATE, second];
    current = job({ content: JSON.stringify({ ...CASE, canvasTemplateId: TEMPLATE.id, canvasInstanceId: EXPORT.instanceId, canvasExport: EXPORT }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(await screen.findByRole("button", { name: "Change template" }));

    const first = await screen.findByRole("button", { name: /Case Study/ });
    expect(first.querySelector("img")?.getAttribute("src")).toContain("d1.jpg");

    await userEvent.click(screen.getByRole("button", { name: /Blog Post/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Change template" })); // picking closed the grid
    const next = await screen.findByRole("button", { name: /Blog Post/, pressed: true });
    expect(next.querySelector("img")?.getAttribute("src")).toContain("b.png");
    expect(next.querySelector("img")?.getAttribute("src")).not.toContain("d1.jpg");
  });

  it("never shows an earlier design's saved preview on the template that was opened next", async () => {
    // the post was moved to another template's design, but the saved preview is still the previous design's (instance i1)
    const second: DesignTemplate = { ...TEMPLATE, id: "ckdddddddddddddddddddddd", category: "Blog Post", pillar: "Educational", previewUrl: "/uploads/b.png" };
    templates = [TEMPLATE, second];
    current = job({ content: JSON.stringify({ ...STORED, format: "carousel", category: "Blog Post", pillar: "Educational", canvasTemplateId: second.id, canvasInstanceId: "ckeeeeeeeeeeeeeeeeeeeeeeee", canvasExport: EXPORT }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(await screen.findByRole("button", { name: "Change template" }));

    const card = await screen.findByRole("button", { name: /Blog Post/, pressed: true });
    expect(card.querySelector("img")?.getAttribute("src")).toContain("b.png");
    expect(card.querySelector("img")?.getAttribute("src")).not.toContain("d1.jpg");
    // the design is still the draft's own saved one; only the card of the template it was not made from is clean
    expect(screen.getByAltText("Saved slide 1").getAttribute("src")).toContain("d1.jpg");
  });

  it("keeps each template's own picture through quick back-and-forth switching", async () => {
    const second: DesignTemplate = { ...TEMPLATE, id: "ckdddddddddddddddddddddd", category: "Blog Post", pillar: "Educational", previewUrl: "/uploads/b.png" };
    templates = [TEMPLATE, second];
    current = job({ content: JSON.stringify({ ...CASE, canvasTemplateId: TEMPLATE.id, canvasInstanceId: EXPORT.instanceId, canvasExport: EXPORT }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(await screen.findByRole("button", { name: "Change template" }));

    for (const pick of ["Blog Post", "Case Study", "Blog Post", "Case Study"]) {
      await userEvent.click(screen.getByRole("button", { name: new RegExp(pick) }));
      await userEvent.click(await screen.findByRole("button", { name: "Change template" })); // picking closed the grid
      const card = await screen.findByRole("button", { name: new RegExp(pick), pressed: true });
      const src = card.querySelector("img")?.getAttribute("src") ?? "";
      if (pick === "Blog Post") expect(src).toContain("b.png");
      else expect(src).toContain("d1.jpg");
    }
  });

  it("a slower, older preview refresh does not put an older design back on the page", async () => {
    current = job({ content: JSON.stringify({ ...CASE, canvasTemplateId: TEMPLATE.id, canvasInstanceId: EXPORT.instanceId, canvasExport: EXPORT }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(await screen.findByRole("button", { name: "Change template" }));
    expect((await screen.findByRole("button", { name: /Case Study/, pressed: true })).querySelector("img")?.getAttribute("src")).toContain("d1.jpg");

    // focus twice: two refreshes of the same post, answered out of order
    const base = h.apiFetch.getMockImplementation()!;
    const pending: Array<(value: unknown) => void> = [];
    h.apiFetch.mockImplementation((path: string, init?: { method?: string; body?: string }) =>
      path === "/jobs/p1" && (init?.method ?? "GET") === "GET"
        ? new Promise((resolve) => pending.push(resolve))
        : base(path, init),
    );
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(pending).toHaveLength(2));

    const newer = { ...EXPORT, files: [{ format: "png", mediaUrl: "/uploads/d2.png", slide: 1 }] };
    pending[1](job({ content: JSON.stringify({ ...CASE, canvasTemplateId: TEMPLATE.id, canvasInstanceId: EXPORT.instanceId, canvasExport: newer }) }));
    pending[0](job({ content: JSON.stringify({ ...CASE, canvasTemplateId: TEMPLATE.id, canvasInstanceId: EXPORT.instanceId, canvasExport: EXPORT }) }));
    await waitFor(() => expect((screen.getByRole("button", { name: /Case Study/, pressed: true }).querySelector("img")?.getAttribute("src"))).toContain("d2.png"));
    // the older answer landed last and is thrown away
    expect(screen.getByRole("button", { name: /Case Study/, pressed: true }).querySelector("img")?.getAttribute("src")).not.toContain("d1.jpg");
  });

  it("Detach Preview removes every saved slide in one call; manual uploads and the Canvas design stay", async () => {
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? "GET";
      if (path === "/accounts") return ACCOUNTS;
      if (path === "/templates") return { templates };
      if (path === "/jobs/p1" && method === "GET") return current;
      if (path.startsWith("/jobs/p1/design-export?") && method === "DELETE") return { ok: true };
      throw new Error(`unexpected ${method} ${path}`);
    });
    current = job({ content: JSON.stringify({ ...STORED, mediaUrls: ["/uploads/a.png", "/uploads/manual.pdf"], canvasExport: EXPORT }) });
    render(<PostEditor jobId="p1" />);
    await ready();

    await userEvent.click(await screen.findByRole("button", { name: "Detach Preview" }));
    await waitFor(() => expect(h.apiFetch.mock.calls.filter((c) => String(c[0]).startsWith("/jobs/p1/design-export?") && c[1]?.method === "DELETE")).toHaveLength(1));

    // the whole preview goes in one request: no per-slide or per-file selector, only the version the page read
    const call = h.apiFetch.mock.calls.find((c) => String(c[0]).startsWith("/jobs/p1/design-export?") && c[1]?.method === "DELETE")!;
    expect(String(call[0])).toBe("/jobs/p1/design-export?expectedExportVersion=0");
    // the page only delegates: it never rewrites the draft itself, so the Canvas instance and its deck are untouched
    expect(h.apiFetch.mock.calls.some((c) => String(c[0]) === "/jobs/p1" && c[1]?.method === "PATCH")).toBe(false);

    await waitFor(() => expect(screen.queryByText("Latest saved design")).toBeNull());
    expect(screen.queryByAltText("Saved slide 1")).toBeNull();
    expect(screen.queryByAltText("Saved slide 2")).toBeNull();
    expect(screen.getByAltText("File 1")).toBeTruthy();
    expect(screen.getByAltText("File 2")).toBeTruthy();
  });

  it("the picked template card previews the latest saved Studio design instead of saying there is none", async () => {
    current = job({ content: JSON.stringify({ ...CASE, canvasTemplateId: TEMPLATE.id, canvasInstanceId: EXPORT.instanceId, canvasExport: EXPORT }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(await screen.findByRole("button", { name: "Change template" }));
    const card = await screen.findByRole("button", { name: /Case Study/, pressed: true });
    expect(within(card).queryByText("No preview")).toBeNull();
    expect(card.querySelector("img")!.getAttribute("src")).toContain("/uploads/d1.jpg");
  });

  it("the content preview uses the saved slides when nothing was uploaded by hand", async () => {
    current = job({ content: JSON.stringify({ ...STORED, mediaUrls: [], canvasExport: EXPORT }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(await screen.findByText("2 slides · Studio")).toBeTruthy();
    expect(screen.queryByText(/Design preview\. Choose a template/)).toBeNull();
  });
});

describe("Add Content", () => {
  it("Save as Draft creates the post once, then later saves are edits of that post", async () => {
    render(<PostEditor />);
    expect(await screen.findByRole("heading", { name: "Add Content" })).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
    expect(bodyOf("/jobs", "POST")).toMatchObject({ draft: true, content: { title: "New idea" } });
  });

  it("a scheduled post needs a date, a channel and a caption: pressing the button says which is missing", async () => {
    // No approval in this workspace: a new post is scheduled, not submitted (the flag and the permission agree).
    h.perms = { canEditContent: true, canReview: false, canManageTemplates: false, canSubmitOwn: false, loading: false };
    h.workspace = { ...h.workspace, approvalRequired: false };
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    expect(button("Schedule Post").disabled).toBe(false);
    await userEvent.click(button("Schedule Post"));
    expect(problemsBox()!.textContent).toContain("Pick a publishing date");
    expect(calls("/jobs", "POST")).toHaveLength(0);
  });
});

describe("Edit Content: Direct Upload marker (designSource)", () => {
  const png = (n = "d.png") => new File(["x"], n, { type: "image/png" });
  const upload = (n?: string) => userEvent.upload(screen.getByLabelText("Choose design files"), png(n));
  const withUpload = () => {
    const base = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => (path === "/upload?keep=1" ? { url: "/uploads/new.png" } : base(path, init as never)));
  };

  it("Add: Path A with no template or request and a new upload creates the draft with a top-level designSource, never in content", async () => {
    withUpload();
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
    await pickDirect();
    await upload();
    await waitFor(() => expect(button("Save as Draft").disabled).toBe(false));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
    const body = bodyOf("/jobs", "POST");
    expect(body.designSource).toBe("direct_upload");
    expect(body.content.designSource).toBeUndefined();
  });

  it("Add: no upload means no designSource", async () => {
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
    await pickDirect();
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
    expect(bodyOf("/jobs", "POST")).not.toHaveProperty("designSource");
  });

  it("Edit: a newly uploaded file sends designSource with the media; the next unrelated save does not repeat it", async () => {
    withUpload();
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickDirect();
    await upload();
    await waitFor(() => expect(button("Save as Draft").disabled).toBe(false));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ mediaUrls: ["/uploads/new.png"], designSource: "direct_upload" });
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(2));
    expect(JSON.parse(calls("/jobs/p1", "PATCH")[1][1].body)).not.toHaveProperty("designSource");
  });

  it("Edit: a text-only edit or a removed file never sends designSource", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickDirect();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(screen.getByRole("button", { name: "Remove file 1" }));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).not.toHaveProperty("designSource");
    expect(bodyOf("/jobs/p1", "PATCH")).toHaveProperty("mediaUrls", []);
  });

  it("a post with a Canvas link never gets designSource, even with a new upload", async () => {
    withUpload();
    current = job({ content: JSON.stringify({ ...STORED, canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await upload();
    await waitFor(() => expect(button("Save as Draft").disabled).toBe(false));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).not.toHaveProperty("designSource");
  });

  it("Path B with a done request never gets designSource, even with a new upload", async () => {
    withUpload();
    current = job({ designRequest: request({ status: "done", doneAt: "2030-03-03T08:00:00.000Z", figmaUrl: "https://www.figma.com/design/Xk3aPq/env" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await upload();
    await waitFor(() => expect(button("Save as Draft").disabled).toBe(false));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).not.toHaveProperty("designSource");
  });
});

describe("Edit Content: Send for Approval needs exactly one Design Path", () => {
  const MISSING = PATH_PROBLEM.missing;
  const CONFLICT = PATH_PROBLEM.conflict;
  const writes = () => h.apiFetch.mock.calls.filter((c) => (c[1]?.method ?? "GET") !== "GET");
  const indexOf = (path: string, method: string) => h.apiFetch.mock.calls.findIndex((c) => c[0] === path && c[1]?.method === method);
  const pathCard = () => document.getElementById("field-designPath");
  const pathGroup = () => pathCard()!.querySelector("[role=radiogroup]")!;
  const withFields = (patch: Record<string, unknown>) => ({ ...STORED, ...patch });

  it("a pathless complete draft opens the central pop-up with the Design Path reason, calls no write API and has no separate alert", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(problemsBox()).toBeNull();
    await userEvent.click(button("Send for Approval"));
    const dialog = screen.getByRole("dialog", { name: "Finish these first" });
    expect(within(dialog).getByText(MISSING)).toBeTruthy();
    expect(MISSING).toMatch(/Path A or Path B/);
    expect(screen.queryByRole("alert")).toBeNull(); // the card says nothing of its own
    expect(writes()).toHaveLength(0);
    expect(h.push).not.toHaveBeenCalled();
    await closeProblems();
    expect(screen.queryByText(MISSING)).toBeNull(); // not on the page after the pop-up is gone: only the mark stays
    expect(pathGroup().getAttribute("aria-invalid")).toBe("true");
  });

  it("Save as Draft with no Design Path saves without any pop-up", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "When Data Leads!" });
    expect(problemsBox()).toBeNull();
    expect(pathGroup().getAttribute("aria-invalid")).toBeNull();
  });

  it("a draft that is stopped for its own reason (a bad link) never lists the Design Path", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Figma link to your customised design/), "figma.com/design/abc");
    await userEvent.click(button("Save as Draft"));
    const dialog = screen.getByRole("dialog", { name: "Finish these first" });
    expect(within(dialog).getByText(/design link/i)).toBeTruthy();
    expect(within(dialog).queryByText(MISSING)).toBeNull();
  });

  it.each([
    ["Show me", async () => userEvent.click(screen.getByRole("button", { name: "Show me" }))],
    ["the X", async () => userEvent.click(screen.getByRole("button", { name: "Close" }))],
    ["Esc", async () => userEvent.keyboard("{Escape}")],
  ])("closing the pop-up with %s takes the person to the Design Path card", async (_how, close) => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    expect(pathCard()).not.toBe(document.activeElement); // nothing moves while the pop-up is open
    await close();
    await waitFor(() => expect(problemsBox()).toBeNull());
    await waitFor(() => expect(pathCard()).toBe(document.activeElement));
    expect(h.apiFetch.mock.calls.filter((c) => (c[1]?.method ?? "GET") !== "GET")).toHaveLength(0);
  });

  it("the Design Path comes after the fields above it: a missing title is where the page goes first", async () => {
    current = job({ content: JSON.stringify(withFields({ title: "" })) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    const dialog = screen.getByRole("dialog", { name: "Finish these first" });
    expect(within(dialog).getByText("Add a content title.")).toBeTruthy();
    expect(within(dialog).getByText(MISSING)).toBeTruthy();
    await closeProblems();
    await waitFor(() => expect(screen.getByLabelText(/Content title/)).toBe(document.activeElement));
  });

  it("picking Path A takes the reason and the mark away at once; pressing again saves designSource BEFORE /submit", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    expect(within(screen.getByRole("dialog")).getByText(MISSING)).toBeTruthy();
    await closeProblems();
    expect(pathGroup().getAttribute("aria-invalid")).toBe("true");
    await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
    await waitFor(() => expect(pathGroup().getAttribute("aria-invalid")).toBeNull());
    expect(problemsBox()).toBeNull();
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ designSource: "direct_upload" });
    expect(indexOf("/jobs/p1", "PATCH")).toBeLessThan(indexOf("/jobs/p1/submit", "POST"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs"));
  });

  it("picking Path B drops the missing-path reason: only the designer's request is still asked for, and nothing is written", async () => {
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    await closeProblems();
    await userEvent.click(screen.getByRole("radio", { name: /Path B/ }));
    await waitFor(() => expect(pathGroup().getAttribute("aria-invalid")).toBeNull());
    await userEvent.click(button("Send for Approval"));
    const dialog = screen.getByRole("dialog", { name: "Finish these first" });
    expect(within(dialog).getByText(/Send the design request to a designer/)).toBeTruthy();
    expect(within(dialog).queryByText(MISSING)).toBeNull();
    expect(writes()).toHaveLength(0);
  });

  it("a persisted Studio design (Path A template) is sent unchanged", async () => {
    h.perms = { ...permissionsFor("member", { approvalRequired: true }), loading: false };
    current = job({ content: JSON.stringify({ ...STORED, category: "Case Study", format: "carousel", mediaUrls: [], canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }), targets: [{ id: "t1", accountId: "acc-li" }] });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    expect(await screen.findByTestId("canvas-submitter")).toBeTruthy();
    expect(problemsBox()).toBeNull();
  });

  it("a done design request (Path B) is sent unchanged", async () => {
    current = job({ designRequest: request({ status: "done", doneAt: "2030-03-03T08:00:00.000Z", figmaUrl: "https://www.figma.com/design/Xk3aPq/env" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
    expect(problemsBox()).toBeNull();
  });

  for (const [name, patch] of [
    ["a design request and a Studio design", { designRequest: request({ status: "done" }), content: JSON.stringify({ ...STORED, canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }) }],
    ["a design request and Direct Upload", { designRequest: request({ status: "done" }), designSource: "direct_upload" }],
  ] as const) {
    it(`${name} is a conflict: the pop-up says so, the page goes to the Design Path and nothing is sent`, async () => {
      current = job(patch);
      render(<PostEditor jobId="p1" />);
      await ready();
      await userEvent.click(button("Send for Approval"));
      const dialog = screen.getByRole("dialog", { name: "Finish these first" });
      expect(within(dialog).getByText(CONFLICT)).toBeTruthy();
      expect(within(dialog).queryByText(MISSING)).toBeNull(); // one reason, never a contradicting second one
      expect(screen.queryByRole("alert")).toBeNull();
      await closeProblems();
      await waitFor(() => expect(pathCard()).toBe(document.activeElement));
      expect(writes()).toHaveLength(0);
      expect(screen.queryByTestId("canvas-submitter")).toBeNull();
    });
  }

  it("a Direct Upload post loaded from the server is sent without resending designSource", async () => {
    current = job({ designSource: "direct_upload" });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("without approval a pathless post still schedules", async () => {
    h.perms = { canEditContent: true, canReview: true, canManageTemplates: false, canSubmitOwn: false, loading: false };
    h.workspace = { ...h.workspace, role: "owner", approvalRequired: false };
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Schedule Post"));
    await waitFor(() => expect(calls("/jobs/p1/schedule")).toHaveLength(1));
    expect(problemsBox()).toBeNull();
    expect(pathGroup().getAttribute("aria-invalid")).toBeNull();
  });
});

describe("Edit Content: the template and the Content Format stay together", () => {
  const BLOG: DesignTemplate = { ...TEMPLATE, id: "ckdddddddddddddddddddddd", name: "Blog Post", category: "Blog Post", pillar: "Educational", format: "single", slides: null };
  const OLDER: DesignTemplate = { ...TEMPLATE, id: "ckeeeeeeeeeeeeeeeeeeeeeee", slides: 3, createdAt: "2026-01-01T03:00:00.000Z" };
  const format = () => formatSelect() as HTMLSelectElement;
  const noFormat = () => job({ content: JSON.stringify({ ...STORED, format: undefined, mediaUrls: [] }) });
  // a post with an uploaded file is a Direct Upload: its template workflow is off, so the template tests start without files
  const noFiles = () => job({ content: JSON.stringify({ ...STORED, mediaUrls: [] }) });
  const pickPath = (re: RegExp) => userEvent.click(screen.getByRole("radio", { name: re }));
  const pickBlog = async () => userEvent.click(await screen.findByRole("button", { name: /Blog Post/ }));
  const ask = () => screen.findByRole("alertdialog", { name: "Change the content format?" });

  it("choosing a category picks no template, no Design Path and no format", async () => {
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await userEvent.selectOptions(screen.getByLabelText("Content category"), "Case Study");
    expect(format().value).toBe("");
    expect(screen.getByRole("radio", { name: /Path A/ }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("radio", { name: /Path B/ }).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText(/This post uses the Case Study template/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue in Studio" })).toBeNull();
  });

  it("an empty format takes the template's; a template it set itself is replaced on the next pick without asking", async () => {
    templates = [TEMPLATE, BLOG];
    current = noFormat();
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickPath(/Path A/);
    await pickPath(/Use a template/);
    await userEvent.click(await screen.findByRole("button", { name: /Case Study/ }));
    expect(format().value).toBe("carousel");
    await userEvent.click(button("Change template"));
    await pickBlog();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(format().value).toBe("single");
    expect(screen.getByText("This post uses the Blog Post template. Fields are still empty.")).toBeTruthy();
  });

  it("a format the person chose is kept when the template fits, with no question", async () => {
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(format().value).toBe("carousel");
  });

  it("a template that is not a carousel or a single image sets no format and asks nothing", async () => {
    templates = [{ ...TEMPLATE, format: "story" }];
    current = noFiles();
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(format().value).toBe("single");
    expect(screen.getByText("This post uses the Case Study template. Fields are still empty.")).toBeTruthy();
  });

  it("a template of another format than the one the person chose asks first; Continue sets the format and uses the template", async () => {
    current = noFiles();
    render(<PostEditor jobId="p1" />); // STORED: single
    await ready();
    await pickCaseStudy();
    const dialog = within(await ask());
    expect(dialog.getByText(/This template is for Carousel, but the content format is Single Image\/Video/)).toBeTruthy();
    expect(format().value).toBe("single"); // nothing yet
    await userEvent.click(dialog.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(format().value).toBe("carousel");
    expect(screen.getByText("This post uses the Case Study template. Fields are still empty.")).toBeTruthy();
  });

  it("Change template keeps the format, applies nothing and leaves the grid open", async () => {
    current = noFiles();
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await userEvent.click(within(await ask()).getByRole("button", { name: "Change template" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(format().value).toBe("single");
    expect(screen.getByLabelText("Search template")).toBeTruthy();
    expect(screen.queryByText(/This post uses the/)).toBeNull();
    expect(screen.getByRole("button", { name: /Case Study/, pressed: false })).toBeTruthy();
  });

  it("closing the question with Esc is the same as Change template", async () => {
    current = noFiles();
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await ask();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(format().value).toBe("single");
    expect(screen.getByLabelText("Search template")).toBeTruthy();
  });

  it("it asks the other way round too: a carousel post and a single-image template", async () => {
    templates = [TEMPLATE, BLOG];
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickPath(/Path A/);
    await pickPath(/Use a template/);
    await pickBlog();
    const dialog = within(await ask());
    expect(dialog.getByText(/This template is for Single Image\/Video, but the content format is Carousel/)).toBeTruthy();
    await userEvent.click(dialog.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(format().value).toBe("single"));
    expect(screen.getByText("This post uses the Blog Post template. Fields are still empty.")).toBeTruthy();
  });

  it("picking an older template of the same category picks exactly that one", async () => {
    templates = [TEMPLATE, OLDER];
    h.createInstance.mockResolvedValue({ instance: { id: "ckcccccccccccccccccccccc" } });
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickPath(/Path A/);
    await pickPath(/Use a template/);
    await userEvent.click(await screen.findByRole("button", { name: /3 slides/ }));
    expect(screen.getByText("Promotional · Carousel · 3 slides")).toBeTruthy();
    await userEvent.click(button("Continue in Studio"));
    await waitFor(() => expect(h.createInstance).toHaveBeenCalledWith(OLDER.id));
  });

  it("a template and a format that do not fit are never saved or sent, also after a format change made after the template", async () => {
    current = noFormat();
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickPath(/Path A/);
    await pickPath(/Use a template/);
    await userEvent.click(await screen.findByRole("button", { name: /Case Study/ }));
    await userEvent.selectOptions(format(), "single");
    expect((button("Continue in Studio")).disabled).toBe(true);
    await userEvent.click(button("Save as Draft"));
    expect(within(problemsBox()!).getByText(/This template is for Carousel, but the content format is Single Image\/Video/)).toBeTruthy();
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
    await closeProblems();
    await userEvent.click(button("Send for Approval"));
    expect(within(problemsBox()!).getByText(/This template is for Carousel/)).toBeTruthy();
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    await closeProblems();
    await userEvent.selectOptions(format(), "carousel");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
  });

  it("Direct Upload needs no template: a reopened Direct Upload shows Path A, and is sent with the template grid untouched", async () => {
    current = job({ designSource: "direct_upload" });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByRole("radio", { name: /Path A/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByText(/This post uses the/)).toBeNull();
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("Add: Path A with no template, an upload and a title is saved as a Direct Upload and can be sent", async () => {
    const base = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => (path === "/upload?keep=1" ? { url: "/uploads/new.png" } : base(path, init as never)));
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
    await pickDirect();
    await userEvent.upload(screen.getByLabelText("Choose design files"), new File(["x"], "d.png", { type: "image/png" }));
    await waitFor(() => expect(button("Save as Draft").disabled).toBe(false));
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
    expect(bodyOf("/jobs", "POST").designSource).toBe("direct_upload");
    expect(bodyOf("/jobs", "POST").content.canvasTemplateId).toBeUndefined();
  });

  it("opened with ?template=<id> it picks that template and its format, but not the Design Path", async () => {
    window.history.replaceState(null, "", `/compose?template=${TEMPLATE.id}`);
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await waitFor(() => expect(format().value).toBe("carousel"));
    expect(screen.getByRole("radio", { name: /Path A/ }).getAttribute("aria-checked")).toBe("false");
    await pickPath(/Path A/);
    await pickPath(/Use a template/);
    expect(await screen.findByText("This post uses the Case Study template. Fields are still empty.")).toBeTruthy();
  });

  it("changing the category drops the picked template", async () => {
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await userEvent.selectOptions(screen.getByLabelText("Content category"), "Success Story");
    expect(screen.queryByText(/This post uses the/)).toBeNull();
    expect(await screen.findByLabelText("Search template")).toBeTruthy();
  });
});

describe("Edit Content: Direct Upload after a template was picked", () => {
  const BLOG: DesignTemplate = { ...TEMPLATE, id: "ckdddddddddddddddddddddd", name: "Blog Post", category: "Blog Post", pillar: "Educational", format: "single", slides: null };
  const png = (n = "d.png") => new File(["x"], n, { type: "image/png" });
  const upload = () => userEvent.upload(screen.getByLabelText("Choose design files"), png());
  const format = () => formatSelect() as HTMLSelectElement;
  const pickPathA = () => userEvent.click(screen.getByRole("radio", { name: /Path A/ }));
  const pickedCard = () => screen.queryByText(/This post uses the Case Study template/);

  it("uploading a design file drops the picked template: no Studio, only designSource is saved, the format stays", async () => {
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(pickedCard()).toBeTruthy();
    await upload();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy());
    expect(pickedCard()).toBeNull();
    expect(screen.queryByRole("button", { name: /Studio/ })).toBeNull();
    // the files moved Path A to Direct Upload: no template card, no grid, and Use a template says why it is off
    expect(screen.queryByLabelText("Search template")).toBeNull();
    expect(screen.getByRole("radio", { name: /Direct Upload/ }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("radio", { name: /Use a template/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(format().value).toBe("carousel");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ mediaUrls: ["/uploads/up-d.png"], designSource: "direct_upload" });
    expect(h.createInstance).not.toHaveBeenCalled();
  });

  it("a format the template set stays template-set: the next template replaces it without asking", async () => {
    templates = [TEMPLATE, BLOG];
    current = job({ content: JSON.stringify({ ...CASE, format: undefined }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    expect(format().value).toBe("carousel");
    await upload();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy());
    expect(format().value).toBe("carousel"); // not wiped
    await userEvent.click(screen.getByRole("button", { name: "Remove file 1" }));
    await userEvent.click(screen.getByRole("radio", { name: /Use a template/ }));
    await userEvent.click(await screen.findByRole("button", { name: /Blog Post/ }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(format().value).toBe("single");
  });

  it("Send for Approval after the upload sends designSource with no template or Studio design", async () => {
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickCaseStudy();
    await upload();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy());
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(calls("/jobs/p1/submit")).toHaveLength(1));
    const body = bodyOf("/jobs/p1", "PATCH");
    expect(body.designSource).toBe("direct_upload");
    expect(JSON.stringify(body)).not.toMatch(/canvas/);
    expect(h.createInstance).not.toHaveBeenCalled();
  });

  it("Add: a template picked on Path A, then an upload, is created as a plain Direct Upload", async () => {
    render(<PostEditor />);
    await screen.findByRole("heading", { name: "Add Content" });
    await userEvent.type(screen.getByLabelText(/Content title/), "New idea");
    await userEvent.selectOptions(screen.getByLabelText("Content category"), "Case Study");
    await pickCaseStudy();
    await upload();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy());
    expect(pickedCard()).toBeNull();
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs", "POST")).toHaveLength(1));
    const body = bodyOf("/jobs", "POST");
    expect(body.designSource).toBe("direct_upload");
    expect(body.content.canvasTemplateId).toBeUndefined();
    expect(body.content.canvasInstanceId).toBeUndefined();
  });

  it("with files on the post the template workflow is off and says why, so the Studio can never open on a Direct Upload", async () => {
    current = job({ content: JSON.stringify(CASE) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await pickDirect();
    await upload();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy());
    const template = screen.getByRole("radio", { name: /Use a template/ }) as HTMLButtonElement;
    expect(template.disabled).toBe(true);
    expect(template.textContent).toContain("Remove the uploaded files to design it from a template");
    expect(screen.queryByRole("button", { name: /Studio/ })).toBeNull();
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(JSON.stringify(bodyOf("/jobs/p1", "PATCH"))).not.toMatch(/canvas/);
    expect(bodyOf("/jobs/p1", "PATCH").designSource).toBe("direct_upload");
    expect(h.createInstance).not.toHaveBeenCalled();
  });

  it("reopening a saved Direct Upload in a category that has templates shows Path A with no picked template and no Studio", async () => {
    current = job({ designSource: "direct_upload", content: JSON.stringify({ ...CASE, mediaUrls: ["/uploads/a.png"] }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByRole("radio", { name: /Path A/ }).getAttribute("aria-checked")).toBe("true");
    expect(pickedCard()).toBeNull();
    expect(screen.queryByRole("button", { name: /Studio/ })).toBeNull();
    expect(screen.getByRole("radio", { name: /Direct Upload/ }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("radio", { name: /Use a template/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(h.getInstance).not.toHaveBeenCalled();
    expect(h.createInstance).not.toHaveBeenCalled();
  });

  it("a Studio design that is stored is not dropped by an upload", async () => {
    h.getInstance.mockResolvedValue({ instance: {} });
    current = job({ content: JSON.stringify({ ...CASE, canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await upload();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy());
    expect(await screen.findByRole("button", { name: "Continue in Studio" })).toBeTruthy();
  });
});

describe("Edit Content: a post stored with a template and a format that do not fit", () => {
  const BLOG: DesignTemplate = { ...TEMPLATE, id: "ckdddddddddddddddddddddd", name: "Blog Post", category: "Blog Post", pillar: "Educational", format: "single", slides: null };
  const IDS = { canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id };
  const format = () => formatSelect() as HTMLSelectElement;
  const MISMATCH = /This template is for Carousel, but the content format is Single Image\/Video/;
  const legacy = () => job({ content: JSON.stringify({ ...CASE, format: "single", ...IDS }) }); // a carousel template, a single-image post

  it("an unrelated edit saves as a draft; only that edit is sent, and nothing is fixed silently", async () => {
    current = legacy();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(button("Save as Draft"));
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    expect(problemsBox()).toBeNull();
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "When Data Leads!" });
  });

  it("Send for Approval stays blocked until the pair fits, then a fitting format frees save and send", async () => {
    current = legacy();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(button("Send for Approval"));
    expect(within(problemsBox()!).getByText(MISMATCH)).toBeTruthy();
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
    await closeProblems();
    await userEvent.selectOptions(format(), "carousel");
    await userEvent.click(button("Send for Approval"));
    await waitFor(() => expect(screen.queryByText(MISMATCH)).toBeNull());
  });

  it("the Studio button stays off while the stored pair does not fit", async () => {
    current = legacy();
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(button("Continue in Studio").disabled).toBe(true);
    expect(screen.getByText(MISMATCH)).toBeTruthy();
  });

  it("staging another template: it must fit for a save, and the stored template still blocks the send", async () => {
    templates = [TEMPLATE, BLOG];
    // a single-image template stored with a carousel post, and the page asks nothing: the Blog template is the stored one
    current = job({ content: JSON.stringify({ ...STORED, format: "carousel", canvasInstanceId: IDS.canvasInstanceId, canvasTemplateId: BLOG.id }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content title/), "!");
    await userEvent.click(button("Save as Draft")); // unchanged pair: saves
    await waitFor(() => expect(calls("/jobs/p1", "PATCH")).toHaveLength(1));
    await userEvent.click(await screen.findByRole("button", { name: "Change template" }));
    await userEvent.click(await screen.findByRole("button", { name: /Case Study/ })); // carousel: fits the post's format, not the stored template
    await userEvent.click(button("Send for Approval"));
    expect(within(problemsBox()!).getByText(/This template is for Single Image\/Video, but the content format is Carousel/)).toBeTruthy();
    await closeProblems();
    await userEvent.selectOptions(format(), "single"); // now the staged template does not fit
    await userEvent.click(button("Save as Draft"));
    expect(within(problemsBox()!).getByText(/This template is for Carousel, but the content format is Single Image\/Video/)).toBeTruthy();
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(1);
  });

});

// Revision mode (/jobs/<id>/edit?revision=1, from Marketing's Revision page): the Admin's comments above the basics, no design cards,
// one button that saves the text/data and goes back to the Revision page. Nothing is submitted.
describe("Edit Content: revision mode", () => {
  const sentBack = () => job({
    approvalStatus: "rejected", reviewNote: "Fix the hook",
    submissions: [{ id: "s1", number: 1, status: "changes_requested", note: "Fix the hook", reviewedAt: "2030-03-05T02:14:00.000Z" }],
  });
  const REVIEW = {
    submission: {
      id: "s1", number: 1, status: "changes_requested", submittedAt: "2030-03-04T03:12:00.000Z", submitter: null, isResubmission: false, revision: 0, note: null,
      revisionCategories: ["text_data"], generalNote: "Fix the hook", textSuggestions: { title: "Data Leads", text: "Caption here." },
    },
    post: { id: "p1", scheduledFor: null }, content: {}, commentText: null, channels: [], artifacts: [], path: "A", designer: null, previousRejection: null, canDecide: false,
    targets: [{ id: "t1", position: 1, kind: "image", mediaUrl: "/u/1.png", posterUrl: null, width: null, height: null }],
    comments: [],
  };
  function serveRevision(patch?: (path: string, init?: { method?: string; body?: string }) => unknown) {
    serve();
    const base = h.apiFetch.getMockImplementation()!;
    h.apiFetch.mockImplementation(async (path: string, init?: { method?: string; body?: string }) => {
      const own = patch?.(path, init);
      if (own !== undefined) return own;
      if (path === "/jobs/p1/submissions/s1/review") return REVIEW;
      return base(path, init);
    });
  }

  beforeEach(() => { current = sentBack(); });

  it("shows Comment General / Note above section A, hides the design cards and has one button", async () => {
    serveRevision();
    render(<PostEditor jobId="p1" revision />);
    await ready();
    const comment = await screen.findByText(/Fix the hook/);
    expect(screen.getAllByRole("heading").map((x) => x.textContent)[1]).toBe("Comment General / Note");
    expect(screen.queryByText("Admin comment")).toBeNull();
    const basics = screen.getByLabelText(/Content title/);
    expect(comment.compareDocumentPosition(basics) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/Design Path/i)).toBeNull();
    expect(screen.queryByText(/Upload design/i)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Supporting assets" })).toBeNull();
    expect(screen.queryByLabelText("Choose supporting files")).toBeNull();
    for (const name of ["Save as Draft", "Send for Approval", "Schedule Post"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(button("Save & Return to Revision")).toBeTruthy();
  });

  it("an older rejection's note (no categories) is the General Note; with no feedback at all there is nothing to show but the heading's empty line", async () => {
    serveRevision((path) => (path === "/jobs/p1/submissions/s1/review"
      ? { ...REVIEW, submission: { ...REVIEW.submission, revisionCategories: [], generalNote: null, textSuggestions: null, note: "Old note" } } : undefined));
    render(<PostEditor jobId="p1" revision />);
    await ready();
    expect(await screen.findByText(/Old note/)).toBeTruthy();
    expect(screen.queryByText(/Admin suggested/)).toBeNull();
  });

  it("a structured rejection with no general note never shows its roll-up note as one", async () => {
    serveRevision((path) => (path === "/jobs/p1/submissions/s1/review"
      ? { ...REVIEW, submission: { ...REVIEW.submission, revisionCategories: ["design"], generalNote: null, textSuggestions: null, note: "Slide 1: Roll-up of a comment" } } : undefined));
    render(<PostEditor jobId="p1" revision />);
    await ready();
    expect(await screen.findByText(/did not leave a general note/)).toBeTruthy();
    expect(screen.queryByText(/Roll-up of a comment/)).toBeNull();
  });

  describe("an older rejection's note against a generated roll-up of its comments", () => {
    const legacy = (note: string | null, comments = [{ id: "c1", targetId: "t1", position: 1, body: "Align the logo", authorName: "Dirga", createdAt: "2030-03-05T02:14:00.000Z" }]) =>
      serveRevision((path) => (path === "/jobs/p1/submissions/s1/review"
        ? { ...REVIEW, submission: { ...REVIEW.submission, revisionCategories: [], generalNote: null, textSuggestions: null, note }, comments } : undefined));

    it("the generated roll-up (single target: [Design] body) is not the General Note, and the post's note does not replace it", async () => {
      legacy("[Design] Align the logo");
      render(<PostEditor jobId="p1" revision />);
      await ready();
      expect(await screen.findByText(/did not leave a general note/)).toBeTruthy();
      expect(screen.queryByText(/Align the logo/)).toBeNull();
      expect(screen.queryByText(/Fix the hook/)).toBeNull(); // the post's reviewNote
    });

    it("an explicit note that is not a roll-up is shown", async () => {
      legacy("Please redo the cover");
      render(<PostEditor jobId="p1" revision />);
      await ready();
      expect(await screen.findByText(/Please redo the cover/)).toBeTruthy();
    });

    it("no submission to read: the post's own note is the General Note", async () => {
      current = job({ approvalStatus: "rejected", reviewNote: "Fix the hook", submissions: [] });
      serveRevision();
      render(<PostEditor jobId="p1" revision />);
      await ready();
      expect(await screen.findByText(/Fix the hook/)).toBeTruthy();
    });
  });

  it("shows the Admin's suggested title and caption under the fields, flags the one that differs, and never overwrites", async () => {
    serveRevision();
    render(<PostEditor jobId="p1" revision />);
    await ready();
    const title = screen.getByLabelText(/Content title/) as HTMLInputElement;
    const titleNote = (await screen.findByText("Admin suggested title")).closest("div")!;
    expect(titleNote.textContent).toContain("Data Leads");
    expect(titleNote.getAttribute("data-differs")).toBe("true");
    expect(title.value).toBe("When Data Leads"); // never overwritten
    // the caption equals the suggestion: shown, not flagged
    const textNote = screen.getByText(/Admin suggested caption/).closest("div")!;
    expect(textNote.getAttribute("data-differs")).toBe("false");
    // typing the suggestion clears the flag and is sent as a plain changed field
    await userEvent.clear(title);
    await userEvent.type(title, "Data Leads");
    expect(screen.getByText(/Admin suggested title/).closest("div")!.getAttribute("data-differs")).toBe("false");
    await userEvent.click(button("Save & Return to Revision"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs/p1/revision"));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "Data Leads", preserveRejection: true });
  });

  it("saves only what changed with preserveRejection, never submits, and returns to the Revision page", async () => {
    serveRevision();
    render(<PostEditor jobId="p1" revision />);
    await ready();
    await userEvent.clear(screen.getByLabelText(/Content title/));
    await userEvent.type(screen.getByLabelText(/Content title/), "Short");
    await userEvent.click(button("Save & Return to Revision"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs/p1/revision"));
    expect(bodyOf("/jobs/p1", "PATCH")).toEqual({ title: "Short", preserveRejection: true });
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
    expect(calls("/jobs/p1/schedule")).toHaveLength(0);
  });

  it("with nothing changed it sends nothing and still returns", async () => {
    serveRevision();
    render(<PostEditor jobId="p1" revision />);
    await ready();
    await userEvent.click(button("Save & Return to Revision"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/jobs/p1/revision"));
    expect(calls("/jobs/p1", "PATCH")).toHaveLength(0);
  });

  it("a failed save says so and stays on the page", async () => {
    serveRevision((path, init) => { if (path === "/jobs/p1" && init?.method === "PATCH") throw Object.assign(new Error("Could not save."), { status: 500 }); });
    render(<PostEditor jobId="p1" revision />);
    await ready();
    await userEvent.type(screen.getByLabelText(/Content description/), "!");
    await userEvent.click(button("Save & Return to Revision"));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Could not save."));
    expect(h.push).not.toHaveBeenCalled();
    expect(button("Save & Return to Revision").disabled).toBe(false);
  });

  it("the normal editor (no ?revision) is unchanged: no comment card, the usual buttons", async () => {
    serveRevision();
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByRole("heading", { name: "Supporting assets" })).toBeTruthy();
    expect(screen.queryByText("Comment General / Note")).toBeNull();
    expect(screen.queryByText(/Admin suggested/)).toBeNull();
    expect(calls("/jobs/p1/submissions/s1/review")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Save & Return to Revision" })).toBeNull();
    expect(button("Save as Draft")).toBeTruthy();
  });
});

// Path A has two workflows (Use a template, Direct Upload); Upload design (card C) waits until one is chosen
describe("Edit Content: Path A workflows and Upload design", () => {
  const UPLOAD = "C · Upload design";
  const empty = (extra: Record<string, unknown> = {}) => job({ content: JSON.stringify({ ...CASE, mediaUrls: [], ...extra }) });
  const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLButtonElement;

  it("a post with no design starts with no Path A choice and no Upload design", async () => {
    current = empty();
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByText(UPLOAD)).toBeNull();
    expect(screen.queryByRole("radio", { name: /Direct Upload/ })).toBeNull();
  });

  it("Path A offers Use a template and Direct Upload, and neither opens Upload design or the grid until picked", async () => {
    current = empty();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(radio(/Path A/));
    expect(radio(/Use a template/).getAttribute("aria-checked")).toBe("false");
    expect(radio(/Direct Upload/).getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText(UPLOAD)).toBeNull();
    expect(screen.queryByLabelText("Search template")).toBeNull();
  });

  it("Direct Upload shows Upload design and never the template grid or the Studio", async () => {
    current = empty();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(radio(/Path A/));
    await userEvent.click(radio(/Direct Upload/));
    expect(screen.getByText(UPLOAD)).toBeTruthy();
    expect(screen.queryByLabelText("Search template")).toBeNull();
    expect(screen.queryByRole("button", { name: /Studio/ })).toBeNull();
  });

  it("Use a template shows the grid and Upload design", async () => {
    current = empty();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(radio(/Path A/));
    await userEvent.click(radio(/Use a template/));
    expect(await screen.findByLabelText("Search template")).toBeTruthy();
    expect(screen.getByText(UPLOAD)).toBeTruthy();
  });

  it("a post with a Studio design opens on Use a template, and Direct Upload is off with its reason", async () => {
    h.getInstance.mockResolvedValue({ instance: {} });
    current = empty({ canvasInstanceId: "ckcccccccccccccccccccccc", canvasTemplateId: TEMPLATE.id });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(radio(/Use a template/).getAttribute("aria-checked")).toBe("true");
    expect(radio(/Direct Upload/).disabled).toBe(true);
    expect(radio(/Direct Upload/).textContent).toContain("designed in the Studio");
    expect(screen.getByText(UPLOAD)).toBeTruthy();
  });

  it("an old post with uploaded files and no marker opens on Direct Upload with Upload design shown", async () => {
    current = job(); // STORED holds a file
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(radio(/Direct Upload/).getAttribute("aria-checked")).toBe("true");
    expect(radio(/Use a template/).disabled).toBe(true);
    expect(screen.getByText(UPLOAD)).toBeTruthy();
  });

  it("Path A with no workflow blocks Send for Approval with its own sentence, marked on the Design Path card", async () => {
    current = empty();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(radio(/Path A/));
    await userEvent.click(button("Send for Approval"));
    expect(within(screen.getByRole("dialog", { name: "Finish these first" })).getByText(PATH_PROBLEM.workflow)).toBeTruthy();
    expect(document.getElementById("field-designPath")!.className).toContain("ring-red-400");
    expect(calls("/jobs/p1/submit")).toHaveLength(0);
  });

  it("Path B still hides Upload design while the designer works, then shows it once the request is done", async () => {
    current = job({ content: JSON.stringify({ ...CASE, mediaUrls: [] }), designRequest: request() });
    const { unmount } = render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.queryByText(UPLOAD)).toBeNull();
    unmount();
    current = job({ content: JSON.stringify({ ...CASE, mediaUrls: [] }), designRequest: request({ status: "done", figmaUrl: "https://www.figma.com/design/x" }) });
    render(<PostEditor jobId="p1" />);
    await ready();
    expect(screen.getByText(UPLOAD)).toBeTruthy();
  });

  it("Direct Upload: the template workflow is off once a file is added in this session", async () => {
    current = empty();
    render(<PostEditor jobId="p1" />);
    await ready();
    await userEvent.click(radio(/Path A/));
    await userEvent.click(radio(/Direct Upload/));
    await userEvent.upload(screen.getByLabelText("Choose design files"), new File(["x"], "d.png", { type: "image/png" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove file 1" })).toBeTruthy());
    expect(radio(/Use a template/).disabled).toBe(true);
    expect(radio(/Direct Upload/).getAttribute("aria-checked")).toBe("true");
  });
});
