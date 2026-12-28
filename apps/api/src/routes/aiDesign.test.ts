// POST /ai/generate-design: read-only candidates for a design's bound layers. Real role helpers and mapping; prisma is a fake and the
// provider's fetch is mocked, so nothing is stored or sent anywhere. The mock has no write at all: a write would throw.
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: "member" as string | null,
  approval: true,
  design: null as null | Record<string, any>,
  post: null as null | Record<string, any>,
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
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
import { addNode, createDocument, createText, updateNode, type NodePatch } from "../../../canvas/src/document";
import { buildManifest, canvasDocument } from "../lib/canvas.js";
import { copywritingVersion, type PostCopywriting } from "../lib/copywriting.js";

type Layer = { id: string; binding?: string; max?: number; permission?: "text" | "protected" };
function pageDoc(layers: Layer[]) {
  let doc = createDocument();
  for (const l of layers) {
    doc = addNode(doc, { ...createText(doc), id: l.id, name: `Layer ${l.id}`, permission: l.permission ?? "text", text: `orig-${l.id}` });
    doc = updateNode(doc, l.id, { marketingBinding: l.binding, maxChars: l.max } as NodePatch);
  }
  return canvasDocument.parse(JSON.parse(JSON.stringify(doc)));
}
const PAGE = pageDoc([{ id: "h", binding: "field_headline", max: 30 }, { id: "h2", binding: "field_headline" }, { id: "b", binding: "field_body" }]);
const copy = (...slides: Array<Partial<PostCopywriting["slides"][number]>>): PostCopywriting => ({ version: 1, slides: slides.map((s) => ({ headline: "", body: "", description: "", ...s })) });
const instance = (over: Record<string, unknown> = {}) => ({
  id: "d1", workspaceId: "ws-1", kind: "instance", createdByUserId: "u1", version: 3, archivedAt: null, document: null, overrides: { schemaVersion: 1, fields: [] },
  baseRevision: { document: PAGE, manifest: buildManifest(PAGE).manifest }, ...over,
});
// the post's format is "single" unless given (an explicit undefined means a post with no format)
const post = (copywriting: unknown, over: Record<string, unknown> = {}, ...format: unknown[]) => ({
  id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: null, userId: "u1", scheduledFor: null,
  content: JSON.stringify({ canvasInstanceId: "d1", format: format.length ? format[0] : "single", copywriting }), ...over,
});
const LONG = "x".repeat(40); // over the 30 of layer "h"
const ok = (variants: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ variants }) } }] }), { status: 200 });
const slide = (o: Record<string, string> = {}) => ({ headline: "", body: "", description: "", ...o });

