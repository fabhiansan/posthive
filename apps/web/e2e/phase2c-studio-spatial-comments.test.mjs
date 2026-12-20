// Phase 2C browser regression: real Canvas Studio (Konva stage) spatial comment pins, slide identity, sync, Hide/Show.
// All API calls are intercepted with deterministic fixtures (no DB writes, no real login); the real Canvas Studio and
// Konva stage render in Edge. Needs the API (3001) and web (3000) dev servers and Edge. Missing prerequisites FAIL
// unless `--allow-skip`. Run from apps/web: node e2e/phase2c-studio-spatial-comments.test.mjs [-- --allow-skip]
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const API = process.env.E2E_API || "http://localhost:3001";
const EDGE = process.env.E2E_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.E2E_ALLOW_SKIP === "1";

const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP phase2c-studio-spatial-comments: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL phase2c-studio-spatial-comments: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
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
  if (!(Math.abs(actual - expected) <= tolerance)) fail(`${msg}: got ${actual}, expected ${expected} (tolerance ${tolerance})`);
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

// ── Fixtures: three Canvas slides (landscape/portrait/square) + one submission with all comment cases ──────────────
const MARKETING_USER = {
  id: "u-member-e2e", email: "marketing-e2e@example.local", name: "E2E Marketing", hasPassword: true, avatarUrl: null,
  timezone: "UTC", emailVerified: true, role: "member",
};
const MARKETING_WORKSPACE = {
  id: "w-marketing-e2e", name: "E2E Workspace", plan: "pro", planStatus: "active", trialEndsAt: null, memberCount: 2,
  role: "member", isActive: true, createdAt: "2026-01-01T00:00:00.000Z", approvalRequired: true, allGroups: true,
};
const INSTANCE_ID = "inst-e2e-studio";
const JOB_ID = "job-e2e-studio";
const SUB_ID = "sub-studio-1";

const rectNode = (id, x, y, width, height, fill) => ({
  id, name: id, parentId: null, x, y, width, height, rotation: 0, opacity: 1, visible: true, permission: "protected", type: "rect", fill,
});
const makeDoc = (width, height, background, accent) => ({
  schemaVersion: 1, width, height, background: { color: background }, nodes: [rectNode("accent", width * 0.1, height * 0.1, width * 0.8, height * 0.8, accent)],
});
const DOCS = {
  land: makeDoc(1000, 500, "#faf8f0", "#4a90d9"),
  port: makeDoc(500, 1000, "#faf8f0", "#d9904a"),
  sq: makeDoc(600, 600, "#faf8f0", "#6abf7b"),
  empty: makeDoc(800, 400, "#faf8f0", "#9b7bd4"),
};
const manifest = { schemaVersion: 1, fields: [] };
const STUDIO_INSTANCE = {
  id: INSTANCE_ID, name: "E2E Spatial Studio", version: 1,
  createdAt: "2026-03-01T00:00:00.000Z", updatedAt: "2026-03-01T00:00:00.000Z",
  overrides: {
    schemaVersion: 2, format: "carousel", slides: 4, fields: [[], [], [], []],
    baseSlideIds: ["base-land", "base-port", "base-sq", "base-empty"], slideIds: ["slide-land", "slide-port", "slide-sq", "slide-empty"],
  },
  review: {
    latestReviewStatus: null, hasChangesSinceSubmitted: false, submissionNumber: null, submittedVersion: null,
    workingVersion: 1, submittedAt: null, latestReviewId: null, comment: null, decidedAt: null,
  },
  submitted: null,
  baseRevision: { number: 2, createdAt: "2026-02-01T00:00:00.000Z" },
  document: DOCS.land,
  manifest,
  slides: [
    { id: "base-land", document: DOCS.land, manifest },
    { id: "base-port", document: DOCS.port, manifest },
    { id: "base-sq", document: DOCS.sq, manifest },
    { id: "base-empty", document: DOCS.empty, manifest },
  ],
};
const STUDIO_JOB = {
  id: JOB_ID, status: "draft", approvalStatus: "rejected", scheduledFor: null, commentText: null, dryRun: false,
  createdAt: "2026-03-01T00:00:00.000Z", updatedAt: "2026-03-05T02:14:00.000Z",
  content: JSON.stringify({ title: "E2E Spatial Studio", canvasInstanceId: INSTANCE_ID }),
  targets: [], designRequest: null, reviewNote: null, reviewedAt: "2026-03-05T02:14:00.000Z", reviewedBy: { name: "E2E Admin" },
  submissions: [{ id: SUB_ID, number: 1, status: "changes_requested", reviewedAt: "2026-03-05T02:14:00.000Z", submittedAt: "2026-03-04T03:12:00.000Z", note: null }],
};
const reviewComment = (id, targetId, position, body, anchorX, anchorY) => ({
  id, targetId, position, body, categories: ["design"], authorName: "E2E Admin", createdAt: "2026-03-05T02:10:00.000Z", anchorX, anchorY,
});
const STUDIO_REVIEW = {
  submission: {
    id: SUB_ID, number: 1, status: "changes_requested", submittedAt: "2026-03-04T03:12:00.000Z",
    submitter: { name: "E2E Marketing" }, isResubmission: false, revision: 0, note: null,
    revisionCategories: ["design"], generalNote: null, textSuggestions: null,
  },
  post: { id: JOB_ID, scheduledFor: null },
  content: {}, commentText: null, channels: [], artifacts: [], path: "A", designer: null,
  targets: [
    { id: "target-land", position: 1, kind: "image", mediaUrl: "/e2e-img/landscape.png", posterUrl: null, width: 1000, height: 500, slideId: "slide-land" },
    { id: "target-port", position: 2, kind: "image", mediaUrl: "/e2e-img/portrait.png", posterUrl: null, width: 500, height: 1000, slideId: "slide-port" },
    { id: "target-sq", position: 3, kind: "image", mediaUrl: "/e2e-img/square.png", posterUrl: null, width: 600, height: 600, slideId: "slide-sq" },
    { id: "target-empty", position: 4, kind: "image", mediaUrl: "/e2e-img/empty.png", posterUrl: null, width: 800, height: 400, slideId: "slide-empty" },
    { id: "target-gone", position: 4, kind: "image", mediaUrl: "/e2e-img/landscape.png", posterUrl: null, width: 800, height: 800, slideId: "slide-removed" },
    { id: "target-mismatch", position: 1, kind: "image", mediaUrl: "/e2e-img/landscape.png", posterUrl: null, width: 1200, height: 500, slideId: "slide-land" },
  ],
  previousRejection: null,
  comments: [
    reviewComment("c-l1", "target-land", 1, "Landscape pin 1", 0.25, 0.6),
    reviewComment("c-l2", "target-land", 1, "Landscape pin 2", 0.75, 0.3),
    reviewComment("c-l-over-a", "target-land", 1, "Overlap A", 0.5, 0.5),
    reviewComment("c-l-over-b", "target-land", 1, "Overlap B", 0.5, 0.5),
    reviewComment("c-l-plain", "target-land", 1, "Plain landscape note", null, null),
    reviewComment("c-l-mismatch", "target-mismatch", 1, "Mismatch slide comment", 0.4, 0.4),
    reviewComment("c-p1", "target-port", 2, "Portrait pin", 0.4, 0.5),
    reviewComment("c-s1", "target-sq", 3, "Square pin", 0.2, 0.8),
    reviewComment("c-empty", "target-empty", 4, "Empty slide note", null, null),
    reviewComment("c-gone", "target-gone", 4, "Removed slide comment", 0.5, 0.5),
    reviewComment("c-legacy", "target-legacy-missing", 5, "Legacy comment", 0.2, 0.2),
  ],
  canDecide: false,
};

