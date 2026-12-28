// Marketing AI context on POST /ai/generate-text and /ai/generate-image: the server decides (never the client), before any
// brand lookup or provider call. Real role helpers; prisma and the providers are fakes, nothing is written or sent anywhere.
import { tmpdir } from "node:os";
import Fastify, { type FastifyInstance } from "fastify";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  membership: { role: "member", workspace: { _count: { members: 1 } } } as unknown,
  design: null as unknown,
  job: null as unknown,
  failDb: false,
  brand: vi.fn(),
  designFind: vi.fn(),
  jobFind: vi.fn(),
}));

vi.mock("../lib/prisma.js", () => ({
  prisma: {
    workspaceMember: { findUnique: vi.fn(async () => { if (h.failDb) throw new Error("db down"); return h.membership; }) },
    design: { findFirst: h.designFind },
    postJob: { findFirst: h.jobFind },
    workspace: { findUnique: h.brand },
    designAsset: { create: vi.fn() },
  },
}));
vi.mock("../lib/auth/withAuth.js", async (orig) => ({
  ...(await orig<typeof import("../lib/auth/withAuth.js")>()),
  withAuth: async () => {},
  getUser: () => ({ id: "u1" }),
  getWorkspaceId: () => "ws-1",
  getWorkspaceRole: async () => "member",
}));
vi.mock("@anthropic-ai/sdk", () => ({ default: class {} }));

import { LocalDiskStorage, type StorageAdapter } from "../lib/storage.js";
import type { ImageProvider } from "../lib/ai/imageProvider.js";
import { aiRoutes } from "./ai.js";
import { aiImageRoutes } from "./aiImage.js";

const MK = { instanceId: "inst-1", postId: "post-1", title: "Spring sale", caption: "Fresh deals" };
const sel = { layerId: "l1", start: 0, end: 5, originalText: "Hello world", selectedText: "Hello", beforeText: "", afterText: " world" };
const TEXT = { prompt: "Write a headline", type: "headline", tone: "friendly", length: "short" };
const IMG = { prompt: "A red fox", style: "Photo", aspectRatio: "1:1" };
const FORBIDDEN = { error: "AI context from this post isn't available for this design.", code: "MARKETING_CONTEXT_FORBIDDEN" };
const jobOf = (over: Record<string, unknown> = {}) => ({ status: "draft", approvalStatus: null, userId: "u1", content: JSON.stringify({ canvasInstanceId: "inst-1" }), ...over });

let app: FastifyInstance;
let imgApp: FastifyInstance;
let fetchMock: ReturnType<typeof vi.fn>;
let generate: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  app = Fastify();
  await app.register(aiRoutes);
  await app.ready();
  imgApp = Fastify();
  await imgApp.register(aiImageRoutes, { storage: new LocalDiskStorage(tmpdir()) as StorageAdapter, createProvider: () => ({ generate: (...a: unknown[]) => generate(...a) }) as ImageProvider });
  await imgApp.ready();
});
afterAll(async () => {
  await app.close();
  await imgApp.close();
});
beforeEach(async () => {
  h.membership = { role: "member", workspace: { _count: { members: 1 } } };
  h.failDb = false;
  h.brand.mockReset().mockResolvedValue({ name: "Acme" });
  h.designFind.mockReset().mockResolvedValue({ id: "inst-1" });
  h.jobFind.mockReset().mockResolvedValue(jobOf());
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"suggestions":["One","Two","Three"]}' } }] }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  Object.assign(process.env, { AI_GENERATION_ENABLED: "true", AI_PROTOCOL: "openai-compatible", AI_API_BASE_URL: "https://api.example.test/v1", AI_API_KEY: "sk-secret", AI_MODEL: "m" });
  Object.assign(process.env, { AI_IMAGE_GENERATION_ENABLED: "true", AI_IMAGE_PROVIDER: "mock", AI_IMAGE_API_BASE_URL: "https://img.example.test/v1", AI_IMAGE_API_KEY: "sk-img", AI_IMAGE_MODEL: "im" });
  const images = await Promise.all([10, 70, 130, 190].map((r) => sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 0, b: 0 } } }).png().toBuffer()));
  generate = vi.fn(async () => ({ images }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of Object.keys(process.env)) if (k.startsWith("AI_")) delete process.env[k];
});

const text = (context?: unknown) => app.inject({ method: "POST", url: "/ai/generate-text", payload: { ...TEXT, ...(context ? { context } : {}) } as object });
const image = (context?: unknown, prompt?: string) => imgApp.inject({ method: "POST", url: "/ai/generate-image", payload: { ...IMG, ...(prompt ? { prompt } : {}), ...(context ? { context } : {}) } as object });
const providerBody = () => JSON.parse(String((fetchMock.mock.calls[0]![1] as { body: string }).body)) as { messages: Array<{ role: string; content: string }> };

