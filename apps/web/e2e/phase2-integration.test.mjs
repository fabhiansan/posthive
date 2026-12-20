// Phase 2 true integration test: disposable PostgreSQL DB + isolated API child + isolated Redis DB index +
// real browser (Edge via Playwright) against the running web dev server, with API requests forwarded (never mocked)
// to the isolated API. Only `/e2e-img/*` image bytes are generated PNG fixtures.
//
// Run from apps/web: node e2e/phase2-integration.test.mjs
// Requirements: Edge installed, web dev server on :3000, Redis + Postgres reachable via apps/api/.env,
// existing API on :3001 left untouched and never restarted.
//
// Safety: the disposable DB name contains "test" and is never the primary DB; Redis uses a verified-empty non-zero
// DB index and never touches DB 0; cleanup kills the isolated API process tree, flushes only the isolated Redis
// index, drops the disposable DB, verifies DB 0 keys/delayed job are unchanged, and verifies the test port is closed.
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import net from "node:net";
import crypto from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const API_DIR = join(ROOT, "apps/api");
const WEB = process.env.E2E_WEB || "http://localhost:3000";
const EDGE = process.env.E2E_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const PRIMARY_API_PORT = 3001;
const SENSITIVE_DELAYED_JOB_ID = "cmxu92ekt0005sk1s6sfwd189";
const REDIS_QUEUE_PREFIX = "bull:post-jobs";
const EXPECTED_MIGRATIONS = 72;
const ANCHOR_TOLERANCE = 0.01;

const BODY_1 = "Integration pin one on slide A";
const BODY_2 = "Integration pin two on slide A";
const BODY_HIST_1 = "Historical direct pin one";
const BODY_HIST_2 = "Historical direct pin two";
const GENERATED_BODIES = [BODY_1, BODY_2, BODY_HIST_1, BODY_HIST_2];

const apiRequire = createRequire(join(API_DIR, "package.json"));
const { PrismaClient } = apiRequire("@prisma/client");
const Redis = apiRequire("ioredis");
const tsxCli = join(dirname(apiRequire.resolve("tsx/package.json")), "dist/cli.mjs");
const prismaCli = join(dirname(apiRequire.resolve("prisma/package.json")), "build/index.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fail = (msg) => { throw new Error(msg); };
const pass = (msg) => console.log(`PASS ${msg}`);
const check = (cond, msg) => { if (!cond) fail(msg); };
const closeTo = (actual, expected, tolerance, msg) => {
  if (!(Math.abs(actual - expected) <= tolerance)) fail(`${msg}: got ${actual}, expected ${expected} (tolerance ${tolerance})`);
};
const safeText = (value) => {
  let s = String(value ?? "");
  for (const body of GENERATED_BODIES) s = s.split(body).join("[redacted-body]");
  return s
    .replace(/(postgres(?:ql)?:\/\/)([^\s"'@]+)@/gi, "$1***@")
    .replace(/(rediss?:\/\/)([^\s"'@]+)@/gi, "$1***@")
    .replace(/ss-(access|refresh|session-only)-token=[^;\s"']+/gi, "ss-$1-token=[redacted]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[jwt]")
    .replace(/\b[0-9a-f]{64}\b/gi, "[hex64]");
};

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[m[1]] = value;
  }
  return out;
}
const withDatabaseName = (url, name) => {
  const u = new URL(url);
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error("DATABASE_URL is not a PostgreSQL URL");
  u.pathname = `/${name}`;
  return u.toString();
};
const withRedisDb = (url, db) => {
  const u = new URL(url);
  if (!/^rediss?:$/.test(u.protocol)) throw new Error("REDIS_URL is not a Redis URL");
  u.pathname = `/${db}`;
  return u.toString();
};

function isPortOpen(port) {
  return new Promise((resolvePort) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (open) => { socket.destroy(); resolvePort(open); };
    socket.setTimeout(800, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
function findFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

// ── Real PNG fixtures with known intrinsic dimensions (only bytes served for /e2e-img/*) ───────────────────────────
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
};
function makePng(width, height, base) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < width; x++) {
      const at = y * stride + 1 + x * 3;
      const border = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
      const band = Math.floor((x / width + y / height) * 5) % 2 === 0;
      const color = border ? [30, 41, 59] : band ? base : [250, 248, 240];
      raw[at] = color[0]; raw[at + 1] = color[1]; raw[at + 2] = color[2];
    }
  }
  return Buffer.concat([signature, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw, { level: 6 })), pngChunk("IEND", Buffer.alloc(0))]);
}
const SLIDE_PNG = makePng(1000, 500, [74, 144, 217]);

// ── Browser layout helpers (same approach as phase2b/phase2c) ───────────────────────────────────────────────────────
function containFit(container, intrinsic) {
  if (!container.width || !container.height || !intrinsic.width || !intrinsic.height) return { left: 0, top: 0, width: 0, height: 0 };
  const scale = Math.min(container.width / intrinsic.width, container.height / intrinsic.height);
  const width = intrinsic.width * scale;
  const height = intrinsic.height * scale;
  return { left: (container.width - width) / 2, top: (container.height - height) / 2, width, height };
}
const stageMetrics = (page) => page.evaluate(() => {
  const stage = document.querySelector("[data-spatial-stage]");
  const img = stage?.querySelector("img");
  if (!stage || !img) return null;
  const s = stage.getBoundingClientRect();
  const o = document.querySelector("[data-spatial-overlay]")?.getBoundingClientRect() ?? null;
  return {
    stage: { left: s.left, top: s.top, width: s.width, height: s.height },
    natural: { width: img.naturalWidth, height: img.naturalHeight },
    alt: img.alt,
    complete: img.complete,
    overlay: o ? { left: o.left, top: o.top, width: o.width, height: o.height } : null,
  };
});
function absoluteContentRect(metrics) {
  const fit = containFit({ width: metrics.stage.width, height: metrics.stage.height }, metrics.natural);
  return { left: metrics.stage.left + fit.left, top: metrics.stage.top + fit.top, width: fit.width, height: fit.height };
}
const pinMetrics = (page) => page.evaluate(() => {
  const overlay = document.querySelector("[data-spatial-overlay]");
  if (!overlay) return { overlay: null, pins: [] };
  const o = overlay.getBoundingClientRect();
  return {
    overlay: { left: o.left, top: o.top, width: o.width, height: o.height },
    pins: [...overlay.querySelectorAll("[data-pin-number]")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        number: Number(el.getAttribute("data-pin-number")),
        label: el.getAttribute("aria-label"),
        pressed: el.getAttribute("aria-pressed"),
        x: (r.left + r.width / 2 - o.left) / o.width,
        y: (r.top + r.height / 2 - o.top) / o.height,
        cssX: el.style.getPropertyValue("--pin-x"),
        cssY: el.style.getPropertyValue("--pin-y"),
      };
    }),
  };
});
const waitForImage = (page, alt, naturalWidth, naturalHeight) =>
  page.waitForFunction(({ alt, naturalWidth, naturalHeight }) => {
    const img = document.querySelector(`img[alt="${alt}"]`);
    return Boolean(img && img.complete && img.naturalWidth === naturalWidth && img.naturalHeight === naturalHeight);
  }, { alt, naturalWidth, naturalHeight }, { timeout: 30000 });
const waitUntil = async (fn, label, timeout = 15000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await fn()) return;
    await sleep(50);
  }
  fail(`Timed out waiting for ${label}`);
};