let app: FastifyInstance;
let fetchMock: ReturnType<typeof vi.fn>;
beforeAll(async () => {
  app = Fastify();
  await app.register(aiDesignRoutes);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "member";
  h.approval = true;
  h.design = instance();
  h.post = post(copy({ headline: "Hello", body: "" }));
  fetchMock = vi.fn(async () => ok([]));
  vi.stubGlobal("fetch", fetchMock);
  Object.assign(process.env, { AI_GENERATION_ENABLED: "true", AI_PROTOCOL: "openai-compatible", AI_API_BASE_URL: "https://api.example.test/v1", AI_API_KEY: "sk-secret", AI_MODEL: "m" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(process.env)) if (k.startsWith("AI_")) delete process.env[k];
});

const BODY = { instanceId: "d1", postId: "p1", instanceVersion: 3, copyMode: "as_written", variants: 2 };
const gen = (over: Record<string, unknown> = {}) => app.inject({ method: "POST", url: "/ai/generate-design", payload: { ...BODY, ...over } as object });
const code = (res: { json: () => unknown }) => (res.json() as { code?: string }).code;
const sent = () => JSON.parse(String((fetchMock.mock.calls[0]![1] as { body: string }).body)) as { messages: Array<{ role: string; content: string }> };

describe("POST /ai/generate-design: gates", () => {
  it("refuses a non-member, a designer and (team mode) an approver, before any lookup or provider call", async () => {
    for (const [role, approval, status] of [[null, true, 403], ["designer", true, 403], ["owner", true, 403], ["admin", true, 403]] as const) {
      h.role = role;
      h.approval = approval;
      const res = await gen();
      expect(res.statusCode, String(role)).toBe(status);
    }
    h.role = null;
    expect(code(await gen())).toBe("WORKSPACE_FORBIDDEN");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a solo owner (no approval) may generate", async () => {
    h.role = "owner";
    h.approval = false;
    expect((await gen()).statusCode).toBe(200);
  });

  it("answers 503 when AI is disabled or not configured, and 400 for a request the schema refuses", async () => {
    delete process.env.AI_API_KEY;
    expect([(await gen()).statusCode, code(await gen())]).toEqual([503, "AI_NOT_CONFIGURED"]);
    delete process.env.AI_GENERATION_ENABLED;
    expect(code(await gen())).toBe("AI_DISABLED");
    Object.assign(process.env, { AI_GENERATION_ENABLED: "true", AI_API_KEY: "sk-secret" });
    for (const bad of [{ variants: 0 }, { variants: 4 }, { copyMode: "other" }, { direction: "d".repeat(501) }, { instanceVersion: 0 }, { instanceId: "" }, { extra: 1 }, { basicInfo: { title: "t".repeat(201) } }, { basicInfo: { unknown: "x" } }]) {
      const res = await gen(bad);
      expect([res.statusCode, code(res)], JSON.stringify(bad).slice(0, 50)).toEqual([400, "INVALID_REQUEST"]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("POST /ai/generate-design: the design and the post", () => {
  it("refuses another person's design, an archived one, an old version, and a post that is foreign, unlinked or damaged", async () => {
    h.design = instance({ createdByUserId: "someone-else" });
    expect((await gen()).statusCode).toBe(404);
    h.design = instance({ archivedAt: new Date() });
    expect(code(await gen())).toBe("DESIGN_ARCHIVED");
    h.design = instance();
    expect([(await gen({ instanceVersion: 2 })).statusCode, code(await gen({ instanceVersion: 2 }))]).toEqual([409, "VERSION_CONFLICT"]);
    h.post = post(copy({ headline: "Hello" }), { workspaceId: "ws-other" });
    expect(code(await gen())).toBe("POST_NOT_FOUND");
    h.post = post(copy({ headline: "Hello" }), { content: JSON.stringify({ canvasInstanceId: "other", copywriting: copy({}) }) });
    expect(code(await gen())).toBe("POST_NOT_LINKED");
    h.post = post({ version: 1, slides: [] });
    expect(code(await gen())).toBe("COPYWRITING_INVALID");
    h.post = post(copy({ headline: "Hello" }), { status: "scheduled" });
    expect((await gen()).statusCode).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a mapping error (protected bound layer, not configured, wrong slide count) answers 422 naming it, without the provider", async () => {
    const locked = pageDoc([{ id: "h", binding: "field_headline" }, { id: "b", binding: "field_body", permission: "protected" }]);
    h.design = instance({ baseRevision: { document: locked, manifest: buildManifest(locked).manifest } });
    const res = await gen();
    expect([res.statusCode, code(res)]).toEqual([422, "COPY_MAPPING_INVALID"]);
    expect((res.json() as { error: string }).error).toContain("Layer b");
    const free = pageDoc([{ id: "a" }]);
    h.design = instance({ baseRevision: { document: free, manifest: buildManifest(free).manifest } });
    expect(code(await gen())).toBe("COPY_MAPPING_INVALID");
    h.design = instance({ overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []] } });
    h.post = post(copy({ headline: "A" }), {}, "carousel");
    expect(code(await gen())).toBe("COPY_MAPPING_INVALID"); // a carousel of two slides, one Copywriting slide
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("POST /ai/generate-design: as written", () => {
  it("fitting text skips the provider and returns identical candidates with the saved text, the version and the snapshot", async () => {
    const saved = copy({ headline: "Hello", body: "" });
    const res = await gen();
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(fetchMock).not.toHaveBeenCalled();
    const out = res.json() as any;
    expect(out).toMatchObject({ instanceId: "d1", postId: "p1", instanceVersion: 3, format: "single", copyMode: "as_written", copywritingVersion: copywritingVersion(saved), copywriting: saved });
    expect(out.variants).toHaveLength(2);
    expect(out.variants[0].slides[0].fields.headline).toMatchObject({ value: "Hello", original: "Hello", action: "kept", limit: 30 });
    expect(out.variants[0].slides[0].fields.body).toMatchObject({ value: "", action: "empty" }); // bound and empty: clears its layer
    expect(out.variants[1].slides[0].fields.headline.value).toBe("Hello");
  });

  it("over-limit text is shortened by the model and checked; text that fits stays exactly as saved whatever the model says", async () => {
    h.post = post(copy({ headline: LONG, body: "Body text" }));
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: "Short one", body: "CHANGED" })] }, { slides: [slide({ headline: "Short two", body: "OTHER" })] }]));
    const res = await gen();
    expect(res.statusCode).toBe(200);
    const { variants } = res.json() as any;
    expect(variants[0].slides[0].fields.headline).toMatchObject({ value: "Short one", original: LONG, originalLength: 40, length: 9, limit: 30, action: "shortened" });
    expect(variants[0].slides[0].fields.body).toMatchObject({ value: "Body text", action: "kept" });
    expect(variants[1].slides[0].fields.headline.value).toBe("Short two");
    const user = JSON.parse(sent().messages.find((m) => m.role === "user")!.content);
    expect(user.slides[0].fields[0]).toMatchObject({ field: "headline", binding: "field_headline", value: LONG, length: 40, limit: 30 });
    expect(user).not.toHaveProperty("direction"); // only when present
  });

  it("a model answer still over the limit, or empty, is refused with a message naming the slide, field and limit", async () => {
    h.post = post(copy({ headline: LONG }));
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: LONG })] }, { slides: [slide({ headline: "ok" })] }]));
    const res = await gen();
    expect([res.statusCode, code(res)]).toEqual([502, "AI_INVALID_RESPONSE"]);
    expect((res.json() as { error: string }).error).toMatch(/Slide 1 Headline within 30 characters.*"Layer h"/);
    expect(res.body).not.toContain(LONG);
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: "  " })] }, { slides: [slide({ headline: "ok" })] }]));
    expect(code(await gen())).toBe("AI_EMPTY_RESULT");
  });
});