// Expected anchors and doc sizes for alignment checks (pin numbering is per verified review target).
const SLIDE1_ANCHORS = [
  { number: 1, anchorX: 0.25, anchorY: 0.6, body: "Landscape pin 1" },
  { number: 2, anchorX: 0.75, anchorY: 0.3, body: "Landscape pin 2" },
  { number: 3, anchorX: 0.5, anchorY: 0.5, body: "Overlap A" },
  { number: 4, anchorX: 0.5, anchorY: 0.5, body: "Overlap B" },
];
const SLIDE2_ANCHORS = [{ number: 1, anchorX: 0.4, anchorY: 0.5, body: "Portrait pin" }];
const SLIDE3_ANCHORS = [{ number: 1, anchorX: 0.2, anchorY: 0.8, body: "Square pin" }];

// ── API interception: deterministic fixtures only; unknown writes fail the test ────────────────────────────────────
const jsonFulfill = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
function createApiHandler({ user, workspace }) {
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
    if (path === `/canvas/instances/${INSTANCE_ID}` && method === "GET") return jsonFulfill(route, { instance: STUDIO_INSTANCE });
    if (path === `/jobs/${JOB_ID}` && method === "GET") return jsonFulfill(route, STUDIO_JOB);
    if (path === `/jobs/${JOB_ID}/submissions/${SUB_ID}/review` && method === "GET") return jsonFulfill(route, STUDIO_REVIEW);

    unmocked.push(record);
    return jsonFulfill(route, { error: `Unmocked API ${method} ${path}` }, 404);
  };
  return { handler, records, writes, unmocked };
}