// Studio stage geometry (same dev hook shape as phase2c)
const studioState = (page) => page.evaluate(() => {
  const stage = window.__liltCanvas?.stage ?? null;
  const host = stage?.container?.()?.parentElement ?? null;
  const hr = host?.getBoundingClientRect() ?? null;
  const overlay = document.querySelector("[data-studio-spatial-overlay]");
  const o = overlay?.getBoundingClientRect() ?? null;
  return {
    hasHook: Boolean(stage),
    stage: stage ? { x: stage.x(), y: stage.y(), scaleX: stage.scaleX(), scaleY: stage.scaleY() } : null,
    host: hr ? { left: hr.left, top: hr.top, width: hr.width, height: hr.height } : null,
    overlay: o ? { left: o.left, top: o.top, width: o.width, height: o.height } : null,
    pins: [...document.querySelectorAll("[data-studio-spatial-overlay] [data-pin-number]")].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        number: Number(el.getAttribute("data-pin-number")),
        label: el.getAttribute("aria-label"),
        pressed: el.getAttribute("aria-pressed"),
        className: el.className,
        cssX: el.style.getPropertyValue("--pin-x"),
        cssY: el.style.getPropertyValue("--pin-y"),
        centerX: r.left + r.width / 2,
        centerY: r.top + r.height / 2,
      };
    }),
  };
});
async function assertStudioPinsAligned(page, doc, anchors, label, tolerance = 1.5) {
  const state = await studioState(page);
  check(state.hasHook && state.stage && state.host && state.overlay, `${label}: missing stage host/overlay/dev hook`);
  closeTo(state.overlay.left, state.host.left, 1.5, `${label}: overlay left vs stage host`);
  closeTo(state.overlay.top, state.host.top, 1.5, `${label}: overlay top vs stage host`);
  closeTo(state.overlay.width, state.host.width, 1.5, `${label}: overlay width vs stage host`);
  closeTo(state.overlay.height, state.host.height, 1.5, `${label}: overlay height vs stage host`);
  check(state.pins.length === anchors.length, `${label}: expected ${anchors.length} pins, got ${state.pins.length}`);
  for (const expected of anchors) {
    const pin = state.pins.find((p) => p.number === expected.number);
    check(Boolean(pin), `${label}: missing pin ${expected.number}`);
    check((pin.label ?? "").includes(expected.body), `${label}: pin ${expected.number} label does not include its body`);
    const relX = state.stage.x + expected.anchorX * doc.width * state.stage.scaleX;
    const relY = state.stage.y + expected.anchorY * doc.height * state.stage.scaleY;
    closeTo(pin.centerX, state.host.left + relX, tolerance, `${label}: pin ${expected.number} center X`);
    closeTo(pin.centerY, state.host.top + relY, tolerance, `${label}: pin ${expected.number} center Y`);
    closeTo(parseFloat(pin.cssX), relX, tolerance, `${label}: pin ${expected.number} CSS --pin-x`);
    closeTo(parseFloat(pin.cssY), relY, tolerance, `${label}: pin ${expected.number} CSS --pin-y`);
  }
  return state;
}

// ── Test state / cleanup ────────────────────────────────────────────────────────────────────────────────────────────
const state = {
  envFile: null,
  baseDbUrl: null,
  baseRedisUrl: null,
  testDbName: null,
  testDbUrl: null,
  maintenanceUrl: null,
  createdDb: false,
  adminPrisma: null,
  dbPrisma: null,
  apiChild: null,
  apiLogs: [],
  testPort: null,
  isolatedRedisIndex: null,
  db0Before: null,
  browser: null,
  isolatedRedisUsed: false,
};
let exitCode = 0;

function sanitizeLogs(lines) {
  return lines.slice(-40).map(safeText).join("\n");
}
function snapshotDb0(client) {
  return (async () => {
    const dbsize = await client.dbsize();
    const keys = (await client.keys("*")).sort();
    const delayedScore = await client.zscore(`${REDIS_QUEUE_PREFIX}:delayed`, SENSITIVE_DELAYED_JOB_ID);
    return { dbsize, keys, delayedScore };
  })();
}
async function withRedis(index, fn) {
  const client = new Redis(withRedisDb(state.baseRedisUrl, index), {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 5000,
    retryStrategy: () => null,
  });
  try {
    await client.connect();
    return await fn(client);
  } finally {
    try { client.disconnect(); } catch { /* ignore */ }
  }
}
async function stopApiChild() {
  const child = state.apiChild;
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    try { process.kill(-child.pid, "SIGTERM"); } catch { try { child.kill("SIGTERM"); } catch { /* ignore */ } }
  }
  await new Promise((resolveExit) => {
    if (child.exitCode !== null) return resolveExit();
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      resolveExit();
    }, 8000);
    child.once("exit", () => { clearTimeout(timer); resolveExit(); });
  });
}
async function cleanup() {
  const problems = [];
  const run = async (label, fn) => {
    try { await fn(); } catch (err) { problems.push(`${label}: ${safeText(err?.message || err)}`); }
  };

  await run("browser close", async () => { await state.browser?.close(); });
  state.browser = null;
  await run("API child stop", async () => { await stopApiChild(); });
  state.apiChild = null;
  await run("API port closed", async () => {
    if (!state.testPort) return;
    await waitUntil(async () => !(await isPortOpen(state.testPort)), `closed test port ${state.testPort}`, 8000);
    pass(`cleanup isolated API stopped; test port ${state.testPort} no longer listening`);
  });

  await run("isolated Redis cleanup", async () => {
    if (state.isolatedRedisIndex === null) return;
    const remaining = await withRedis(state.isolatedRedisIndex, async (client) => {
      await client.flushdb();
      return client.dbsize();
    });
    check(remaining === 0, `isolated Redis DB ${state.isolatedRedisIndex} not empty after cleanup`);
    pass(`cleanup isolated Redis DB ${state.isolatedRedisIndex} flushed (dbsize ${remaining})`);
  });

  await run("DB0 unchanged check", async () => {
    if (!state.db0Before) return;
    const after = await withRedis(0, snapshotDb0);
    check(after.delayedScore === state.db0Before.delayedScore, "primary Redis DB0 delayed sensitive job score changed");
    check(after.dbsize === state.db0Before.dbsize, `primary Redis DB0 DBSIZE changed (${state.db0Before.dbsize} -> ${after.dbsize})`);
    check(JSON.stringify(after.keys) === JSON.stringify(state.db0Before.keys), "primary Redis DB0 key set changed");
    pass(`cleanup primary Redis DB0 unchanged: dbsize=${after.dbsize}, sensitive delayed job present at score ${after.delayedScore}`);
  });

  await run("prisma disconnect", async () => {
    await state.dbPrisma?.$disconnect().catch(() => {});
    state.dbPrisma = null;
  });

  await run("disposable DB drop", async () => {
    if (!state.createdDb || !state.testDbName) return;
    const name = state.testDbName;
    check(name.includes("test"), "refusing to drop a non-test DB name");
    check(name !== "postgres" && name !== "template1", "refusing to drop a maintenance DB");
    check(/^[a-z0-9_]+$/.test(name), "disposable DB name has unexpected characters");
    await state.adminPrisma.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    const rows = await state.adminPrisma.$queryRawUnsafe("SELECT datname FROM pg_database WHERE datname = $1", name);
    check(Array.isArray(rows) && rows.length === 0, `disposable DB ${name} still exists after drop`);
    state.createdDb = false;
    pass(`cleanup disposable database ${name} dropped and verified absent`);
  });

  await run("admin prisma disconnect", async () => {
    await state.adminPrisma?.$disconnect().catch(() => {});
    state.adminPrisma = null;
  });

  await run("primary API untouched", async () => {
    if (!(await isPortOpen(PRIMARY_API_PORT))) return; // not our process; only report when present
    pass(`cleanup primary API port ${PRIMARY_API_PORT} still listening (never touched)`);
  });

  if (problems.length > 0) {
    exitCode = 1;
    for (const problem of problems) console.error(`FAIL cleanup ${problem}`);
  }
}

