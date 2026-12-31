// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { OnePostChatResponse, OnePostContext, OnePostProposal } from "@/lib/onePost";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));

vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), apiFetch: h.apiFetch, assetUrl: (u: string) => u, API_BASE: "https://api.test" }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { OnePostAssistant } from "./OnePostAssistant";

const T1 = { id: "t1", name: "Tips both", pillar: "Educational", category: "Tips/How To", format: "single", platforms: ["linkedin", "instagram"], previewUrl: null };
const T2 = { id: "t2", name: "LinkedIn Tips", pillar: "Educational", category: "Tips/How To", format: "single", platforms: ["linkedin"], previewUrl: null };
const T3 = { id: "t3", name: "Carousel both", pillar: "Educational", category: "Tips/How To", format: "carousel", platforms: ["linkedin", "instagram"], previewUrl: null };

const ctx = (patch: Partial<OnePostContext> = {}): OnePostContext => ({
  canView: true,
  canManage: true,
  workspace: { id: "ws-1", name: "Bhumi" },
  accounts: [
    { id: "a1", platform: "linkedin", displayName: "Bhumi Warih" },
    { id: "a2", platform: "instagram", displayName: "bhumi.ig" },
  ],
  templates: [T1, T2, T3],
  ...patch,
});

const copy = (count: number) => ({ version: 1 as const, slides: Array.from({ length: count }, (_, i) => ({ headline: `Headline ${i + 1}`, body: `Body ${i + 1}`, description: `Description ${i + 1}` })) });

const proposal = (patch: Partial<OnePostProposal> = {}): OnePostProposal => ({
  title: "Port safety",
  pillar: "Educational",
  category: "Tips/How To",
  format: "single",
  caption: "Wear PPE on the dock.",
  keyPoints: ["PPE first", "Check weather"],
  photoSuggestions: ["Dock at dawn"],
  copywriting: copy(1),
  suggestedTemplateId: null,
  suggestedTemplate: null,
  ...patch,
});

const proposed = (patch: Partial<OnePostProposal> = {}, preserved: OnePostChatResponse["preserved"] = []): OnePostChatResponse => ({
  status: "proposed",
  reply: "Here is your draft.",
  proposal: proposal(patch),
  preserved,
});

type Handler = (body: unknown) => unknown | Promise<unknown>;
function serve(handlers: Record<string, Handler>) {
  const calls: Array<{ key: string; body: unknown }> = [];
  h.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${path}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const handler = handlers[key];
    if (!handler) throw Object.assign(new Error(`unexpected ${key}`), { status: 500, data: {} });
    const out = await handler(body);
    if (out instanceof Error) throw out;
    return out;
  });
  return { calls, bodies: (key: string) => calls.filter((c) => c.key === key).map((c) => c.body) };
}

const fail = (status: number, data: Record<string, unknown>) => Object.assign(new Error("x"), { status, data });

async function openProposal(handlers: Record<string, Handler> = {}, response: OnePostChatResponse = proposed()) {
  const api = serve({
    "GET /one-post/context": () => ctx(),
    "POST /one-post/chat": () => response,
    ...handlers,
  });
  const user = userEvent.setup();
  render(<OnePostAssistant />);
  const box = await screen.findByLabelText("Message to the AI Assistant");
  await user.type(box, "A post about port safety");
  await user.click(screen.getByRole("button", { name: "Send" }));
  const panel = await screen.findByRole("region", { name: "Proposed draft" });
  await within(panel).findByLabelText("Title");
  return { api, user, box, panel };
}

beforeEach(() => {
  h.apiFetch.mockReset();
});
afterEach(cleanup);

