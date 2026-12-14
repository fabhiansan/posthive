import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Deflate } from "fflate";
import { parseSchema } from "kiwi-schema";
import { MINIMAL_SCHEMA, canvasFromRaw, openFigCanvas, patchCentralUncompressedSize, patchEntryCount, prefixedZip, zerosDeflate, zipFig, zstdDeflatePolyglot } from "../../test/figImportFixtures.js";

const h = vi.hoisted(() => ({ authed: true, role: "designer" as string | null, user: "user-1", ws: "ws-1" }));
vi.mock("../lib/prisma.js", () => ({ prisma: {} }));
// The DB-backed idempotency record is covered by operations.test.ts; here the convert route only needs it to let the call through.
vi.mock("../lib/figNative/operations.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/figNative/operations.js")>()),
  claimImportOperation: async () => ({ kind: "run", operation: { id: "op-test", attempt: 1 } }),
  failImportOperation: async () => undefined,
  priorImportedDesign: async () => null,
}));
vi.mock("../lib/auth/withAuth.js", () => ({
  withAuth: async (_req: unknown, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
    if (!h.authed) return reply.status(401).send({ error: "Unauthorized" });
  },
  getUser: () => ({ id: h.user }),
  getWorkspaceId: () => h.ws,
  requireTemplateManagerRole: async () => h.role === "designer" ? null : { error: "Design team only", code: "FORBIDDEN" },
  requireContentEditorRole: async () => null,
}));

import { canvasRoutes } from "./canvas.js";
import { LocalDiskStorage } from "../lib/storage.js";
import { tryAcquireFigSlot } from "../lib/figImport/inspect.js";
import { __resetFigNativeForTests } from "../lib/figNative/session.js";

let dir: string;
let staging: string;
let previous: string | undefined;
let app: FastifyInstance;
const valid = zipFig({ "canvas.fig": openFigCanvas() });

