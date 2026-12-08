import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FigNativeError } from "../lib/figNative/types.js";
import type { ConversionPlan } from "../lib/figNative/types.js";
import { FigError } from "../lib/figImport/limits.js";

const h = vi.hoisted(() => ({
  authed: true,
  role: "designer" as string | null,
  openError: null as unknown,
  framesError: null as unknown,
  convertError: null as unknown,
  releaseError: null as unknown,
  heartbeatError: null as unknown,
  heartbeatInput: null as unknown,
  // A test replaces the conversion plan (null = the default one below).
  plan: null as unknown,
  openInput: null as unknown,
  framesInput: null as unknown,
  convertInput: null as unknown,
  persistInput: null as unknown,
  releaseInput: null as unknown,
  // Order of the session calls the convert route makes, and the raw request of the latest call (to simulate a client leaving).
  events: [] as string[],
  rawReq: null as { emit: (event: string) => boolean } | null,
  onConvert: null as (() => void) | null,
  onPersist: null as (() => Promise<void>) | null,
  opened: {
    importId: "import-1",
    fileName: "demo.fig",
    sizeBytes: 5,
    sha256: "a".repeat(64),
    pages: [{ id: "0:1", name: "Page 1" }],
    expiresAt: 1_700_000_120_000,
    hardExpiresAt: 1_700_001_800_000,
    timings: { sessionMs: 12, openMs: 30 },
  },
  frames: { page: { id: "0:1", name: "Page 1" }, frames: [], timings: { loadPageMs: 2, countMs: 1 } },
}));

vi.mock("../lib/prisma.js", () => ({ prisma: {} }));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async (_req: unknown, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (!h.authed) return reply.status(401).send({ error: "Unauthorized" });
  },
  getUser: () => ({ id: "user-1" }),
  getWorkspaceId: () => "ws-1",
  requireTemplateManagerRole: async () => (h.role === "designer" ? null : { error: "Design team only", code: "FORBIDDEN" }),
  requireContentEditorRole: async () => null,
}));
vi.mock("../lib/figNative/session.js", () => ({
  openFigImport: async (input: unknown) => {
    h.openInput = input;
    if (h.openError) throw h.openError;
    return h.opened;
  },
  listImportFrames: async (id: string, scope: unknown, pageId: string) => {
    h.framesInput = { id, scope, pageId };
    if (h.framesError) throw h.framesError;
    return h.frames;
  },
  convertImportFrame: async (id: string, scope: unknown, frameId: string) => {
    h.convertInput = { id, scope, frameId };
    if (h.convertError) throw h.convertError;
    h.onConvert?.();
    return h.plan ?? plan;
  },
  beginFigPersist: () => {
    h.events.push("begin");
  },
  endFigPersist: () => {
    h.events.push("end");
  },
  releaseFigImport: async (id: string, scope: unknown) => {
    h.events.push("release");
    h.releaseInput = { id, scope };
    if (h.releaseError) throw h.releaseError;
  },
  heartbeatFigImport: (id: string, scope: unknown) => {
    h.heartbeatInput = { id, scope };
    if (h.heartbeatError) throw h.heartbeatError;
    return { importId: id, expiresAt: 1_700_000_150_000, hardExpiresAt: 1_700_001_800_000 };
  },
  startFigNativeCleanup: () => {},
}));
vi.mock("../lib/figNative/persist.js", () => ({
  persistImportedDesign: async (input: unknown) => {
    h.persistInput = input;
    h.events.push("persist");
    await h.onPersist?.();
    return {
      designId: "design-1",
      warnings: [{ code: "font-fallback", message: "Inter used instead of Brand Sans." }],
      warningSummary: { countByCode: { "font-fallback": 1 }, omittedWarnings: 0 },
      counts: plan.counts,
      assets: { saved: 0, failed: 0 },
      documentNodeCount: 1,
    };
  },
}));

import { canvasRoutes } from "./canvas.js";
import { LocalDiskStorage } from "../lib/storage.js";

