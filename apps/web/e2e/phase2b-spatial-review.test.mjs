// Phase 2B browser regression: real browser pin placement + pin/list selection on Admin /review and Marketing Revision.
// All API calls are intercepted with deterministic fixtures (no posts/comments/reviews are created or changed in the DB);
// the images are generated in-memory PNGs so naturalWidth/Height and object-fit letterboxing are real browser layout.
// Needs the API (3001) and web (3000) dev servers and Edge. Missing prerequisites FAIL unless `--allow-skip`.
// Run from apps/web: node e2e/phase2b-spatial-review.test.mjs [-- --allow-skip]
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const API = process.env.E2E_API || "http://localhost:3001";
const EDGE = process.env.E2E_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.E2E_ALLOW_SKIP === "1";

const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP phase2b-spatial-review: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL phase2b-spatial-review: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
  process.exit(1);
};
const fail = (msg) => {
  throw new Error(msg);
};
const pass = (msg) => console.log(`PASS ${msg}`);
const check = (cond, msg) => {
  if (!cond) fail(msg);
};
const closeTo = (actual, expected, tolerance, msg) => {
  if (!(Math.abs(actual - expected) <= tolerance)) {
    fail(`${msg}: got ${actual}, expected ${expected} (tolerance ${tolerance})`);
  }
};

if (!existsSync(EDGE)) unavailable(`Edge not found at ${EDGE} (set E2E_EDGE)`);
for (const url of [WEB, `${API}/health`]) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(15000) });
  } catch {
    unavailable(`${url} is not reachable`);
  }
}

const artifacts = join(dirname(fileURLToPath(import.meta.url)), "artifacts");
await mkdir(artifacts, { recursive: true });

