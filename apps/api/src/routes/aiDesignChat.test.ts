// POST /ai/design-chat (Step 9): one message of the design-scoped chat. Real role helpers, field collection and parser; prisma is a fake and the
// provider's fetch is mocked. The only writes are the quota's, against an in-memory fake (lib/ai/quotaFake.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { request as httpRequest } from "node:http";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  approval: true,
  design: null as null | Record<string, any>,
  post: null as null | Record<string, any>,
  quota: null as null | ReturnType<typeof import("../lib/ai/quotaFake.js").createQuotaFake>,
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    workspace: { findUnique: (a: unknown) => (h.quota!.db as any).workspace.findUnique(a) },
    $executeRaw: (...a: unknown[]) => (h.quota!.db as any).$executeRaw(...a),
    $queryRaw: (...a: unknown[]) => (h.quota!.db as any).$queryRaw(...a),
    $transaction: (...a: unknown[]) => (h.quota!.db as any).$transaction(...a),
    postJob: { findFirst: async ({ where }: { where: Record<string, any> }) => (h.post && h.post.id === where.id && h.post.workspaceId === where.workspaceId ? h.post : null) },
    design: {
      findFirst: async ({ where }: { where: Record<string, any> }) => {
        const d = h.design;
        return d && d.id === where.id && d.workspaceId === where.workspaceId && d.createdByUserId === where.createdByUserId && where.kind === "instance" ? d : null;
      },
    },
  },
}));
vi.mock("../lib/auth/withAuth.js", async (orig) => ({
  ...(await orig<typeof import("../lib/auth/withAuth.js")>()),
  withAuth: async () => {},
  getUser: () => ({ id: "u1" }),
  getWorkspaceId: () => "ws-1",
  getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
}));

import { aiDesignRoutes } from "./aiDesign.js";
import { addNode, createDocument, createImage, createText, updateNode, type NodePatch } from "../../../canvas/src/document";
import { LocalDiskStorage } from "../lib/storage.js";
import { buildManifest, canvasDocument } from "../lib/canvas.js";
import type { PostCopywriting } from "../lib/copywriting.js";
import { createQuotaFake } from "../lib/ai/quotaFake.js";
import { aiUsagePeriod } from "../lib/ai/usagePeriod.js";

type Layer = { id: string; binding?: string; max?: number; permission?: "text" | "protected"; text?: string };
function pageDoc(layers: Layer[], extra: (doc: ReturnType<typeof createDocument>) => ReturnType<typeof createDocument> = (d) => d) {
  let doc = createDocument();
  for (const l of layers) {
    doc = addNode(doc, { ...createText(doc), id: l.id, name: `Layer ${l.id}`, permission: l.permission ?? "text", text: l.text ?? `orig-${l.id}` });
    doc = updateNode(doc, l.id, { marketingBinding: l.binding, maxChars: l.max } as NodePatch);
  }
  return canvasDocument.parse(JSON.parse(JSON.stringify(extra(doc))));
}
const PAGE = pageDoc(
  [
    { id: "h", binding: "field_headline", max: 30, text: "Original headline" },
    { id: "free", text: "Unbound text" },
    { id: "lock", permission: "protected", text: "Locked" },
  ],
  (d) => addNode(d, { ...createImage(d, { id: "a1", width: 100, height: 100 }), id: "img", name: "Photo", permission: "image" } as never),
);
const copy = (...slides: Array<Partial<PostCopywriting["slides"][number]>>): PostCopywriting => ({ version: 1, slides: slides.map((s) => ({ headline: "", body: "", description: "", ...s })) });
const instance = (over: Record<string, unknown> = {}) => ({
  id: "d1", workspaceId: "ws-1", kind: "instance", createdByUserId: "u1", version: 3, archivedAt: null, document: null, overrides: { schemaVersion: 1, fields: [] },
  baseRevision: { document: PAGE, manifest: buildManifest(PAGE).manifest }, ...over,
});
const post = (copywriting: unknown, over: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: null, userId: "u1", scheduledFor: null,
  content: JSON.stringify({ canvasInstanceId: "d1", format: "single", title: "Launch", text: "The caption", copywriting }), ...over,
});
const answer = (suggestions: unknown, message = "Done") => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ message, suggestions }) } }] }), { status: 200 });