const plan: ConversionPlan = {
  frame: { id: "1:1", name: "Landing page", width: 100, height: 100, nodeCount: 1, textChars: 0 },
  document: {
    schemaVersion: 1,
    width: 100,
    height: 100,
    background: { color: "#FFFFFF" },
    nodes: [
      {
        id: "rect_1",
        name: "Card",
        type: "rect",
        parentId: null,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        rotation: 0,
        opacity: 1,
        visible: true,
        permission: "protected",
        fill: "#EEEEEE",
      },
    ],
    source: { kind: "fig", ref: "Landing page", importedAt: "2026-01-01T00:00:00.000Z" },
  },
  assets: [],
  warnings: [],
  warningSummary: { countByCode: {}, omittedWarnings: 0 },
  unsupported: [{ nodeId: "2:1", nodeName: "Star", nodeType: "STAR", reason: "unsupported-node", count: 1 }],
  counts: { sourceNodes: 2, convertedNodes: 1, unsupportedNodes: 1, textNodes: 0, imageNodes: 0, groupNodes: 0, maskNodes: 0, clippedContainers: 0, warningCount: 0 },
  timings: { loadPageMs: 2, buildIrMs: 3, convertMs: 4 },
  sha256: "b".repeat(64),
};

let dir: string;
let staging: string;
let previous: string | undefined;
let app: FastifyInstance;