// ── Real PNG fixtures with known intrinsic dimensions ─────────────────────────────────────────────────────────────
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // no filter
    for (let x = 0; x < width; x++) {
      const at = y * stride + 1 + x * 3;
      const border = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
      const band = Math.floor((x / width + y / height) * 5) % 2 === 0;
      const color = border ? [30, 41, 59] : band ? base : [250, 248, 240];
      raw[at] = color[0];
      raw[at + 1] = color[1];
      raw[at + 2] = color[2];
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
const LANDSCAPE_PNG = makePng(1000, 500, [74, 144, 217]);
const PORTRAIT_PNG = makePng(500, 1000, [217, 144, 74]);

// ── Fixtures ─────────────────────────────────────────────────────────────────────────────────────────────────────
const ADMIN_USER = {
  id: "u-admin-e2e", email: "admin-e2e@example.local", name: "E2E Admin", hasPassword: true, avatarUrl: null,
  timezone: "UTC", emailVerified: true, role: "owner",
};
const ADMIN_WORKSPACE = {
  id: "w-admin-e2e", name: "E2E Workspace", plan: "pro", planStatus: "active", trialEndsAt: null, memberCount: 2,
  role: "owner", isActive: true, createdAt: "2026-01-01T00:00:00.000Z", approvalRequired: false, allGroups: true,
};
const ADMIN_JOB_ID = "job-admin-e2e";
const ADMIN_REVIEW = {
  submission: {
    id: "sub-admin-e2e", number: 1, status: "pending", submittedAt: "2026-03-04T03:12:00.000Z",
    submitter: { name: "E2E Marketing" }, isResubmission: false, revision: 0,
  },
  post: { id: ADMIN_JOB_ID, scheduledFor: "2099-03-07T01:00:00.000Z" },
  content: { title: "E2E Design Review", text: "E2E caption for the admin review fixture" },
  commentText: null,
  channels: [{ accountId: "ig-e2e", platform: "instagram", displayName: "E2E IG" }],
  artifacts: [],
  path: "B",
  designer: "E2E Designer",
  targets: [
    { id: "target-landscape", position: 1, kind: "image", mediaUrl: "/e2e-img/landscape.png", posterUrl: null, width: 1000, height: 500, slideId: null },
    { id: "target-portrait", position: 2, kind: "image", mediaUrl: "/e2e-img/portrait.png", posterUrl: null, width: 500, height: 1000, slideId: null },
  ],
  previousRejection: null,
  comments: [],
  canDecide: true,
};

const MARKETING_USER = {
  id: "u-member-e2e", email: "marketing-e2e@example.local", name: "E2E Marketing", hasPassword: true, avatarUrl: null,
  timezone: "UTC", emailVerified: true, role: "member",
};
const MARKETING_WORKSPACE = {
  id: "w-marketing-e2e", name: "E2E Workspace", plan: "pro", planStatus: "active", trialEndsAt: null, memberCount: 2,
  role: "member", isActive: true, createdAt: "2026-01-01T00:00:00.000Z", approvalRequired: true, allGroups: true,
};
const REVISION_JOB_ID = "job-e2e-rev";
const REVISION_JOB = {
  id: REVISION_JOB_ID, status: "draft", approvalStatus: "rejected", scheduledFor: null, commentText: null, dryRun: false,
  createdAt: "2026-03-01T00:00:00.000Z", updatedAt: "2026-03-05T02:14:00.000Z",
  content: JSON.stringify({ title: "E2E Revision Title", text: "E2E revision caption", canvasInstanceId: "inst-e2e" }),
  targets: [], designRequest: null, reviewNote: null, reviewedAt: "2026-03-05T02:14:00.000Z", reviewedBy: { name: "E2E Admin" },
  submissions: [{ id: "sub-rev-1", number: 1, status: "changes_requested", reviewedAt: "2026-03-05T02:14:00.000Z", submittedAt: "2026-03-04T03:12:00.000Z", note: null }],
};
const REVISION_REVIEW = {
  submission: {
    id: "sub-rev-1", number: 1, status: "changes_requested", submittedAt: "2026-03-04T03:12:00.000Z",
    submitter: { name: "E2E Marketing" }, isResubmission: false, revision: 0, note: null,
    revisionCategories: ["design"], generalNote: null, textSuggestions: null,
  },
  post: { id: REVISION_JOB_ID, scheduledFor: null },
  content: {},
  commentText: null,
  channels: [],
  artifacts: [],
  path: "A",
  designer: null,
  targets: [
    { id: "rev-target-a", position: 1, kind: "image", mediaUrl: "/e2e-img/landscape.png", posterUrl: null, width: 1000, height: 500, slideId: null },
    { id: "rev-target-b", position: 2, kind: "image", mediaUrl: "/e2e-img/portrait.png", posterUrl: null, width: 500, height: 1000, slideId: null },
  ],
  previousRejection: null,
  comments: [
    { id: "c-a1", targetId: "rev-target-a", position: 1, body: "Pin A one", categories: ["design"], authorName: "E2E Admin", createdAt: "2026-03-05T02:10:00.000Z", anchorX: 0.25, anchorY: 0.6 },
    { id: "c-a2", targetId: "rev-target-a", position: 1, body: "Pin A two", categories: ["design"], authorName: "E2E Admin", createdAt: "2026-03-05T02:11:00.000Z", anchorX: 0.75, anchorY: 0.3 },
    { id: "c-a-plain", targetId: "rev-target-a", position: 1, body: "Plain A note", categories: ["design"], authorName: "E2E Admin", createdAt: "2026-03-05T02:12:00.000Z", anchorX: null, anchorY: null },
    { id: "c-b1", targetId: "rev-target-b", position: 2, body: "Pin B only", categories: ["design"], authorName: "E2E Admin", createdAt: "2026-03-05T02:13:00.000Z", anchorX: 0.4, anchorY: 0.5 },
  ],
  canDecide: false,
};

// ── API interception: deterministic fixtures only; unknown writes fail the test ────────────────────────────────────
const jsonFulfill = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

function createApiHandler({ user, workspace, routes }) {
  const records = [];
  const writes = [];
  const unmocked = [];
  const handler = async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();
    let body = null;
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      try { body = req.postDataJSON(); } catch { body = req.postData(); }
    }
    const record = { method, path, body };
    records.push(record);
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) writes.push(record);

    if (path === "/health") return jsonFulfill(route, { ok: true, build: null, paintWrite: true, deckWrite: true, linkedinPersonal: true, linkedinPages: true });
    if (path === "/auth/session") return jsonFulfill(route, { user });
    if (path === "/workspaces") return jsonFulfill(route, { workspaces: [workspace] });
    if (path === "/feedback/unread") return jsonFulfill(route, { unread: 0 });
    if (path === "/notifications/unread-count") return jsonFulfill(route, { unread: 0 });
    if (path === "/billing/status") return jsonFulfill(route, { planStatus: "active", trialDaysLeft: 0, trialExpired: false });
    if (path === "/og") return jsonFulfill(route, {});
    if (path === "/review-tasks") {
      return jsonFulfill(route, {
        counts: { pending: 0, approved: 0, rejected: 0, all: 0, approvedThisWeek: 0, urgent: 0 },
        tab: "pending", total: 0, page: 1, pageCount: 0, pageSize: 20, items: [],
      });
    }
    if (path === "/accounts") return jsonFulfill(route, []); // OnboardingChecklist in AppShell
    if (path === "/jobs" && url.searchParams.has("limit")) return jsonFulfill(route, { items: [] }); // OnboardingChecklist
    if (path === "/e2e-img/landscape.png") return route.fulfill({ status: 200, contentType: "image/png", body: LANDSCAPE_PNG });
    if (path === "/e2e-img/portrait.png") return route.fulfill({ status: 200, contentType: "image/png", body: PORTRAIT_PNG });

    const key = `${method} ${path}`;
    const fixtureRoute = routes.get(key);
    if (fixtureRoute) return fixtureRoute(route, { method, path, body, records, writes });

    unmocked.push(record);
    return jsonFulfill(route, { error: `Unmocked API ${key}` }, 404);
  };
  return { handler, records, writes, unmocked };
}

// ── Layout helpers: compute the same object-fit: contain content rect in Node to click real coordinates ───────────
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
  return {
    left: metrics.stage.left + fit.left,
    top: metrics.stage.top + fit.top,
    width: fit.width,
    height: fit.height,
  };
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
        className: el.className,
      };
    }),
  };
});
const waitForImage = (page, alt, naturalWidth, naturalHeight) =>
  page.waitForFunction(({ alt, naturalWidth, naturalHeight }) => {
    const img = document.querySelector(`img[alt="${alt}"]`);
    return Boolean(img && img.complete && img.naturalWidth === naturalWidth && img.naturalHeight === naturalHeight);
  }, { alt, naturalWidth, naturalHeight }, { timeout: 30000 });
const waitUntil = async (fn, label, timeout = 10000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  fail(`Timed out waiting for ${label}`);
};

