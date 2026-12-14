import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { prepareExtractedAsset } from "../lib/figNative/assets.js";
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
  plansById: {} as Record<string, unknown>,
  convertCalls: [] as string[],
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
  persistError: null as unknown,
  // Idempotency (lib/figNative/operations.js is mocked): what the claim answers, and what the route asked of it.
  claim: null as unknown,
  claimError: null as unknown,
  claimInput: null as unknown,
  completeCalls: [] as Array<{ operation: unknown; result: unknown }>,
  failCalls: [] as Array<{ operation: unknown; error: unknown }>,
  failError: null as unknown,
  prior: null as string | null,
  priorInput: null as unknown,
  designRow: null as unknown,
  // The session's preview store, as the real session module would hand it out.
  previewAssets: new Map() as Map<string, Promise<{ file: string; bytes: number } | null>>,
  previewDir: "",
  previewError: false,
  previewInput: null as unknown,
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

vi.mock("../lib/prisma.js", () => ({ prisma: { design: { findFirst: async () => h.designRow } } }));
vi.mock("../lib/figNative/operations.js", async (importOriginal) => ({
  // The fingerprint is the real one (pure); everything that reads or writes the table is a stand-in.
  importOperationFingerprint: ((await importOriginal()) as { importOperationFingerprint: unknown }).importOperationFingerprint,
  claimImportOperation: async (input: unknown) => {
    h.claimInput = input;
    if (h.claimError) throw h.claimError;
    return h.claim ?? { kind: "run", operation: { id: "op-1", attempt: 1 } };
  },
  completeImportOperation: async (_tx: unknown, operation: unknown, result: unknown) => {
    h.completeCalls.push({ operation, result });
  },
  failImportOperation: async (operation: unknown, error: unknown) => {
    h.failCalls.push({ operation, error });
    if (h.failError) throw h.failError;
  },
  priorImportedDesign: async (workspaceId: string, userId: string, importId: string) => {
    h.priorInput = { workspaceId, userId, importId };
    return h.prior;
  },
}));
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
    h.convertCalls.push(frameId);
    if (h.convertError) throw h.convertError;
    h.onConvert?.();
    // A multi-frame test gives each frame its own plan; every other test gets the default one.
    return h.plansById[frameId] ?? h.plan ?? plan;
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
  // Mirrors `live`: only the session's own id answers; everything else (foreign, unknown, expired) is the same 404.
  previewSession: (id: string, scope: unknown) => {
    h.previewInput = { id, scope };
    if (id !== "import-1" || h.previewError) throw new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired. Choose the file again.");
    return { previewAssets: h.previewAssets, dir: h.previewDir };
  },
  startFigNativeCleanup: () => {},
}));
vi.mock("../lib/figNative/persist.js", () => ({
  persistImportedDesign: async (input: unknown) => {
    h.persistInput = input;
    h.events.push("persist");
    await h.onPersist?.();
    if (h.persistError) throw h.persistError;
    const replace = (input as { replace?: { designId: string; version: number } }).replace;
    const saved = {
      designId: replace?.designId ?? "design-1",
      version: replace ? replace.version + 1 : 1,
      warnings: [{ code: "font-fallback", message: "Inter used instead of Brand Sans." }],
      warningSummary: { countByCode: { "font-fallback": 1 }, omittedWarnings: 0 },
      counts: plan.counts,
      assets: { saved: 0, failed: 0 },
      documentNodeCount: 1,
      slideIds: (input as { plans: unknown[] }).plans.length > 1 ? (input as { plans: unknown[] }).plans.map((_, i) => `slide-${i + 1}`) : [],
    };
    await (input as { record?: (tx: unknown, saved: unknown) => Promise<void> }).record?.({}, saved);
    return saved;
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

beforeEach(async () => {
  h.previewAssets = new Map();
  h.previewDir = await fs.mkdtemp(path.join(dir, "session-"));
  h.previewError = false;
  h.previewInput = null;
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
  h.plansById = {};
  h.convertCalls = [];
  h.events = [];
  h.rawReq = null;
  h.onConvert = null;
  h.onPersist = null;
  h.persistError = null;
  h.claim = null;
  h.claimError = null;
  h.claimInput = null;
  h.completeCalls = [];
  h.failCalls = [];
  h.failError = null;
  h.prior = null;
  h.priorInput = null;
  h.designRow = null;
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

  describe("replace and keepSession", () => {
    const convert = (payload: unknown) => app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: payload as never });

    it("a body of { frameIds } alone creates a design at version 1 and releases, exactly as before", async () => {
      const response = await convert({ frameIds: ["1:1"] });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ designId: "design-1", version: 1 });
      expect((h.persistInput as { replace?: unknown }).replace).toBeUndefined();
      expect(h.events).toEqual(["begin", "persist", "end", "release"]);
    });

    it("keepSession: false and an absent keepSession both release; only true keeps", async () => {
      await convert({ frameId: "1:1", keepSession: false });
      expect(h.events).toContain("release");
    });

    it("keepSession: true never releases, on success", async () => {
      const response = await convert({ frameIds: ["1:1"], keepSession: true });
      expect(response.statusCode, response.body).toBe(200);
      expect(h.events).toEqual(["begin", "persist", "end"]);
      expect(h.releaseInput).toBeNull();
    });

    it("keepSession: true never releases, on a refusal (a paint gate, a persist failure, a version conflict)", async () => {
      h.persistError = new FigNativeError("VERSION_CONFLICT", 409, "This design was changed somewhere else.");
      const conflict = await convert({ frameIds: ["1:1"], designId: "design-9", version: 3, keepSession: true });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toEqual({ error: "This design was changed somewhere else.", code: "VERSION_CONFLICT" });
      expect(h.events).toEqual(["begin", "persist", "end"]); // endFigPersist still ran

      h.events = [];
      h.convertError = new FigNativeError("FIG_FRAME_LIMIT", 422, "Too big.");
      expect((await convert({ frameIds: ["1:1"], keepSession: true })).statusCode).toBe(422);
      expect(h.events).toEqual([]);
      expect(h.releaseInput).toBeNull();
    });

    it("a refusal without keepSession still releases (the FigImportDialog contract)", async () => {
      h.persistError = new FigNativeError("DESIGN_LINKED", 409, "linked");
      const response = await convert({ frameIds: ["1:1"], designId: "design-9", version: 3 });
      expect(response.statusCode).toBe(409);
      expect(h.events).toEqual(["begin", "persist", "end", "release"]);
    });

    it("passes { designId, version } to persist and answers the new version with the same design id", async () => {
      const response = await convert({ frameIds: ["1:1"], designId: "design-9", version: 4 });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({ designId: "design-9", version: 5 });
      expect((h.persistInput as { replace: unknown }).replace).toEqual({ designId: "design-9", version: 4 });
    });

    it("answers each replace refusal with its own status and code", async () => {
      for (const [code, status] of [["DESIGN_NOT_FOUND", 404], ["DESIGN_LINKED", 409], ["DESIGN_PUBLISHED", 409]] as const) {
        h.persistError = new FigNativeError(code, status, "no");
        const response = await convert({ frameIds: ["1:1"], designId: "design-9", version: 4 });
        expect([response.statusCode, response.json().code]).toEqual([status, code]);
      }
    });

    const malformed: Array<[string, Record<string, unknown>]> = [
      ["a designId without a version", { designId: "design-9" }],
      ["a version without a designId", { version: 4 }],
      ["an empty designId", { designId: "", version: 4 }],
      ["a designId with a bad character", { designId: "bad id!", version: 4 }],
      ["a designId over 64 characters", { designId: "d".repeat(65), version: 4 }],
      ["a numeric designId", { designId: 7, version: 4 }],
      ["a version of 0", { designId: "design-9", version: 0 }],
      ["a negative version", { designId: "design-9", version: -1 }],
      ["a fractional version", { designId: "design-9", version: 1.5 }],
      ["a string version", { designId: "design-9", version: "4" }],
      ["a null version", { designId: "design-9", version: null }],
      ["a keepSession that is not a boolean", { keepSession: "true" }],
      ["a keepSession of 1", { keepSession: 1 }],
    ];
    for (const [label, extra] of malformed) {
      it(`answers 400 for ${label}, before the session is touched, and keeps it (even with keepSession: false)`, async () => {
        const response = await convert({ frameIds: ["1:1"], ...extra });
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe("INVALID_REQUEST");
        expect(h.events).toEqual([]);
        expect(h.convertCalls).toEqual([]);
        expect(h.releaseInput).toBeNull();
      });
    }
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

describe("POST /canvas/imports/:id/convert idempotency", () => {
  const convert = (payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: payload as object, headers });
  const SHA = /^[0-9a-f]{64}$/;

  it("replays the stored body without converting, persisting or releasing the session", async () => {
    h.claim = { kind: "replay", result: { designId: "design-7", version: 2, slides: [] } };
    const response = await convert({ frameIds: ["1:1"] }, { "idempotency-key": "retry-1" });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ designId: "design-7", version: 2, slides: [] });
    expect(h.convertCalls).toEqual([]);
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual([]);
    expect(h.releaseInput).toBeNull();
  });

  it("answers 409 IMPORT_IN_PROGRESS with Retry-After while the import is converting, and touches nothing", async () => {
    h.claim = { kind: "busy" };
    const response = await convert({ frameIds: ["1:1"] });
    expect(response.statusCode).toBe(409);
    expect(response.headers["retry-after"]).toBe("5");
    expect(response.json()).toEqual({ error: "This import is already being converted.", code: "IMPORT_IN_PROGRESS" });
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual([]);
    expect(h.releaseInput).toBeNull();
  });

  it("answers a key reused for a different request as 409 and leaves the session alone", async () => {
    h.claimError = new FigNativeError("IDEMPOTENCY_KEY_MISMATCH", 409, "This Idempotency-Key was already used for a different import request.");
    const response = await convert({ frameIds: ["1:1"] }, { "idempotency-key": "reused" });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("IDEMPOTENCY_KEY_MISMATCH");
    expect(h.convertCalls).toEqual([]);
    expect(h.releaseInput).toBeNull();
  });

  it("stores the exact answer through persist's record callback, in the same body the client gets", async () => {
    const response = await convert({ frameIds: ["1:1"] }, { "idempotency-key": "k-1" });
    expect(response.statusCode, response.body).toBe(200);
    expect(h.completeCalls).toHaveLength(1);
    expect(h.completeCalls[0].operation).toEqual({ id: "op-1", attempt: 1 });
    expect(h.completeCalls[0].result).toEqual(response.json());
    expect(response.json()).toMatchObject({
      designId: "design-1",
      version: 1,
      slides: [],
      frame: { id: "1:1" },
      frames: [{ id: "1:1", name: "Landing page" }],
      unsupported: [{ nodeType: "STAR" }],
      timings: { loadPageMs: 2, buildIrMs: 3, convertMs: 4 },
      warnings: [{ code: "font-fallback" }],
      assets: { saved: 0, failed: 0 },
    });
    expect(h.failCalls).toEqual([]);
  });

  it("marks the operation failed when persist fails, and still answers the refusal (even if the mark itself fails)", async () => {
    h.persistError = new FigNativeError("VERSION_CONFLICT", 409, "This design was changed somewhere else.");
    h.failError = new Error("db down");
    const response = await convert({ frameIds: ["1:1"], designId: "design-9", version: 3 });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("VERSION_CONFLICT");
    expect(h.failCalls).toEqual([{ operation: { id: "op-1", attempt: 1 }, error: { code: "VERSION_CONFLICT", status: 409, message: "This design was changed somewhere else." } }]);
    expect(h.completeCalls).toEqual([]);
    expect(h.events).toEqual(["begin", "persist", "end", "release"]);
  });

  it("marks the operation failed when a frame cannot be converted, so a retry can run again", async () => {
    h.convertError = new FigNativeError("FIG_FRAME_LIMIT", 422, "Too big.");
    await convert({ frameIds: ["1:1"] });
    expect(h.failCalls).toMatchObject([{ operation: { id: "op-1" }, error: { code: "FIG_FRAME_LIMIT", status: 422 } }]);
  });

  describe("the Idempotency-Key header", () => {
    for (const bad of ["bad key!", "x".repeat(101), "a/b", "é"]) {
      it(`refuses ${JSON.stringify(bad.slice(0, 12))} with 400 before the claim and the session`, async () => {
        const response = await convert({ frameIds: ["1:1"] }, { "idempotency-key": bad });
        expect(response.statusCode).toBe(400);
        expect(response.json().code).toBe("INVALID_REQUEST");
        expect(h.claimInput).toBeNull();
        expect(h.convertCalls).toEqual([]);
        expect(h.releaseInput).toBeNull();
      });
    }

    it("claims under a valid header key, with the server's own fingerprint stored beside it", async () => {
      await convert({ frameIds: ["2:1", "1:1"] }, { "idempotency-key": "6f1c2e0a-5b7d-4c1e-9a3f-0123456789ab" });
      expect(h.claimInput).toMatchObject({
        workspaceId: "ws-1",
        userId: "user-1",
        importId: "import-1",
        key: "6f1c2e0a-5b7d-4c1e-9a3f-0123456789ab",
        frameIds: ["2:1", "1:1"],
      });
      expect((h.claimInput as { fingerprint: string }).fingerprint).toMatch(SHA);
    });

    it("without a header the key IS the fingerprint, and it ignores frame order", async () => {
      h.plansById = { "1:1": plan, "2:1": plan };
      await convert({ frameIds: ["1:1", "2:1"] });
      const first = h.claimInput as { key: string; fingerprint: string };
      expect(first.key).toBe(first.fingerprint);
      expect(first.key).toMatch(SHA);
      await convert({ frameIds: ["2:1", "1:1"] });
      expect((h.claimInput as { key: string }).key).toBe(first.key);
      await convert({ frameIds: ["1:1"] });
      expect((h.claimInput as { key: string }).key).not.toBe(first.key);
    });

    it("puts an explicit replace target in the claim and the fingerprint", async () => {
      await convert({ frameIds: ["1:1"] });
      const without = (h.claimInput as { fingerprint: string }).fingerprint;
      await convert({ frameIds: ["1:1"], designId: "design-9", version: 3 });
      expect(h.claimInput).toMatchObject({ designId: "design-9", designVersion: 3 });
      expect((h.claimInput as { fingerprint: string }).fingerprint).not.toBe(without);
    });
  });

  describe("a new selection of an import that already made a design", () => {
    const prior = (over: Record<string, unknown> = {}) => {
      h.prior = "design-5";
      h.designRow = { version: 3, createdByUserId: "user-1", template: null, _count: { revisions: 0 }, ...over };
    };

    it("replaces that design at its current version instead of creating a second one", async () => {
      prior();
      const response = await convert({ frameIds: ["1:1"] });
      expect(response.statusCode, response.body).toBe(200);
      expect(h.priorInput).toEqual({ workspaceId: "ws-1", userId: "user-1", importId: "import-1" });
      expect((h.persistInput as { replace: unknown }).replace).toEqual({ designId: "design-5", version: 3 });
      expect(response.json()).toMatchObject({ designId: "design-5", version: 4 });
    });

    it("keeps an explicit replace as it is, without looking for a prior design", async () => {
      prior();
      await convert({ frameIds: ["1:1"], designId: "design-9", version: 7 });
      expect(h.priorInput).toBeNull();
      expect((h.persistInput as { replace: unknown }).replace).toEqual({ designId: "design-9", version: 7 });
    });

    it("creates a design when the prior one is gone, and when there was no prior operation", async () => {
      h.prior = "design-5";
      h.designRow = null;
      await convert({ frameIds: ["1:1"] });
      expect((h.persistInput as { replace?: unknown }).replace).toBeUndefined();
      h.prior = null;
      await convert({ frameIds: ["1:1"] });
      expect((h.persistInput as { replace?: unknown }).replace).toBeUndefined();
    });

    const refusals: Array<[string, Record<string, unknown>, number, string]> = [
      ["someone else made", { createdByUserId: "user-2" }, 404, "DESIGN_NOT_FOUND"],
      ["now linked to a template", { template: { id: "tpl-1" } }, 409, "DESIGN_LINKED"],
      ["now published", { _count: { revisions: 1 } }, 409, "DESIGN_PUBLISHED"],
    ];
    for (const [label, over, status, code] of refusals) {
      it(`refuses a prior design ${label} (${code}), marks the operation failed and persists nothing`, async () => {
        prior(over);
        const response = await convert({ frameIds: ["1:1"] });
        expect([response.statusCode, response.json().code]).toEqual([status, code]);
        expect(h.persistInput).toBeNull();
        expect(h.failCalls).toMatchObject([{ operation: { id: "op-1" }, error: { code, status } }]);
        expect(h.events).toEqual(["release"]);
      });
    }

    it("keeps the session on that refusal when the caller asked to", async () => {
      prior({ template: { id: "tpl-1" } });
      expect((await convert({ frameIds: ["1:1"], keepSession: true })).statusCode).toBe(409);
      expect(h.releaseInput).toBeNull();
      expect(h.failCalls).toHaveLength(1);
    });
  });
});

describe("POST /canvas/imports/:id/convert with frameIds (a carousel)", () => {
  const convert = (payload: unknown) => app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: payload as object });
  const framePlan = (id: string, over: Partial<ConversionPlan> = {}): ConversionPlan => ({
    ...plan,
    frame: { ...plan.frame, id, name: `Frame ${id}` },
    frameKind: "FRAME",
    pageId: "0:1",
    ...over,
  });
  const seed = (...ids: string[]) => {
    for (const id of ids) h.plansById[id] = framePlan(id);
  };

  it("converts the frames in request order, persists once as one deck, and releases once", async () => {
    seed("3:1", "1:1", "2:1");
    const response = await convert({ frameIds: ["3:1", "1:1", "2:1"] });
    expect(response.statusCode, response.body).toBe(200);
    expect(h.convertCalls).toEqual(["3:1", "1:1", "2:1"]);
    expect((h.persistInput as { plans: ConversionPlan[] }).plans.map((p) => p.frame.id)).toEqual(["3:1", "1:1", "2:1"]);
    expect(h.events).toEqual(["begin", "persist", "end", "release"]);
    const body = response.json();
    expect(body).toMatchObject({ designId: "design-1", frame: { id: "3:1" }, slides: ["slide-1", "slide-2", "slide-3"] });
    expect(body.frames).toEqual([
      { id: "3:1", name: "Frame 3:1", width: 100, height: 100, nodeCount: 1, textNodes: 0, imageNodes: 0, warningCount: 0 },
      { id: "1:1", name: "Frame 1:1", width: 100, height: 100, nodeCount: 1, textNodes: 0, imageNodes: 0, warningCount: 0 },
      { id: "2:1", name: "Frame 2:1", width: 100, height: 100, nodeCount: 1, textNodes: 0, imageNodes: 0, warningCount: 0 },
    ]);
    expect(body.unsupported).toHaveLength(3);
    expect(body.timings).toEqual({ loadPageMs: 6, buildIrMs: 9, convertMs: 12 });
  });

  it("treats one id in frameIds exactly like frameId (a v1 document, no slide ids)", async () => {
    const response = await convert({ frameIds: ["1:1"] });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().slides).toEqual([]);
    expect(response.json().frames).toHaveLength(1);
    expect((h.persistInput as { plans: unknown[] }).plans).toHaveLength(1);
  });

  it("refuses a duplicate id without converting anything or ending the session", async () => {
    const response = await convert({ frameIds: ["1:1", "2:1", "1:1"] });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("FRAME_NOT_IMPORTABLE");
    expect(h.convertCalls).toEqual([]);
  });

  it("refuses more than 20 frames", async () => {
    const response = await convert({ frameIds: Array.from({ length: 21 }, (_, i) => `${i}:1`) });
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("FRAME_NOT_IMPORTABLE");
    expect(h.convertCalls).toEqual([]);
  });

  it("refuses a malformed list as INVALID_REQUEST", async () => {
    for (const payload of [{ frameIds: [] }, { frameIds: "1:1" }, { frameIds: ["1:1", 2] }, { frameIds: ["1:1", "a b"] }, { frameId: "1:1", frameIds: ["1:1", "2:1"] }]) {
      const response = await convert(payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
      expect(response.json().code).toBe("INVALID_REQUEST");
    }
    expect(h.convertCalls).toEqual([]);
  });

  it("refuses a section or a component set, and creates nothing", async () => {
    seed("1:1");
    h.plansById["2:1"] = framePlan("2:1", { frameKind: "SECTION" });
    const response = await convert({ frameIds: ["1:1", "2:1"] });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "FRAME_NOT_IMPORTABLE" });
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual(["release"]);
    h.plansById["2:1"] = framePlan("2:1", { frameKind: "COMPONENT_SET" });
    expect((await convert({ frameIds: ["1:1", "2:1"] })).json().code).toBe("FRAME_NOT_IMPORTABLE");
  });

  it("refuses frames from more than one page", async () => {
    seed("1:1");
    h.plansById["2:1"] = framePlan("2:1", { pageId: "0:2" });
    const response = await convert({ frameIds: ["1:1", "2:1"] });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "FRAME_NOT_IMPORTABLE" });
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual(["release"]);
  });

  it("refuses frames of different sizes (after rounding) and names the odd one", async () => {
    seed("1:1");
    h.plansById["2:1"] = framePlan("2:1", { document: { ...plan.document, width: 100.4 } }); // rounds to 100: fine
    h.plansById["3:1"] = framePlan("3:1", { document: { ...plan.document, width: 200 } });
    const response = await convert({ frameIds: ["1:1", "2:1", "3:1"] });
    expect(response.statusCode).toBe(422);
    expect(response.json().code).toBe("FRAME_SIZE_MISMATCH");
    expect(response.json().error).toContain("Frame 3:1");
    expect(response.json().error).not.toContain("Frame 2:1");
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual(["release"]);
  });

  it("refuses several frames while deck writes are off, before converting, but still lets one frame through", async () => {
    process.env.CANVAS_DECK_WRITE = "0";
    try {
      seed("1:1", "2:1");
      const response = await convert({ frameIds: ["1:1", "2:1"] });
      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe("DECK_WRITE_DISABLED");
      expect(h.convertCalls).toEqual([]);
      expect(h.persistInput).toBeNull();
      expect(h.events).toEqual(["release"]);
      expect((await convert({ frameIds: ["1:1"] })).statusCode).toBe(200);
    } finally {
      delete process.env.CANVAS_DECK_WRITE;
    }
  });

  it("answers a deck that is too large as 422 DECK_TOO_LARGE and releases the session", async () => {
    seed("1:1", "2:1");
    h.onPersist = async () => {
      throw new FigNativeError("DECK_TOO_LARGE", 422, "Import fewer frames.");
    };
    const response = await convert({ frameIds: ["1:1", "2:1"] });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: "DECK_TOO_LARGE" });
    expect(h.events).toEqual(["begin", "persist", "end", "release"]);
  });

  it("runs the paint gate on a later frame, not only the first", async () => {
    delete process.env.CANVAS_PAINT_WRITE;
    seed("1:1");
    h.plansById["2:1"] = framePlan("2:1", {
      document: { ...plan.document, nodes: [{ ...plan.document.nodes[0], fills: [{ type: "solid", color: "#112233" }] } as never] },
    });
    const response = await convert({ frameIds: ["1:1", "2:1"] });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("PAINT_WRITE_DISABLED");
    expect(h.convertCalls).toEqual(["1:1", "2:1"]);
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual(["release"]);
  });

  it("stops between frames when the client leaves, persists nothing, and releases once", async () => {
    seed("1:1", "2:1", "3:1");
    h.onConvert = () => void h.rawReq?.emit("aborted");
    const response = await convert({ frameIds: ["1:1", "2:1", "3:1"] });
    expect(response.statusCode).toBe(499);
    expect(response.json().code).toBe("FIG_ABORTED");
    expect(h.convertCalls).toEqual(["1:1"]);
    expect(h.events).toEqual(["release"]);
  });

  it("stops with 504 IMPORT_TIMEOUT when the frames take too long, persisting nothing", async () => {
    seed("1:1", "2:1");
    let t = 1_000_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => t);
    h.onConvert = () => {
      t += 241_000;
    };
    try {
      const response = await convert({ frameIds: ["1:1", "2:1"] });
      expect(response.statusCode).toBe(504);
      expect(response.json().code).toBe("IMPORT_TIMEOUT");
      expect(h.convertCalls).toEqual(["1:1"]);
      expect(h.persistInput).toBeNull();
      expect(h.events).toEqual(["release"]);
    } finally {
      spy.mockRestore();
    }
  });

  it("releases the session once when a later frame fails to convert", async () => {
    seed("1:1");
    h.onConvert = () => {
      if (h.convertCalls.length === 1) h.convertError = new FigNativeError("FIG_FRAME_LIMIT", 422, "Too many nodes.");
    };
    const response = await convert({ frameIds: ["1:1", "2:1"] });
    expect(response.statusCode).toBe(422);
    expect(h.events).toEqual(["release"]);
  });
});