describe.each([
  ["text", text, () => fetchMock],
  ["image", image, () => generate],
] as const)("%s route: authorization", (_name, call, provider) => {
  const ctx = (marketing: unknown) => (_name === "text" ? { marketing } : { marketing });

  it("allows an own active instance of a Marketing person, with and without a post", async () => {
    expect((await call(ctx(MK))).statusCode).toBe(200);
    expect((await call(ctx({ instanceId: "inst-1" }))).statusCode).toBe(200);
    expect(h.designFind).toHaveBeenCalledWith({ where: { id: "inst-1", workspaceId: "ws-1", kind: "instance", createdByUserId: "u1", archivedAt: null }, select: { id: true } });
  });

  it("allows a solo owner (no Marketing in the workspace)", async () => {
    h.membership = { role: "owner", workspace: { _count: { members: 0 } } };
    expect((await call(ctx(MK))).statusCode).toBe(200);
  });

  it.each([
    ["an approver in team mode", () => { h.membership = { role: "owner", workspace: { _count: { members: 1 } } }; }],
    ["a designer", () => { h.membership = { role: "designer", workspace: { _count: { members: 1 } } }; }],
    ["a non-member", () => { h.membership = null; }],
    ["a missing / foreign / archived / not-own instance", () => { h.designFind.mockResolvedValue(null); }],
    ["a post that does not exist in the workspace", () => { h.jobFind.mockResolvedValue(null); }],
    ["a post linked to another instance", () => { h.jobFind.mockResolvedValue(jobOf({ content: JSON.stringify({ canvasInstanceId: "inst-2" }) })); }],
    ["a post linked to a padded instance id", () => { h.jobFind.mockResolvedValue(jobOf({ content: JSON.stringify({ canvasInstanceId: "inst-1 " }) })); }],
    ["a post with no link", () => { h.jobFind.mockResolvedValue(jobOf({ content: "{}" })); }],
    ["a post with broken content", () => { h.jobFind.mockResolvedValue(jobOf({ content: "{nope" })); }],
    ["a designer's role on another person's draft", () => { h.membership = { role: "designer", workspace: { _count: { members: 0 } } }; h.jobFind.mockResolvedValue(jobOf({ userId: "other" })); }],
    ["a database error (fails closed)", () => { h.failDb = true; }],
  ])("403 for %s, before the provider and the brand lookup", async (_n, arrange) => {
    arrange();
    const res = await call(ctx(MK));
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(FORBIDDEN);
    expect(provider()).not.toHaveBeenCalled();
    expect(h.brand).not.toHaveBeenCalled();
  });

  it("scopes the post lookup to the workspace", async () => {
    await call(ctx(MK));
    expect(h.jobFind).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "post-1", workspaceId: "ws-1" } }));
  });

  it("400 for malformed context, never echoing the value", async () => {
    const res = await call(ctx({ instanceId: "inst-1", title: "x".repeat(300) + "SECRET" }));
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("SECRET");
    expect(provider()).not.toHaveBeenCalled();
  });

  it("does no extra checks without context", async () => {
    expect((await call()).statusCode).toBe(200);
    expect(h.designFind).not.toHaveBeenCalled();
    expect(h.jobFind).not.toHaveBeenCalled();
  });
});