let browser;
let exitCode = 0;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });

  // ── Surface 1: Admin /review placement, drafts, sync, platform safety and atomic Reject payload ──────────────────
  const adminRoutes = new Map();
  const adminRejectBodies = [];
  const adminScheduleBodies = [];
  adminRoutes.set(`GET /jobs/${ADMIN_JOB_ID}/review`, (route) => jsonFulfill(route, ADMIN_REVIEW));
  adminRoutes.set(`POST /jobs/${ADMIN_JOB_ID}/reject`, (route, ctx) => {
    adminRejectBodies.push(ctx.body);
    return jsonFulfill(route, { id: ADMIN_JOB_ID, status: "draft", approvalStatus: "rejected", scheduledFor: null, content: "{}", targets: [] });
  });
  adminRoutes.set(`POST /jobs/${ADMIN_JOB_ID}/schedule`, (route, ctx) => {
    adminScheduleBodies.push(ctx.body);
    return jsonFulfill(route, { id: ADMIN_JOB_ID, status: "scheduled", approvalStatus: "approved", scheduledFor: ctx.body?.scheduledFor ?? ADMIN_REVIEW.post.scheduledFor, content: "{}", targets: [] });
  });
  const adminApi = createApiHandler({ user: ADMIN_USER, workspace: ADMIN_WORKSPACE, routes: adminRoutes });
  const adminContext = await browser.newContext({ viewport: { width: 1500, height: 1100 }, deviceScaleFactor: 1 });
  await adminContext.route(/^http:\/\/(localhost|127\.0\.0\.1):3001\//, adminApi.handler);
  const admin = await adminContext.newPage();
  const adminPageErrors = [];
  admin.on("pageerror", (err) => adminPageErrors.push(String(err)));

  await admin.goto(`${WEB}/review?job=${ADMIN_JOB_ID}`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { name: "Review", exact: true }).waitFor({ timeout: 30000 });
  await admin.getByRole("tab", { name: "Design preview" }).waitFor({ timeout: 30000 });
  await waitForImage(admin, "Slide 1 of 2", 1000, 500);
  await admin.getByText("Image 1 of 2", { exact: true }).waitFor();
  pass("Admin /review loaded with mocked auth and two image targets (landscape 1000x500, portrait 500x1000)");

  // The portrait target loads with its own intrinsic ratio; keyboard activation keeps focus on the slide button.
  const slide2Admin = admin.getByRole("button", { name: "Slide 2" });
  await slide2Admin.focus();
  await admin.keyboard.press("Enter");
  await waitForImage(admin, "Slide 2 of 2", 500, 1000);
  await admin.getByText("Image 2 of 2", { exact: true }).waitFor();
  check(await slide2Admin.evaluate((el) => document.activeElement === el), "slide focus was lost after switching to Slide 2");
  let metrics = await stageMetrics(admin);
  let content = absoluteContentRect(metrics);
  closeTo(content.width / content.height, 0.5, 0.01, "portrait rendered content aspect ratio");
  check(await admin.locator("[data-pin-number]").count() === 0, "portrait target unexpectedly has pins");
  await admin.getByRole("button", { name: "Slide 1" }).click();
  await waitForImage(admin, "Slide 1 of 2", 1000, 500);
  await admin.getByText("Image 1 of 2", { exact: true }).waitFor();
  metrics = await stageMetrics(admin);
  content = absoluteContentRect(metrics);
  closeTo(content.width / content.height, 2, 0.01, "landscape rendered content aspect ratio");
  const topPadding = content.top - metrics.stage.top;
  const bottomPadding = metrics.stage.top + metrics.stage.height - (content.top + content.height);
  check(topPadding > 3 && bottomPadding > 3, `landscape image is not letterboxed (padding top=${topPadding}, bottom=${bottomPadding})`);
  pass(`multi-image navigation keeps ratios; landscape is letterboxed (top ${topPadding.toFixed(1)}px, bottom ${bottomPadding.toFixed(1)}px)`);

  // Ordinary click without activating placement must not create a pin.
  await admin.mouse.click(content.left + content.width * 0.25, content.top + content.height * 0.6);
  await admin.waitForTimeout(200);
  check(await admin.locator("[data-pin-number]").count() === 0, "an ordinary image click created a pin without placement mode");
  check(await admin.getByRole("heading", { name: "Design comments" }).count() === 0, "Design comments appeared without placement");
  pass("clicking the image without placement creates no pin or draft");

  // Activate placement explicitly and check focus, helper copy, cursor and Escape cancel.
  await admin.getByRole("button", { name: "Add Design Comment" }).click();
  const cancelPlacement = admin.getByRole("button", { name: "Cancel pin placement" });
  check((await cancelPlacement.getAttribute("aria-pressed")) === "true", "placement control is not pressed after arming");
  await admin.locator('[role="status"]', { hasText: "Click the image, or use arrow keys and Enter to place a pin. Esc cancels." }).waitFor();
  const armedOverlay = admin.locator("[data-spatial-overlay]");
  await armedOverlay.waitFor({ timeout: 5000 });
  check(await armedOverlay.evaluate((el) => document.activeElement === el), "placement overlay did not receive focus after arming");
  check((await armedOverlay.getAttribute("tabindex")) === "0", "placement overlay is not focusable");
  const initialCursor = admin.locator("[data-placement-cursor]");
  await initialCursor.waitFor();
  check(await initialCursor.evaluate((el) => el.style.getPropertyValue("--cursor-x") === "50%" && el.style.getPropertyValue("--cursor-y") === "50%"), "placement cursor did not start at the center");
  await admin.keyboard.press("Escape");
  await waitUntil(async () => (await admin.getByRole("button", { name: "Add Design Comment" }).count()) === 1 && (await admin.locator("[data-spatial-overlay]").count()) === 0, "Escape to cancel placement");
  pass("Add Design Comment arms placement, focuses the overlay, shows the cursor/help and Escape cancels");

  // Re-arm and place the first pin with the mouse at 25% / 60% of the actual image content.
  await admin.getByRole("button", { name: "Add Design Comment" }).click();
  await admin.locator("[data-spatial-overlay]").waitFor({ timeout: 5000 });
  const firstPoint = { x: content.left + content.width * 0.25, y: content.top + content.height * 0.6 };
  await admin.mouse.click(firstPoint.x, firstPoint.y);
  await admin.locator('[data-spatial-overlay] [data-pin-number="1"]').waitFor({ timeout: 5000 });
  let pins = await pinMetrics(admin);
  check(pins.pins.length === 1 && pins.pins[0].number === 1, `expected one pin, got ${JSON.stringify(pins.pins)}`);
  closeTo(pins.overlay.left, content.left, 2, "overlay left vs letterboxed content rect");
  closeTo(pins.overlay.top, content.top, 2, "overlay top vs letterboxed content rect");
  closeTo(pins.overlay.width, content.width, 2, "overlay width vs letterboxed content rect");
  closeTo(pins.overlay.height, content.height, 2, "overlay height vs letterboxed content rect");
  closeTo(pins.pins[0].x, 0.25, 0.01, "first pin normalized X");
  closeTo(pins.pins[0].y, 0.6, 0.01, "first pin normalized Y");
  closeTo(parseFloat(pins.pins[0].cssX), 25, 0.5, "first pin CSS --pin-x");
  closeTo(parseFloat(pins.pins[0].cssY), 60, 0.5, "first pin CSS --pin-y");
  pass(`first pin rendered at expected letterboxed content position (${pins.pins[0].cssX}, ${pins.pins[0].cssY})`);

  const designChip = admin.getByRole("button", { name: "Design", exact: true });
  check((await designChip.getAttribute("aria-pressed")) === "true", "Design category was not auto-selected by the first pin");
  check(await designChip.isDisabled(), "Design category is not locked while pinned design comments exist");
  pass("first pin auto-selected and locked Design category");

  const taPin1 = admin.getByRole("textbox", { name: "Comment for Marketing — pin 1" });
  await taPin1.waitFor({ timeout: 5000 });
  check(await taPin1.evaluate((el) => document.activeElement === el), "new pin composer is not focused");
  await taPin1.fill("First pin on landscape");
  await admin.getByRole("button", { name: "Pin 1, draft" }).waitFor();
  check((await admin.getByRole("button", { name: "Add Design Comment" }).count()) === 1, "one-shot placement should disarm after the first pin");
  pass("pin 1 draft appears in the list and its composer is focused");

  // Click the letterbox padding: no pin/draft may be created.
  const paddingY = topPadding > 6 ? metrics.stage.top + Math.min(topPadding / 2, 20) : metrics.stage.top + metrics.stage.height - Math.min(bottomPadding / 2, 20);
  await admin.mouse.click(metrics.stage.left + metrics.stage.width / 2, paddingY);
  await admin.waitForTimeout(200);
  check(await admin.locator("[data-pin-number]").count() === 1, "a letterbox padding click created another pin");
  check(await admin.getByRole("textbox", { name: /Comment for Marketing/ }).count() === 1, "a letterbox padding click created another draft");
  pass("clicking letterbox padding creates no pin or draft");

  // Re-arm and place a second pin on the same target with the keyboard (5 right, 4 up -> 75% / 30%).
  await admin.getByRole("button", { name: "Add Design Comment" }).click();
  const keyboardOverlay = admin.locator("[data-spatial-overlay]");
  await keyboardOverlay.waitFor({ timeout: 5000 });
  check(await keyboardOverlay.evaluate((el) => document.activeElement === el), "second placement overlay is not focused");
  const keyboardCursor = admin.locator("[data-placement-cursor]");
  await keyboardCursor.waitFor();
  for (let i = 0; i < 5; i++) await admin.keyboard.press("ArrowRight");
  for (let i = 0; i < 4; i++) await admin.keyboard.press("ArrowUp");
  const cursorX = parseFloat(await keyboardCursor.evaluate((el) => el.style.getPropertyValue("--cursor-x")));
  const cursorY = parseFloat(await keyboardCursor.evaluate((el) => el.style.getPropertyValue("--cursor-y")));
  closeTo(cursorX, 75, 0.5, "keyboard cursor CSS X");
  closeTo(cursorY, 30, 0.5, "keyboard cursor CSS Y");
  check(await admin.getByAltText("Slide 1 of 2").count() === 1, "arrow keys during placement changed the slide");
  await admin.keyboard.press("Enter");
  await admin.locator('[data-spatial-overlay] [data-pin-number="2"]').waitFor({ timeout: 5000 });
  pins = await pinMetrics(admin);
  check(pins.pins.length === 2, `expected two pins, got ${pins.pins.length}`);
  const [pin1, pin2] = pins.pins;
  closeTo(pin1.x, 0.25, 0.01, "pin 1 X after second pin");
  closeTo(pin1.y, 0.6, 0.01, "pin 1 Y after second pin");
  closeTo(pin2.x, 0.75, 0.01, "pin 2 X");
  closeTo(pin2.y, 0.3, 0.01, "pin 2 Y");
  closeTo(parseFloat(pin2.cssX), 75, 0.5, "pin 2 CSS --pin-x");
  closeTo(parseFloat(pin2.cssY), 30, 0.5, "pin 2 CSS --pin-y");
  const taPin2 = admin.getByRole("textbox", { name: "Comment for Marketing — pin 2" });
  await taPin2.waitFor({ timeout: 5000 });
  check(await taPin2.evaluate((el) => document.activeElement === el), "second pin composer is not focused after keyboard placement");
  await taPin2.fill("Second pin on landscape");
  await admin.getByRole("button", { name: "Pin 2, draft" }).waitFor();
  const labels = (await pinMetrics(admin)).pins.map((p) => p.label);
  check(labels[0] === "Pin 1 of 2 on Image 1 of 2: First pin on landscape", `pin 1 label was ${labels[0]}`);
  check(labels[1] === "Pin 2 of 2 on Image 1 of 2: Second pin on landscape", `pin 2 label was ${labels[1]}`);
  pass("second pin placed on the same target; pin numbers and list entries match");

  // Selection sync: pin -> list/textarea, list -> pin, textarea focus -> pin.
  await admin.locator('[data-spatial-overlay] [data-pin-number="1"]').click();
  check((await admin.locator('[data-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "true", "pin 1 not selected after clicking it");
  check((await admin.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "false", "pin 2 stayed selected after clicking pin 1");
  const listPin1 = admin.getByRole("button", { name: "Pin 1, draft" });
  const listPin2 = admin.getByRole("button", { name: "Pin 2, draft" });
  check((await listPin1.getAttribute("aria-pressed")) === "true", "list entry 1 not selected after clicking pin 1");
  check((await listPin1.evaluate((el) => el.closest("li")?.getAttribute("aria-current"))) === "true", "list item 1 missing aria-current");
  check((await listPin1.evaluate((el) => el.closest("li")?.className.includes("border-brand-700") && el.closest("li")?.className.includes("ring-brand-700"))) === true, "list item 1 is missing the stronger selected border/ring");
  check((await listPin1.evaluate((el) => el.className.includes("focus-visible:ring-neutral-950"))) === true, "list selection button is missing the strong focus ring");
  check(await taPin1.evaluate((el) => document.activeElement === el), "clicking pin 1 did not focus its composer");
  await listPin2.click();
  check((await admin.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "true", "pin 2 not selected after clicking list entry 2");
  check((await admin.locator('[data-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "false", "pin 1 stayed selected after clicking list entry 2");
  check(await taPin2.evaluate((el) => document.activeElement === el), "clicking list entry 2 did not focus its composer");
  await taPin1.focus();
  check((await admin.locator('[data-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "true", "focusing textarea 1 did not select pin 1");
  check((await admin.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "false", "pin 2 stayed selected after focusing textarea 1");
  pass("pin/list/textarea selection stays synchronized in both directions");

  // Platform preview: arming then switching tab disarms placement; clicking the platform media changes nothing.
  const beforePlatform = await pinMetrics(admin);
  await admin.getByRole("button", { name: "Add Design Comment" }).click();
  await admin.getByRole("tab", { name: "Platform preview" }).click();
  const platformPanel = admin.getByRole("tabpanel", { name: "Platform preview" });
  await platformPanel.waitFor({ timeout: 5000 });
  const platformImage = platformPanel.locator("img").first();
  await platformImage.waitFor({ timeout: 10000 });
  await admin.waitForFunction(() => {
    const panel = [...document.querySelectorAll('[role="tabpanel"]')].find((p) => p.getAttribute("aria-labelledby")?.endsWith("-trigger-platform"));
    const img = panel?.querySelector("img");
    return Boolean(img && img.complete && img.naturalWidth > 0);
  }, null, { timeout: 15000 });
  check(await platformPanel.locator("[data-spatial-overlay], [data-pin-number]").count() === 0, "Platform preview contains a pin/overlay surface");
  const platformBox = await platformImage.boundingBox();
  check(Boolean(platformBox && platformBox.width > 10 && platformBox.height > 10), "platform preview media has no clickable box");
  await admin.mouse.click(platformBox.x + platformBox.width / 2, platformBox.y + platformBox.height / 2);
  await admin.waitForTimeout(250);
  await admin.getByRole("tab", { name: "Design preview" }).click();
  await waitForImage(admin, "Slide 1 of 2", 1000, 500);
  await admin.getByRole("textbox", { name: "Comment for Marketing — pin 1" }).waitFor();
  const afterPlatform = await pinMetrics(admin);
  check(afterPlatform.pins.length === 2, `expected 2 pins after platform tab, got ${afterPlatform.pins.length}`);
  check(JSON.stringify(afterPlatform.pins.map((p) => [p.number, p.label, p.cssX, p.cssY])) === JSON.stringify(beforePlatform.pins.map((p) => [p.number, p.label, p.cssX, p.cssY])), "pin anchors changed after visiting Platform preview");
  check(await admin.getByRole("button", { name: "Cancel pin placement" }).count() === 0, "placement stayed armed after switching to Platform preview");
  check(await admin.getByRole("button", { name: "Add Design Comment" }).count() === 1, "placement did not return disarmed after Platform preview");
  check(await admin.getByRole("textbox", { name: /Comment for Marketing/ }).count() === 2, "draft count changed by platform preview click");
  check((await taPin1.inputValue()) === "First pin on landscape" && (await taPin2.inputValue()) === "Second pin on landscape", "draft bodies changed after platform preview click");
  pass("Platform preview click creates no pin/draft; placement is disarmed on tab switch");

  // Approve stays enabled even with unsent spatial drafts (it discards them); Reject coverage follows.
  const approveBtn = admin.getByRole("button", { name: "Approve", exact: true });
  check(!(await approveBtn.isDisabled()), "Approve is disabled while unsent spatial drafts exist");
  await admin.screenshot({ path: join(artifacts, "phase2b-admin-review-pins.png"), fullPage: true });
  pass("Approve stays enabled while unsent spatial drafts exist");

  // Reject sends one atomic request containing both anchored comments and nothing else.
  await admin.getByRole("button", { name: "Reject", exact: true }).click();
  await waitUntil(() => adminRejectBodies.length === 1, "Admin reject POST");
  const rejectBody = adminRejectBodies[0];
  check(rejectBody?.submissionId === "sub-admin-e2e", `reject submissionId was ${rejectBody?.submissionId}`);
  check(JSON.stringify(rejectBody?.revisionCategories) === JSON.stringify(["design"]), `reject categories were ${JSON.stringify(rejectBody?.revisionCategories)}`);
  check(Array.isArray(rejectBody?.comments) && rejectBody.comments.length === 2, `expected 2 comments in reject body, got ${JSON.stringify(rejectBody?.comments)}`);
  const [c1, c2] = rejectBody.comments;
  check(c1.targetId === "target-landscape" && c1.body === "First pin on landscape", `comment 1 was ${JSON.stringify(c1)}`);
  check(c2.targetId === "target-landscape" && c2.body === "Second pin on landscape", `comment 2 was ${JSON.stringify(c2)}`);
  check(Object.keys(c1).sort().join(",") === "anchorX,anchorY,body,targetId", `comment 1 has unexpected keys: ${Object.keys(c1)}`);
  check(Object.keys(c2).sort().join(",") === "anchorX,anchorY,body,targetId", `comment 2 has unexpected keys: ${Object.keys(c2)}`);
  closeTo(c1.anchorX, 0.25, 0.01, "reject comment 1 anchorX");
  closeTo(c1.anchorY, 0.6, 0.01, "reject comment 1 anchorY");
  closeTo(c2.anchorX, 0.75, 0.01, "reject comment 2 anchorX");
  closeTo(c2.anchorY, 0.3, 0.01, "reject comment 2 anchorY");
  const adminWrites = adminApi.writes.map((w) => `${w.method} ${w.path}`);
  check(adminWrites.length === 1 && adminWrites[0] === `POST /jobs/${ADMIN_JOB_ID}/reject`, `unexpected Admin writes: ${JSON.stringify(adminWrites)}`);
  check(adminApi.unmocked.length === 0, `unmocked API calls on Admin page: ${JSON.stringify(adminApi.unmocked)}`);
  pass(`atomic Reject body contains exactly both anchored comments on target-landscape (anchors ${c1.anchorX.toFixed(3)},${c1.anchorY.toFixed(3)} and ${c2.anchorX.toFixed(3)},${c2.anchorY.toFixed(3)})`);

  // Admin second pass: Approve with unsent spatial drafts present sends only schedule {scheduledFor}, never reject/comments.
  await admin.goto(`${WEB}/review?job=${ADMIN_JOB_ID}`, { waitUntil: "domcontentloaded" });
  await admin.getByRole("heading", { name: "Review", exact: true }).waitFor({ timeout: 30000 });
  await waitForImage(admin, "Slide 1 of 2", 1000, 500);
  const metrics2 = await stageMetrics(admin);
  const content2 = absoluteContentRect(metrics2);
  await admin.getByRole("button", { name: "Add Design Comment" }).click();
  await admin.locator("[data-spatial-overlay]").waitFor({ timeout: 5000 });
  await admin.mouse.click(content2.left + content2.width * 0.5, content2.top + content2.height * 0.5);
  await admin.locator('[data-spatial-overlay] [data-pin-number="1"]').waitFor({ timeout: 5000 });
  const discardBox = admin.getByRole("textbox", { name: "Comment for Marketing — pin 1" });
  await discardBox.waitFor({ timeout: 5000 });
  await discardBox.fill("Unsent pin to discard on Approve");
  const approveWithDrafts = admin.getByRole("button", { name: "Approve", exact: true });
  check(!(await approveWithDrafts.isDisabled()), "Approve is disabled with unsent spatial drafts");
  const rejectsBeforeApprove = adminRejectBodies.length;
  await approveWithDrafts.click();
  await waitUntil(() => adminScheduleBodies.length === 1, "Admin schedule POST");
  const scheduleBody = adminScheduleBodies[0];
  check(scheduleBody && Object.keys(scheduleBody).length === 1 && Object.keys(scheduleBody)[0] === "scheduledFor", `approve body had unexpected keys: ${JSON.stringify(scheduleBody)}`);
  check(scheduleBody?.scheduledFor === ADMIN_REVIEW.post.scheduledFor, `approve scheduledFor was ${scheduleBody?.scheduledFor}`);
  check(JSON.stringify(scheduleBody) === JSON.stringify({ scheduledFor: ADMIN_REVIEW.post.scheduledFor }), `approve body was ${JSON.stringify(scheduleBody)}`);
  await admin.waitForTimeout(400); // allow the success navigation/support calls to settle
  check(adminRejectBodies.length === rejectsBeforeApprove, "Approve sent a reject request");
  const adminWritesAfterApprove = adminApi.writes.map((w) => `${w.method} ${w.path}`);
  check(adminWritesAfterApprove.length === 2 && adminWritesAfterApprove[0] === `POST /jobs/${ADMIN_JOB_ID}/reject` && adminWritesAfterApprove[1] === `POST /jobs/${ADMIN_JOB_ID}/schedule`, `unexpected Admin writes after Approve: ${JSON.stringify(adminWritesAfterApprove)}`);
  check(adminApi.unmocked.length === 0, `unmocked API calls on Admin Approve pass: ${JSON.stringify(adminApi.unmocked)}`);
  pass("Approve with unsent spatial drafts sent one schedule POST with only scheduledFor (no reject/comments/anchors)");
  await adminContext.close();

  // ── Surface 2: Marketing Revision read-only pins, list sync, target binding and no authoring ─────────────────────
  const marketingRoutes = new Map();
  marketingRoutes.set(`GET /jobs/${REVISION_JOB_ID}`, (route) => jsonFulfill(route, REVISION_JOB));
  marketingRoutes.set(`GET /jobs/${REVISION_JOB_ID}/submissions/sub-rev-1/review`, (route) => jsonFulfill(route, REVISION_REVIEW));
  const marketingApi = createApiHandler({ user: MARKETING_USER, workspace: MARKETING_WORKSPACE, routes: marketingRoutes });
  const marketingContext = await browser.newContext({ viewport: { width: 1500, height: 1100 }, deviceScaleFactor: 1 });
  await marketingContext.route(/^http:\/\/(localhost|127\.0\.0\.1):3001\//, marketingApi.handler);
  const marketing = await marketingContext.newPage();
  const marketingPageErrors = [];
  marketing.on("pageerror", (err) => marketingPageErrors.push(String(err)));

  await marketing.goto(`${WEB}/jobs/${REVISION_JOB_ID}/revision`, { waitUntil: "domcontentloaded" });
  await marketing.getByRole("heading", { name: "Latest design" }).waitFor({ timeout: 30000 });
  await waitForImage(marketing, "Slide 1 of 2", 1000, 500);
  await marketing.getByText("Image 1 of 2", { exact: true }).waitFor();
  await marketing.getByText("Reference only — comments apply to this rejected submission.").waitFor();
  pass("Marketing Revision page loaded with mocked auth, persisted submission review and both image targets");

  let revPins = await pinMetrics(marketing);
  check(revPins.pins.length === 2, `expected 2 persisted pins on target A, got ${revPins.pins.length}`);
  check(revPins.pins[0].label === "Pin 1 of 2 on Image 1 of 2, E2E Admin: Pin A one", `pin 1 label was ${revPins.pins[0].label}`);
  check(revPins.pins[1].label === "Pin 2 of 2 on Image 1 of 2, E2E Admin: Pin A two", `pin 2 label was ${revPins.pins[1].label}`);
  closeTo(revPins.pins[0].x, 0.25, 0.01, "Marketing pin 1 X");
  closeTo(revPins.pins[0].y, 0.6, 0.01, "Marketing pin 1 Y");
  closeTo(revPins.pins[1].x, 0.75, 0.01, "Marketing pin 2 X");
  closeTo(revPins.pins[1].y, 0.3, 0.01, "Marketing pin 2 Y");
  check(revPins.pins.every((p) => p.className.includes("focus-visible:ring-neutral-950")), "Marketing pins are missing the strong focus ring");
  check(!revPins.pins.some((p) => p.label.includes("Plain A note")), "non-spatial comment incorrectly rendered a pin");
  check(!revPins.pins.some((p) => p.label.includes("Pin B only")), "target B pin leaked onto target A");
  revPins = await pinMetrics(marketing);
  const revStageMetrics = await stageMetrics(marketing);
  const revContent = absoluteContentRect(revStageMetrics);
  closeTo(revPins.overlay.left, revContent.left, 2, "Marketing overlay left vs letterboxed content rect");
  closeTo(revPins.overlay.top, revContent.top, 2, "Marketing overlay top vs letterboxed content rect");
  closeTo(revPins.overlay.width, revContent.width, 2, "Marketing overlay width");
  closeTo(revPins.overlay.height, revContent.height, 2, "Marketing overlay height");
  pass("Marketing shows the same two persisted pins at their normalized positions; non-spatial comment has no pin");

  const commentsCard = marketing.getByRole("heading", { name: "Design comments" }).locator("xpath=ancestor::*[@data-slot='card'][1]");
  const commentPin1 = commentsCard.getByRole("button", { name: "Pin 1, comment by E2E Admin: Pin A one" });
  const commentPin2 = commentsCard.getByRole("button", { name: "Pin 2, comment by E2E Admin: Pin A two" });
  const commentPlain = commentsCard.getByRole("button", { name: "Comment by E2E Admin: Plain A note" });
  await commentPin1.waitFor({ timeout: 5000 });
  await commentPin2.waitFor();
  await commentPlain.waitFor();
  check(await commentsCard.getByRole("button").count() === 3, `expected 3 comment selection controls, got ${await commentsCard.getByRole("button").count()}`);
  check(!(await commentPlain.textContent()).includes("Pin"), "non-spatial comment item shows a pin label");
  check((await commentPin1.evaluate((el) => el.className.includes("focus-visible:ring-neutral-950"))) === true, "Marketing comment item is missing the strong focus ring");
  pass("Marketing comment list shows both pinned comments and the non-spatial comment without a pin");

  // Read-only: no authoring/placement/removal/textarea controls.
  check(await marketing.getByRole("button", { name: /Add Design Comment|Cancel pin placement|Add comment without pin|Remove draft comment/ }).count() === 0, "Marketing Revision exposes authoring controls");
  check(await marketing.locator("textarea").count() === 0, "Marketing Revision exposes a textarea");
  check(await commentsCard.getByRole("button", { name: /Remove|Reply|Resolve|Edit/i }).count() === 0, "Marketing comment list exposes edit/remove controls");
  pass("Marketing Revision has no authoring, placement, textarea or remove controls");

  const marketingWritesBeforeClick = marketingApi.writes.length;
  await marketing.mouse.click(revContent.left + revContent.width * 0.5, revContent.top + revContent.height * 0.5);
  await marketing.waitForTimeout(250);
  check((await pinMetrics(marketing)).pins.length === 2, "clicking Marketing image created/changed a pin");
  check(await commentsCard.getByRole("button").count() === 3, "clicking Marketing image changed the comment list");
  check(marketingApi.writes.length === marketingWritesBeforeClick, "clicking Marketing image sent a write request");
  pass("clicking the Marketing image creates nothing and sends no request");

  // Pin -> list selection and list -> pin selection.
  await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').click();
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "true", "Marketing pin 2 not pressed after click");
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "false", "Marketing pin 1 stayed pressed after pin 2 click");
  check((await commentPin2.getAttribute("aria-pressed")) === "true", "Marketing list entry 2 not selected after pin 2 click");
  check((await commentPin2.evaluate((el) => el.closest("li")?.getAttribute("aria-current"))) === "true", "Marketing list item 2 missing aria-current after pin click");
  check((await commentPin2.evaluate((el) => el.closest("li")?.className.includes("border-brand-700") && el.closest("li")?.className.includes("ring-brand-700"))) === true, "Marketing list item 2 missing the stronger selected border/ring");
  check((await marketing.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "Pin 2, comment by E2E Admin: Pin A two", "pin click did not focus the matching Marketing comment item");
  await commentPin1.click();
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "true", "Marketing pin 1 not selected after list click");
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "false", "Marketing pin 2 stayed selected after list 1 click");
  check((await commentPin1.getAttribute("aria-pressed")) === "true", "Marketing list entry 1 not selected after click");
  check((await commentPin2.getAttribute("aria-pressed")) === "false", "Marketing list entry 2 stayed selected after list 1 click");
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="1"]').evaluate((el) => el.className.includes("z-20"))) === true, "selected Marketing pin 1 is not raised above others");
  await commentPlain.click();
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "false", "non-spatial selection left pin 1 selected");
  check((await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').getAttribute("aria-pressed")) === "false", "non-spatial selection left pin 2 selected");
  check((await commentPlain.getAttribute("aria-pressed")) === "true", "non-spatial comment item not selected");
  check((await commentPlain.evaluate((el) => el.closest("li")?.getAttribute("aria-current"))) === "true", "non-spatial comment item missing aria-current");
  await marketing.locator('[data-spatial-overlay] [data-pin-number="2"]').click();
  await marketing.screenshot({ path: join(artifacts, "phase2b-marketing-revision-pins.png"), fullPage: true });
  pass("Marketing pin/list selection syncs both ways; non-spatial comment selectable without a pin");

  // Navigate to target B: only its own pin/list entries appear; selection is cleared; focus stays on the strip.
  const slide2Marketing = marketing.getByRole("button", { name: "Slide 2" });
  await slide2Marketing.focus();
  await marketing.keyboard.press("Enter");
  await waitForImage(marketing, "Slide 2 of 2", 500, 1000);
  await marketing.getByText("Image 2 of 2", { exact: true }).waitFor();
  check(await slide2Marketing.evaluate((el) => document.activeElement === el), "Marketing slide focus was lost after switching to Slide 2");
  const bPins = await pinMetrics(marketing);
  check(bPins.pins.length === 1, `expected 1 pin on target B, got ${bPins.pins.length}`);
  check(bPins.pins[0].label === "Pin 1 of 1 on Image 2 of 2, E2E Admin: Pin B only", `target B pin label was ${bPins.pins[0].label}`);
  check(bPins.pins[0].pressed === "false", "target B pin kept an old selection");
  closeTo(bPins.pins[0].x, 0.4, 0.01, "target B pin X");
  closeTo(bPins.pins[0].y, 0.5, 0.01, "target B pin Y");
  closeTo(bPins.overlay.width / bPins.overlay.height, 0.5, 0.01, "target B letterboxed content ratio");
  check(await commentsCard.getByRole("button").count() === 1, `expected 1 comment item on target B, got ${await commentsCard.getByRole("button").count()}`);
  const commentB1 = commentsCard.getByRole("button", { name: "Pin 1, comment by E2E Admin: Pin B only" });
  await commentB1.waitFor();
  check(await commentsCard.getByText("Pin A one").count() === 0 && await commentsCard.getByText("Plain A note").count() === 0, "target A comments leaked onto target B");
  await marketing.locator('[data-spatial-overlay] [data-pin-number="1"]').click();
  check((await commentB1.getAttribute("aria-pressed")) === "true", "target B pin click did not select its comment item");
  await marketing.getByRole("button", { name: "Slide 1" }).click();
  await waitForImage(marketing, "Slide 1 of 2", 1000, 500);
  check((await pinMetrics(marketing)).pins.length === 2, "returning to target A did not restore its two pins");
  check(await commentsCard.getByRole("button").count() === 3, "returning to target A did not restore its comment list");
  pass("targetId binding isolates target A/B pins and lists; navigation clears selection");

  check(marketingApi.writes.length === 0, `Marketing Revision sent write requests: ${JSON.stringify(marketingApi.writes)}`);
  check(marketingApi.unmocked.length === 0, `unmocked API calls on Marketing page: ${JSON.stringify(marketingApi.unmocked)}`);
  check(adminPageErrors.length === 0, `Admin page errors: ${JSON.stringify(adminPageErrors)}`);
  check(marketingPageErrors.length === 0, `Marketing page errors: ${JSON.stringify(marketingPageErrors)}`);
  pass("no API writes on Marketing; no unmocked API calls; no uncaught page errors");

  await marketingContext.close();
  pass(`screenshots: ${join("apps/web/e2e/artifacts", "phase2b-admin-review-pins.png")}, ${join("apps/web/e2e/artifacts", "phase2b-marketing-revision-pins.png")}`);
} catch (err) {
  exitCode = 1;
  console.error(`FAIL phase2b-spatial-review: ${err?.message || err}`);
  if (err?.stack) console.error(err.stack);
} finally {
  await browser?.close().catch(() => {});
}
process.exit(exitCode);