describe("POST /canvas/imports/:id/preview", () => {
  const preview = (payload: unknown) => app.inject({ method: "POST", url: "/canvas/imports/import-1/preview", payload: payload as object });
  const framePlan = (id: string, over: Partial<ConversionPlan> = {}): ConversionPlan => ({
    ...plan,
    frame: { ...plan.frame, id, name: `Frame ${id}` },
    frameKind: "FRAME",
    pageId: "0:1",
    ...over,
  });
  it("answers the deck art in request order (no raster, no data URL), persists nothing, and keeps the session for the real convert", async () => {
    const hash = "c".repeat(40);
    const imagePath = path.join(dir, "image.png");
    await fs.writeFile(imagePath, await (await import("sharp")).default({ create: { width: 8, height: 8, channels: 3, background: "#ff0000" } }).png().toBuffer());
    h.plansById["2:1"] = framePlan("2:1");
    h.plansById["1:1"] = framePlan("1:1", {
      assets: [{ hash, format: "png", width: 8, height: 8, bytes: 1, tempPath: imagePath, nodeIds: ["img_1"] }],
      document: {
        ...plan.document,
        nodes: [...plan.document.nodes, { ...plan.document.nodes[0], id: "img_1", name: "Photo", type: "image", imageHash: hash, fit: "cover" } as never],
      },
    });
    const response = await preview({ frameIds: ["2:1", "1:1"] });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    expect(Object.keys(body).sort()).toEqual(["art", "assets", "counts", "frameIds", "warnings"]);
    expect(body.assets).toEqual({ saved: 1, failed: 0 });
    expect(response.body).not.toContain('"previews"');
    expect(response.body).not.toContain("data:");
    expect(body.counts).toMatchObject({ convertedNodes: 3, unsupportedNodes: 2 });
    expect(body.warnings).toEqual([]);
    expect(h.convertCalls).toEqual(["2:1", "1:1"]);
    // nothing saved, session untouched
    expect(h.persistInput).toBeNull();
    expect(h.events).toEqual([]);
    expect(h.releaseInput).toBeNull();

    // the exact art convert would store (hash as the asset id), in slide order, with no inline images and no private paths
    expect(body.frameIds).toEqual(["2:1", "1:1"]);
    expect(body.art).toMatchObject({ schemaVersion: 2, format: "carousel", slideIds: ["slide-1", "slide-2"] });
    expect(body.art.slides[1].nodes[1]).toMatchObject({ type: "image", assetId: hash });
    expect(body.art.slides[1].nodes[1]).not.toHaveProperty("imageHash");
    expect(response.body).not.toContain("f3-");
    expect(response.body).not.toContain(imagePath);

    // the prepared image is served from the session, byte for byte what convert would upload
    const asset = await app.inject({ method: "GET", url: `/canvas/imports/import-1/assets/${hash}` });
    expect(asset.statusCode, asset.body).toBe(200);
    expect(asset.headers["content-type"]).toBe("image/png");
    expect(asset.headers["cache-control"]).toBe("private, no-store");
    expect(asset.headers["x-content-type-options"]).toBe("nosniff");
    expect(asset.headers["content-disposition"]).toBe("inline");
    expect(asset.headers.etag).toBeUndefined();
    const expected = (await prepareExtractedAsset((h.plansById["1:1"] as ConversionPlan).assets[0])).png;
    expect(createHash("sha256").update(asset.rawPayload).digest("hex")).toBe(createHash("sha256").update(expected).digest("hex"));
    expect(h.events).toEqual([]);
    expect(h.releaseInput).toBeNull();

    const real = await app.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameIds: ["2:1", "1:1"] } });
    expect(real.statusCode, real.body).toBe(200);
    expect(h.events).toEqual(["begin", "persist", "end", "release"]);
  });

  describe("session preview assets", () => {
    const hash = "e".repeat(40);
    const asset = (tempPath: string) => ({ hash, format: "png", width: 8, height: 8, bytes: 1, tempPath, nodeIds: ["img_1"] });
    const withImage = (tempPath: string) =>
      framePlan("1:1", {
        assets: [asset(tempPath)],
        document: { ...plan.document, nodes: [{ ...plan.document.nodes[0], id: "img_1", name: "Photo", type: "image", imageHash: hash, fit: "cover" } as never] },
      });
    const redPng = async () => (await import("sharp")).default({ create: { width: 8, height: 8, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const get = (id: string, h2: string) => app.inject({ method: "GET", url: `/canvas/imports/${id}/assets/${h2}` });

    it("a single frame answers the v1 document, and the asset route serves it only to the session's owner", async () => {
      const file = path.join(dir, "one.png");
      await fs.writeFile(file, await redPng());
      h.plansById["1:1"] = withImage(file);
      const body = (await preview({ frameIds: ["1:1"] })).json();
      expect(body.frameIds).toEqual(["1:1"]);
      expect(body.art).toMatchObject({ schemaVersion: 1, nodes: [{ assetId: hash }] });
      expect(body.art.slideIds).toBeUndefined(); // one frame is a document, not a deck
      expect(JSON.stringify(body)).not.toMatch(/"previews"|data:/);

      expect((await get("import-1", hash)).statusCode).toBe(200);
      expect((await get("import-1", "f".repeat(40))).statusCode).toBe(404); // a hash this session never prepared
      expect((await get("import-1", "..%2Fx")).statusCode).toBe(404); // not a hash at all
      expect((await get("import-1", "x".repeat(65))).statusCode).toBe(404);
      const other = await get("import-2", hash); // another import id
      expect(other.statusCode).toBe(404);
      expect(other.json()).toEqual({ error: "This import has expired. Choose the file again.", code: "FIG_NOT_FOUND" });
      h.previewError = true; // expired
      expect((await get("import-1", hash)).json()).toEqual(other.json());
      expect(h.releaseInput).toBeNull();
    });

    it("never serves a file the session did not prepare, and names no path in a refusal", async () => {
      const outside = path.join(dir, "secret.png");
      await fs.writeFile(outside, await redPng());
      const response = await get("import-1", "secret");
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain(dir);
    });

    it("prepares an image once for overlapping previews, and keeps no buffer: the entry points at a file in the session folder", async () => {
      const file = path.join(dir, "shared.png");
      await fs.writeFile(file, await redPng());
      h.plansById["1:1"] = withImage(file);
      const [a, b] = await Promise.all([preview({ frameIds: ["1:1"] }), preview({ frameIds: ["1:1"] })]);
      expect(a.statusCode).toBe(200);
      expect(b.statusCode).toBe(200);
      expect([...h.previewAssets.keys()]).toEqual([hash]);
      expect((await fs.readdir(h.previewDir)).filter((name) => name.endsWith(".preview"))).toHaveLength(1);
      const entry = await h.previewAssets.get(hash);
      expect(entry?.file).toMatch(/^[0-9a-f-]{36}\.preview$/);
    });

    it("a frame with no image answers assets { saved: 0, failed: 0 }", async () => {
      h.plansById["1:1"] = framePlan("1:1");
      const response = await preview({ frameIds: ["1:1"] });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json().assets).toEqual({ saved: 0, failed: 0 });
    });

    it("an image that cannot be prepared is left out with a warning and leaves no entry", async () => {
      h.plansById["1:1"] = withImage(path.join(dir, "missing.png"));
      const response = await preview({ frameIds: ["1:1"] });
      expect(response.statusCode).toBe(200);
      expect(response.json().warnings.map((w: { code: string }) => w.code)).toEqual(expect.arrayContaining(["image-store-failed", "image-missing-asset"]));
      expect(response.json().art.nodes).toEqual([]);
      expect(response.json().assets).toEqual({ saved: 0, failed: 1 });
      expect(h.previewAssets.size).toBe(0);
      expect((await get("import-1", hash)).statusCode).toBe(404);
    });

    it("a preview refused after its image was prepared leaves only the file its entry owns, and a failed image leaves none", async () => {
      const file = path.join(dir, "refused.png");
      await fs.writeFile(file, await redPng());
      const previews = async () => (await fs.readdir(h.previewDir)).filter((name) => name.endsWith(".preview"));
      const heavy = (id: string) =>
        framePlan(id, {
          assets: [asset(file)],
          document: {
            ...plan.document,
            nodes: [
              { ...plan.document.nodes[0], id: "img_1", name: "Photo", type: "image", imageHash: hash, fit: "cover" } as never,
              ...Array.from({ length: 16 }, (_, i) => ({
                id: `text_${i}`, name: `Text ${i}`, type: "text", parentId: null, x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true,
                permission: "protected", text: "x".repeat(5000), fontFamily: "Inter", fontSize: 24, fontStyle: "400", align: "left", lineHeight: 1.2, letterSpacing: 0,
              })) as never[],
            ],
          },
        });
      const ids = Array.from({ length: 12 }, (_, i) => `${i + 1}:1`);
      for (const id of ids) h.plansById[id] = heavy(id);
      const big = await preview({ frameIds: ids });
      expect(big.statusCode).toBe(422);
      expect(big.json().code).toBe("DECK_TOO_LARGE");
      // the refusal came after the image was prepared: its one file is the session's, named by its entry, and still served
      const entry = await h.previewAssets.get(hash);
      expect(await previews()).toEqual([entry?.file]);
      expect((await get("import-1", hash)).statusCode).toBe(200);
      expect(h.events).toEqual([]);
      expect(h.releaseInput).toBeNull();

      // an image that cannot be prepared leaves neither an entry nor a file
      h.previewAssets.clear();
      await fs.rm(path.join(h.previewDir, entry!.file));
      h.plansById["1:1"] = withImage(path.join(dir, "gone.png"));
      expect((await preview({ frameIds: ["1:1"] })).statusCode).toBe(200);
      expect(h.previewAssets.size).toBe(0);
      expect(await fs.readdir(h.previewDir)).toEqual([]);
    });

    it("refuses exactly when convert would: deck writes off, paint writes off, a deck over the cap", async () => {
      h.plansById["1:1"] = framePlan("1:1");
      h.plansById["2:1"] = framePlan("2:1");
      process.env.CANVAS_DECK_WRITE = "0";
      try {
        const response = await preview({ frameIds: ["1:1", "2:1"] });
        expect(response.statusCode).toBe(409);
        expect(response.json().code).toBe("DECK_WRITE_DISABLED");
        expect(h.convertCalls).toEqual([]);
        expect((await preview({ frameIds: ["1:1"] })).statusCode).toBe(200);
      } finally {
        delete process.env.CANVAS_DECK_WRITE;
      }

      delete process.env.CANVAS_PAINT_WRITE;
      h.plansById["1:1"] = framePlan("1:1", { document: { ...plan.document, nodes: [{ ...plan.document.nodes[0], fills: [{ type: "solid", color: "#112233" }] } as never] } });
      const paint = await preview({ frameIds: ["1:1"] });
      expect(paint.statusCode).toBe(409);
      expect(paint.json().code).toBe("PAINT_WRITE_DISABLED");
      process.env.CANVAS_PAINT_WRITE = "1";

      const heavy = (id: string) =>
        framePlan(id, {
          document: {
            ...plan.document,
            nodes: Array.from({ length: 16 }, (_, i) => ({
              id: `text_${i}`, name: `Text ${i}`, type: "text", parentId: null, x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1, visible: true,
              permission: "protected", text: "x".repeat(5000), fontFamily: "Inter", fontSize: 24, fontStyle: "400", align: "left", lineHeight: 1.2, letterSpacing: 0,
            })) as never,
          },
        });
      const ids = Array.from({ length: 12 }, (_, i) => `${i + 1}:1`);
      for (const id of ids) h.plansById[id] = heavy(id);
      const big = await preview({ frameIds: ids });
      expect(big.statusCode).toBe(422);
      expect(big.json().code).toBe("DECK_TOO_LARGE");
      expect(h.events).toEqual([]);
      expect(h.releaseInput).toBeNull();
    });

    it("refuses a non-designer and an unauthenticated request", async () => {
      h.role = "member";
      expect((await get("import-1", hash)).statusCode).toBe(403);
      h.role = "designer";
      h.authed = false;
      expect((await get("import-1", hash)).statusCode).toBe(401);
      expect(h.previewInput).toBeNull();
    });
  });

  it("labels a left-out image with its slide", async () => {
    h.plansById["1:1"] = framePlan("1:1");
    h.plansById["2:1"] = framePlan("2:1", {
      document: { ...plan.document, nodes: [{ ...plan.document.nodes[0], id: "img_1", name: "Photo", type: "image", imageHash: "d".repeat(40), fit: "cover" } as never] },
    });
    const body = (await preview({ frameIds: ["1:1", "2:1"] })).json();
    expect(body.warnings).toMatchObject([{ code: "image-missing-asset", message: expect.stringContaining("Slide 2: ") }]);
    expect(body.counts.warningCount).toBe(1);
  });

  it("refuses an empty, oversized, duplicate or malformed list without converting", async () => {
    expect((await preview({ frameIds: [] })).json().code).toBe("INVALID_REQUEST");
    expect((await preview({ frameIds: Array.from({ length: 21 }, (_, i) => `${i}:1`) })).json().code).toBe("FRAME_NOT_IMPORTABLE");
    expect((await preview({ frameIds: ["1:1", "1:1"] })).json().code).toBe("FRAME_NOT_IMPORTABLE");
    expect((await preview({ frameIds: ["a b"] })).json().code).toBe("INVALID_REQUEST");
    expect(h.convertCalls).toEqual([]);
    expect(h.releaseInput).toBeNull();
  });

  it("answers the same size error as convert and leaves the session alone", async () => {
    h.plansById["1:1"] = framePlan("1:1");
    h.plansById["3:1"] = framePlan("3:1", { document: { ...plan.document, width: 200 } });
    const response = await preview({ frameIds: ["1:1", "3:1"] });
    expect(response.statusCode).toBe(422);
    expect(response.json().code).toBe("FRAME_SIZE_MISMATCH");
    expect(response.json().error).toContain("Frame 3:1");
    expect(h.events).toEqual([]);
    expect(h.releaseInput).toBeNull();
  });

  it("returns the error when a later frame fails after an earlier one converted, and does not release", async () => {
    h.plansById["1:1"] = framePlan("1:1");
    h.onConvert = () => {
      if (h.convertCalls.length === 1) h.convertError = new FigNativeError("FIG_FRAME_LIMIT", 422, "Too many nodes.");
    };
    const response = await preview({ frameIds: ["1:1", "2:1"] });
    expect(response.statusCode).toBe(422);
    expect(response.json().code).toBe("FIG_FRAME_LIMIT");
    expect(h.events).toEqual([]);
    expect(h.persistInput).toBeNull();
  });

  it("stops with 504 IMPORT_TIMEOUT between frames, without releasing", async () => {
    h.plansById["1:1"] = framePlan("1:1");
    h.plansById["2:1"] = framePlan("2:1");
    let t = 1_000_000;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => t);
    h.onConvert = () => {
      t += 241_000;
    };
    try {
      const response = await preview({ frameIds: ["1:1", "2:1"] });
      expect(response.statusCode).toBe(504);
      expect(response.json().code).toBe("IMPORT_TIMEOUT");
      expect(h.convertCalls).toEqual(["1:1"]);
      expect(h.events).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("answers FIG_ABORTED when the client leaves, without releasing", async () => {
    h.plansById["1:1"] = framePlan("1:1");
    h.plansById["2:1"] = framePlan("2:1");
    h.onConvert = () => void h.rawReq?.emit("aborted");
    const response = await preview({ frameIds: ["1:1", "2:1"] });
    expect(response.statusCode).toBe(499);
    expect(response.json().code).toBe("FIG_ABORTED");
    expect(h.events).toEqual([]);
  });

  it("refuses a non-designer and an unauthenticated request", async () => {
    h.role = "member";
    expect((await preview({ frameIds: ["1:1"] })).statusCode).toBe(403);
    h.role = "designer";
    h.authed = false;
    expect((await preview({ frameIds: ["1:1"] })).statusCode).toBe(401);
    expect(h.convertCalls).toEqual([]);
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

describe("a failure behind a mapped refusal", () => {
  let logged: string[];
  let logApp: FastifyInstance;
  beforeAll(async () => {
    logged = [];
    logApp = Fastify({ logger: { level: "warn", stream: { write: (line: string) => void logged.push(line) } } });
    await logApp.register(multipart);
    await logApp.register(canvasRoutes, { storage: new LocalDiskStorage(path.join(dir, "uploads")), gate: false } as never);
    await logApp.ready();
  });
  afterAll(async () => {
    await logApp.close();
  });

  // A missing table (P2021) used to reach the log as FIG_CONVERT_FAILED alone, hiding the real cause.
  it("keeps the original error in the log when the claim throws, and still answers FIG_CONVERT_FAILED", async () => {
    logged.length = 0;
    h.claimError = Object.assign(new Error("The table public.CanvasImportOperation does not exist"), { code: "P2021" });
    const response = await logApp.inject({ method: "POST", url: "/canvas/imports/import-1/convert", payload: { frameIds: ["1:1"] } });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: "The Figma import failed. Try again.", code: "FIG_CONVERT_FAILED" });
    expect(h.convertCalls).toEqual([]);
    expect(h.persistInput).toBeNull();
    expect(h.failCalls).toEqual([]);

    const line = logged.find((entry) => entry.includes("Figma frame import claim refused"));
    expect(line, logged.join("\n")).toBeDefined();
    expect(JSON.parse(line as string)).toMatchObject({
      code: "FIG_CONVERT_FAILED",
      err: { code: "P2021", message: "The table public.CanvasImportOperation does not exist" },
    });
  });
});