describe("text route: provider input", () => {
  it("sends the post's words as supporting data after the request", async () => {
    await text({ marketing: MK });
    const user = providerBody().messages.find((m) => m.role === "user")!.content;
    expect(user.indexOf("Request:")).toBeLessThan(user.indexOf("Post title"));
    expect(user).toContain('Post title: "Spring sale"');
    expect(user).not.toContain("inst-1");
  });
  it("is unchanged without marketing context (legacy post still accepted)", async () => {
    await text({ post: { platform: "linkedin", caption: "old caption" } });
    const user = providerBody().messages.find((m) => m.role === "user")!.content;
    expect(user).toContain("Post caption: old caption");
    expect(h.designFind).not.toHaveBeenCalled();
  });
  it("legacy context.post is Marketing data too: a content editor (Marketing, or a solo owner) is allowed, with no instance needed", async () => {
    expect((await text({ post: { caption: "c" } })).statusCode).toBe(200);
    h.membership = { role: "owner", workspace: { _count: { members: 0 } } };
    expect((await text({ post: { caption: "c" } })).statusCode).toBe(200);
  });
  it.each([
    ["a designer", () => { h.membership = { role: "designer", workspace: { _count: { members: 1 } } }; }],
    ["an approver in team mode", () => { h.membership = { role: "admin", workspace: { _count: { members: 1 } } }; }],
    ["a non-member", () => { h.membership = null; }],
    ["a database error (fails closed)", () => { h.failDb = true; }],
  ])("403 for legacy context.post from %s, before the brand lookup and the provider", async (_n, arrange) => {
    arrange();
    const res = await text({ designTitle: "Spring", post: { platform: "linkedin", caption: "secret caption" } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(FORBIDDEN);
    expect(res.body).not.toContain("secret caption");
    expect(h.brand).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("valid marketing wins over a legacy post (the post is not in the prompt); a designer sending both is still refused", async () => {
    await text({ marketing: MK, post: { caption: "old caption" } });
    expect(providerBody().messages.find((m) => m.role === "user")!.content).not.toContain("old caption");
    fetchMock.mockClear();
    h.membership = { role: "designer", workspace: { _count: { members: 1 } } };
    expect((await text({ marketing: MK, post: { caption: "old caption" } })).statusCode).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a context with no post, marketing or selection (just the design) needs no extra check", async () => {
    h.membership = { role: "designer", workspace: { _count: { members: 1 } } };
    expect((await text({ designTitle: "Spring" })).statusCode).toBe(200);
  });
  it("sends a selection to the provider once it is authorized", async () => {
    const res = await text({ marketing: MK, selectedLayer: { id: "l1", type: "text", text: "Hello world" }, selection: sel });
    expect(res.statusCode).toBe(200);
    const { messages } = providerBody();
    expect(messages.find((m) => m.role === "system")!.content).toMatch(/ONLY the selected portion/);
    expect(messages.find((m) => m.role === "user")!.content).toContain('Selected portion to replace: "Hello"');
  });
  it("403 for a selection without marketing context, no provider call", async () => {
    const res = await text({ selectedLayer: { id: "l1", type: "text" }, selection: sel });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual(FORBIDDEN);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("400 for an inconsistent selection", async () => {
    const res = await text({ marketing: MK, selection: { ...sel, selectedText: "Nope!" } });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("Nope!");
  });
});

describe("image route: provider input", () => {
  it("passes the explicit prompt exactly when there is no context", async () => {
    await image();
    expect(generate.mock.calls[0]![0]).toEqual({ prompt: "A red fox", style: "Photo", aspectRatio: "1:1" });
  });
  it("appends bounded background after the explicit prompt", async () => {
    await image({ marketing: MK });
    const input = generate.mock.calls[0]![0] as { prompt: string; style: string };
    expect(input.prompt.startsWith("A red fox\n\nPost context")).toBe(true);
    expect(input.prompt).toContain("Post title: Spring sale");
    expect(input.prompt).not.toContain("inst-1");
    expect(input.prompt.length).toBeLessThanOrEqual("A red fox".length + 600);
    expect(input.style).toBe("Photo");
  });
  it("sends the full image field set but never the design-copy / asset-notes links, within the budget", async () => {
    const all = { ...MK, cta: "Book now", pillar: "Promo", category: "Offer", format: "carousel", platforms: ["linkedin", "instagram"], designCopy: "https://copy.example/doc", assetNotes: "https://assets.example/logo" };
    await image({ marketing: all });
    // (the image schema only takes the post's own fields; the two link fields are accepted and then left out of the prompt)
    const p = (generate.mock.calls[0]![0] as { prompt: string }).prompt;
    for (const s of ["Post title: Spring sale", "Post description: Fresh deals", "Post CTA: Book now", "Pillar: Promo", "Category: Offer", "Format: Carousel", "Platforms: linkedin, instagram"]) expect(p).toContain(s);
    expect(p).not.toContain("https://");
    expect(p).not.toMatch(/Design copy|Asset notes/);
  });
  it("a 300-character prompt stays whole and the context is cut so prompt + context + Cloudflare's style suffix is under 2048", async () => {
    const prompt = "p".repeat(300);
    await image({ marketing: { ...MK, caption: "z".repeat(5000), title: "t".repeat(200) } }, prompt);
    const p = (generate.mock.calls[0]![0] as { prompt: string }).prompt;
    expect(p.startsWith(prompt + "\n\nPost context")).toBe(true);
    expect(p.length).toBeLessThanOrEqual(300 + 600);
    expect(p.length + 60).toBeLessThan(2048);
  });
  it("400 for a selection (an image has none)", async () => {
    expect((await image({ selection: sel })).statusCode).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });
});