let app: FastifyInstance;
let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-chat-"));
  app = Fastify();
  await app.register(aiDesignRoutes, { storage: new LocalDiskStorage(dir) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  h.role = "member";
  h.approval = true;
  h.quota = createQuotaFake();
  h.design = instance();
  h.post = post(copy({ headline: "Original headline", body: "Body copy" }));
  fetchMock = vi.fn(async () => answer([{ slide: 1, nodeId: "h", after: "Safety first" }]));
  vi.stubGlobal("fetch", fetchMock);
  Object.assign(process.env, { AI_GENERATION_ENABLED: "true", AI_PROTOCOL: "openai-compatible", AI_API_BASE_URL: "https://api.example.test/v1", AI_API_KEY: "sk-secret", AI_MODEL: "m" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(process.env)) if (k.startsWith("AI_")) delete process.env[k];
});

const BODY = { instanceId: "d1", postId: "p1", instanceVersion: 3, scope: { kind: "design" }, messages: [{ role: "user", content: "Focus on safety" }] };
const chat = (over: Record<string, unknown> = {}) => app.inject({ method: "POST", url: "/ai/design-chat", payload: { ...BODY, ...over } as object });
const code = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;
const PERIOD = () => aiUsagePeriod(new Date()).period;
const row = () => h.quota!.row("ws-1", PERIOD());
const sent = () => JSON.parse(String((fetchMock.mock.calls[0]![1] as { body: string }).body)) as { messages: Array<{ role: string; content: string }> };
const userPrompt = () => JSON.parse(sent().messages.find((m) => m.role === "user")!.content);

describe("POST /ai/design-chat: gates", () => {
  it("refuses a non-member, a designer and (team mode) an approver, and a solo owner may", async () => {
    for (const role of ["designer", "owner", "admin"]) {
      h.role = role;
      expect((await chat()).statusCode, role).toBe(403);
    }
    h.role = null;
    expect(code(await chat())).toBe("WORKSPACE_FORBIDDEN");
    h.role = "owner";
    h.approval = false;
    expect((await chat()).statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers 503 when AI is disabled or not configured, and 400 for a request the schema refuses", async () => {
    delete process.env.AI_API_KEY;
    expect([(await chat()).statusCode, code(await chat())]).toEqual([503, "AI_NOT_CONFIGURED"]);
    delete process.env.AI_GENERATION_ENABLED;
    expect(code(await chat())).toBe("AI_DISABLED");
    Object.assign(process.env, { AI_GENERATION_ENABLED: "true", AI_API_KEY: "sk-secret" });
    const user = { role: "user", content: "x" };
    for (const bad of [{ messages: [] }, { messages: [{ role: "assistant", content: "x" }] }, { messages: [{ role: "user", content: "  " }] }, { messages: Array.from({ length: 13 }, () => user) }, { scope: { kind: "field", slide: 0, nodeId: "h" } }, { extra: 1 }, { instanceVersion: 0 }]) {
      const res = await chat(bad);
      expect([res.statusCode, code(res)], JSON.stringify(bad)).toEqual([400, "INVALID_REQUEST"]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.quota!.state.statements).toEqual([]);
  });

  it("refuses another person's design, an archived one, an old version, and a post that is foreign, unlinked, in review or in a past quarter", async () => {
    h.design = instance({ createdByUserId: "someone-else" });
    expect((await chat()).statusCode).toBe(404);
    h.design = instance({ archivedAt: new Date() });
    expect(code(await chat())).toBe("DESIGN_ARCHIVED");
    h.design = instance();
    expect([(await chat({ instanceVersion: 2 })).statusCode, code(await chat({ instanceVersion: 2 }))]).toEqual([409, "VERSION_CONFLICT"]);
    h.post = post(copy({}), { workspaceId: "ws-other" });
    expect(code(await chat())).toBe("POST_NOT_FOUND");
    h.post = post(copy({}), { content: JSON.stringify({ canvasInstanceId: "other", copywriting: copy({}) }) });
    expect(code(await chat())).toBe("POST_NOT_LINKED");
    h.post = post({ version: 1, slides: [] });
    expect(code(await chat())).toBe("COPYWRITING_INVALID");
    h.post = post(copy({}), { content: JSON.stringify({ canvasInstanceId: "d1", format: "carousel", copywriting: copy({}) }) });
    expect(code(await chat())).toBe("FORMAT_MISMATCH");
    h.post = post(copy({}), { status: "scheduled" });
    expect((await chat()).statusCode).toBe(409);
    h.post = post(copy({}), { approvalStatus: "pending" });
    expect(code(await chat())).toBe("IN_REVIEW");
    h.post = post(copy({}), { scheduledFor: new Date("2020-02-01T00:00:00Z") });
    const past = await chat();
    expect([past.statusCode, code(past)]).toEqual([409, "PAST_QUARTER"]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.quota!.state.statements).toEqual([]);
  });

  it("an instance with the wrong number of slides is refused as a mapping problem", async () => {
    h.design = instance({ document: { schemaVersion: 2, format: "carousel", slides: [PAGE, PAGE], slideIds: ["p1", "p2"] } });
    expect(code(await chat())).toBe("COPY_MAPPING_INVALID");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("POST /ai/design-chat: scope", () => {
  const field = (nodeId: string, slide = 1) => ({ scope: { kind: "field", slide, nodeId } });
  it("accepts an editable text layer (even unbound) and the Photo-less design as a whole", async () => {
    expect((await chat(field("free"))).statusCode).toBe(200);
    expect((await chat()).statusCode).toBe(200);
  });
  it("refuses a locked, a non-text, an unknown, a wrong-slide and an unlisted (hidden) layer, without the provider or the quota", async () => {
    for (const [scope, status, expected] of [
      [field("lock"), 422, "FIELD_NOT_EDITABLE"],
      [field("img"), 422, "FIELD_NOT_TEXT"],
      [field("nope"), 404, "FIELD_NOT_FOUND"],
      [field("h", 2), 404, "FIELD_NOT_FOUND"],
    ] as const) {
      const res = await chat(scope);
      expect([res.statusCode, code(res)], JSON.stringify(scope)).toEqual([status, expected]);
    }
    h.design = instance({ baseRevision: { document: PAGE, manifest: { schemaVersion: 1, fields: [{ nodeId: "free", kind: "text" }] } } });
    expect(code(await chat(field("h")))).toBe("FIELD_NOT_EDITABLE");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.quota!.state.statements).toEqual([]);
  });
  it("a field scope narrows the suggestions to the selected field", async () => {
    fetchMock.mockImplementation(async () => answer([{ slide: 1, nodeId: "h", after: "A" }, { slide: 1, nodeId: "free", after: "B" }]));
    const res = await chat(field("free"));
    expect((res.json() as any).suggestions.map((s: any) => s.nodeId)).toEqual(["free"]);
    expect(userPrompt().scope).toEqual({ kind: "field", selectedField: { slide: 1, nodeId: "free" } });
  });
  it("in a carousel the slide picks the page, and each slide keeps its own text", async () => {
    const second = pageDoc([{ id: "h", binding: "field_headline", max: 30, text: "Second page" }]);
    const deck = { schemaVersion: 2, format: "carousel", slides: [PAGE, second], slideIds: ["p1", "p2"] };
    h.design = instance({
      document: deck,
      overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[{ nodeId: "h", text: "Edited first" }], []], baseSlideIds: ["p1", "p2"], slideIds: ["s1", "s2"] },
      baseRevision: { document: deck, manifest: { schemaVersion: 2, slideIds: ["p1", "p2"], slides: [buildManifest(PAGE).manifest, buildManifest(second).manifest] } },
    });
    const content = JSON.stringify({ canvasInstanceId: "d1", format: "carousel", copywriting: copy({ headline: "One" }, { headline: "Two" }) });
    h.post = post(copy({ headline: "One" }, { headline: "Two" }), { content });
    fetchMock.mockImplementation(async () => answer([{ slide: 2, nodeId: "h", after: "Next" }]));
    const res = await chat(field("h", 2));
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as any).suggestions[0]).toMatchObject({ slide: 2, nodeId: "h", before: "Second page", after: "Next" });
    const prompt = userPrompt();
    expect(prompt.fields.filter((f: any) => f.nodeId === "h").map((f: any) => [f.slide, f.text])).toEqual([[1, "Edited first"], [2, "Second page"]]);
    expect(prompt.postCopywriting).toEqual([{ slide: 1, headline: "One" }, { slide: 2, headline: "Two" }]);
  });
});

describe("POST /ai/design-chat: answer", () => {
  it("returns the reply and before -> after suggestions in the documented shape; the prompt carries the fields, limits, post and history", async () => {
    h.design = instance({ overrides: { schemaVersion: 1, fields: [{ nodeId: "h", text: "Edited by me" }] } });
    const messages = [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }, { role: "user", content: "Focus on safety" }];
    const res = await chat({ messages });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual({
      instanceId: "d1",
      instanceVersion: 3,
      scope: { kind: "design" },
      message: "Done",
      suggestions: [{ id: expect.stringMatching(/^s-/), slide: 1, nodeId: "h", field: "Headline", before: "Edited by me", after: "Safety first", limit: 30 }],
      usage: expect.objectContaining({ used: 1, limit: 200, period: PERIOD() }),
    });
    const prompt = userPrompt();
    expect(prompt).toMatchObject({
      scope: { kind: "design" },
      postTitle: "Launch",
      postCaption: "The caption",
      postCopywriting: [{ slide: 1, headline: "Original headline", body: "Body copy" }],
      conversation: [{ role: "user", content: "Hello" }, { role: "assistant", content: "Hi" }],
      latestUserMessage: "Focus on safety",
    });
    expect(prompt.fields).toEqual([
      { slide: 1, nodeId: "h", kind: "text", field: "Headline", binding: "field_headline", text: "Edited by me", length: 12, limit: 30 },
      { slide: 1, nodeId: "free", kind: "text", field: "Layer free", text: "Unbound text", length: 12, limit: null },
    ]);
    expect(JSON.stringify(prompt)).not.toContain("Locked"); // a locked layer is never shown
    expect(sent().messages.find((m) => m.role === "system")!.content).toContain("Never change fonts");
  });

  it("drops suggestions for locked, unknown, over-limit and unchanged fields and keeps the reply", async () => {
    fetchMock.mockImplementation(async () => answer([{ slide: 1, nodeId: "lock", after: "x" }, { slide: 1, nodeId: "img", after: "x" }, { slide: 1, nodeId: "h", after: "x".repeat(31) }, { slide: 1, nodeId: "free", after: "Unbound text" }], "Nothing to change"));
    const res = await chat();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ message: "Nothing to change", suggestions: [], usage: { used: 1 } });
    expect(row()).toEqual({ used: 1, reserved: 0 });
  });

  it("several suggestions count as one request, settled once", async () => {
    fetchMock.mockImplementation(async () => answer([{ slide: 1, nodeId: "h", after: "A" }, { slide: 1, nodeId: "free", after: "B" }]));
    const res = await chat();
    expect((res.json() as any).suggestions).toHaveLength(2);
    expect(row()).toEqual({ used: 1, reserved: 0 });
    expect(h.quota!.state.statements.filter((s) => s === "settle")).toHaveLength(1);
  });

  it("maps provider errors without leaking the key or the provider's text, and gives the place back", async () => {
    for (const [status, expected, http] of [[429, "AI_RATE_LIMITED", 429], [500, "AI_PROVIDER_UNAVAILABLE", 502]] as const) {
      fetchMock.mockResolvedValue(new Response("secret provider detail sk-secret", { status }));
      const res = await chat();
      expect([res.statusCode, code(res)]).toEqual([http, expected]);
      expect(res.body).not.toMatch(/sk-secret|provider detail/);
    }
    for (const content of ["not json", JSON.stringify({ suggestions: [] }), JSON.stringify({ message: "x", suggestions: [], extra: 1 })]) {
      fetchMock.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 }));
      expect(code(await chat()), content).toBe("AI_INVALID_RESPONSE");
    }
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ message: "  ", suggestions: [] }) } }] }), { status: 200 }));
    expect(code(await chat())).toBe("AI_EMPTY_RESULT");
    expect(row()).toEqual({ used: 0, reserved: 0 });
    expect(h.quota!.state.statements).not.toContain("settle");
  });

  it("writes nothing to the design or the post", async () => {
    const before = JSON.stringify([h.design, h.post]);
    await chat();
    expect(JSON.stringify([h.design, h.post])).toBe(before);
  });
});

describe("POST /ai/design-chat: quota", () => {
  it("when the limit is reached the request is refused with 429, the numbers and no provider call", async () => {
    h.quota!.state.limit = 1;
    expect((await chat()).statusCode).toBe(200);
    fetchMock.mockClear();
    const res = await chat();
    expect([res.statusCode, code(res)]).toEqual([429, "AI_QUOTA_EXCEEDED"]);
    expect(res.json()).toMatchObject({ usage: { used: 1, limit: 1 } });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(row()).toEqual({ used: 1, reserved: 0 });
  });

  it("a person who goes away cancels the provider call and the request is not counted", async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = init.signal;
          init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        }),
    );
    const client = httpRequest({ host: "127.0.0.1", port, method: "POST", path: "/ai/design-chat", headers: { "content-type": "application/json" } });
    client.on("error", () => {});
    client.end(JSON.stringify(BODY));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    client.destroy();
    await vi.waitFor(() => expect(h.quota!.state.statements).toContain("release"));
    expect(signal?.aborted).toBe(true);
    expect(h.quota!.state.statements).not.toContain("settle");
    expect(row()).toEqual({ used: 0, reserved: 0 });
  });
});