describe("POST /ai/generate-design: rewrite", () => {
  const rewrite = { copyMode: "rewrite", variants: 1 };
  it("rewrites populated fields within their limits, keeps an empty one empty, and sends the direction when given", async () => {
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: "Hi there", body: "invented" })] }]));
    const res = await gen({ ...rewrite, direction: "  Warm and playful  ", basicInfo: { title: "Spring sale", caption: "" } });
    expect(res.statusCode).toBe(200);
    const f = (res.json() as any).variants[0].slides[0].fields;
    expect(f.headline).toMatchObject({ value: "Hi there", action: "rewritten", limit: 30 });
    expect(f.body).toMatchObject({ value: "", action: "empty" }); // an empty field is never filled
    const body = sent();
    const user = JSON.parse(body.messages.find((m) => m.role === "user")!.content);
    expect(user).toMatchObject({ copyMode: "rewrite", direction: "Warm and playful", postInfo: { title: "Spring sale" } });
    expect(user.postInfo).not.toHaveProperty("caption"); // an empty value is not context
    expect(JSON.stringify(user)).not.toContain("designCopy");
    expect(body.messages.find((m) => m.role === "system")!.content).toContain("never overrides");
  });

  it("refuses a rewrite over the limit, an empty one for a filled field, and a malformed or off-shape answer", async () => {
    for (const [raw, expected] of [
      [[{ slides: [slide({ headline: LONG })] }], "AI_INVALID_RESPONSE"],
      [[{ slides: [slide({ headline: "" })] }], "AI_EMPTY_RESULT"],
      [[{ slides: [slide({ headline: "a" }), slide()] }], "AI_INVALID_RESPONSE"],
      [[{ slides: [{ headline: "a", body: "" }] }], "AI_INVALID_RESPONSE"],
      [[{ slides: [{ ...slide({ headline: "a" }), extra: "x" }] }], "AI_INVALID_RESPONSE"],
      [[{ slides: [slide({ headline: "a" })] }, { slides: [slide({ headline: "a" })] }], "AI_INVALID_RESPONSE"],
      [[], "AI_EMPTY_RESULT"],
    ] as const) {
      fetchMock.mockResolvedValue(ok(raw as unknown as object[]));
      expect(code(await gen(rewrite)), JSON.stringify(raw).slice(0, 60)).toBe(expected);
    }
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: "not json" } }] }), { status: 200 }));
    expect(code(await gen(rewrite))).toBe("AI_INVALID_RESPONSE");
  });

  it("a carousel answers one entry per page, in order", async () => {
    const carousel = { schemaVersion: 2, format: "carousel", slides: [PAGE, PAGE], slideIds: ["p1", "p2"] };
    h.design = instance({
      document: carousel,
      overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], baseSlideIds: ["p1", "p2"], slideIds: ["s1", "s2"] },
      baseRevision: { document: carousel, manifest: { schemaVersion: 2, slideIds: ["p1", "p2"], slides: [buildManifest(PAGE).manifest, buildManifest(PAGE).manifest] } },
    });
    h.post = post(copy({ headline: "One" }, { headline: "Two" }), {}, "carousel");
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: "Uno" }), slide({ headline: "Dos" })] }]));
    const res = await gen(rewrite);
    expect(res.statusCode, res.body).toBe(200);
    const out = res.json() as any;
    expect(out.format).toBe("carousel");
    expect(out.variants[0].slides.map((s: any) => [s.slide, s.fields.headline.value])).toEqual([[1, "Uno"], [2, "Dos"]]);
  });
});