const ids = {
  ownerUser: "cmtestowner0000000000001",
  marketingUser: "cmtestmarketing0000000002",
  workspace: "cmtestworkspace00000000001",
  ownerSession: "cmtestsessionowner00000001",
  marketingSession: "cmtestsessionmarketing02",
  account: "cmtestaccount00000000001",
  templateDesign: "cmtesttemplatedesign0001",
  revision: "cmtestrevision0000000001",
  instance: "cmtestinstancedesign0001",
  jobCanvas: "cmtestjobcanvas000000001",
  targetCanvasA: "cmtesttargetcanvasA00001",
  targetCanvasB: "cmtesttargetcanvasB00001",
  subCanvas: "cmtestsubcanvas000000001",
  jobDirect: "cmtestjobdirect000000002",
  subDirectOld: "cmtestsubdirectold0002",
  targetDirectA: "cmtesttargetdirectA0001",
  targetDirectB: "cmtesttargetdirectB0001",
};
const TEST_ACCESS_SECRET = "1111111111111111111111111111111111111111111111111111111111111111";
const TEST_REFRESH_SECRET = "2222222222222222222222222222222222222222222222222222222222222222";
const TEST_ENCRYPTION_KEY = "3333333333333333333333333333333333333333333333333333333333333333";

function signAccessToken(userId, sessionId) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: "HS256", typ: "JWT" });
  const payload = b64({ sub: userId, sid: sessionId, type: "access", iat: now, exp: now + 15 * 60 });
  const signature = crypto.createHmac("sha256", TEST_ACCESS_SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

async function seedTestData(db) {
  const now = new Date();
  const future = new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000);
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  await db.workspace.create({ data: { id: ids.workspace, name: "Phase 2 Integration Workspace", plan: "team", planStatus: "active", allowTrial: false } });
  await db.user.createMany({
    data: [
      { id: ids.ownerUser, email: "phase2-owner@example.test", name: "E2E Admin", emailVerified: true, activeWorkspaceId: ids.workspace },
      { id: ids.marketingUser, email: "phase2-marketing@example.test", name: "E2E Marketing", emailVerified: true, activeWorkspaceId: ids.workspace },
    ],
  });
  await db.workspaceMember.createMany({
    data: [
      { workspaceId: ids.workspace, userId: ids.ownerUser, role: "owner", allGroups: true },
      { workspaceId: ids.workspace, userId: ids.marketingUser, role: "member", allGroups: true },
    ],
  });
  await db.authSession.createMany({
    data: [
      { id: ids.ownerSession, userId: ids.ownerUser, tokenHash: "phase2-integration-owner-token-hash", lastActiveAt: now, expiresAt: expires, userAgent: "phase2-integration" },
      { id: ids.marketingSession, userId: ids.marketingUser, tokenHash: "phase2-integration-marketing-token-hash", lastActiveAt: now, expiresAt: expires, userAgent: "phase2-integration" },
    ],
  });
  await db.account.create({
    data: { id: ids.account, platform: "instagram", displayName: "E2E Instagram", credentials: "{}", userId: ids.marketingUser, workspaceId: ids.workspace },
  });

  // Real Canvas chain: template Design → DesignRevision → Marketing instance
  const makeDoc = (background, accent) => ({
    schemaVersion: 1, width: 1000, height: 500, background: { color: background },
    nodes: [{
      id: "accent", name: "Accent", parentId: null, x: 100, y: 50, width: 800, height: 400, rotation: 0, opacity: 1,
      visible: true, permission: "protected", type: "rect", fill: accent,
    }],
  });
  const docA = makeDoc("#faf8f0", "#4a90d9");
  const docB = makeDoc("#faf8f0", "#d9904a");
  const deck = { schemaVersion: 2, format: "carousel", slides: [docA, docB], slideIds: ["slide-a", "slide-b"] };
  const deckManifest = {
    schemaVersion: 2,
    slideIds: ["slide-a", "slide-b"],
    slides: [{ schemaVersion: 1, fields: [] }, { schemaVersion: 1, fields: [] }],
  };
  const overrides = {
    schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []],
    baseSlideIds: ["slide-a", "slide-b"], slideIds: ["slide-a", "slide-b"],
  };
  await db.design.create({
    data: { id: ids.templateDesign, workspaceId: ids.workspace, kind: "template", name: "E2E Template Design", document: deck, format: "carousel", version: 1, createdByUserId: ids.ownerUser },
  });
  await db.designRevision.create({
    data: { id: ids.revision, designId: ids.templateDesign, number: 1, designVersion: 1, document: deck, manifest: deckManifest, createdByUserId: ids.ownerUser },
  });
  await db.design.create({
    data: {
      id: ids.instance, workspaceId: ids.workspace, kind: "instance", name: "E2E Integration Studio", document: deck,
      overrides, baseRevisionId: ids.revision, version: 1, createdByUserId: ids.marketingUser,
    },
  });

  // Canvas post with a pending submission #1 and two targets whose sourceKeys match the deck slideIds.
  const canvasContent = {
    title: "E2E Canvas Review",
    text: "E2E caption for the Canvas review integration test",
    category: "Product Features",
    format: "carousel",
    canvasInstanceId: ids.instance,
  };
  const channel = { accountId: ids.account, platform: "instagram", displayName: "E2E Instagram" };
  await db.postJob.create({
    data: {
      id: ids.jobCanvas, userId: ids.marketingUser, workspaceId: ids.workspace, status: "draft", approvalStatus: "pending",
      scheduledFor: future, content: JSON.stringify(canvasContent), requiresApprovedSubmission: true,
      submittedAt: now, submittedById: ids.marketingUser, submitCount: 1,
      targets: { create: [{ accountId: ids.account }] },
    },
  });
  await db.contentSubmission.create({
    data: {
      id: ids.subCanvas, workspaceId: ids.workspace, postJobId: ids.jobCanvas, number: 1, status: "pending",
      content: canvasContent, commentText: null, targets: [channel], canvasInstanceId: ids.instance, instanceVersion: 1,
      artifacts: [], mediaUrls: [], submittedByUserId: ids.marketingUser, submittedAt: now,
      reviewTargets: {
        create: [
          { id: ids.targetCanvasA, workspaceId: ids.workspace, postJobId: ids.jobCanvas, position: 1, sourceKey: "slide-a", kind: "image", mediaUrl: "/e2e-img/slide-a.png", posterUrl: null, width: 1000, height: 500 },
          { id: ids.targetCanvasB, workspaceId: ids.workspace, postJobId: ids.jobCanvas, position: 2, sourceKey: "slide-b", kind: "image", mediaUrl: "/e2e-img/slide-b.png", posterUrl: null, width: 1000, height: 500 },
        ],
      },
    },
  });

  // Direct Upload post already rejected, with historical anchored comments, for the no-copy resubmission proof.
  const directContent = {
    title: "E2E Direct Upload",
    text: "E2E direct upload caption",
    category: "Product Features",
    format: "single",
    mediaUrls: ["/uploads/e2e-direct-a.png", "/uploads/e2e-direct-b.png"],
  };
  await db.postJob.create({
    data: {
      id: ids.jobDirect, userId: ids.marketingUser, workspaceId: ids.workspace, status: "draft", approvalStatus: "rejected",
      scheduledFor: future, content: JSON.stringify(directContent), designSource: "direct_upload",
      reviewNote: "Design changes requested.", reviewedByUserId: ids.ownerUser, reviewedAt: now,
      submittedAt: now, submittedById: ids.marketingUser, submitCount: 1,
      targets: { create: [{ accountId: ids.account }] },
    },
  });
  await db.contentSubmission.create({
    data: {
      id: ids.subDirectOld, workspaceId: ids.workspace, postJobId: ids.jobDirect, number: 1, status: "changes_requested",
      content: directContent, commentText: null, targets: [channel], canvasInstanceId: null, instanceVersion: null,
      artifacts: [], mediaUrls: directContent.mediaUrls, note: "Design changes requested.", revisionCategories: ["design"],
      generalNote: null, submittedByUserId: ids.marketingUser, submittedAt: now, reviewedByUserId: ids.ownerUser, reviewedAt: now,
      reviewTargets: {
        create: [
          { id: ids.targetDirectA, workspaceId: ids.workspace, postJobId: ids.jobDirect, position: 1, sourceKey: null, kind: "image", mediaUrl: "/uploads/e2e-direct-a.png", posterUrl: null, width: null, height: null },
          { id: ids.targetDirectB, workspaceId: ids.workspace, postJobId: ids.jobDirect, position: 2, sourceKey: null, kind: "image", mediaUrl: "/uploads/e2e-direct-b.png", posterUrl: null, width: null, height: null },
        ],
      },
    },
  });
  await db.reviewComment.create({
    data: {
      workspaceId: ids.workspace, submissionId: ids.subDirectOld, targetId: ids.targetDirectA, authorId: ids.ownerUser,
      body: BODY_HIST_1, categories: ["design"], anchorX: 0.25, anchorY: 0.6, createdAt: new Date(now.getTime() - 2000),
    },
  });
  await db.reviewComment.create({
    data: {
      workspaceId: ids.workspace, submissionId: ids.subDirectOld, targetId: ids.targetDirectA, authorId: ids.ownerUser,
      body: BODY_HIST_2, categories: ["design"], anchorX: 0.75, anchorY: 0.3, createdAt: new Date(now.getTime() - 1000),
    },
  });
}