describe("chat-first workflow", () => {
  it("asks for clarification first and shows the proposed draft automatically once the brief is sufficient", async () => {
    let chats = 0;
    const api = serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => (++chats === 1 ? { status: "need_more_info", reply: "Who is this post for?" } : proposed()),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    expect(await screen.findByText(/Apa yang ingin kamu posting/)).toBeTruthy();
    expect(screen.getByText("No draft yet")).toBeTruthy();
    expect(screen.queryByLabelText("Caption draft")).toBeNull();

    const box = screen.getByLabelText("Message to the AI Assistant");
    expect((box as HTMLTextAreaElement).placeholder).toBe("Ask the assistant");
    await user.type(box, "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Who is this post for?")).toBeTruthy();
    expect(screen.queryByLabelText("Caption draft")).toBeNull();

    const first = api.bodies("POST /one-post/chat")[0] as Record<string, any>;
    expect(first.messages.at(-1)).toEqual({ role: "user", content: "A post about port safety" });
    expect(first.proposal).toBeNull();
    expect(first.accountIds).toEqual([]);

    await user.type(box, "For port operations teams");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Here is your draft.")).toBeTruthy();
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    expect(within(panel).getByLabelText("Title")).toBeTruthy();
    expect((box as HTMLTextAreaElement).placeholder).toBe("Ask the AI to revise the draft…");
    expect(api.bodies("POST /one-post/chat")).toHaveLength(2);
    expect((api.bodies("POST /one-post/chat")[1] as Record<string, any>).messages.at(-1).content).toBe("For port operations teams");
  });

  it("keeps the typed words and shows a safe error when sending fails", async () => {
    serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => fail(502, { error: "provider raw secret", code: "AI_PROVIDER_UNAVAILABLE" }),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    const box = (await screen.findByLabelText("Message to the AI Assistant")) as HTMLTextAreaElement;
    await user.type(box, "Hello there");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/AI service isn't available/)).toBeTruthy();
    expect(screen.queryByText(/provider raw secret/)).toBeNull();
    expect(box.value).toBe("Hello there");
    expect(screen.getByText(/Apa yang ingin kamu posting/)).toBeTruthy();
  });
});