const BOUNDARY = "----figimporttest";
const partHead = (filename: string) => Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/x-figma\r\n\r\n`);
const partTail = Buffer.from(`\r\n--${BOUNDARY}--\r\n`);
const multipartHeaders = { "content-type": `multipart/form-data; boundary=${BOUNDARY}` };

function upload(bytes: Uint8Array, filename = "sample.fig", url = "/canvas/imports/inspect") {
  return { method: "POST" as const, url, payload: Buffer.concat([partHead(filename), bytes, partTail]), headers: multipartHeaders };
}

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "fig-route-"));
  staging = path.join(dir, "staging");
  previous = process.env.FIG_IMPORT_STAGING_DIR;
  process.env.FIG_IMPORT_STAGING_DIR = staging;
  app = Fastify({ logger: false });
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
beforeEach(() => { h.authed = true; h.role = "designer"; h.user = "user-1"; h.ws = "ws-1"; });
afterEach(async () => { await __resetFigNativeForTests(); });

describe("POST /canvas/imports/inspect", () => {
  it("authenticates, parses in the worker and removes private staging", async () => {
    const response = await app.inject(upload(valid));
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ nodeCount: 4, metrics: { decoder: { invocations: expect.any(Number) } } });
    expect(response.body).not.toContain("PRIVATE TEXT MUST NOT ESCAPE");
    expect(await fs.readdir(staging)).toEqual([]);
  }, 30_000);

  it("refuses an unauthenticated request", async () => {
    h.authed = false;
    expect((await app.inject(upload(valid))).statusCode).toBe(401);
  });

  it("refuses a non-designer", async () => {
    h.role = "member";
    expect((await app.inject(upload(valid))).statusCode).toBe(403);
  });

  it("refuses a non-.fig filename", async () => {
    const response = await app.inject(upload(valid, "sample.zip"));
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("FIG_INVALID");
  });

  it("returns a sanitised invalid-file error", async () => {
    const response = await app.inject(upload(Buffer.from("not a zip")));
    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({ error: "The file is not a valid supported .fig archive.", code: "FIG_INVALID" });
    expect(response.body).not.toContain("stack");
  }, 30_000);

  it("answers 503 with Retry-After while the global slot is held", async () => {
    const release = tryAcquireFigSlot();
    expect(release).not.toBeNull();
    try {
      const response = await app.inject(upload(valid));
      expect(response.statusCode).toBe(503);
      expect(response.headers["retry-after"]).toBe("5");
      expect(response.json().code).toBe("FIG_BUSY");
    } finally {
      release!();
    }
  });

  it("refuses a multipart request with no file", async () => {
    const response = await app.inject({ method: "POST", url: "/canvas/imports/inspect", payload: "--x--\r\n", headers: { "content-type": "multipart/form-data; boundary=x" } });
    expect(response.statusCode).toBe(400);
  });
});

// ---- F6 hardening: hostile uploads, authorization, log privacy and cleanup, through the real routes, parser worker and session ----

const ERROR_CODES = ["FIG_INVALID", "FIG_LIMIT", "FIG_TOO_LARGE", "FIG_UNSUPPORTED"];

/** A refusal is { error, code } (the native route may add a small string-only `details`), with no path, id or stack in it. */
function expectCleanRefusal(response: { statusCode: number; body: string; json: () => unknown }, status: number, code: string) {
  expect(response.statusCode, response.body).toBe(status);
  expect(ERROR_CODES).toContain(code);
  const body = response.json() as { error: unknown; code: unknown; details?: Record<string, unknown> };
  expect(Object.keys(body).every((key) => ["code", "details", "error"].includes(key))).toBe(true);
  expect(body.code).toBe(code);
  expect(body.error).toEqual(expect.any(String));
  if (body.details) expect(Object.values(body.details).every((value) => typeof value === "string" && value.length < 100)).toBe(true);
  for (const needle of [dir, path.basename(dir), staging, os.tmpdir(), "f3-", "node_modules", "node:internal", "PRIVATE"]) {
    expect(response.body, needle).not.toContain(needle);
  }
  expect(response.body).not.toMatch(/\bat .+\(.+:\d+:\d+\)|\.[cm]?[jt]s:\d+|stack|[0-9a-f]{8}-[0-9a-f]{4}-/i);
}

// A refusal is sent before the route's `finally` has removed the staged file / ended the session, so wait for the cleanup.
async function eventually(check: () => void | Promise<void>, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}
const noStagingLeft = () => eventually(async () => expect(await fs.readdir(staging)).toEqual([]));
const slotIsFree = () =>
  eventually(() => {
    const release = tryAcquireFigSlot();
    expect(release, "the inspect slot must be free").not.toBeNull();
    release!();
  });
// The import scope (user + workspace) holds no leftover claim or session: a fresh open succeeds (then ends).
const scopeIsFree = () =>
  eventually(async () => {
    const response = await app.inject(upload(valid, "sample.fig", "/canvas/imports"));
    expect(response.statusCode, response.body).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/canvas/imports/${response.json().importId}` })).statusCode).toBe(204);
    await noStagingLeft();
  });

const entry = (name: string) => zipFig({ "canvas.fig": openFigCanvas(), [name]: new Uint8Array([1]) });
const NOT_A_CANVAS = () => zipFig({ "canvas.fig": Buffer.from("PRIVATE raw fig content, not a canvas") });
// A real canvas container whose message chunk is a small deflate stream of 64 MB of zeros: the cap must stop it at 16 MB.
const DEFLATE_BOMB = () => {
  const parts: Uint8Array[] = [];
  const deflate = new Deflate({ level: 9 }, (chunk) => void parts.push(chunk));
  const zeros = new Uint8Array(1 << 20);
  for (let i = 0; i < 64; i++) deflate.push(zeros, i === 63);
  return zipFig({ "canvas.fig": canvasFromRaw(parseSchema(MINIMAL_SCHEMA), new Uint8Array(), { messageBytes: Buffer.concat(parts) }) });
};
// The schema chunk starts with the zstd magic and passes the zstd check, but is a 41.9 MB deflate bomb read as deflate (the parser's own reading).
const ZSTD_SCHEMA_BOMB = () => zipFig({ "canvas.fig": canvasFromRaw(parseSchema(MINIMAL_SCHEMA), new Uint8Array(), { schemaBytes: zstdDeflatePolyglot(), messageBytes: zerosDeflate(16) }) });
// A raw fig-kiwi canvas with a 41.9 MB message bomb, then a valid ZIP whose offsets are shifted by the prefix: the parser would take the raw path.
const RAW_CANVAS_ZIP_POLYGLOT = () => {
  const prefix = canvasFromRaw(parseSchema(MINIMAL_SCHEMA), new Uint8Array(), { messageBytes: zerosDeflate(41_900_000) });
  expect(Buffer.from(prefix.subarray(0, 8)).toString("latin1")).toBe("fig-kiwi");
  return prefixedZip(prefix, valid);
};