async function main() {
  // ── Preflight (no destructive action yet) ──────────────────────────────────────────────────────────────────────────
  if (!existsSync(EDGE)) fail(`Edge not found at ${EDGE} (set E2E_EDGE)`);
  if (!existsSync(tsxCli)) fail("tsx CLI not found under apps/api");
  if (!existsSync(prismaCli)) fail("Prisma CLI not found under apps/api");
  try {
    const res = await fetch(WEB, { signal: AbortSignal.timeout(10000) });
    check(res.status < 500, `web dev server at ${WEB} answered ${res.status}`);
  } catch (err) {
    fail(`web dev server at ${WEB} is not reachable`);
  }

  const envText = await readFile(join(API_DIR, ".env"), "utf8");
  const envFile = parseEnv(envText);
  if (!envFile.DATABASE_URL) fail("DATABASE_URL missing from apps/api/.env");
  if (!envFile.REDIS_URL) fail("REDIS_URL missing from apps/api/.env");
  state.envFile = envFile;
  state.baseDbUrl = envFile.DATABASE_URL;
  state.baseRedisUrl = envFile.REDIS_URL;

  // Redis preflight: prove DB0 state + pick a verified-empty non-zero DB index
  const db0Before = await withRedis(0, snapshotDb0);
  check(db0Before.delayedScore !== null, `primary Redis DB0 does not contain delayed sensitive job ${SENSITIVE_DELAYED_JOB_ID}`);
  state.db0Before = db0Before;
  let isolatedIndex = null;
  for (let i = 15; i >= 2; i--) {
    const size = await withRedis(i, (client) => client.dbsize());
    if (size === 0) { isolatedIndex = i; break; }
  }
  if (isolatedIndex === null) fail("no verified-empty non-zero Redis DB index (15..2) available; aborting before spawning API");
  state.isolatedRedisIndex = isolatedIndex;
  pass(`preflight Redis DB0 snapshot: ${db0Before.dbsize} keys, delayed sensitive job present; isolated Redis DB ${isolatedIndex} verified empty`);

  // Disposable DB preflight: create fresh test DB (name contains "test", never primary "postgres")
  const primaryDbName = new URL(state.baseDbUrl).pathname.replace(/^\//, "");
  const testDbName = `posthive_test_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
  if (!testDbName.includes("test") || testDbName === primaryDbName || !/^[a-z0-9_]+$/.test(testDbName)) fail("unsafe disposable DB name generated");
  state.testDbName = testDbName;
  state.maintenanceUrl = state.baseDbUrl;
  state.testDbUrl = withDatabaseName(state.baseDbUrl, testDbName);
  state.adminPrisma = new PrismaClient({ datasources: { db: { url: state.maintenanceUrl } } });
  await state.adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${testDbName}"`);
  state.createdDb = true;
  pass(`disposable database ${testDbName} created (separate from primary database ${primaryDbName})`);

  const migrationDirs = (await readdir(join(API_DIR, "prisma", "migrations"), { withFileTypes: true })).filter((d) => d.isDirectory()).length;
  check(migrationDirs === EXPECTED_MIGRATIONS, `expected ${EXPECTED_MIGRATIONS} migration directories, found ${migrationDirs}`);
  const migrate = spawnSync(process.execPath, [prismaCli, "migrate", "deploy"], {
    cwd: API_DIR,
    env: { ...process.env, DATABASE_URL: state.testDbUrl, DIRECT_URL: state.testDbUrl },
    encoding: "utf8",
    windowsHide: true,
    timeout: 180000,
  });
  check(migrate.status === 0, `prisma migrate deploy failed: ${safeText((migrate.stdout || "") + (migrate.stderr || "")).slice(-1500)}`);
  state.dbPrisma = new PrismaClient({ datasources: { db: { url: state.testDbUrl } } });
  const migratedRows = await state.dbPrisma.$queryRawUnsafe('SELECT COUNT(*)::int AS count FROM "_prisma_migrations" WHERE finished_at IS NOT NULL');
  const migratedCount = Number(migratedRows[0].count);
  check(migratedCount === EXPECTED_MIGRATIONS, `expected ${EXPECTED_MIGRATIONS} applied migrations, found ${migratedCount}`);
  pass(`prisma migrate deploy applied all ${migratedCount} migrations to disposable DB`);

  await seedTestData(state.dbPrisma);
  pass("seeded isolated DB: team workspace, users/sessions, Instagram account, Canvas template→revision→instance, pending Canvas submission, rejected Direct Upload submission");

  // ── Isolated API child process ─────────────────────────────────────────────────────────────────────────────────────
  state.testPort = await findFreePort();
  check(state.testPort !== PRIMARY_API_PORT && state.testPort !== 3000, "chosen test port collides with an existing dev port");
  const apiEnv = {
    ...process.env,
    PORT: String(state.testPort),
    DATABASE_URL: state.testDbUrl,
    DIRECT_URL: state.testDbUrl,
    REDIS_URL: withRedisDb(state.baseRedisUrl, isolatedIndex),
    AUTH_PROVIDER: "local",
    STORAGE_PROVIDER: "local",
    ENABLE_BILLING: "false",
    ENABLE_ANALYTICS: "false",
    WEB_URL: WEB,
    JWT_ACCESS_SECRET: TEST_ACCESS_SECRET,
    JWT_REFRESH_SECRET: TEST_REFRESH_SECRET,
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    RESEND_API_KEY: "",
    SENTRY_DSN: "",
    SENTRY_ENABLED: "false",
    ADMIN_EMAIL: "",
    ADMIN_PIN: "",
    BULL_BOARD_TOKEN: "",
    SECURE_COOKIES: "false",
    PUBLIC_API_URL: `http://127.0.0.1:${state.testPort}`,
    CANVAS_PAINT_WRITE: "1",
    NODE_ENV: "test",
  };
  const child = spawn(process.execPath, [tsxCli, "src/index.ts"], {
    cwd: API_DIR,
    env: apiEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  state.apiChild = child;
  const pushLog = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) {
      state.apiLogs.push(line);
      if (state.apiLogs.length > 2000) state.apiLogs.shift();
    }
  };
  child.stdout.on("data", pushLog);
  child.stderr.on("data", pushLog);
  child.on("error", (err) => state.apiLogs.push(`[api child spawn error] ${err?.message || err}`));
  child.once("exit", (code, signal) => { state.apiLogs.push(`[api child exited code=${code} signal=${signal}]`); });
  const API = `http://127.0.0.1:${state.testPort}`;
  try {
    await waitUntil(async () => {
      if (child.exitCode !== null) fail(`isolated API exited early (code ${child.exitCode}):\n${sanitizeLogs(state.apiLogs)}`);
      try {
        const res = await fetch(`${API}/health`, { signal: AbortSignal.timeout(2000) });
        return res.ok;
      } catch { return false; }
    }, "isolated API health", 120000);
  } catch (err) {
    const portOpen = await isPortOpen(state.testPort);
    console.error(`Isolated API diagnostics: portOpen=${portOpen}, capturedLogLines=${state.apiLogs.length}`);
    console.error("Isolated API logs:\n" + sanitizeLogs(state.apiLogs));
    throw err;
  }
  pass(`isolated API child listening on port ${state.testPort} (health ok; primary :${PRIMARY_API_PORT} untouched)`);

  async function api(pathname, { method = "GET", cookie, body } = {}) {
    const headers = {};
    if (cookie) headers.Cookie = `ss-access-token=${cookie}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${API}${pathname}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }

  const ownerToken = signAccessToken(ids.ownerUser, ids.ownerSession);
  const marketingToken = signAccessToken(ids.marketingUser, ids.marketingSession);

  // Sanity: real cookie auth works against isolated API with seeded AuthSession rows
  const sessionCheck = await api("/auth/session", { cookie: ownerToken });
  check(sessionCheck.status === 200 && sessionCheck.data?.user?.id === ids.ownerUser, `admin cookie auth failed (${sessionCheck.status})`);
  const marketingSessionCheck = await api("/auth/session", { cookie: marketingToken });
  check(marketingSessionCheck.status === 200 && marketingSessionCheck.data?.user?.id === ids.marketingUser, `marketing cookie auth failed (${marketingSessionCheck.status})`);
  pass("real API cookie auth accepted seeded AuthSession rows for both users");

  // ── Browser: forwarding API calls to isolated API; only /e2e-img/* bytes are generated fixtures ───────────────────
  state.browser = await chromium.launch({ executablePath: EDGE, headless: true });

  function makeForwarder(records, fixtureCounter) {
    return async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname.startsWith("/e2e-img/")) {
        fixtureCounter.count += 1;
        return route.fulfill({ status: 200, contentType: "image/png", body: SLIDE_PNG });
      }
      const target = `${API}${url.pathname}${url.search}`;
      const method = req.method();
      const headers = { ...req.headers() };
      delete headers.host;
      delete headers["content-length"];
      const postData = ["GET", "HEAD"].includes(method) ? undefined : req.postDataBuffer() ?? undefined;
      const response = await route.fetch({
        url: target,
        method,
        headers,
        ...(postData !== undefined ? { postData } : {}),
      });
      records.push({ method, path: `${url.pathname}${url.search}`, status: response.status() });
      return route.fulfill({ response });
    };
  }
  async function newContext(token) {
    const records = [];
    const fixtures = { count: 0 };
    const context = await state.browser.newContext({ viewport: { width: 1500, height: 1100 }, deviceScaleFactor: 1 });
    await context.addCookies([{ name: "ss-access-token", value: token, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }]);
    await context.route(/^http:\/\/(localhost|127\.0\.0\.1):3001\//, makeForwarder(records, fixtures));
    return { context, records, fixtures };
  }

  // ── Scenario 1: Admin /review in a real browser places two anchored comments on the same target and rejects ────────
  const adminSession = await newContext(ownerToken);
  const admin = await adminSession.context.newPage();
  const adminPageErrors = [];
  admin.on("pageerror", (err) => adminPageErrors.push(String(err)));
  await admin.goto(`${WEB}/review?job=${ids.jobCanvas}`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { name: "Review", exact: true }).waitFor({ timeout: 30000 });
  await admin.getByRole("tab", { name: "Design preview" }).waitFor({ timeout: 30000 });
  await waitForImage(admin, "Slide 1 of 2", 1000, 500);
  await admin.getByText("Image 1 of 2", { exact: true }).waitFor();
  pass("Admin /review loaded real pending submission over forwarded API (slide 1 fixture 1000x500)");

  let metrics = await stageMetrics(admin);
  let content = absoluteContentRect(metrics);
  closeTo(content.width / content.height, 2, 0.01, "admin slide 1 content aspect ratio");
  const topPadding = content.top - metrics.stage.top;

  await admin.getByRole("button", { name: "Add Design Comment" }).click();
  await admin.locator("[data-spatial-overlay]").waitFor({ timeout: 5000 });
  await admin.mouse.click(content.left + content.width * 0.25, content.top + content.height * 0.6);
  await admin.locator('[data-spatial-overlay] [data-pin-number="1"]').waitFor({ timeout: 5000 });
  const ta1 = admin.getByRole("textbox", { name: "Comment for Marketing — pin 1" });
  await ta1.waitFor({ timeout: 5000 });
  await ta1.fill(BODY_1);
  await admin.getByRole("button", { name: "Pin 1, draft" }).waitFor();
  const designChip = admin.getByRole("button", { name: "Design", exact: true });
  check((await designChip.getAttribute("aria-pressed")) === "true", "Design category was not auto-selected after the first pin");
  check(await designChip.isDisabled(), "Design category was not locked while pinned design comments exist");

  await admin.getByRole("button", { name: "Add Design Comment" }).click();
  const overlay2 = admin.locator("[data-spatial-overlay]");
  await overlay2.waitFor({ timeout: 5000 });
  for (let i = 0; i < 5; i++) await admin.keyboard.press("ArrowRight");
  for (let i = 0; i < 4; i++) await admin.keyboard.press("ArrowUp");
  await admin.keyboard.press("Enter");
  await admin.locator('[data-spatial-overlay] [data-pin-number="2"]').waitFor({ timeout: 5000 });
  const ta2 = admin.getByRole("textbox", { name: "Comment for Marketing — pin 2" });
  await ta2.waitFor({ timeout: 5000 });
  await ta2.fill(BODY_2);
  await admin.getByRole("button", { name: "Pin 2, draft" }).waitFor();
  let pins = await pinMetrics(admin);
  check(pins.pins.length === 2, `expected 2 draft pins before reject, got ${pins.pins.length}`);
  closeTo(pins.pins[0].x, 0.25, ANCHOR_TOLERANCE, "admin draft pin 1 X");
  closeTo(pins.pins[0].y, 0.6, ANCHOR_TOLERANCE, "admin draft pin 1 Y");
  closeTo(pins.pins[1].x, 0.75, ANCHOR_TOLERANCE, "admin draft pin 2 X");
  closeTo(pins.pins[1].y, 0.3, ANCHOR_TOLERANCE, "admin draft pin 2 Y");
  check(topPadding > 0, "expected letterboxed slide stage before placing pins");
  pass(`Admin placed two draft pins on slide 1 at anchors (${pins.pins[0].cssX}, ${pins.pins[0].cssY}) and (${pins.pins[1].cssX}, ${pins.pins[1].cssY})`);

  const rejectResponsePromise = admin.waitForResponse(
    (res) => res.url().includes(`/jobs/${ids.jobCanvas}/reject`) && res.request().method() === "POST",
    { timeout: 30000 },
  );
  await admin.getByRole("button", { name: "Reject", exact: true }).click();
  const rejectResponse = await rejectResponsePromise;
  check(rejectResponse.status() === 200, `real reject POST answered ${rejectResponse.status()}`);
  const adminPostWrites = adminSession.records.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method));
  check(adminPostWrites.length === 1 && adminPostWrites[0].path.startsWith(`/jobs/${ids.jobCanvas}/reject`), `unexpected Admin writes: ${JSON.stringify(adminPostWrites.map((r) => `${r.method} ${r.path}`))}`);
  check(adminPostWrites[0].method === "POST", "admin reject method mismatch");
  check(adminSession.fixtures.count > 0, "admin image fixtures were not requested");
  check(adminPageErrors.length === 0, `Admin page errors: ${sanitizeLogs(adminPageErrors)}`);
  pass("Admin clicked Reject; real API POST answered 200 and no Approve/schedule request was sent");

  // ── Scenario 2: API proof for the rejection, comments, anchors, canonical Design category and ordering ─────────────
  const adminReview = await api(`/jobs/${ids.jobCanvas}/submissions/${ids.subCanvas}/review`, { cookie: ownerToken });
  check(adminReview.status === 200, `GET admin submission review failed (${adminReview.status})`);
  const pageA = adminReview.data;
  check(pageA.submission.id === ids.subCanvas && pageA.submission.status === "changes_requested", "submission not persisted as changes_requested");
  check(JSON.stringify(pageA.submission.revisionCategories) === JSON.stringify(["design"]), `canonical categories were ${JSON.stringify(pageA.submission.revisionCategories)}`);
  check(pageA.targets.length === 2, `expected 2 targets, got ${pageA.targets.length}`);
  check(pageA.targets[0].id === ids.targetCanvasA && pageA.targets[0].slideId === "slide-a", "target A identity/slideId mismatch");
  check(pageA.targets[1].id === ids.targetCanvasB && pageA.targets[1].slideId === "slide-b", "target B identity/slideId mismatch");
  check(Array.isArray(pageA.comments) && pageA.comments.length === 2, `expected 2 persisted comments, got ${pageA.comments?.length}`);
  const [c1, c2] = pageA.comments;
  check(c1.targetId === ids.targetCanvasA && c2.targetId === ids.targetCanvasA, "both persisted comments must be on the same target A");
  check(c1.body === BODY_1 && c2.body === BODY_2, "persisted comment bodies do not match the two browser placements in order");
  check(JSON.stringify(c1.categories) === JSON.stringify(["design"]) && JSON.stringify(c2.categories) === JSON.stringify(["design"]), "persisted comment categories are not canonical Design");
  closeTo(c1.anchorX, 0.25, ANCHOR_TOLERANCE, "persisted comment 1 anchorX");
  closeTo(c1.anchorY, 0.6, ANCHOR_TOLERANCE, "persisted comment 1 anchorY");
  closeTo(c2.anchorX, 0.75, ANCHOR_TOLERANCE, "persisted comment 2 anchorX");
  closeTo(c2.anchorY, 0.3, ANCHOR_TOLERANCE, "persisted comment 2 anchorY");
  pass(`real API persisted changes_requested with 2 comments on target ${c1.targetId} at anchors (${c1.anchorX.toFixed(4)}, ${c1.anchorY.toFixed(4)}) and (${c2.anchorX.toFixed(4)}, ${c2.anchorY.toFixed(4)}); canonical categories [design]; order deterministic`);

  // ── Scenario 3: Marketing Revision page reload in a real browser ────────────────────────────────────────────────────
  const marketingSession = await newContext(marketingToken);
  const marketing = await marketingSession.context.newPage();
  const marketingPageErrors = [];
  marketing.on("pageerror", (err) => marketingPageErrors.push(String(err)));
  await marketing.goto(`${WEB}/jobs/${ids.jobCanvas}/revision`, { waitUntil: "domcontentloaded" });
  await marketing.getByRole("heading", { name: "Latest design" }).waitFor({ timeout: 30000 });
  await waitForImage(marketing, "Slide 1 of 2", 1000, 500);
  await marketing.getByText("Image 1 of 2", { exact: true }).waitFor();
  await marketing.getByText("Reference only — comments apply to this rejected submission.").waitFor();
  const revPins = await pinMetrics(marketing);
  check(revPins.pins.length === 2, `expected 2 persisted pins on Marketing Revision, got ${revPins.pins.length}`);
  closeTo(revPins.pins[0].x, c1.anchorX, 0.005, "Marketing pin 1 X vs persisted anchor");
  closeTo(revPins.pins[0].y, c1.anchorY, 0.005, "Marketing pin 1 Y vs persisted anchor");
  closeTo(revPins.pins[1].x, c2.anchorX, 0.005, "Marketing pin 2 X vs persisted anchor");
  closeTo(revPins.pins[1].y, c2.anchorY, 0.005, "Marketing pin 2 Y vs persisted anchor");
  check((revPins.pins[0].label ?? "").includes(BODY_1) && (revPins.pins[1].label ?? "").includes(BODY_2), "Marketing pin labels do not match the two persisted comments in order");

  const commentsCard = marketing.getByRole("heading", { name: "Design comments" }).locator("xpath=ancestor::*[@data-slot='card'][1]");
  const listPin1 = commentsCard.getByRole("button", { name: `Pin 1, comment by E2E Admin: ${BODY_1}` });
  const listPin2 = commentsCard.getByRole("button", { name: `Pin 2, comment by E2E Admin: ${BODY_2}` });
  await listPin1.waitFor({ timeout: 5000 });
  await listPin2.waitFor();
  check(await commentsCard.getByRole("button").count() === 2, `expected 2 comment list items, got ${await commentsCard.getByRole("button").count()}`);
  check(await marketing.getByRole("button", { name: /Add Design Comment|Cancel pin placement|Add comment without pin|Remove draft comment/ }).count() === 0, "Marketing Revision exposes authoring/placement controls");
  check(await marketing.locator("textarea").count() === 0, "Marketing Revision exposes a textarea");
  const writesBeforeClick = marketingSession.records.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method)).length;
  const revContent = absoluteContentRect(await stageMetrics(marketing));
  await marketing.mouse.click(revContent.left + revContent.width * 0.5, revContent.top + revContent.height * 0.5);
  await marketing.waitForTimeout(200);
  check((await pinMetrics(marketing)).pins.length === 2, "clicking Marketing image changed pin count");
  check(await commentsCard.getByRole("button").count() === 2, "clicking Marketing image changed comment list");
  check(marketingSession.records.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method)).length === writesBeforeClick, "clicking Marketing image sent a write request");

  await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').click();
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "true", "Marketing pin 2 not selected after click");
  check((await listPin2.getAttribute("aria-pressed")) === "true", "Marketing list entry 2 not selected after pin click");
  await listPin1.click();
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "true", "Marketing pin 1 not selected after list click");
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "false", "Marketing pin 2 stayed selected after list click");
  pass("Marketing Revision reload shows the two persisted pins at the same normalized anchors with synced read-only list and no authoring controls");

  const marketingJob = await api(`/jobs/${ids.jobCanvas}`, { cookie: marketingToken });
  check(marketingJob.status === 200, `GET Marketing job failed (${marketingJob.status})`);
  const sentBack = marketingJob.data.submissions?.find((s) => s.status === "changes_requested");
  check(sentBack?.id === ids.subCanvas, "Marketing job's changes_requested submission identity changed");
  const marketingReview = await api(`/jobs/${ids.jobCanvas}/submissions/${ids.subCanvas}/review`, { cookie: marketingToken });
  check(marketingReview.status === 200, `GET Marketing submission review failed (${marketingReview.status})`);
  const pageM = marketingReview.data;
  check(pageM.submission.id === pageA.submission.id && pageM.submission.status === pageA.submission.status, "Marketing/admin submission identity or status differs");
  const signature = (page) => ({
    targetIds: page.targets.map((t) => t.id),
    slideIds: page.targets.map((t) => t.slideId),
    comments: page.comments.map((c) => ({ id: c.id, targetId: c.targetId, anchorX: c.anchorX, anchorY: c.anchorY, categories: c.categories })),
  });
  check(JSON.stringify(signature(pageM)) === JSON.stringify(signature(pageA)), "Marketing API review anchors/targetIds/order differ from admin reload");
  pass("Marketing and Admin real API reads return identical submission identity, targetIds, anchors and comment order");

  // ── Scenario 4: Marketing real Canvas Studio loads feedback pins from the real API ──────────────────────────────────
  const studioStart = marketingSession.records.length;
  await marketing.goto(`${WEB}/canvas/${ids.instance}?post=${ids.jobCanvas}&returnTo=/jobs/${ids.jobCanvas}/revision`, { waitUntil: "domcontentloaded" });
  await marketing.locator('input[aria-label="Design name"]').first().waitFor({ timeout: 45000 });
  await marketing.locator("[data-studio-spatial-overlay] [data-pin-number]").first().waitFor({ timeout: 30000 });
  await marketing.locator('[role="status"]', { hasText: "Opening Canvas" }).waitFor({ state: "detached", timeout: 30000 }).catch(() => {});
  await waitUntil(async () => (await studioState(marketing)).hasHook, "Canvas dev hook with stage transform");
  const expectedStudioPins = [
    { number: 1, anchorX: c1.anchorX, anchorY: c1.anchorY, body: BODY_1 },
    { number: 2, anchorX: c2.anchorX, anchorY: c2.anchorY, body: BODY_2 },
  ];
  const studioDoc = { width: 1000, height: 500 };
  let studio = await assertStudioPinsAligned(marketing, studioDoc, expectedStudioPins, "Studio slide 1 (slide-a)");
  check(studio.pins.every((p) => p.label?.includes("on Slide 1")), "Studio pins are not on active slide 1");
  pass("real Canvas Studio rendered with 2 feedback pins on active slide 1 (slide-a), aligned to persisted anchors");

  const slideButton = (n) => marketing.locator(`ol[aria-label="Slides"] button[aria-label="Slide ${n}"]`);
  await slideButton(2).click();
  await waitUntil(async () => {
    const s = await studioState(marketing);
    return s.pins.length === 0 && (await slideButton(2).getAttribute("aria-pressed")) === "true";
  }, "Studio slide 2 (slide-b) with no pins");
  await slideButton(1).click();
  await waitUntil(async () => (await studioState(marketing)).pins.length === 2, "Studio slide 1 pins restored");
  studio = await assertStudioPinsAligned(marketing, studioDoc, expectedStudioPins, "Studio slide 1 after slide return");
  pass("Studio maps comments by verified slideId: slide-b has no pins, slide-a restores both aligned pins");

  await marketing.locator('[data-studio-spatial-overlay] [data-pin-number="1"]').click();
  await waitUntil(async () => (await marketing.getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")) === "true", "Studio Comments tab auto-open");
  const commentsTabPanel = marketing.getByRole("tabpanel", { name: "Comments" });
  const studioListPin1 = commentsTabPanel.getByRole("button", { name: `Pin 1, comment by E2E Admin: ${BODY_1}; Categories: Design` });
  const studioListPin2 = commentsTabPanel.getByRole("button", { name: `Pin 2, comment by E2E Admin: ${BODY_2}; Categories: Design` });
  await studioListPin1.waitFor({ timeout: 5000 });
  await studioListPin2.waitFor();
  check((await studioListPin1.getAttribute("aria-pressed")) === "true", "Studio list item 1 not selected after pin click");
  check(await commentsTabPanel.locator("textarea").count() === 0, "Studio comments panel exposes a comment textarea");
  check(await commentsTabPanel.getByRole("button", { name: /Reply|Resolve|Remove|Edit|Add Design Comment|Add comment/i }).count() === 0, "Studio comments panel exposes comment authoring controls");

  const studioRecords = marketingSession.records.slice(studioStart);
  const studioWriteRecords = studioRecords.filter((r) => !["GET", "HEAD", "OPTIONS"].includes(r.method));
  check(studioWriteRecords.length === 0, `Studio surface sent write requests: ${JSON.stringify(studioWriteRecords.map((r) => `${r.method} ${r.path}`))}`);
  const studioReadPaths = studioRecords.map((r) => `${r.method} ${r.path.split("?")[0]}`);
  check(studioReadPaths.includes(`GET /canvas/instances/${ids.instance}`), "Studio did not load the real instance over the isolated API");
  check(studioReadPaths.includes(`GET /jobs/${ids.jobCanvas}`), "Studio did not load the real post feedback over the isolated API");
  check(studioReadPaths.includes(`GET /jobs/${ids.jobCanvas}/submissions/${ids.subCanvas}/review`), "Studio did not load the real submission review over the isolated API");
  check(studioRecords.every((r) => r.status < 500), "Studio forwarded API request answered 5xx");
  pass("Studio comments panel loaded the two persisted comments from real API and exposes no comment writing controls; zero Studio writes");

  check(marketingPageErrors.length === 0, `Marketing page errors: ${sanitizeLogs(marketingPageErrors)}`);
  check(marketingSession.fixtures.count > 0, "Marketing image fixtures were not requested");
  pass("Marketing Revision and Studio used real API responses (only /e2e-img/* bytes are generated PNG fixtures)");

  // ── Scenario 5: real API persistence/no-copy: PATCH correction + submit creates a fresh submission ─────────────────
  const oldReviewBefore = await api(`/jobs/${ids.jobDirect}/submissions/${ids.subDirectOld}/review`, { cookie: marketingToken });
  check(oldReviewBefore.status === 200, `GET old direct submission review failed (${oldReviewBefore.status})`);
  check(oldReviewBefore.data.comments.length === 2 && oldReviewBefore.data.comments[0].anchorX === 0.25 && oldReviewBefore.data.comments[1].anchorX === 0.75, "seeded historical comments missing or anchors wrong");

  const patch = await api(`/jobs/${ids.jobDirect}`, {
    method: "PATCH",
    cookie: marketingToken,
    body: { title: "E2E Direct Upload Revised", text: "E2E revised direct upload caption", preserveRejection: true },
  });
  check(patch.status === 200, `Marketing PATCH failed (${patch.status})`);
  check(patch.data.approvalStatus === "rejected", `PATCH did not preserve rejected state (got ${patch.data.approvalStatus})`);
  check(JSON.parse(patch.data.content).title === "E2E Direct Upload Revised", "PATCH did not persist the content change");

  const submit = await api(`/jobs/${ids.jobDirect}/submit`, { method: "POST", cookie: marketingToken, body: {} });
  check(submit.status === 200, `Marketing submit failed (${submit.status}): ${safeText(submit.data?.error ?? "")}`);
  const newSub = submit.data?.submission;
  check(Boolean(newSub?.id) && newSub.id !== ids.subDirectOld && newSub.number === 2 && newSub.status === "pending", "submit did not create a new pending submission #2");
  check(submit.data.approvalStatus === "pending", "job did not move to pending after submit");

  const newReview = await api(`/jobs/${ids.jobDirect}/submissions/${newSub.id}/review`, { cookie: marketingToken });
  check(newReview.status === 200, `GET new submission review failed (${newReview.status})`);
  check(newReview.data.comments.length === 0, `new submission review unexpectedly has ${newReview.data.comments.length} comments (copy detected)`);
  check(newReview.data.targets.length === 2, `new submission expected 2 targets, got ${newReview.data.targets.length}`);
  const newTargetIds = newReview.data.targets.map((t) => t.id);
  const oldTargetIds = oldReviewBefore.data.targets.map((t) => t.id);
  check(newTargetIds.every((id) => !oldTargetIds.includes(id)), "new submission reused old target IDs");
  check(newReview.data.targets.every((t) => t.slideId === null), "direct upload targets should have no Canvas slideId");

  const oldReviewAfter = await api(`/jobs/${ids.jobDirect}/submissions/${ids.subDirectOld}/review`, { cookie: marketingToken });
  check(oldReviewAfter.status === 200, `GET old submission review after submit failed (${oldReviewAfter.status})`);
  const stability = (page) => ({
    submission: { id: page.submission.id, number: page.submission.number, status: page.submission.status },
    targets: page.targets.map((t) => ({ id: t.id, position: t.position, mediaUrl: t.mediaUrl })),
    comments: page.comments.map((c) => ({ id: c.id, targetId: c.targetId, anchorX: c.anchorX, anchorY: c.anchorY, categories: c.categories, body: c.body })),
  });
  check(JSON.stringify(stability(oldReviewAfter.data)) === JSON.stringify(stability(oldReviewBefore.data)), "old submission targets/comments changed after new submission");
  check(oldReviewAfter.data.comments.length === 2 && oldReviewAfter.data.comments[0].anchorX === 0.25 && oldReviewAfter.data.comments[1].anchorX === 0.75, "old submission comments lost after new submission");
  pass(`rejection comments are not copied: new submission #${newSub.number} has 0 comments and new target IDs ${newTargetIds.join(", ")}; old submission #1 still has both anchored comments unchanged`);

  // Close browser contexts before cleanup
  await adminSession.context.close();
  await marketingSession.context.close();
  await state.browser.close();
  state.browser = null;
  pass("integration scenarios completed");
}

try {
  await main();
} catch (err) {
  exitCode = 1;
  console.error(`FAIL phase2-integration: ${safeText(err?.message || err)}`);
  if (err?.stack) console.error(safeText(err.stack));
  if (state.apiLogs.length > 0) console.error("Isolated API logs (tail):\n" + sanitizeLogs(state.apiLogs));
} finally {
  await cleanup();
}
console.log(exitCode === 0 ? "PASS phase2-integration complete" : "FAIL phase2-integration");
process.exit(exitCode);
