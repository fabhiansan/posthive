// POST /ai/design-field (Step 8): new wording for ONE text layer. Real role helpers, mapping and parser; prisma is a fake and the provider's
// fetch is mocked. The only writes are the quota's, against an in-memory fake (lib/ai/quotaFake.ts).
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
  content: JSON.stringify({ canvasInstanceId: "d1", format: "single", copywriting }), ...over,
});
const answer = (results: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }), { status: 200 });

let app: FastifyInstance;
let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-field-"));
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
  fetchMock = vi.fn(async () => answer(["Short one"]));
  vi.stubGlobal("fetch", fetchMock);
  Object.assign(process.env, { AI_GENERATION_ENABLED: "true", AI_PROTOCOL: "openai-compatible", AI_API_BASE_URL: "https://api.example.test/v1", AI_API_KEY: "sk-secret", AI_MODEL: "m" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(process.env)) if (k.startsWith("AI_")) delete process.env[k];
});

const BODY = { instanceId: "d1", postId: "p1", instanceVersion: 3, slide: 1, nodeId: "h", action: "shorten_fit", fromText: "Original headline" };
const field = (over: Record<string, unknown> = {}) => app.inject({ method: "POST", url: "/ai/design-field", payload: { ...BODY, ...over } as object });
const code = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;
const PERIOD = () => aiUsagePeriod(new Date()).period;
const row = () => h.quota!.row("ws-1", PERIOD());
const sent = () => JSON.parse(String((fetchMock.mock.calls[0]![1] as { body: string }).body)) as { messages: Array<{ role: string; content: string }> };

