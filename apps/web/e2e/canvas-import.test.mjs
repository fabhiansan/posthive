// F4.5 browser regression: the Figma (.fig) import lifecycle on the real designer sample.
// Covers: a normal import (frame list, selection, the details panel, conversion, redirect to the editor), Cancel with the
// frame list open, Cancel during the upload, the distinct upload / parsing statuses, a new import after each of those (the server allows one open session per
// person, so a leftover session would answer FIG_BUSY), and the heartbeat the open dialog sends every ~20 s.
// Not covered here: expiry by inactivity and the tab-close DELETE, which need the server or the browser to be stopped.
// Needs the API (3001) and web (3000) dev servers, a designer login, Edge and the fixture. Missing prerequisites FAIL unless `--allow-skip`.
// Run: pnpm --filter web test:e2e:import [-- --allow-skip]   (F45_SKIP_HEARTBEAT=1 skips the 21 s heartbeat wait)
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const env = (name, fallback) => process.env[`F45_${name}`] || process.env[`F44_${name}`] || fallback;
const WEB = env("WEB", "http://localhost:3000");
const API = env("API", "http://localhost:3001");
const EMAIL = env("EMAIL", "designer@gmail.com");
const PASSWORD = env("PASSWORD", "F41Verify!2026");
const EDGE = env("EDGE", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = env("FIXTURE", resolve(here, "../../../docs/canvas/figma-import/references/designer-sample-01.fig"));
const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.F45_ALLOW_SKIP === "1" || process.env.F44_ALLOW_SKIP === "1";
const SKIP_HEARTBEAT = process.env.F45_SKIP_HEARTBEAT === "1";

const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP canvas-import: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL canvas-import: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
  process.exit(1);
};
const fail = (msg) => {
  throw new Error(msg);
};
const pass = (msg) => console.log(`PASS ${msg}`);

if (!existsSync(FIXTURE)) unavailable(`fixture not found at ${FIXTURE} (set F45_FIXTURE)`);
if (!existsSync(EDGE)) unavailable(`Edge not found at ${EDGE} (set F45_EDGE)`);
for (const url of [WEB, `${API}/health`]) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(5000) });
  } catch {
    unavailable(`${url} is not reachable`);
  }
}