describe("proposed draft panel", () => {
  it("shows every field in the required order, uses the AccountPicker and creates ONE draft for all selected accounts", async () => {
    const api = serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => proposed(),
      "POST /one-post/drafts": () => ({ draft: { id: "job7", editUrl: "/jobs/job7/edit" } }),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    const box = await screen.findByLabelText("Message to the AI Assistant");
    await user.type(box, "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");

    const form = screen.getByRole("form", { name: "Proposed draft" });
    expect(within(form).getByRole("heading", { name: "Draft post" })).toBeTruthy();
    expect(within(form).getByText("From this chat")).toBeTruthy();
    const order = ["Draft post", "Title", "Pillar · format", "Channels", "Suggested template", "Caption draft", "Key Points", "Photos to add", "Copywriting per slide", "Create draft"];
    const text = form.textContent ?? "";
    const indexes = order.map((label) => text.indexOf(label));
    expect(indexes.every((i) => i >= 0)).toBe(true);
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);

    expect((within(form).getByLabelText("Title") as HTMLInputElement).value).toBe("Port safety");
    expect((within(form).getByLabelText("Content category") as HTMLSelectElement).value).toBe("Tips/How To");
    expect((within(form).getByLabelText("Format") as HTMLSelectElement).value).toBe("single");
    expect((within(form).getByLabelText("Caption draft") as HTMLTextAreaElement).value).toBe("Wear PPE on the dock.");
    expect((within(form).getByLabelText("Key Points") as HTMLTextAreaElement).value).toBe("PPE first\nCheck weather");
    // Photos to add is a checklist, not a field: one checkbox per suggestion, none ticked, nothing to type in
    const photo = within(form).getByRole("checkbox", { name: "Dock at dawn" });
    expect(photo.getAttribute("aria-checked")).toBe("false");
    expect(within(form).queryByLabelText("Photos to add")).toBeNull();
    expect(within(form).getByText("AI can't supply real photos. You upload them in the draft's Materials.")).toBeTruthy();
    expect(within(form).getByText("Educational")).toBeTruthy();

    const accounts = within(form).getByRole("group", { name: "Channels" });
    expect(within(accounts).getByRole("button", { name: /Bhumi Warih/ })).toBeTruthy();
    expect(within(accounts).getByRole("button", { name: /bhumi.ig/ })).toBeTruthy();

    const template = within(form).getByLabelText("Suggested template") as HTMLSelectElement;
    expect(template.disabled).toBe(false);
    expect(template.value).toBe("");
    expect([...template.options].map((o) => o.textContent)).toEqual(["No template (Path B)", "Tips both", "LinkedIn Tips"]);
    expect(within(form).getByText(/Showing templates for this category and format/)).toBeTruthy();
    expect(within(form).getByText(/reference only\. Choosing a template does not attach it to the draft/)).toBeTruthy();
    expect(within(form).getByText("Select at least one account to create the draft.")).toBeTruthy();

    const create = within(form).getByRole("button", { name: "Create draft" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);

    await user.click(within(accounts).getByRole("button", { name: /Bhumi Warih/ }));
    await user.click(within(accounts).getByRole("button", { name: /bhumi.ig/ }));
    await waitFor(() => expect((within(form).getByLabelText("Suggested template") as HTMLSelectElement).value).toBe("t1"));
    expect((within(form).getByLabelText("Suggested template") as HTMLSelectElement).disabled).toBe(false);
    expect(create.disabled).toBe(false);

    // ticking a photo is a local reminder: it toggles, and never reaches the draft that is created
    await user.click(photo);
    expect(photo.getAttribute("aria-checked")).toBe("true");
    await user.click(within(form).getByText("Dock at dawn"));
    expect(photo.getAttribute("aria-checked")).toBe("false");
    await user.click(photo);
    expect(photo.getAttribute("aria-checked")).toBe("true");

    await user.click(create);
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open draft" }).getAttribute("href")).toBe("/jobs/job7/edit");
    expect(create.disabled).toBe(true);
    expect(api.bodies("POST /one-post/drafts")).toEqual([{
      title: "Port safety",
      category: "Tips/How To",
      format: "single",
      caption: "Wear PPE on the dock.",
      keyPoints: ["PPE first", "Check weather"],
      photoSuggestions: ["Dock at dawn"],
      copywriting: copy(1),
      suggestedTemplateId: "t1",
      accountIds: ["a1", "a2"],
    }]);
  });

  it("keeps a template suggestion in line with every selected account and clears an unfit manual choice", async () => {
    const { user, panel } = await openProposal();
    const accounts = within(panel).getByRole("group", { name: "Channels" });
    await user.click(within(accounts).getByRole("button", { name: /Bhumi Warih/ }));
    const select = () => within(panel).getByLabelText("Suggested template") as HTMLSelectElement;
    await waitFor(() => expect(select().value).toBe("t1"));
    expect([...select().options].map((o) => o.textContent)).toEqual(["No template (Path B)", "Tips both", "LinkedIn Tips"]);

    await user.selectOptions(select(), "t2");
    expect(select().value).toBe("t2");
    await user.click(within(accounts).getByRole("button", { name: /bhumi.ig/ }));
    // LinkedIn-only template is no longer compatible with every selected account; it is cleared rather than kept.
    expect(select().value).toBe("");
    expect([...select().options].map((o) => o.textContent)).toEqual(["No template (Path B)", "Tips both"]);
  });

  it("shows Path B when no common template covers every selected account and creates the draft without a template", async () => {
    const api = serve({
      "GET /one-post/context": () => ctx({ templates: [T2] }),
      "POST /one-post/chat": () => proposed(),
      "POST /one-post/drafts": () => ({ draft: { id: "job8", editUrl: "/jobs/job8/edit" } }),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    const box = await screen.findByLabelText("Message to the AI Assistant");
    await user.type(box, "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");
    const accounts = within(panel).getByRole("group", { name: "Channels" });
    await user.click(within(accounts).getByRole("button", { name: /Bhumi Warih/ }));
    await user.click(within(accounts).getByRole("button", { name: /bhumi.ig/ }));
    await waitFor(() => expect(within(panel).getByText(/No compatible template.*Path B/)).toBeTruthy());
    const select = within(panel).getByLabelText("Suggested template") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.disabled).toBe(true);
    await user.click(within(panel).getByRole("button", { name: "Create draft" }));
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect((api.bodies("POST /one-post/drafts")[0] as Record<string, unknown>).suggestedTemplateId).toBeNull();
  });

  it("tracks direct edits as manual and keeps them protected while a chat revision updates the rest", async () => {
    let revision: Record<string, any> | null = null;
    let n = 0;
    serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": (body) => {
        if (n++ === 0) return proposed();
        revision = body as Record<string, any>;
        const p = revision.proposal;
        return {
          ...proposed({
            title: p.title,
            category: p.category,
            pillar: "Promotional",
            format: p.format,
            caption: "A shorter caption.",
            keyPoints: p.keyPoints,
            photoSuggestions: ["Fresh photo idea"],
            suggestedTemplateId: null,
          }, ["title", "category", "format", "keyPoints"]),
          reply: "Updated your draft.",
        };
      },
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    const box = await screen.findByLabelText("Message to the AI Assistant");
    await user.type(box, "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");

    const accounts = within(panel).getByRole("group", { name: "Channels" });
    await user.click(within(accounts).getByRole("button", { name: /Bhumi Warih/ }));

    const title = within(panel).getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "My title");
    await user.selectOptions(within(panel).getByLabelText("Format"), "carousel");
    await waitFor(() => expect((within(panel).getByLabelText("Suggested template") as HTMLSelectElement).value).toBe("t3"));
    await user.selectOptions(within(panel).getByLabelText("Content category"), "Case Study");
    expect(within(panel).getByText(/Pillar:/).textContent).toContain("Promotional");
    await waitFor(() => expect(within(panel).getByText(/No compatible template.*Path B/)).toBeTruthy());

    const keyPoints = within(panel).getByLabelText("Key Points");
    await user.clear(keyPoints);
    await user.type(keyPoints, "Mine{enter}Second");
    // ticking a photo is not an edit: it never becomes a manual field
    await user.click(within(panel).getByRole("checkbox", { name: "Dock at dawn" }));

    await user.type(screen.getByLabelText("Message to the AI Assistant"), "Make it shorter");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Updated your draft.")).toBeTruthy();
    await waitFor(() => expect(revision).not.toBeNull());
    expect([...(revision!.manualFields as string[])].sort()).toEqual(["category", "format", "keyPoints", "title"]);
    expect(revision!.proposal).toMatchObject({
      title: "My title",
      category: "Case Study",
      format: "carousel",
      caption: "Wear PPE on the dock.",
      keyPoints: ["Mine", "Second"],
      photoSuggestions: ["Dock at dawn"],
    });

    await waitFor(() => expect((within(panel).getByLabelText("Caption draft") as HTMLTextAreaElement).value).toBe("A shorter caption."));
    expect((within(panel).getByLabelText("Title") as HTMLInputElement).value).toBe("My title");
    expect((within(panel).getByLabelText("Key Points") as HTMLTextAreaElement).value).toBe("Mine\nSecond");
    // the revision's photo suggestions replace the checklist (they are not manually protected)
    expect(within(panel).getByRole("checkbox", { name: "Fresh photo idea" }).getAttribute("aria-checked")).toBe("false");
    expect(within(panel).queryByRole("checkbox", { name: "Dock at dawn" })).toBeNull();
    expect(within(panel).getByText(/Your manual edits were kept/)).toBeTruthy();
  }, 15000);

  it("keeps the content, edits and selected accounts when Create draft fails, and can retry", async () => {
    let attempts = 0;
    const api = serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => proposed(),
      "POST /one-post/drafts": () => {
        if (attempts++ === 0) throw fail(403, { error: "nope", code: "ACCOUNT_NOT_ALLOWED" });
        return { draft: { id: "job9", editUrl: "/jobs/job9/edit" } };
      },
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    const box = await screen.findByLabelText("Message to the AI Assistant");
    await user.type(box, "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");
    const accounts = within(panel).getByRole("group", { name: "Channels" });
    await user.click(within(accounts).getByRole("button", { name: /Bhumi Warih/ }));
    const title = within(panel).getByLabelText("Title");
    await user.clear(title);
    await user.type(title, "My title");

    const create = within(panel).getByRole("button", { name: "Create draft" }) as HTMLButtonElement;
    await user.click(create);
    expect(await within(panel).findByText("You can't post to one of these accounts.")).toBeTruthy();
    expect((within(panel).getByLabelText("Title") as HTMLInputElement).value).toBe("My title");
    expect((within(panel).getByLabelText("Caption draft") as HTMLTextAreaElement).value).toBe("Wear PPE on the dock.");
    expect(within(accounts).getByRole("button", { name: /Bhumi Warih/ }).getAttribute("aria-pressed")).toBe("true");
    expect(create.disabled).toBe(false);

    await user.click(create);
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open draft" }).getAttribute("href")).toBe("/jobs/job9/edit");
    expect(api.bodies("POST /one-post/drafts")).toHaveLength(2);
    expect((api.bodies("POST /one-post/drafts")[1] as Record<string, any>).title).toBe("My title");
  });

  it("creates only one draft when Create draft is clicked twice while the request is in flight", async () => {
    let resolveDraft: (v: unknown) => void = () => {};
    const pending = new Promise((resolve) => { resolveDraft = resolve; });
    const api = serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => proposed(),
      "POST /one-post/drafts": () => pending,
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    const box = await screen.findByLabelText("Message to the AI Assistant");
    await user.type(box, "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");
    const accounts = within(panel).getByRole("group", { name: "Channels" });
    await user.click(within(accounts).getByRole("button", { name: /Bhumi Warih/ }));
    const create = within(panel).getByRole("button", { name: "Create draft" }) as HTMLButtonElement;
    fireEvent.click(create);
    await waitFor(() => expect(create.disabled).toBe(true));
    expect(create.getAttribute("aria-busy")).toBe("true");
    // the chat is locked while the draft is being created
    expect((screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(create);
    fireEvent.submit(create.closest("form")!);
    expect(api.bodies("POST /one-post/drafts")).toHaveLength(1);
    resolveDraft({ draft: { id: "job10", editUrl: "/jobs/job10/edit" } });
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    fireEvent.click(create);
    expect(api.bodies("POST /one-post/drafts")).toHaveLength(1);
  });
});

describe("Copywriting per slide", () => {
  const pickFirstAccount = (panel: HTMLElement, user: ReturnType<typeof userEvent.setup>) =>
    user.click(within(within(panel).getByRole("group", { name: "Channels" })).getByRole("button", { name: /Bhumi Warih/ }));
  const copyRegion = (panel: HTMLElement) => within(panel).getByRole("region", { name: "Copywriting per slide" });
  const field = (panel: HTMLElement, label: string) => within(copyRegion(panel)).getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement;

  it("shows one slide for a single post and every slide of a carousel, each editable", async () => {
    const single = await openProposal();
    expect(within(copyRegion(single.panel)).getByText("One slide")).toBeTruthy();
    expect(within(copyRegion(single.panel)).getAllByRole("button", { name: /^Slide \d+$/ })).toHaveLength(1);
    expect(field(single.panel, "Headline").value).toBe("Headline 1");
    expect(field(single.panel, "Body").value).toBe("Body 1");
    expect(field(single.panel, "Description").value).toBe("Description 1");
    expect((within(copyRegion(single.panel)).getByRole("button", { name: "Add Slide" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    const carousel = await openProposal({}, proposed({ format: "carousel", copywriting: copy(3) }));
    expect(within(copyRegion(carousel.panel)).getByText("3 slides")).toBeTruthy();
    expect(within(copyRegion(carousel.panel)).getAllByRole("button", { name: /^Slide \d+$/ })).toHaveLength(3);
    await carousel.user.click(within(copyRegion(carousel.panel)).getByRole("button", { name: "Slide 3" }));
    expect(field(carousel.panel, "Headline").value).toBe("Headline 3");
    expect(field(carousel.panel, "Body").value).toBe("Body 3");
    expect((within(copyRegion(carousel.panel)).getByRole("button", { name: "Add Slide" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("marks a Copywriting edit as manual, keeps it through a chat revision and creates the draft with it and the Basic Information", async () => {
    let revision: Record<string, any> | null = null;
    let n = 0;
    const { api, user, panel } = await openProposal({
      "POST /one-post/chat": (body) => {
        if (n++ === 0) return proposed();
        revision = body as Record<string, any>;
        return { ...proposed({ caption: "A shorter caption.", copywriting: revision.proposal.copywriting }, ["copywriting"]), reply: "Siap, sudah diperbarui." };
      },
      "POST /one-post/drafts": () => ({ draft: { id: "job30", editUrl: "/jobs/job30/edit" } }),
    });
    await pickFirstAccount(panel, user);
    const headline = field(panel, "Headline");
    await user.clear(headline);
    await user.type(headline, "My headline");

    await user.type(screen.getByLabelText("Message to the AI Assistant"), "Persingkat");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Siap, sudah diperbarui.")).toBeTruthy();
    await waitFor(() => expect(revision).not.toBeNull());
    expect(revision!.manualFields).toEqual(["copywriting"]);
    expect(revision!.proposal.copywriting).toEqual({ version: 1, slides: [{ headline: "My headline", body: "Body 1", description: "Description 1" }] });
    await waitFor(() => expect((within(panel).getByLabelText("Caption draft") as HTMLTextAreaElement).value).toBe("A shorter caption."));
    expect(field(panel, "Headline").value).toBe("My headline");
    expect(within(panel).getByText(/Your manual edits were kept: Copywriting per slide/)).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Create draft" }));
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open draft" }).getAttribute("href")).toBe("/jobs/job30/edit");
    expect(api.bodies("POST /one-post/drafts")).toEqual([{
      title: "Port safety", category: "Tips/How To", format: "single", caption: "A shorter caption.",
      keyPoints: ["PPE first", "Check weather"], photoSuggestions: ["Dock at dawn"],
      copywriting: { version: 1, slides: [{ headline: "My headline", body: "Body 1", description: "Description 1" }] },
      suggestedTemplateId: null, accountIds: ["a1"],
    }]);
    // locked once created
    expect(field(panel, "Headline").matches(":disabled")).toBe(true);
  });

  it("sends only the first slide of a single post and all slides of a carousel", async () => {
    const single = await openProposal({ "POST /one-post/drafts": () => ({ draft: { id: "job31", editUrl: "/jobs/job31/edit" } }) }, proposed({ copywriting: copy(3) }));
    await pickFirstAccount(single.panel, single.user);
    await single.user.click(within(single.panel).getByRole("button", { name: "Create draft" }));
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect((single.api.bodies("POST /one-post/drafts")[0] as Record<string, any>).copywriting).toEqual(copy(1));
    cleanup();

    const carousel = await openProposal({ "POST /one-post/drafts": () => ({ draft: { id: "job32", editUrl: "/jobs/job32/edit" } }) }, proposed({ format: "carousel", copywriting: copy(3) }));
    await pickFirstAccount(carousel.panel, carousel.user);
    await carousel.user.click(within(carousel.panel).getByRole("button", { name: "Create draft" }));
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect((carousel.api.bodies("POST /one-post/drafts")[0] as Record<string, any>).copywriting).toEqual(copy(3));
  });

  it("blocks Create draft for a carousel with fewer than 2 slides until a slide is added", async () => {
    const { api, user, panel } = await openProposal(
      { "POST /one-post/drafts": () => ({ draft: { id: "job33", editUrl: "/jobs/job33/edit" } }) },
      proposed({ format: "carousel", copywriting: copy(1) }),
    );
    await pickFirstAccount(panel, user);
    const create = within(panel).getByRole("button", { name: "Create draft" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(document.getElementById(create.getAttribute("aria-describedby") ?? "")?.textContent).toMatch(/2 to 20 slides.*now 1/);
    fireEvent.submit(create.closest("form")!);
    expect(api.bodies("POST /one-post/drafts")).toHaveLength(0);

    await user.click(within(copyRegion(panel)).getByRole("button", { name: "Add Slide" }));
    expect(within(copyRegion(panel)).getByText("2 slides")).toBeTruthy();
    expect(create.disabled).toBe(false);
  });
});

describe("chat language and actions", () => {
  it("greets in Bahasa Indonesia while every label and placeholder stays English", async () => {
    serve({ "GET /one-post/context": () => ctx() });
    render(<OnePostAssistant />);
    expect(await screen.findByText(/Apa yang ingin kamu posting/)).toBeTruthy();
    expect(screen.queryByText(/What would you like to post/)).toBeNull();
    expect((screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement).placeholder).toBe("Ask the assistant");
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("never turns words in a reply into an action button", async () => {
    serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => ({ status: "need_more_info", reply: "Setelah siap, tekan Create draft atau Buat draft ya." }),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    await user.type(await screen.findByLabelText("Message to the AI Assistant"), "Ide");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/tekan Create draft/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /create draft|buat draft/i })).toBeNull();
    expect(screen.queryByRole("form", { name: "Proposed draft" })).toBeNull();
  });

  it("renders a reply with literal backslash-n and bold as blocks and emphasis, with no text-made buttons", async () => {
    serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => ({ status: "need_more_info", reply: String.raw`**Pick one**\n\n- Option A\n- Option B\n\n[Create draft](javascript:alert(1))` }),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    await user.type(await screen.findByLabelText("Message to the AI Assistant"), "Ide");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByText("Pick one")).tagName).toBe("STRONG");
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Option A", "Option B"]);
    expect(document.body.textContent).not.toContain("\\n");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button", { name: /create draft/i })).toBeNull();
  });
});

describe("Create draft: reason, Enter and errors", () => {
  const created = { "POST /one-post/drafts": () => ({ draft: { id: "job20", editUrl: "/jobs/job20/edit" } }) };
  const pickFirstAccount = (panel: HTMLElement, user: ReturnType<typeof userEvent.setup>) =>
    user.click(within(within(panel).getByRole("group", { name: "Channels" })).getByRole("button", { name: /Bhumi Warih/ }));
  const createButton = (panel: HTMLElement) => within(panel).getByRole("button", { name: "Create draft" }) as HTMLButtonElement;
  const reasonOf = (button: HTMLElement) => document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent ?? null;

  it("explains next to the button why it is off and enables it once the draft is valid", async () => {
    const { user, panel } = await openProposal(created);
    const create = createButton(panel);
    expect(create.disabled).toBe(true);
    expect(reasonOf(create)).toBe("Select at least one account to create the draft.");

    await pickFirstAccount(panel, user);
    expect(create.disabled).toBe(false);
    expect(create.getAttribute("aria-describedby")).toBeNull();

    const title = within(panel).getByLabelText("Title");
    await user.clear(title);
    expect(create.disabled).toBe(true);
    expect(reasonOf(create)).toMatch(/Add a title/);
    await user.type(title, "Back");
    expect(create.disabled).toBe(false);

    await user.clear(within(panel).getByLabelText("Caption draft"));
    expect(create.disabled).toBe(true);
    expect(reasonOf(create)).toMatch(/Add a caption/);
  });

  it("explains an over-limit caption and too many key points", async () => {
    const { user, panel } = await openProposal(created);
    await pickFirstAccount(panel, user);
    const create = createButton(panel);

    fireEvent.change(within(panel).getByLabelText("Caption draft"), { target: { value: "x".repeat(5001) } });
    expect(create.disabled).toBe(true);
    expect(reasonOf(create)).toMatch(/Shorten the caption to 5000/);
    fireEvent.change(within(panel).getByLabelText("Caption draft"), { target: { value: "ok" } });
    expect(create.disabled).toBe(false);

    fireEvent.change(within(panel).getByLabelText("Key Points"), { target: { value: Array.from({ length: 21 }, (_, i) => `p${i}`).join("\n") } });
    expect(create.disabled).toBe(true);
    expect(reasonOf(create)).toMatch(/Key Points can have at most 20/);
  });

  it("says when the assistant is answering", async () => {
    let n = 0;
    let resolveChat: (v: unknown) => void = () => {};
    const later = new Promise((resolve) => { resolveChat = resolve; });
    const { user, panel } = await openProposal({ "POST /one-post/chat": () => (n++ === 0 ? proposed() : later) });
    await pickFirstAccount(panel, user);
    await user.type(screen.getByLabelText("Message to the AI Assistant"), "Shorter");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(reasonOf(createButton(panel))).toMatch(/assistant is answering/));
    resolveChat(proposed());
    await waitFor(() => expect(createButton(panel).disabled).toBe(false));
  });

  it("sends exactly one request when Enter is pressed in a field, then shows the draft link", async () => {
    const { api, user, panel } = await openProposal(created);
    await pickFirstAccount(panel, user);
    await user.type(within(panel).getByLabelText("Title"), "{enter}");
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open draft" }).getAttribute("href")).toBe("/jobs/job20/edit");
    expect(api.bodies("POST /one-post/drafts")).toEqual([{
      title: "Port safety", category: "Tips/How To", format: "single", caption: "Wear PPE on the dock.",
      keyPoints: ["PPE first", "Check weather"], photoSuggestions: ["Dock at dawn"], copywriting: copy(1), suggestedTemplateId: "t1", accountIds: ["a1"],
    }]);
  });

  it("does nothing on Enter or submit while the draft is not valid", async () => {
    const { api, user, panel } = await openProposal(created);
    await user.type(within(panel).getByLabelText("Title"), "{enter}");
    fireEvent.submit(screen.getByRole("form", { name: "Proposed draft" }));
    expect(api.bodies("POST /one-post/drafts")).toHaveLength(0);
    expect(screen.queryByText(/Draft created/)).toBeNull();
  });

  it("shows the first issue of a flattened validation answer", async () => {
    const { user, panel } = await openProposal({
      "POST /one-post/drafts": () => fail(400, { error: { formErrors: [], fieldErrors: { caption: ["String must contain at most 5000 character(s)"] } } }),
    });
    await pickFirstAccount(panel, user);
    await user.click(createButton(panel));
    expect(await within(panel).findByText("caption: String must contain at most 5000 character(s)")).toBeTruthy();
    expect(within(panel).queryByText("Couldn't create the draft. Try again.")).toBeNull();
    expect(createButton(panel).disabled).toBe(false);
  });

  it.each([
    ["INVALID_ACCOUNTS", 400, /not available in this workspace/],
    ["TEMPLATE_UNAVAILABLE", 409, /Choose another template or none/],
    ["WORKSPACE_FORBIDDEN", 403, /access to this workspace/],
    ["FORBIDDEN", 403, /managed by Marketing/],
  ])("keeps the known %s message", async (code, status, text) => {
    const { user, panel } = await openProposal({ "POST /one-post/drafts": () => fail(status, { error: "server words", code }) });
    await pickFirstAccount(panel, user);
    await user.click(createButton(panel));
    expect(await within(panel).findByText(text)).toBeTruthy();
    expect(within(panel).queryByText("server words")).toBeNull();
  });
});

describe("photo checklist and key points sizing", () => {
  it("keeps duplicate photo suggestions as separate rows with independent ticks and an unchanged payload", async () => {
    const photos = ["A", "B", "A"];
    const { api, user, panel } = await openProposal(
      { "POST /one-post/drafts": () => ({ draft: { id: "job12", editUrl: "/jobs/job12/edit" } }) },
      proposed({ photoSuggestions: photos, keyPoints: ["One", "Two", "Three"] }),
    );
    const rows = () => within(panel).getAllByRole("checkbox").map((c) => c.getAttribute("aria-checked"));
    expect(within(panel).getAllByRole("checkbox", { name: "A" })).toHaveLength(2);
    expect(rows()).toEqual(["false", "false", "false"]);

    await user.click(within(panel).getAllByRole("checkbox", { name: "A" })[0]);
    expect(rows()).toEqual(["true", "false", "false"]);
    await user.click(within(panel).getAllByRole("checkbox", { name: "A" })[1]);
    await user.click(within(panel).getAllByRole("checkbox", { name: "A" })[0]);
    expect(rows()).toEqual(["false", "false", "true"]);

    // room for every wrapped line: one more row than the items, never fewer than three
    expect((within(panel).getByLabelText("Key Points") as HTMLTextAreaElement).rows).toBe(4);

    await user.click(within(panel).getByRole("group", { name: "Channels" }).querySelector("button")!);
    await user.click(within(panel).getByRole("button", { name: "Create draft" }));
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect((api.bodies("POST /one-post/drafts")[0] as Record<string, unknown>).photoSuggestions).toEqual(photos);
  });

  it("caps the Key Points rows at 8 for a long list", async () => {
    const points = Array.from({ length: 12 }, (_, i) => `Point ${i + 1}`);
    const { panel } = await openProposal({}, proposed({ keyPoints: points }));
    expect((within(panel).getByLabelText("Key Points") as HTMLTextAreaElement).rows).toBe(8);
  });
});

describe("busy states and the template sent", () => {
  it("disables Create draft while the chat answers but only spins while creating", async () => {
    let n = 0;
    let resolveChat: (v: unknown) => void = () => {};
    const later = new Promise((resolve) => { resolveChat = resolve; });
    serve({
      "GET /one-post/context": () => ctx(),
      "POST /one-post/chat": () => (n++ === 0 ? proposed() : later),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    await user.type(await screen.findByLabelText("Message to the AI Assistant"), "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");
    await user.click(within(within(panel).getByRole("group", { name: "Channels" })).getByRole("button", { name: /Bhumi Warih/ }));
    const create = within(panel).getByRole("button", { name: "Create draft" }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);

    await user.type(screen.getByLabelText("Message to the AI Assistant"), "Make it shorter");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(create.disabled).toBe(true));
    expect(create.getAttribute("aria-busy")).not.toBe("true");
    resolveChat(proposed());
    await waitFor(() => expect(create.disabled).toBe(false));
  });

  it("sends the template the select shows: a stale proposal id that is hidden becomes null", async () => {
    let n = 0;
    const api = serve({
      "GET /one-post/context": () => ctx(),
      // the revision names a carousel template, but the post is single
      "POST /one-post/chat": () => proposed(n++ === 0 ? {} : { suggestedTemplateId: "t3" }),
      "POST /one-post/drafts": () => ({ draft: { id: "job11", editUrl: "/jobs/job11/edit" } }),
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    await user.type(await screen.findByLabelText("Message to the AI Assistant"), "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");
    await user.click(within(within(panel).getByRole("group", { name: "Channels" })).getByRole("button", { name: /Bhumi Warih/ }));
    await waitFor(() => expect((within(panel).getByLabelText("Suggested template") as HTMLSelectElement).value).toBe("t1"));
    await user.type(screen.getByLabelText("Message to the AI Assistant"), "Revise it");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findAllByText("Here is your draft.");
    await waitFor(() => expect(n).toBe(2));
    await waitFor(() => expect((within(panel).getByLabelText("Suggested template") as HTMLSelectElement).value).toBe(""));
    await user.click(within(panel).getByRole("button", { name: "Create draft" }));
    expect(await screen.findByText(/Draft created/)).toBeTruthy();
    expect((api.bodies("POST /one-post/drafts")[0] as Record<string, unknown>).suggestedTemplateId).toBeNull();
  });

  it("does not ask to select an account when no account is available", async () => {
    serve({ "GET /one-post/context": () => ctx({ accounts: [] }), "POST /one-post/chat": () => proposed() });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    await user.type(await screen.findByLabelText("Message to the AI Assistant"), "A post about port safety");
    await user.click(screen.getByRole("button", { name: "Send" }));
    const panel = await screen.findByRole("region", { name: "Proposed draft" });
    await within(panel).findByLabelText("Title");
    expect(within(panel).getByText("No accounts are available to you in this workspace.")).toBeTruthy();
    expect(within(panel).queryByText(/Select at least one account/)).toBeNull();
  });
});

describe("authorization and context states", () => {
  it("is view-only for a Team Mode approver: the chat is disabled and nothing is created", async () => {
    const api = serve({ "GET /one-post/context": () => ctx({ canManage: false }) });
    render(<OnePostAssistant />);
    expect(await screen.findByText(/View only — One post from scratch is managed by Marketing in Team Mode/)).toBeTruthy();
    const box = screen.getByLabelText("Message to the AI Assistant") as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Create draft" })).toBeNull();
    expect(api.calls.filter((c) => c.key.startsWith("POST"))).toHaveLength(0);
  });

  it("shows a safe load error with Try again when the context is refused", async () => {
    let calls = 0;
    serve({
      "GET /one-post/context": () => {
        if (calls++ === 0) throw fail(403, { error: "One post from scratch is not available for your role.", code: "FORBIDDEN" });
        return ctx();
      },
    });
    const user = userEvent.setup();
    render(<OnePostAssistant />);
    expect(await screen.findByText("One post from scratch didn't load")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText("Message to the AI Assistant")).toBeTruthy();
  });
});