describe("POST /ai/generate-design: provider failures and state", () => {
  it("maps provider errors without leaking the key or the provider's text", async () => {
    for (const [status, expected] of [[429, "AI_RATE_LIMITED"], [500, "AI_PROVIDER_UNAVAILABLE"]] as const) {
      h.post = post(copy({ headline: LONG }));
      fetchMock.mockResolvedValue(new Response("secret provider detail sk-secret", { status }));
      const res = await gen();
      expect([res.statusCode, code(res)]).toEqual([status === 429 ? 429 : 502, expected]);
      expect(res.body).not.toMatch(/sk-secret|provider detail/);
    }
  });

  it("changes nothing and reads the CURRENT saved Copywriting each time", async () => {
    const before = JSON.stringify([h.design, h.post]);
    const first = (await gen()).json() as any;
    expect(JSON.stringify([h.design, h.post])).toBe(before);
    h.post = post(copy({ headline: "Edited since", body: "" }));
    const second = (await gen()).json() as any;
    expect(second.copywritingVersion).not.toBe(first.copywritingVersion);
    expect(second.variants[0].slides[0].fields.headline.value).toBe("Edited since");
  });

  it("a legacy post with no Copywriting is one empty slide: nothing to fill, so the candidates are empty", async () => {
    h.post = post(undefined);
    const res = await gen();
    expect(res.statusCode).toBe(200);
    expect((res.json() as any).variants[0].slides[0].fields.headline.action).toBe("empty");
  });
});