describe("hostile .fig uploads through the real import routes", () => {
  describe("POST /canvas/imports/inspect", () => {
    const hostile: Array<[string, () => Uint8Array, number, string]> = [
      ["an empty file", () => new Uint8Array(0), 422, "FIG_INVALID"],
      ["bytes that are not a ZIP", () => Buffer.alloc(4096, 7), 422, "FIG_INVALID"],
      ["a ZIP cut in half", () => valid.subarray(0, valid.length >> 1), 422, "FIG_INVALID"],
      ["a ZIP with its end record cut off", () => valid.subarray(0, valid.length - 10), 422, "FIG_INVALID"],
      ["an entry named ../escape", () => entry("../escape.bin"), 422, "FIG_INVALID"],
      ["an entry with an absolute path", () => entry("/abs/evil.bin"), 422, "FIG_INVALID"],
      ["an entry with a backslash traversal", () => entry("..\\evil.bin"), 422, "FIG_INVALID"],
      ["an entry with a drive letter", () => entry("C:/evil.bin"), 422, "FIG_INVALID"],
      ["a ZIP that claims more than 2,000 entries", () => patchEntryCount(valid, 2001), 422, "FIG_LIMIT"],
      ["a canvas.fig that claims more than its size cap", () => patchCentralUncompressedSize(valid, 193_000_000), 422, "FIG_LIMIT"],
      ["a canvas.fig that is not a Figma canvas", NOT_A_CANVAS, 422, "FIG_INVALID"],
      ["a canvas.fig whose schema is a zstd frame and a deflate bomb", ZSTD_SCHEMA_BOMB, 422, "FIG_LIMIT"],
      ["a raw canvas glued before a shifted valid ZIP", RAW_CANVAS_ZIP_POLYGLOT, 422, "FIG_INVALID"],
    ];
    for (const [label, bytes, status, code] of hostile) {
      it(`refuses ${label} with ${status} ${code} and leaves nothing behind`, async () => {
        expectCleanRefusal(await app.inject(upload(bytes())), status, code);
        await noStagingLeft();
        await slotIsFree();
      }, 30_000);
    }
  });

  describe("POST /canvas/imports", () => {
    // The native open applies the inspector's ZIP directory and canvas checks before the parser sees a byte.
    const hostile: Array<[string, () => Uint8Array, string]> = [
      ["an empty file", () => new Uint8Array(0), "FIG_INVALID"],
      ["bytes that are not a ZIP", () => Buffer.alloc(4096, 7), "FIG_INVALID"],
      ["a ZIP cut in half", () => valid.subarray(0, valid.length >> 1), "FIG_INVALID"],
      ["a canvas.fig that is not a Figma canvas", NOT_A_CANVAS, "FIG_INVALID"],
      ["an entry named ../escape", () => entry("../escape.bin"), "FIG_INVALID"],
      ["a ZIP that claims more than 2,000 entries", () => patchEntryCount(valid, 2001), "FIG_LIMIT"],
      ["a canvas.fig that claims more than its size cap", () => patchCentralUncompressedSize(valid, 193_000_000), "FIG_LIMIT"],
      ["a canvas.fig whose message is a deflate bomb", DEFLATE_BOMB, "FIG_LIMIT"],
      ["a canvas.fig whose schema is a zstd frame and a deflate bomb", ZSTD_SCHEMA_BOMB, "FIG_LIMIT"],
      ["a raw canvas glued before a shifted valid ZIP", RAW_CANVAS_ZIP_POLYGLOT, "FIG_INVALID"],
    ];
    for (const [label, bytes, code] of hostile) {
      it(`refuses ${label} with 422 ${code} and leaves no staged file or session`, async () => {
        expectCleanRefusal(await app.inject(upload(bytes(), "sample.fig", "/canvas/imports")), 422, code);
        await noStagingLeft();
        await scopeIsFree();
      }, 30_000);
    }
  });

  for (const route of ["/canvas/imports/inspect", "/canvas/imports"]) {
    describe(`an upload over 50 MB on ${route}`, () => {
      const oversized = () => {
        const chunk = Buffer.alloc(1_000_000);
        async function* body() {
          yield partHead("big.fig");
          for (let i = 0; i < 51; i++) yield chunk;
          yield partTail;
        }
        return { method: "POST" as const, url: route, payload: Readable.from(body(), { objectMode: false }), headers: multipartHeaders };
      };

      // multipart cuts the stream at exactly 50,000,000 bytes and only sets `file.truncated`; saveFigUpload turns that into a 413.
      it("is answered 413 FIG_TOO_LARGE, with no leak, and leaves nothing behind", async () => {
        expectCleanRefusal(await app.inject(oversized()), 413, "FIG_TOO_LARGE");
        await noStagingLeft();
        if (route === "/canvas/imports") await scopeIsFree();
        else await slotIsFree();
      }, 60_000);
    });
  }
});