const artifacts = join(here, "artifacts");
await mkdir(artifacts, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
} catch (err) {
  unavailable(`Edge could not be launched: ${err?.message || err}`);
}
const createdDesigns = [];
let page = null;
let exitCode = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 1 });
  page = await context.newPage();

  try {
    await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
    await page.waitForTimeout(2800);
    await page.fill("#email", EMAIL);
    await page.fill("#password", PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30000 });
  } catch (err) {
    await browser.close().catch(() => {});
    unavailable(`login as ${EMAIL} failed (${String(err?.message || err).split("\n")[0]})`);
  }
  pass("login");

  const dialog = () => page.getByRole("dialog", { name: "Import from Figma" });
  const openDialog = async () => {
    await page.goto(`${WEB}/canvas`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Import from Figma" }).click();
    await dialog().waitFor({ timeout: 10000 });
  };
  const frameGroup = () => dialog().getByRole("radiogroup", { name: "Frames" });
  const alertText = async () => (await dialog().getByRole("alert").first().textContent()) ?? "";

  // Uploads the fixture and returns once a selectable frame is listed (choosing the first page that has one).
  const reachFrames = async () => {
    await dialog().locator("#fig-file").setInputFiles(FIXTURE);
    await dialog().getByRole("button", { name: "Read file" }).click();
    const choose = dialog().locator("button:has(span:text-is('Choose'))");
    const outcome = dialog().locator("[role=alert], [role=radiogroup], button:has(span:text-is('Choose'))").first();
    await outcome.waitFor({ timeout: 90000 });
    if (await dialog().getByRole("alert").count()) fail(`the upload was refused: ${await alertText()}`);
    const pages = await choose.count();
    for (let i = 0; i < Math.max(pages, 1); i++) {
      if (pages > 0) {
        if (!(await choose.count())) await dialog().getByRole("button", { name: "Other page" }).click();
        await choose.nth(i).click();
        await dialog().locator("[role=alert], [role=radiogroup], :text('no frames to import')").first().waitFor({ timeout: 60000 });
      }
      if (await dialog().getByRole("alert").count()) fail(`reading the frames was refused: ${await alertText()}`);
      if (await frameGroup().locator("input[type=radio]:not([disabled])").count()) return;
    }
    fail("the fixture lists no selectable frame on any page");
  };

  // The heading of a closed dialog is gone; Escape, backdrop and Cancel all go through the same close.
  const closed = () => dialog().waitFor({ state: "detached", timeout: 10000 });

  // ── 1. Normal import: frame list, selection, details panel, conversion, editor ───────────────────────────────────
  await openDialog();
  // Record every status the dialog shows while the file goes up and the importer starts (the worker boot takes seconds).
  await page.evaluate(() => {
    window.__figSeen = new Set();
    const note = () => {
      const text = document.body.textContent ?? "";
      for (const key of ["Starting the importer and reading the file", "Uploading and reading the file"]) if (text.includes(key)) window.__figSeen.add(key);
      if (/Uploading [\d.]+ MB of [\d.]+ MB \(\d+%\)/.test(text)) window.__figSeen.add("measured upload");
    };
    window.__figTimer = setInterval(note, 25);
  });
  await reachFrames();
  const seen = await page.evaluate(() => {
    clearInterval(window.__figTimer);
    return [...window.__figSeen];
  });
  if (!seen.includes("Starting the importer and reading the file")) fail(`the parsing step was never shown (saw: ${JSON.stringify(seen)})`);
  pass(`the upload showed a distinct parsing step (saw: ${seen.join(", ")})`);
  pass("the fixture uploads and lists frames");
  const firstRadio = frameGroup().locator("input[type=radio]:not([disabled])").first();
  await firstRadio.check();
  const details = dialog().getByRole("region", { name: "Frame details" });
  await details.getByText("Proportions only").waitFor({ timeout: 5000 });
  const outline = await details.getByTestId("frame-outline").evaluate((el) => ({ w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height }));
  if (!(outline.w > 3 && outline.h > 3)) fail(`the proportion outline is empty: ${JSON.stringify(outline)}`);
  const detailText = (await details.textContent()) ?? "";
  for (const label of ["Size", "Objects", "Unsupported", "(estimate)"]) if (!detailText.includes(label)) fail(`the details panel lacks "${label}": ${detailText}`);
  pass("selecting a frame shows the details panel with its proportions and estimate");
  await page.screenshot({ path: join(artifacts, "import-01-frames.png") });

  if (!SKIP_HEARTBEAT) {
    // The dialog is open with a live session: the first beat is due ~20 s after the upload.
    const beat = await page.waitForResponse((r) => r.url().includes("/heartbeat") && r.request().method() === "POST", { timeout: 30000 }).catch(() => null);
    if (!beat) fail("no heartbeat request within 30 s of the session opening");
    if (beat.status() !== 200) fail(`heartbeat answered ${beat.status()}, expected 200 (is the API's heartbeat route deployed?)`);
    const body = await beat.json();
    if (!body.importId || !Number.isFinite(body.expiresAt) || !Number.isFinite(body.hardExpiresAt) || body.expiresAt > body.hardExpiresAt) fail(`heartbeat body breaks the contract (importId + epoch-ms expiresAt <= hardExpiresAt): ${JSON.stringify(body)}`);
    if (body.expiresAt < Date.now() - 60_000) fail(`heartbeat expiresAt is already in the past: ${body.expiresAt}`);
    if ((await dialog().getByRole("alert").count()) !== 0) fail(`the dialog raised an alert after a successful heartbeat: ${await alertText()}`);
    pass("the open dialog sends a heartbeat and the server answers {importId, expiresAt, hardExpiresAt} (epoch ms)");
  } else {
    console.log("SKIP heartbeat wait (F45_SKIP_HEARTBEAT=1)");
  }

  await dialog().getByRole("button", { name: "Import frame" }).click();
  await page.waitForURL(/\/canvas\/[^/]+$/, { timeout: 120000 });
  const importedId = new URL(page.url()).pathname.split("/").pop();
  createdDesigns.push(importedId);
  const got = await page.request.get(`${API}/canvas/designs/${importedId}`);
  if (!got.ok()) fail(`GET /canvas/designs/${importedId} -> ${got.status()}`);
  const nodes = (await got.json()).design?.document?.nodes ?? [];
  if (!nodes.length) fail("the imported design has no nodes");
  pass(`the import opened design ${importedId} with ${nodes.length} nodes`);
  await page.screenshot({ path: join(artifacts, "import-02-editor.png") });

  // ── 2. Cancel with the frame list open, then import again ─────────────────────────────────────────────────────────
  await openDialog();
  await reachFrames();
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await closed();
  pass("Cancel closes the dialog with the frame list open");

  await openDialog();
  await reachFrames();
  pass("a second import works right after the cancel (the first session was released)");
  await page.keyboard.press("Escape");
  await closed();
  pass("Escape closes the dialog too");

  // ── 2b. Navigating away with the parsed session open releases it (pagehide keepalive) ─────────────────────────────
  await openDialog();
  await reachFrames();
  await page.goto(`${WEB}/dashboard`, { waitUntil: "networkidle" });
  await page.goto(`${WEB}/canvas`, { waitUntil: "networkidle" });
  await openDialog();
  await reachFrames();
  pass("navigating away with the frame list open releases the session");
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await closed();

  // ── 3. Cancel while the upload is in flight, then import again ────────────────────────────────────────────────────
  await openDialog();
  await dialog().locator("#fig-file").setInputFiles(FIXTURE);
  await dialog().getByRole("button", { name: "Read file" }).click();
  await dialog().getByRole("button", { name: /Uploading|Reading…/ }).waitFor({ timeout: 5000 });
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await closed();
  pass("Cancel during the upload closes the dialog");

  // The aborted upload may still be finishing on the server; give it a short grace before demanding a free slot.
  let slot = false;
  for (let attempt = 0; attempt < 5 && !slot; attempt++) {
    await openDialog();
    await dialog().locator("#fig-file").setInputFiles(FIXTURE);
    await dialog().getByRole("button", { name: "Read file" }).click();
    const outcome = dialog().locator("[role=alert], [role=radiogroup], button:has(span:text-is('Choose'))").first();
    await outcome.waitFor({ timeout: 90000 });
    if (await dialog().getByRole("alert").count()) {
      const text = await alertText();
      if (!/another figma import is in progress/i.test(text)) fail(`the import after a cancelled upload failed: ${text}`);
      await page.waitForTimeout(2000);
      continue;
    }
    slot = true;
  }
  if (!slot) fail("an import after a cancelled upload kept answering FIG_BUSY: the aborted upload left its session open");
  pass("an import after a cancelled upload succeeds");
  await dialog().getByRole("button", { name: "Cancel" }).click();
  await closed();
} catch (err) {
  exitCode = 1;
  console.error(`FAIL canvas-import: ${err?.message || err}`);
  if (page) await page.screenshot({ path: join(artifacts, "import-failure.png") }).catch(() => {});
} finally {
  if (page) for (const id of createdDesigns) await page.request.delete(`${API}/canvas/designs/${id}`).catch(() => {});
  await browser.close().catch(() => {});
}
process.exit(exitCode);