describe("POST /ai/generate-design: post format", () => {
  const three = copy({ headline: "A" }, { headline: "B" }, { headline: "C" });
  const carouselDesign = () => {
    const carousel = { schemaVersion: 2, format: "carousel", slides: [PAGE, PAGE], slideIds: ["p1", "p2"] };
    return instance({
      document: carousel,
      overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], baseSlideIds: ["p1", "p2"], slideIds: ["s1", "s2"] },
      baseRevision: { document: carousel, manifest: { schemaVersion: 2, slideIds: ["p1", "p2"], slides: [buildManifest(PAGE).manifest, buildManifest(PAGE).manifest] } },
    });
  };

  it("repro A: a carousel post (3 slides) on a single template is refused, not silently reduced to Slide 1", async () => {
    h.post = post(three, {}, "carousel");
    const res = await gen();
    expect([res.statusCode, code(res)]).toEqual([422, "FORMAT_MISMATCH"]);
    expect((res.json() as { error: string }).error).toMatch(/carousel.*single image/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("repro B: a single post (3 saved slides) on a carousel template is refused", async () => {
    h.design = carouselDesign();
    h.post = post(three, {}, "single");
    expect([(await gen()).statusCode, code(await gen())]).toEqual([422, "FORMAT_MISMATCH"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a single post with saved extra slides uses only Slide 1", async () => {
    h.post = post(three, {}, "single");
    const res = await gen({ variants: 1 });
    expect(res.statusCode).toBe(200);
    const out = res.json() as any;
    expect(out.variants[0].slides).toHaveLength(1);
    expect(out.variants[0].slides[0].fields.headline.value).toBe("A");
    expect(out.copywriting.slides).toHaveLength(3); // the saved Copywriting itself is untouched (the version covers it)
  });

  it("a missing or invalid post format is refused, never defaulted", async () => {
    for (const format of [undefined, null, "", "Carousel", "video", 2]) {
      h.post = post(copy({ headline: "Hello" }), {}, format);
      const res = await gen();
      expect([res.statusCode, code(res)], String(format)).toEqual([422, "POST_FORMAT_INVALID"]);
    }
  });

  it("a carousel post on a carousel template of the same number of pages works", async () => {
    h.design = carouselDesign();
    h.post = post(copy({ headline: "One" }, { headline: "Two" }), {}, "carousel");
    const res = await gen({ variants: 1 });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as any).variants[0].slides).toHaveLength(2);
  });
});

describe("POST /ai/generate-design: text that cannot be stored", () => {
  const bad = ["bad\u0000text", "lone\uD800surrogate", "lone\uDC00surrogate"];
  it("refuses a model answer holding NUL or a lone surrogate (rewrite, and a shortened over-limit field), and keeps well-formed emoji", async () => {
    for (const text of bad) {
      fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: text })] }]));
      const res = await gen({ copyMode: "rewrite", variants: 1 });
      expect([res.statusCode, code(res)], JSON.stringify(text)).toEqual([502, "AI_INVALID_RESPONSE"]);
      expect(res.body).not.toContain("surrogate");
    }
    h.post = post(copy({ headline: LONG }));
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: "short\u0000" })] }, { slides: [slide({ headline: "fine" })] }]));
    expect(code(await gen())).toBe("AI_INVALID_RESPONSE"); // no partial: the other variant is not returned either
    // an unusable value in a field that would be kept as written is still a broken answer
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: "Hello", body: "x\u0000" })] }]));
    expect(code(await gen({ copyMode: "rewrite", variants: 1 }))).toBe("AI_INVALID_RESPONSE");
    fetchMock.mockResolvedValue(ok([{ slides: [slide({ headline: "Hi 👋" })] }]));
    expect((await gen({ copyMode: "rewrite", variants: 1 })).statusCode).toBe(200);
  });
});