describe("authorization of the import routes", () => {
  const open = async () => {
    const response = await app.inject(upload(valid, "sample.fig", "/canvas/imports"));
    expect(response.statusCode, response.body).toBe(200);
    return response.json().importId as string;
  };
  const hash = "a".repeat(40);
  const calls = (id: string) => [
    upload(valid),
    upload(valid, "sample.fig", "/canvas/imports"),
    { method: "GET" as const, url: `/canvas/imports/${id}/pages/0:1/frames` },
    { method: "POST" as const, url: `/canvas/imports/${id}/convert`, payload: { frameId: "7:2" } },
    { method: "POST" as const, url: `/canvas/imports/${id}/preview`, payload: { frameIds: ["7:2"] } },
    { method: "GET" as const, url: `/canvas/imports/${id}/assets/${hash}` },
    { method: "POST" as const, url: `/canvas/imports/${id}/heartbeat` },
    { method: "DELETE" as const, url: `/canvas/imports/${id}` },
  ];

  it("gives owner, admin and member the same designer-only refusal on every route, and touches nothing", async () => {
    const id = await open();
    const before = await fs.readdir(staging);
    for (const role of ["owner", "admin", "member"]) {
      h.role = role;
      for (const call of calls(id)) {
        const response = await app.inject(call);
        expect(response.statusCode, `${role} ${call.method} ${call.url}`).toBe(403);
        expect(response.json(), `${role} ${call.method} ${call.url}`).toEqual({ error: "Design team only", code: "FORBIDDEN" });
      }
    }
    h.role = "designer";
    expect(await fs.readdir(staging)).toEqual(before); // nothing staged by a refused upload, nothing released by a refused DELETE
    expect((await app.inject({ method: "POST", url: `/canvas/imports/${id}/heartbeat` })).statusCode).toBe(200);
  }, 60_000);

  it("refuses every route without a session", async () => {
    h.authed = false;
    for (const call of calls("x")) expect((await app.inject(call)).statusCode, `${call.method} ${call.url}`).toBe(401);
    await noStagingLeft();
  });

  it("gives another person or another workspace the same 404 as an unknown id, and leaves the session to its owner", async () => {
    const id = await open();
    const notFound = { error: "This import has expired. Choose the file again.", code: "FIG_NOT_FOUND" };
    expect((await app.inject({ method: "POST", url: "/canvas/imports/does-not-exist/heartbeat" })).json()).toEqual(notFound);
    for (const [user, workspace] of [["user-2", "ws-1"], ["user-1", "ws-2"]]) {
      h.user = user;
      h.ws = workspace;
      for (const call of calls(id).slice(2, 7)) {
        const response = await app.inject(call);
        expect(response.statusCode, `${user}/${workspace} ${call.method} ${call.url}`).toBe(404);
        expect(response.json(), `${user}/${workspace} ${call.url}`).toEqual(notFound);
        expect(response.body).not.toContain(id);
      }
      // a foreign DELETE answers 204 like any other and must not end the owner's session
      expect((await app.inject({ method: "DELETE", url: `/canvas/imports/${id}` })).statusCode).toBe(204);
      // another scope has its own session: its upload succeeds, is independent of the owner's, and is ended here
      const second = await app.inject(upload(valid, "sample.fig", "/canvas/imports"));
      expect(second.statusCode, second.body).toBe(200);
      const secondId = second.json().importId as string;
      expect(secondId).not.toBe(id);
      expect((await app.inject({ method: "POST", url: `/canvas/imports/${secondId}/heartbeat` })).statusCode).toBe(200);
      expect((await app.inject({ method: "DELETE", url: `/canvas/imports/${secondId}` })).statusCode).toBe(204);
      expect((await app.inject({ method: "POST", url: `/canvas/imports/${secondId}/heartbeat` })).statusCode).toBe(404);
    }
    h.user = "user-1";
    h.ws = "ws-1";
    expect((await app.inject({ method: "POST", url: `/canvas/imports/${id}/heartbeat` })).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/canvas/imports/${id}` })).statusCode).toBe(204);
    expect((await app.inject({ method: "POST", url: `/canvas/imports/${id}/heartbeat` })).statusCode).toBe(404);
    await noStagingLeft();
  }, 60_000);
});

describe("failed convert and preview keep the documented session contract", () => {
  const open = async () => {
    const response = await app.inject(upload(valid, "sample.fig", "/canvas/imports"));
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json();
    return { id: body.importId as string, page: body.pages[0].id as string };
  };
  const heartbeat = (id: string) => app.inject({ method: "POST", url: `/canvas/imports/${id}/heartbeat` });
  const sessionFiles = async () => {
    const names = await fs.readdir(staging);
    const dirs = names.filter((name) => name.startsWith("f3-"));
    const inside = (await Promise.all(dirs.map((name) => fs.readdir(path.join(staging, name))))).flat();
    return { fig: names.filter((name) => name.endsWith(".fig")), dirs, inside };
  };

  it("a refused preview leaves the session usable with one staged file and no .preview file", async () => {
    const { id, page } = await open();
    const frames = await app.inject({ method: "GET", url: `/canvas/imports/${id}/pages/${page}/frames` });
    expect(frames.statusCode, frames.body).toBe(200);
    const frameId = frames.json().frames[0].id as string;

    const refused = await app.inject({ method: "POST", url: `/canvas/imports/${id}/preview`, payload: { frameIds: ["999:999"] } });
    expect(refused.statusCode, refused.body).toBeGreaterThanOrEqual(400);
    expect(refused.statusCode).toBeLessThan(500);
    expect(refused.body).not.toContain(staging);
    expect((await heartbeat(id)).statusCode).toBe(200);
    let files = await sessionFiles();
    expect([files.fig.length, files.dirs.length, files.inside]).toEqual([1, 1, []]);

    const ok = await app.inject({ method: "POST", url: `/canvas/imports/${id}/preview`, payload: { frameIds: [frameId] } });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.body).not.toContain(staging);
    files = await sessionFiles();
    expect(files.inside).toEqual([]); // this file has no image, so a preview stores nothing
    expect((await heartbeat(id)).statusCode).toBe(200);

    expect((await app.inject({ method: "DELETE", url: `/canvas/imports/${id}` })).statusCode).toBe(204);
    await noStagingLeft();
    await scopeIsFree();
  }, 60_000);

  it("a refused convert with keepSession: true leaves the session usable; a malformed body leaves it usable too", async () => {
    const { id } = await open();
    const refused = await app.inject({ method: "POST", url: `/canvas/imports/${id}/convert`, payload: { frameIds: ["999:999"], keepSession: true } });
    expect(refused.statusCode, refused.body).toBeGreaterThanOrEqual(400);
    expect(refused.statusCode).toBeLessThan(500);
    expect((await heartbeat(id)).statusCode).toBe(200);
    const malformed = await app.inject({ method: "POST", url: `/canvas/imports/${id}/convert`, payload: { frameIds: ["999:999"], designId: "x" } });
    expect(malformed.statusCode).toBe(400);
    expect((await heartbeat(id)).statusCode).toBe(200);
    expect((await app.inject({ method: "DELETE", url: `/canvas/imports/${id}` })).statusCode).toBe(204);
    await noStagingLeft();
    await scopeIsFree();
  }, 60_000);

  it("a refused convert ends the session: nothing staged, scope free, the id is gone", async () => {
    const { id } = await open();
    const refused = await app.inject({ method: "POST", url: `/canvas/imports/${id}/convert`, payload: { frameId: "999:999" } });
    expect(refused.statusCode, refused.body).toBeGreaterThanOrEqual(400);
    expect(refused.statusCode).toBeLessThan(500);
    expect(refused.body).not.toContain(staging);
    await eventually(async () => expect((await heartbeat(id)).statusCode).toBe(404));
    await noStagingLeft();
    await scopeIsFree();
  }, 60_000);
});

describe("log privacy of a refused import", () => {
  let logged: string[];
  let logApp: FastifyInstance;
  beforeAll(async () => {
    logged = [];
    logApp = Fastify({ logger: { level: "trace", stream: { write: (line: string) => void logged.push(line) } } });
    await logApp.register(multipart);
    await logApp.register(canvasRoutes, { storage: new LocalDiskStorage(path.join(dir, "uploads")), gate: false } as never);
    await logApp.ready();
  });
  afterAll(async () => { await logApp.close(); });

  it("writes only the error code: no temp path, session id, image hash or .fig content", async () => {
    const hostileFiles = [entry("../PRIVATE_ENTRY_NAME.bin"), zipFig({ "canvas.fig": Buffer.from("PRIVATE_RAW_FIG_CONTENT ".repeat(40)) }), Buffer.from("PRIVATE_NOT_A_ZIP")];
    for (const route of ["/canvas/imports/inspect", "/canvas/imports"]) {
      for (const bytes of hostileFiles) expect((await logApp.inject(upload(bytes, "sample.fig", route))).statusCode).toBe(422);
    }
    // a successful open and a refused convert on top: the session id and the staged file must not reach the log either
    const opened = await logApp.inject(upload(valid, "sample.fig", "/canvas/imports"));
    expect(opened.statusCode, opened.body).toBe(200);
    const id = opened.json().importId as string;
    expect((await logApp.inject({ method: "POST", url: `/canvas/imports/${id}/convert`, payload: { frameId: "999:999" } })).statusCode).toBeGreaterThanOrEqual(400);

    // Fastify's own "incoming request" / "request completed" lines carry the caller's URL (which holds the id the caller sent); the routes' lines are what this checks.
    const own = logged.filter((line) => !/"msg":"(incoming request|request completed)"/.test(line)).join("");
    expect(own).toContain('"code":"FIG_INVALID"'); // the spy sees the refusals
    expect(logged.length).toBeGreaterThan(0);
    for (const needle of [staging, dir, os.tmpdir(), "f3-", id, "PRIVATE", ".fig", "../", "sample"]) {
      expect(own, needle).not.toContain(needle);
    }
    expect(own).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-|[0-9a-f]{40}/i);
  }, 120_000);
});