function upload(filename = "demo.fig") {
  const boundary = "----nativeroutetest";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/x-figma\r\n\r\n`,
  );
  return {
    method: "POST" as const,
    url: "/canvas/imports",
    payload: Buffer.concat([head, Buffer.from("fake fig bytes"), Buffer.from(`\r\n--${boundary}--\r\n`)]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "fig-native-route-"));
  staging = path.join(dir, "staging");
  previous = process.env.FIG_IMPORT_STAGING_DIR;
  process.env.FIG_IMPORT_STAGING_DIR = staging;
  app = Fastify({ logger: false });
  app.addHook("onRequest", async (req) => {
    h.rawReq = req.raw;
  });
  await app.register(multipart);
  await app.register(canvasRoutes, { storage: new LocalDiskStorage(path.join(dir, "uploads")), gate: false } as never);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  if (previous === undefined) delete process.env.FIG_IMPORT_STAGING_DIR;
  else process.env.FIG_IMPORT_STAGING_DIR = previous;
  await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(() => {
  h.authed = true;
  h.role = "designer";
  h.openError = null;
  h.framesError = null;
  h.convertError = null;
  h.releaseError = null;
  h.openInput = null;
  h.framesInput = null;
  h.convertInput = null;
  h.persistInput = null;
  h.releaseInput = null;
  h.heartbeatError = null;
  h.heartbeatInput = null;
  h.plan = null;
  h.events = [];
  h.rawReq = null;
  h.onConvert = null;
  h.onPersist = null;
  // F4.3 paint writes are on by default here; the gate test unsets the flag for its own request.
  process.env.CANVAS_PAINT_WRITE = "1";
});

afterAll(() => {
  delete process.env.CANVAS_PAINT_WRITE;
});

describe("POST /canvas/imports", () => {
  it("opens the session for the signed-in designer and workspace", async () => {
    const response = await app.inject(upload());
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      importId: "import-1",
      pages: [{ id: "0:1", name: "Page 1" }],
      expiresAt: 1_700_000_120_000,
      hardExpiresAt: 1_700_001_800_000,
      timings: { sessionMs: 12, openMs: 30 },
    });
    // the route adds its own stage timings next to the session's
    const timings = response.json().timings as Record<string, unknown>;
    expect(timings.stagingMs).toBeTypeOf("number");
    expect(timings.totalMs).toBeTypeOf("number");
    expect(h.openInput).toMatchObject({ userId: "user-1", workspaceId: "ws-1", fileName: "demo.fig" });
    expect((h.openInput as { stagedPath: string }).stagedPath.endsWith(".fig")).toBe(true);
  });

  it("refuses an unauthenticated request", async () => {
    h.authed = false;
    expect((await app.inject(upload())).statusCode).toBe(401);
    expect(h.openInput).toBeNull();
  });

  it("refuses a non-designer", async () => {
    h.role = "member";
    expect((await app.inject(upload())).statusCode).toBe(403);
    expect(h.openInput).toBeNull();
  });

  it("refuses a non-.fig filename before staging", async () => {
    const response = await app.inject(upload("demo.zip"));
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("FIG_INVALID");
    expect(h.openInput).toBeNull();
  });

  it("answers 503 with Retry-After when an import already owns the slot", async () => {
    h.openError = new FigNativeError("FIG_BUSY", 503, "Another import is running.");
    const response = await app.inject(upload());
    expect(response.statusCode).toBe(503);
    expect(response.headers["retry-after"]).toBe("5");
    expect(response.json()).toMatchObject({ code: "FIG_BUSY" });
  });

  it("maps an upload timeout instead of reporting a generic failure", async () => {
    h.openError = new FigError("FIG_UPLOAD_TIMEOUT", 422);
    const response = await app.inject(upload());
    expect(response.statusCode).toBe(504);
    expect(response.json().code).toBe("FIG_TIMEOUT");
  });
});

describe("GET /canvas/imports/:id/pages/:pageId/frames", () => {
  it("lists frames for the session's owner", async () => {
    const response = await app.inject({ method: "GET", url: "/canvas/imports/import-1/pages/0:1/frames" });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ page: { id: "0:1" } });
    expect(h.framesInput).toEqual({ id: "import-1", scope: { userId: "user-1", workspaceId: "ws-1" }, pageId: "0:1" });
  });

  it("maps expiry to a plain 404", async () => {
    h.framesError = new FigNativeError("FIG_NOT_FOUND", 404, "Import not found.");
    const response = await app.inject({ method: "GET", url: "/canvas/imports/import-1/pages/0:1/frames" });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "Import not found.", code: "FIG_NOT_FOUND" });
  });

  it("maps a slow parser to 504", async () => {
    h.framesError = new FigNativeError("FIG_TIMEOUT", 504, "The import took too long.");
    expect((await app.inject({ method: "GET", url: "/canvas/imports/import-1/pages/0:1/frames" })).statusCode).toBe(504);
  });
});

describe("POST /canvas/imports/:id/convert", () => {
  it("persists the frame, returns the report, and releases the session", async () => {
    const response = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameId: "1:1" } });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      designId: "design-1",
      frame: { id: "1:1", name: "Landing page" },
      counts: { convertedNodes: 1, unsupportedNodes: 1 },
      unsupported: [{ nodeType: "STAR" }],
      assets: { saved: 0, failed: 0 },
    });
    expect(h.persistInput).toMatchObject({ workspaceId: "ws-1", userId: "user-1" });
    expect(h.releaseInput).toEqual({ id: "import-1", scope: { userId: "user-1", workspaceId: "ws-1" } });
    expect(response.body).not.toContain("tempPath");
    expect(response.body).not.toContain("private");
  });

  it("returns cap details and still releases the session", async () => {
    h.convertError = new FigNativeError("FIG_FRAME_LIMIT", 422, "The frame has 700 nodes; the limit is 500.", {
      nodeCount: 700,
      limit: 500,
      largest: [{ name: "Card", count: 400 }],
    });
    const response = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameId: "1:1" } });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: "FIG_FRAME_LIMIT", details: { nodeCount: 700, limit: 500 } });
    expect(h.releaseInput).not.toBeNull();
    expect(h.persistInput).toBeNull();
  });

  it("refuses a malformed body without ending the session", async () => {
    const response = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frame: "1:1" } });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("INVALID_REQUEST");
    expect(h.convertInput).toBeNull();
    expect(h.releaseInput).toBeNull();
  });

  it("refuses a converted frame that carries paint arrays when CANVAS_PAINT_WRITE is off, and creates nothing", async () => {
    delete process.env.CANVAS_PAINT_WRITE;
    h.plan = {
      ...plan,
      document: {
        ...plan.document,
        nodes: [{ ...plan.document.nodes[0], fills: [{ type: "solid", color: "#112233" }], blendMode: "multiply" as never }],
      },
    };
    const response = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameId: "1:1" } });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "PAINT_WRITE_DISABLED" });
    expect(h.persistInput).toBeNull(); // no Design row, no assets
    expect(h.releaseInput).not.toBeNull(); // the one-shot session still ends
  });

  it("persists nothing and releases the session when the client is gone before persistence", async () => {
    h.onConvert = () => void h.rawReq?.emit("aborted");
    const response = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameId: "1:1" } });
    expect(response.statusCode).toBe(499);
    expect(response.json()).toMatchObject({ code: "FIG_ABORTED" });
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual(["release"]);
  });

  it("lets persistence finish when the client leaves during it, and releases only afterwards", async () => {
    h.onPersist = async () => {
      h.rawReq?.emit("aborted");
    };
    const response = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameId: "1:1" } });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ designId: "design-1" });
    expect(h.events).toEqual(["begin", "persist", "end", "release"]);
  });

  it("ends the persisting guard and still releases when persistence throws", async () => {
    h.onPersist = async () => {
      throw new Error("design insert failed");
    };
    const response = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameId: "1:1" } });
    expect(response.statusCode).toBeGreaterThanOrEqual(500);
    expect(h.events).toEqual(["begin", "persist", "end", "release"]);
  });
});

describe("POST /canvas/imports/:id/heartbeat", () => {
  const beat = () => app.inject({ method: "POST", url: "/canvas/imports/import-1/heartbeat" });

  it("renews the lease for the session's owner and answers the new expiry", async () => {
    const response = await beat();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ importId: "import-1", expiresAt: 1_700_000_150_000, hardExpiresAt: 1_700_001_800_000 });
    expect(h.heartbeatInput).toEqual({ id: "import-1", scope: { userId: "user-1", workspaceId: "ws-1" } });
  });

  it("maps an unknown, foreign or expired id to the same plain 404", async () => {
    h.heartbeatError = new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired. Choose the file again.");
    const response = await beat();
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "This import has expired. Choose the file again.", code: "FIG_NOT_FOUND" });
  });

  it("refuses an unauthenticated request", async () => {
    h.authed = false;
    expect((await beat()).statusCode).toBe(401);
    expect(h.heartbeatInput).toBeNull();
  });

  it("refuses a non-designer", async () => {
    h.role = "member";
    expect((await beat()).statusCode).toBe(403);
    expect(h.heartbeatInput).toBeNull();
  });

  it("answers 404 for an oversized id without asking the session", async () => {
    const response = await app.inject({ method: "POST", url: `/canvas/imports/${"x".repeat(101)}/heartbeat` });
    expect(response.statusCode).toBe(404);
    expect(h.heartbeatInput).toBeNull();
  });
});

describe("DELETE /canvas/imports/:id", () => {
  it("releases the session and answers 204", async () => {
    const response = await app.inject({ method: "DELETE", url: "/canvas/imports/import-1" });
    expect(response.statusCode).toBe(204);
    expect(h.releaseInput).toEqual({ id: "import-1", scope: { userId: "user-1", workspaceId: "ws-1" } });
  });

  it("still answers 204 when cleanup fails, so another workspace learns nothing", async () => {
    h.releaseError = new Error("disk busy");
    const response = await app.inject({ method: "DELETE", url: "/canvas/imports/import-1" });
    expect(response.statusCode).toBe(204);
  });

  it("refuses a non-designer", async () => {
    h.role = "member";
    expect((await app.inject({ method: "DELETE", url: "/canvas/imports/import-1" })).statusCode).toBe(403);
    expect(h.releaseInput).toBeNull();
  });
});