// ── Browser measurements (dev hook only in the test; production overlay uses the onViewChange seam) ──────────────────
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
        width: r.width,
        height: r.height,
        centerX: r.left + r.width / 2,
        centerY: r.top + r.height / 2,
      };
    }),
  };
});
const waitUntil = async (fn, label, timeout = 15000) => {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  fail(`Timed out waiting for ${label}`);
};
async function assertPinsAligned(page, doc, anchors, label, tolerance = 1.5) {
  const state = await studioState(page);
  check(state.hasHook && state.stage && state.host && state.overlay, `${label}: missing stage host/overlay/dev hook`);
  closeTo(state.overlay.left, state.host.left, 1.5, `${label}: overlay left vs stage host`);
  closeTo(state.overlay.top, state.host.top, 1.5, `${label}: overlay top vs stage host`);
  closeTo(state.overlay.width, state.host.width, 1.5, `${label}: overlay width vs stage host`);
  closeTo(state.overlay.height, state.host.height, 1.5, `${label}: overlay height vs stage host`);
  check(state.pins.length === anchors.length, `${label}: expected ${anchors.length} pins, got ${state.pins.length} (${state.pins.map((p) => p.label).join(" | ")})`);
  for (const expected of anchors) {
    const pin = state.pins.find((p) => p.number === expected.number && p.label?.includes(expected.body));
    check(Boolean(pin), `${label}: missing pin ${expected.number} for ${expected.body}: ${JSON.stringify(state.pins.map((p) => p.label))}`);
    const relX = state.stage.x + expected.anchorX * doc.width * state.stage.scaleX;
    const relY = state.stage.y + expected.anchorY * doc.height * state.stage.scaleY;
    closeTo(pin.centerX, state.host.left + relX, tolerance, `${label}: pin ${expected.number} center X vs artboard transform`);
    closeTo(pin.centerY, state.host.top + relY, tolerance, `${label}: pin ${expected.number} center Y vs artboard transform`);
    closeTo(parseFloat(pin.cssX), relX, tolerance, `${label}: pin ${expected.number} CSS --pin-x`);
    closeTo(parseFloat(pin.cssY), relY, tolerance, `${label}: pin ${expected.number} CSS --pin-y`);
  }
  return state;
}
const fitView = (host, doc) => {
  const scale = Math.min(1, Math.max(0.05, Math.min((host.width - 96) / doc.width, (host.height - 96) / doc.height)));
  return { scale, x: (host.width - doc.width * scale) / 2, y: (host.height - doc.height * scale) / 2 };
};