describe("POST /ai/design-field: gates", () => {
  it("refuses a non-member, a designer and (team mode) an approver, and a solo owner may", async () => {
    for (const [role, status] of [["designer", 403], ["owner", 403], ["admin", 403]] as const) {
      h.role = role;
      expect((await field()).statusCode, role).toBe(403);
    }
    h.role = null;
    expect(code(await field())).toBe("WORKSPACE_FORBIDDEN");
    h.role = "owner";
    h.approval = false;
    expect((await field()).statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("answers 503 when AI is disabled or not configured, and 400 for a request the schema refuses", async () => {
    delete process.env.AI_API_KEY;
    expect([(await field()).statusCode, code(await field())]).toEqual([503, "AI_NOT_CONFIGURED"]);
    delete process.env.AI_GENERATION_ENABLED;
    expect(code(await field())).toBe("AI_DISABLED");
    Object.assign(process.env, { AI_GENERATION_ENABLED: "true", AI_API_KEY: "sk-secret" });
    for (const bad of [{ action: "custom" }, { action: "custom", instruction: "x".repeat(501) }, { action: "bogus" }, { slide: 0 }, { extra: 1 }, { instanceVersion: 0 }]) {
      const res = await field(bad);
      expect([res.statusCode, code(res)], JSON.stringify(bad)).toEqual([400, "INVALID_REQUEST"]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.quota!.state.statements).toEqual([]);
  });

  it("refuses another person's design, an archived one, an old version, and a post that is foreign, unlinked, in review or in a past quarter", async () => {
    h.design = instance({ createdByUserId: "someone-else" });
    expect((await field()).statusCode).toBe(404);
    h.design = instance({ archivedAt: new Date() });
    expect(code(await field())).toBe("DESIGN_ARCHIVED");
    h.design = instance();
    expect([(await field({ instanceVersion: 2 })).statusCode, code(await field({ instanceVersion: 2 }))]).toEqual([409, "VERSION_CONFLICT"]);
    h.post = post(copy({}), { workspaceId: "ws-other" });
    expect(code(await field())).toBe("POST_NOT_FOUND");
    h.post = post(copy({}), { content: JSON.stringify({ canvasInstanceId: "other", copywriting: copy({}) }) });
    expect(code(await field())).toBe("POST_NOT_LINKED");
    h.post = post({ version: 1, slides: [] });
    expect(code(await field())).toBe("COPYWRITING_INVALID");
    h.post = post(copy({}), { status: "scheduled" });
    expect((await field()).statusCode).toBe(409);
    h.post = post(copy({}), { approvalStatus: "pending" });
    expect(code(await field())).toBe("IN_REVIEW");
    h.post = post(copy({}), { scheduledFor: new Date("2020-02-01T00:00:00Z") });
    const past = await field();
    expect([past.statusCode, code(past)]).toEqual([409, "PAST_QUARTER"]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.quota!.state.statements).toEqual([]);
  });
});

describe("POST /ai/design-field: the field", () => {
  it("accepts an editable text layer that no Copywriting field is bound to", async () => {
    const res = await field({ nodeId: "free", fromText: "Unbound text" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ nodeId: "free", limit: null });
  });

  it("refuses a protected, a non-text, an unknown and a wrong-slide layer, an unlisted (hidden) one, without the provider or the quota", async () => {
    for (const [over, status, expected] of [
      [{ nodeId: "lock", fromText: "Locked" }, 422, "FIELD_NOT_EDITABLE"],
      [{ nodeId: "img", fromText: "" }, 422, "FIELD_NOT_TEXT"],
      [{ nodeId: "nope" }, 404, "FIELD_NOT_FOUND"],
      [{ slide: 2 }, 404, "FIELD_NOT_FOUND"],
    ] as const) {
      const res = await field(over);
      expect([res.statusCode, code(res)], JSON.stringify(over)).toEqual([status, expected]);
    }
    // editable by permission but not in the stored manifest (hidden, or the manifest is the authority)
    h.design = instance({ baseRevision: { document: PAGE, manifest: { schemaVersion: 1, fields: [{ nodeId: "free", kind: "text" }] } } });
    expect(code(await field())).toBe("FIELD_NOT_EDITABLE");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.quota!.state.statements).toEqual([]);
  });

  it("an instance with the wrong number of slides is refused as a mapping problem", async () => {
    h.design = instance({ document: { schemaVersion: 2, format: "carousel", slides: [PAGE, PAGE], slideIds: ["p1", "p2"] } }); // the template has two pages, the design one slide
    expect(code(await field())).toBe("COPY_MAPPING_INVALID");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("in a carousel the slide picks the page, and each slide keeps its own text", async () => {
    const second = pageDoc([{ id: "h", binding: "field_headline", max: 30, text: "Second page" }]);
    const deck = { schemaVersion: 2, format: "carousel", slides: [PAGE, second], slideIds: ["p1", "p2"] };
    h.design = instance({
      document: deck,
      overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[{ nodeId: "h", text: "Edited first" }], []], baseSlideIds: ["p1", "p2"], slideIds: ["s1", "s2"] },
      baseRevision: { document: deck, manifest: { schemaVersion: 2, slideIds: ["p1", "p2"], slides: [buildManifest(PAGE).manifest, buildManifest(second).manifest] } },
    });
    h.post = post(copy({ headline: "One" }, { headline: "Two" }), { content: JSON.stringify({ canvasInstanceId: "d1", format: "carousel", copywriting: copy({ headline: "One" }, { headline: "Two" }) }) });
    expect(code(await field({ slide: 2, fromText: "Edited first" }))).toBe("TARGET_STALE");
    const res = await field({ slide: 2, fromText: "Second page" });
    expect(res.statusCode, res.body).toBe(200);
    expect(JSON.parse(sent().messages.find((m) => m.role === "user")!.content)).toMatchObject({ slide: 2, text: "Second page", postCopywriting: { headline: "Two" } });
    expect((await field({ slide: 1, fromText: "Edited first" })).statusCode).toBe(200);
  });

  it("fromText must be what the layer shows now, with the person's change applied; otherwise 422 TARGET_STALE", async () => {
    const stale = await field({ fromText: "Something else" });
    expect([stale.statusCode, code(stale)]).toEqual([422, "TARGET_STALE"]);
    expect((stale.json() as { error: string }).error).toBe("This field changed. Reload or select it again.");
    h.design = instance({ overrides: { schemaVersion: 1, fields: [{ nodeId: "h", text: "Edited by me" }] } });
    expect(code(await field())).toBe("TARGET_STALE"); // the revision's text is not what it shows now
    const res = await field({ fromText: "Edited by me" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(sent().messages.find((m) => m.role === "user")!.content).text).toBe("Edited by me");
    expect(row()).toEqual({ used: 1, reserved: 0 });
  });

  it("an empty field is refused (422 EMPTY_FIELD) without the provider or the quota", async () => {
    h.design = instance({ overrides: { schemaVersion: 1, fields: [{ nodeId: "h", text: "  " }] } });
    const res = await field({ fromText: "  " });
    expect([res.statusCode, code(res)]).toEqual([422, "EMPTY_FIELD"]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.quota!.state.statements).toEqual([]);
  });
});

describe("POST /ai/design-field: results", () => {
  it("a quick change gives one result, in the documented shape, with the prompt carrying the field, limit, action and context", async () => {
    const res = await field();
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.json()).toEqual({ action: "shorten_fit", slide: 1, nodeId: "h", limit: 30, results: ["Short one"], usage: expect.objectContaining({ used: 1, limit: 200, period: PERIOD() }) });
    const msgs = sent().messages;
    const user = JSON.parse(msgs.find((m) => m.role === "user")!.content);
    expect(user).toMatchObject({ action: "shorten_fit", slide: 1, field: "Headline", text: "Original headline", limit: 30, postCopywriting: { headline: "Original headline", body: "Body copy" } });
    expect(msgs.find((m) => m.role === "system")!.content).toContain("at most 30 characters");
  });

  it("alternatives need exactly three and count as one request; custom takes one to three and carries the instruction", async () => {
    fetchMock.mockImplementation(async () => answer(["a", "b", "c"]));
    const three = await field({ action: "alternatives" });
    expect((three.json() as any).results).toEqual(["a", "b", "c"]);
    expect(row()).toEqual({ used: 1, reserved: 0 });
    expect(h.quota!.state.statements.filter((s) => s === "settle")).toHaveLength(1);
    fetchMock.mockImplementation(async () => answer(["only one"]));
    const custom = await field({ action: "custom", instruction: "  punchier  " });
    expect((custom.json() as any).results).toEqual(["only one"]);
    expect(JSON.parse(JSON.parse(String((fetchMock.mock.calls[1]![1] as { body: string }).body)).messages[1].content).instruction).toBe("punchier");
    fetchMock.mockImplementation(async () => answer(["a", "b"]));
    expect(code(await field({ action: "alternatives" }))).toBe("AI_INVALID_RESPONSE");
    fetchMock.mockImplementation(async () => answer(["a", "b"]));
    expect(code(await field())).toBe("AI_INVALID_RESPONSE"); // a quick change must be one
    expect(row()).toEqual({ used: 2, reserved: 0 });
  });

  it("a result over the limit is refused, never cut, and costs nothing", async () => {
    fetchMock.mockImplementation(async () => answer(["x".repeat(31)]));
    const res = await field();
    expect([res.statusCode, code(res)]).toEqual([502, "AI_INVALID_RESPONSE"]);
    expect((res.json() as { error: string }).error).toBe("The AI did not keep Slide 1 Headline within 30 characters. Try again.");
    expect(res.body).not.toContain("xxxxx");
    expect(row()).toEqual({ used: 0, reserved: 0 });
  });

  it("maps provider errors without leaking the key or the provider's text, and gives the place back", async () => {
    for (const [status, expected, http] of [[429, "AI_RATE_LIMITED", 429], [500, "AI_PROVIDER_UNAVAILABLE", 502]] as const) {
      fetchMock.mockResolvedValue(new Response("secret provider detail sk-secret", { status }));
      const res = await field();
      expect([res.statusCode, code(res)]).toEqual([http, expected]);
      expect(res.body).not.toMatch(/sk-secret|provider detail/);
    }
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] }), { status: 200 }));
    expect(code(await field())).toBe("AI_INVALID_RESPONSE");
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results: [] }) } }] }), { status: 200 }));
    expect(code(await field())).toBe("AI_EMPTY_RESULT");
    expect(row()).toEqual({ used: 0, reserved: 0 });
    expect(h.quota!.state.statements).not.toContain("settle");
  });

  it("writes nothing to the design or the post", async () => {
    const before = JSON.stringify([h.design, h.post]);
    await field();
    expect(JSON.stringify([h.design, h.post])).toBe(before);
  });
});

describe("POST /ai/design-field: quota", () => {
  it("when the limit is reached the request is refused with 429, the numbers and no provider call", async () => {
    h.quota!.state.limit = 1;
    expect((await field()).statusCode).toBe(200);
    fetchMock.mockClear();
    const res = await field();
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
    const client = httpRequest({ host: "127.0.0.1", port, method: "POST", path: "/ai/design-field", headers: { "content-type": "application/json" } });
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