let browser;
let exitCode = 0;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const api = createApiHandler({ user: MARKETING_USER, workspace: MARKETING_WORKSPACE });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 }, deviceScaleFactor: 1 });
  await context.route(/^http:\/\/(localhost|127\.0\.0\.1):3001\//, api.handler);
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.goto(`${WEB}/canvas/${INSTANCE_ID}?post=${JOB_ID}&returnTo=/jobs/${JOB_ID}/revision`, { waitUntil: "domcontentloaded" });
  await page.locator('input[aria-label="Design name"]').first().waitFor({ timeout: 45000 });
  await page.locator("[data-studio-spatial-overlay] [data-pin-number]").first().waitFor({ timeout: 30000 });
  await page.locator('[role="status"]', { hasText: "Opening Canvas" }).waitFor({ state: "detached", timeout: 30000 }).catch(() => {});
  await waitUntil(async () => (await studioState(page)).hasHook, "Canvas dev hook with stage transform");
  pass("Canvas Studio opened with mocked auth/instance/review and the real Konva stage rendered");

  // 1. Landscape slide: 4 mapped pins; non-spatial, dimension-mismatch, removed and legacy comments have no pins.
  let state = await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "landscape initial fit");
  check(state.pins.every((p) => p.width >= 40 && p.height >= 40), `pin touch target below 40px: ${JSON.stringify(state.pins.map((p) => [p.width, p.height]))}`);
  check(state.pins.every((p) => p.className.includes("focus-visible:ring")), "pin missing focus-visible ring");
  check(state.pins.every((p) => p.className.includes("left-(--pin-x)") && p.className.includes("top-(--pin-y)")), "pin does not position via CSS variables");
  check(state.pins[0].label === "Pin 1 of 4 on Slide 1, E2E Admin: Landscape pin 1", `pin 1 label was ${state.pins[0].label}`);
  check(!state.pins.some((p) => /Plain|Mismatch|Removed|Legacy|Portrait|Square/.test(p.label ?? "")), `unexpected pin label: ${JSON.stringify(state.pins.map((p) => p.label))}`);
  const hideButton = page.getByRole("button", { name: "Hide Comments" });
  check(await hideButton.count() === 1, "Hide Comments control is missing");
  check((await hideButton.getAttribute("aria-pressed")) === null, "Hide Comments must not expose a contradictory aria-pressed");
  check((await hideButton.getAttribute("class")).includes("focus-visible:ring-neutral-950"), "Hide Comments is missing the strong focus ring");
  check(await hideButton.evaluate((el) => [...el.querySelectorAll("span")].some((s) => s.textContent?.includes("Hide Comments") && s.className.includes("max-sm:sr-only"))), "Hide Comments label is not collapsed below sm");
  check(await hideButton.locator("svg").count() >= 1, "Hide Comments icon is missing");
  pass("4 spatially mapped pins align to the landscape artboard content bounds at initial fit; skipped comments produce no pins");

  // 2. Toolbar zoom in/out/fit keeps every pin aligned.
  const initialScale = state.stage.scaleX;
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await waitUntil(async () => (await studioState(page)).stage.scaleX > initialScale + 1e-4, "toolbar zoom in");
  state = await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "after toolbar zoom in");
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  await waitUntil(async () => (await studioState(page)).stage.scaleX < state.stage.scaleX - 1e-4, "toolbar zoom out");
  await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "after toolbar zoom out");
  await page.locator('button[title="Fit to screen"]').click();
  await waitUntil(async () => Math.abs((await studioState(page)).stage.scaleX - initialScale) < 1e-4, "toolbar fit");
  await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "after toolbar fit");
  pass("pins stay aligned through toolbar zoom in, zoom out and fit");

  // 3. Wheel pan and Ctrl+wheel zoom (real Konva wheel handler) keep pins aligned.
  const beforeWheel = (await studioState(page)).stage;
  await page.evaluate(() => {
    const stage = window.__liltCanvas.stage;
    const content = stage.container().querySelector(".konvajs-content");
    const r = content.getBoundingClientRect();
    content.dispatchEvent(new WheelEvent("wheel", { deltaX: 120, deltaY: 80, bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  });
  await waitUntil(async () => { const s = (await studioState(page)).stage; return Math.abs(s.x - beforeWheel.x) > 1 || Math.abs(s.y - beforeWheel.y) > 1; }, "wheel pan");
  await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "after wheel pan");
  const beforeWheelZoom = (await studioState(page)).stage;
  await page.evaluate(() => {
    const stage = window.__liltCanvas.stage;
    const content = stage.container().querySelector(".konvajs-content");
    const r = content.getBoundingClientRect();
    content.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  });
  await waitUntil(async () => Math.abs((await studioState(page)).stage.scaleX - beforeWheelZoom.scaleX) > 1e-4, "ctrl+wheel zoom");
  await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "after wheel zoom");
  pass("pins stay aligned through wheel pan and Ctrl+wheel zoom");

  // 4. Space+drag stage pan keeps pins aligned, then fit.
  await page.locator('button[title="Fit to screen"]').click();
  await waitUntil(async () => Math.abs((await studioState(page)).stage.scaleX - initialScale) < 1e-4, "fit before stage drag");
  const hostBox = (await studioState(page)).host;
  const dragStart = { x: hostBox.left + 80, y: hostBox.top + 80 };
  await page.mouse.click(dragStart.x, dragStart.y);
  const beforeDrag = (await studioState(page)).stage;
  await page.keyboard.down("Space");
  await page.mouse.move(dragStart.x, dragStart.y);
  await page.mouse.down();
  await page.mouse.move(dragStart.x + 70, dragStart.y + 45, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Space");
  await waitUntil(async () => { const s = (await studioState(page)).stage; return Math.abs(s.x - beforeDrag.x) > 5 || Math.abs(s.y - beforeDrag.y) > 5; }, "space + drag pan");
  await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "after stage drag pan");
  pass("pins stay aligned after Space + drag stage pan");

  // 5. Window resize: Fit follows responsive layout and pins stay aligned.
  await page.locator('button[title="Fit to screen"]').click();
  await waitUntil(async () => Math.abs((await studioState(page)).stage.scaleX - initialScale) < 1e-4, "fit before resize");
  const beforeResize = await studioState(page);
  await page.setViewportSize({ width: 1220, height: 900 });
  await waitUntil(async () => { const s = await studioState(page); return s.host && Math.abs(s.host.width - beforeResize.host.width) > 10 && Math.abs(s.stage.scaleX - beforeResize.stage.scaleX) > 1e-4; }, "responsive resize");
  await page.waitForTimeout(150);
  state = await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "after window resize");
  const expectedFit = fitView(state.host, DOCS.land);
  closeTo(state.stage.scaleX, expectedFit.scale, 0.005, "fit scale after resize");
  closeTo(state.stage.x, expectedFit.x, 1.5, "fit x after resize");
  closeTo(state.stage.y, expectedFit.y, 1.5, "fit y after resize");
  pass(`window resize re-fit the artboard (${beforeResize.host.width}px -> ${state.host.width}px host) and pins stayed aligned`);

  // 6. Slide switching: active-slide-only pins on portrait/square/landscape, no drift on return.
  const slideButton = (n) => page.locator(`ol[aria-label="Slides"] button[aria-label="Slide ${n}"]`);
  const slide1Snapshot = (await studioState(page)).pins.map((p) => [p.label, p.cssX, p.cssY]);
  await slideButton(2).click();
  await waitUntil(async () => (await studioState(page)).pins.some((p) => p.label?.includes("on Slide 2")), "portrait slide pins");
  await assertPinsAligned(page, DOCS.port, SLIDE2_ANCHORS, "portrait slide");
  await slideButton(3).click();
  await waitUntil(async () => (await studioState(page)).pins.some((p) => p.label?.includes("on Slide 3")), "square slide pins");
  await assertPinsAligned(page, DOCS.sq, SLIDE3_ANCHORS, "square slide");
  await slideButton(1).click();
  await waitUntil(async () => (await studioState(page)).pins.length === 4, "landscape slide pins restored");
  await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "landscape after slide return");
  check(JSON.stringify((await studioState(page)).pins.map((p) => [p.label, p.cssX, p.cssY])) === JSON.stringify(slide1Snapshot), "pins drifted after switching away and back");
  pass("slide switching shows only the active slide's pins for its document size, with no drift on return");

  // 7. Pin click -> opens/focuses the Comments panel; list click -> navigates and selects the pin.
  check((await page.getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")) === "false", "Comments tab started active");
  await page.locator('[data-studio-spatial-overlay] [data-pin-number="1"]').click();
  await waitUntil(async () => (await page.getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")) === "true", "Comments tab auto-open");
  const CAT = "; Categories: Design";
  const sidebarName = (name) => `${name}${CAT}`;
  const listPin1 = page.getByRole("button", { name: sidebarName("Pin 1, comment by E2E Admin: Landscape pin 1") });
  await listPin1.waitFor({ timeout: 5000 });
  await waitUntil(async () => listPin1.evaluate((el) => document.activeElement === el), "comment item focused after pin click");
  check((await listPin1.getAttribute("aria-pressed")) === "true", "list item not selected after pin click");
  check((await listPin1.evaluate((el) => el.closest("li")?.getAttribute("aria-current"))) === null, "selected list item should not add a redundant aria-current");
  check((await listPin1.evaluate((el) => el.closest("li")?.className.includes("border-brand-700"))) === true, "selected list item is missing its selected style");
  check((await page.locator('[data-studio-spatial-overlay] [data-pin-number="1"]').getAttribute("aria-pressed")) === "true", "pin not selected after pin click");
  const listPortrait = page.getByRole("button", { name: sidebarName("Pin 1, comment by E2E Admin: Portrait pin") });
  await listPortrait.click();
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")) === "true", "slide 2 active after comment click");
  await waitUntil(async () => (await studioState(page)).pins.some((p) => p.label === "Pin 1 of 1 on Slide 2, E2E Admin: Portrait pin" && p.pressed === "true"), "portrait pin selected after list click");
  await assertPinsAligned(page, DOCS.port, SLIDE2_ANCHORS, "portrait after list navigation");
  await page.getByRole("button", { name: sidebarName("Pin 2, comment by E2E Admin: Landscape pin 2") }).click();
  await waitUntil(async () => (await studioState(page)).pins.some((p) => p.label === "Pin 2 of 4 on Slide 1, E2E Admin: Landscape pin 2" && p.pressed === "true"), "landscape pin 2 selected after list click");
  pass("pin click auto-opens and focuses its sidebar comment; list click navigates to the slide and highlights its pin");

  // 8. Sidebar shows spatial + non-spatial + removed/legacy/mismatch labels; no pin for those.
  const slide1Region = page.getByRole("region", { name: "Slide 1" });
  const mismatchButton = slide1Region.getByRole("button", { name: "Comment by E2E Admin: Mismatch slide comment; Mapping unavailable: slide size changed; Categories: Design" });
  await mismatchButton.waitFor({ timeout: 5000 });
  check((await mismatchButton.textContent()).includes("Mapping unavailable: slide size changed"), "dimension-mismatch label missing");
  check(!(await mismatchButton.textContent()).includes("Pin "), "dimension-mismatch comment shows a pin");
  const plainButton = slide1Region.getByRole("button", { name: sidebarName("Comment by E2E Admin: Plain landscape note") });
  check(!(await plainButton.textContent()).includes("Pin "), "non-spatial comment shows a pin");
  const removedRegion = page.getByRole("region", { name: "Slide 4 (removed)" });
  check((await removedRegion.textContent()).includes("Removed slide comment"), "removed comment missing");
  check(!(await removedRegion.textContent()).includes("Pin "), "removed comment shows a pin");
  const legacyRegion = page.getByRole("region", { name: "Slide 5 (legacy mapping unavailable)" });
  check((await legacyRegion.textContent()).includes("Legacy comment"), "legacy comment missing");
  check(!(await legacyRegion.textContent()).includes("Pin "), "legacy comment shows a pin");
  pass("Comments panel lists spatial, non-spatial, removed, legacy and size-mismatch comments with explicit labels and no stray pins");

  // 9. Overlapping pins are distinct, individually selectable and keyboard reachable; sidebar selection raises the pin.
  const overlapState = await studioState(page);
  const pin3 = overlapState.pins.find((p) => p.number === 3);
  const pin4 = overlapState.pins.find((p) => p.number === 4);
  check(pin3 && pin4 && pin3.cssX === pin4.cssX && pin3.cssY === pin4.cssY, "overlap fixture pins are not coincident");
  await page.getByRole("button", { name: sidebarName("Pin 3, comment by E2E Admin: Overlap A") }).click();
  let overState = await studioState(page);
  check(overState.pins.find((p) => p.number === 3)?.pressed === "true" && overState.pins.find((p) => p.number === 4)?.pressed === "false", "overlap pin 3 not selected exclusively");
  check(overState.pins.find((p) => p.number === 3)?.className.split(/\s+/).includes("z-30"), "selected overlap pin 3 not raised");
  await page.getByRole("button", { name: sidebarName("Pin 4, comment by E2E Admin: Overlap B") }).click();
  overState = await studioState(page);
  check(overState.pins.find((p) => p.number === 4)?.pressed === "true" && overState.pins.find((p) => p.number === 3)?.pressed === "false", "overlap pin 4 not selected exclusively");
  check(overState.pins.find((p) => p.number === 4)?.className.split(/\s+/).includes("z-30"), "selected overlap pin 4 not raised");
  await page.locator('[data-studio-spatial-overlay] [data-pin-number="3"]').focus();
  await page.keyboard.press("Tab");
  check((await page.evaluate(() => document.activeElement?.getAttribute("data-pin-number"))) === "4", "Tab did not move from overlap pin 3 to pin 4");
  pass("overlapping pins remain distinct, keyboard reachable and individually selectable from the list");

  // 10. Removed/legacy comments stay selected/readable without navigating or placing pins.
  await page.getByRole("button", { name: "Slide 2" }).first().click(); // sidebar heading navigates back to slide 2
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")) === "true", "slide 2 active via sidebar heading");
  const removedBtn = page.getByRole("button", { name: sidebarName("Comment by E2E Admin: Removed slide comment") });
  await removedBtn.click();
  check((await removedBtn.getAttribute("aria-pressed")) === "true", "removed comment not selected");
  check((await page.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")) === "true", "removed comment navigated the Studio");
  check((await studioState(page)).pins.every((p) => p.pressed === "false"), "removed comment selected a pin");
  const legacyBtn = page.getByRole("button", { name: sidebarName("Comment by E2E Admin: Legacy comment") });
  await legacyBtn.click();
  check((await legacyBtn.getAttribute("aria-pressed")) === "true", "legacy comment not selected");
  check((await page.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")) === "true", "legacy comment navigated the Studio");
  await page.getByRole("button", { name: sidebarName("Pin 1, comment by E2E Admin: Landscape pin 1") }).click();
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 1" }).getAttribute("aria-current")) === "true", "slide 1 active after landscape comment click");
  await page.screenshot({ path: join(artifacts, "phase2c-studio-pins.png"), fullPage: true });
  pass("removed/legacy comments remain selectable without navigating or placing pins");

  // 11. Hide / Show Comments removes only the stage overlay; sidebar/navigation stay usable while hidden.
  await page.getByRole("button", { name: "Hide Comments" }).click();
  const showButton = page.getByRole("button", { name: "Show Comments" });
  await showButton.waitFor({ timeout: 5000 });
  check((await showButton.getAttribute("aria-pressed")) === null, "Show Comments must not expose a contradictory aria-pressed");
  check((await studioState(page)).pins.length === 0, "pins stayed visible after Hide Comments");
  check((await page.locator("[data-studio-spatial-overlay]").count()) === 0, "overlay container stayed after Hide Comments");
  check((await page.getByRole("tab", { name: "Comments" }).count()) === 1, "Comments tab disappeared while hidden");
  const portraitBtn = page.getByRole("button", { name: sidebarName("Pin 1, comment by E2E Admin: Portrait pin") });
  await portraitBtn.waitFor({ timeout: 5000 });
  await portraitBtn.click();
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 2" }).getAttribute("aria-current")) === "true", "navigation while hidden");
  check((await portraitBtn.getAttribute("aria-pressed")) === "true", "list selection broke while hidden");
  check((await studioState(page)).pins.length === 0, "pins appeared while hidden after navigation");
  await page.screenshot({ path: join(artifacts, "phase2c-studio-hidden.png"), fullPage: true });
  await showButton.click();
  await page.getByRole("button", { name: "Hide Comments" }).waitFor({ timeout: 5000 });
  await waitUntil(async () => {
    const s = await studioState(page);
    return s.pins.length === 1 && s.pins[0].label === "Pin 1 of 1 on Slide 2, E2E Admin: Portrait pin" && s.pins[0].pressed === "true";
  }, "pins restored with selection after Show");
  await assertPinsAligned(page, DOCS.port, SLIDE2_ANCHORS, "portrait after Show");
  // Hide state persists across slide switches until Show.
  await page.getByRole("button", { name: "Hide Comments" }).click();
  await slideButton(3).click();
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 3" }).getAttribute("aria-current")) === "true", "slide 3 while hidden");
  check((await studioState(page)).pins.length === 0, "hidden state was lost on slide switch");
  await page.getByRole("button", { name: "Show Comments" }).click();
  await waitUntil(async () => (await studioState(page)).pins.some((p) => p.label === "Pin 1 of 1 on Slide 3, E2E Admin: Square pin"), "square pin after Show");
  await assertPinsAligned(page, DOCS.sq, SLIDE3_ANCHORS, "square after Show");
  await slideButton(2).click();
  await waitUntil(async () => (await studioState(page)).pins.some((p) => p.label?.includes("on Slide 2")), "portrait slide for screenshot");
  await page.screenshot({ path: join(artifacts, "phase2c-studio-slide2.png"), fullPage: true });
  pass("Hide/Show Comments hides only the overlay, keeps the sidebar navigating, and persists across slides");

  // 11b. Studio-wide Hide/Show eligibility: Slide 4 has only a non-spatial comment, so it has no pins on that slide,
  // yet the control stays available because other slides do; hidden state persists across it and back.
  await slideButton(4).click();
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 4", exact: true }).getAttribute("aria-current")) === "true", "no-pin slide 4 active");
  check(await page.getByRole("button", { name: "Hide Comments" }).count() === 1, "Hide/Show control missing on the no-pin slide");
  check((await studioState(page)).pins.length === 0, "no-pin slide rendered pins");
  check(await page.locator("[data-studio-spatial-overlay]").count() === 0, "no-pin slide rendered an overlay container");
  check(await page.getByRole("tab", { name: "Comments" }).count() >= 1, "Comments tab missing on the no-pin slide");
  const emptyNoteBtn = page.getByRole("region", { name: "Slide 4", exact: true }).getByRole("button", { name: sidebarName("Comment by E2E Admin: Empty slide note") });
  await emptyNoteBtn.waitFor({ timeout: 5000 });
  await emptyNoteBtn.click();
  check((await emptyNoteBtn.getAttribute("aria-pressed")) === "true", "no-pin slide comment not selectable");
  await slideButton(1).click();
  await waitUntil(async () => (await studioState(page)).pins.length === 4, "landscape slide before hiding for empty-slide round trip");
  await page.getByRole("button", { name: "Hide Comments" }).click();
  await slideButton(4).click();
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 4", exact: true }).getAttribute("aria-current")) === "true", "no-pin slide 4 while hidden");
  check(await page.getByRole("button", { name: "Show Comments" }).count() === 1, "Show Comments missing on the no-pin slide while hidden");
  check((await studioState(page)).pins.length === 0, "hidden no-pin slide unexpectedly rendered pins");
  await slideButton(1).click();
  await waitUntil(async () => (await page.getByRole("region", { name: "Slide 1", exact: true }).getAttribute("aria-current")) === "true", "landscape slide back while hidden");
  check(await page.getByRole("button", { name: "Show Comments" }).count() === 1, "hidden state was lost returning from the no-pin slide");
  check((await studioState(page)).pins.length === 0, "pins appeared returning from the no-pin slide while hidden");
  await page.getByRole("button", { name: "Show Comments" }).click();
  await waitUntil(async () => (await studioState(page)).pins.length === 4, "pins restored after hidden round trip via no-pin slide");
  await assertPinsAligned(page, DOCS.land, SLIDE1_ANCHORS, "landscape after hidden round trip via no-pin slide");
  pass("no-pin Slide 4 keeps Hide/Show and Comments accessible with no pins; hidden state persists across it and back");

  // 12. Production overlay uses the onViewChange callback, not the dev hook: remove the hook, fit, and check alignment.
  await slideButton(1).click();
  await waitUntil(async () => (await studioState(page)).pins.length === 4, "landscape slide for hookless check");
  const currentFitScale = (await studioState(page)).stage.scaleX;
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await waitUntil(async () => (await studioState(page)).stage.scaleX > currentFitScale + 1e-4, "manual zoom before hook removal");
  await page.evaluate(() => { delete window.__liltCanvas; });
  await page.locator('button[title="Fit to screen"]').click();
  const hookless = await page.evaluate(() => ({ hook: Boolean(window.__liltCanvas) }));
  const host = (await page.evaluate(() => {
    const overlay = document.querySelector("[data-studio-spatial-overlay]");
    const r = overlay.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }));
  const expected = fitView(host, DOCS.land);
  const expectedPin1X = expected.x + 0.25 * DOCS.land.width * expected.scale;
  await waitUntil(async () => page.evaluate((targetX) => {
    const els = [...document.querySelectorAll("[data-studio-spatial-overlay] [data-pin-number]")];
    if (els.length !== 4) return false;
    return Math.abs(parseFloat(els[0].style.getPropertyValue("--pin-x")) - targetX) < 1.5;
  }, expectedPin1X), "overlay re-aligned from onViewChange without dev hook");
  const hooklessPins = await page.evaluate(() => [...document.querySelectorAll("[data-studio-spatial-overlay] [data-pin-number]")].map((el) => {
    const r = el.getBoundingClientRect();
    return { number: Number(el.getAttribute("data-pin-number")), label: el.getAttribute("aria-label"), x: r.left + r.width / 2, y: r.top + r.height / 2, cssX: parseFloat(el.style.getPropertyValue("--pin-x")), cssY: parseFloat(el.style.getPropertyValue("--pin-y")) };
  }));
  check(hooklessPins.length === 4, `hookless fit expected 4 pins, got ${hooklessPins.length}`);
  for (const a of SLIDE1_ANCHORS) {
    const pin = hooklessPins.find((p) => p.number === a.number && p.label?.includes(a.body));
    check(Boolean(pin), `hookless fit: missing pin ${a.number} ${a.body}`);
    const relX = expected.x + a.anchorX * DOCS.land.width * expected.scale;
    const relY = expected.y + a.anchorY * DOCS.land.height * expected.scale;
    closeTo(pin.x, host.left + relX, 1.5, `hookless fit pin ${a.number} center X`);
    closeTo(pin.y, host.top + relY, 1.5, `hookless fit pin ${a.number} center Y`);
    closeTo(pin.cssX, relX, 1.5, `hookless fit pin ${a.number} CSS X`);
    closeTo(pin.cssY, relY, 1.5, `hookless fit pin ${a.number} CSS Y`);
  }
  check(!hookless.hook, "fit re-created the dev hook; cannot prove the overlay came from onViewChange");
  pass("fit re-aligned via onViewChange with window.__liltCanvas deleted (production overlay did not use the dev hook)");

  await context.close();

  // 13. Narrow (<lg) viewport: a pin click opens the right-sheet Comments panel with the comment selected and focused.
  const narrowContext = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  await narrowContext.route(/^http:\/\/(localhost|127\.0\.0\.1):3001\//, api.handler);
  const narrow = await narrowContext.newPage();
  const narrowErrors = [];
  narrow.on("pageerror", (err) => narrowErrors.push(String(err)));
  await narrow.goto(`${WEB}/canvas/${INSTANCE_ID}?post=${JOB_ID}`, { waitUntil: "domcontentloaded" });
  await narrow.locator("[data-studio-spatial-overlay] [data-pin-number]").first().waitFor({ timeout: 45000 });
  await narrow.locator('[role="status"]', { hasText: "Opening Canvas" }).waitFor({ state: "detached", timeout: 30000 }).catch(() => {});
  check(await narrow.getByRole("button", { name: "Properties, assistant and comments" }).count() === 1, "narrow right-panel trigger label is missing comments");
  check(await narrow.getByRole("dialog").count() === 0, "narrow right sheet started open");
  await narrow.locator('[data-studio-spatial-overlay] [data-pin-number="1"]').click();
  const sheet = narrow.getByRole("dialog", { name: "Properties, assistant and comments" });
  await sheet.waitFor({ timeout: 5000 });
  check((await sheet.getByRole("tab", { name: "Comments" }).getAttribute("aria-selected")) === "true", "narrow sheet did not open on the Comments tab");
  const narrowComment = sheet.getByRole("button", { name: sidebarName("Pin 1, comment by E2E Admin: Landscape pin 1") });
  await narrowComment.waitFor({ timeout: 5000 });
  check((await narrowComment.getAttribute("aria-pressed")) === "true", "narrow sheet comment not selected");
  await waitUntil(async () => narrowComment.evaluate((el) => document.activeElement === el), "narrow sheet comment focused");
  check(narrowErrors.length === 0, `narrow page errors: ${JSON.stringify(narrowErrors)}`);
  await narrow.screenshot({ path: join(artifacts, "phase2c-studio-narrow-sheet.png"), fullPage: true });
  await narrowContext.close();
  pass("narrow viewport pin click opens the right Comments sheet with the comment selected and focused");

  // Final integrity: no DB writes, no unmocked requests, no page errors.
  check(api.writes.length === 0, `Studio sent API writes: ${JSON.stringify(api.writes)}`);
  check(api.unmocked.length === 0, `Unmocked API calls: ${JSON.stringify(api.unmocked)}`);
  check(pageErrors.length === 0, `Page errors: ${JSON.stringify(pageErrors)}`);
  pass("no API writes, no unmocked requests, no uncaught page errors");
  pass(`screenshots: ${join("apps/web/e2e/artifacts", "phase2c-studio-pins.png")}, ${join("apps/web/e2e/artifacts", "phase2c-studio-hidden.png")}, ${join("apps/web/e2e/artifacts", "phase2c-studio-slide2.png")}, ${join("apps/web/e2e/artifacts", "phase2c-studio-narrow-sheet.png")}`);
} catch (err) {
  exitCode = 1;
  console.error(`FAIL phase2c-studio-spatial-comments: ${err?.message || err}`);
  if (err?.stack) console.error(err.stack);
} finally {
  await browser?.close().catch(() => {});
}
process.exit(exitCode);
