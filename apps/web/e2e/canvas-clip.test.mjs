// F4.2 browser regression: artboard clip + nested vector-mask clip survive export, edit, save and reload.
// Needs the API (3001) and web (3000) dev servers, a designer login and Edge (override with F42_EDGE).
// Missing prerequisites FAIL (exit 1). Only `--allow-skip` (or F42_ALLOW_SKIP=1) turns them into SKIP (exit 0).
// Run: pnpm --filter web test:e2e [-- --allow-skip]
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const WEB = process.env.F42_WEB || "http://localhost:3000";
const API = process.env.F42_API || "http://localhost:3001";
const EMAIL = process.env.F42_EMAIL || "designer@gmail.com";
const PASSWORD = process.env.F42_PASSWORD || "F41Verify!2026";
const EDGE = process.env.F42_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.F42_ALLOW_SKIP === "1";

// A missing prerequisite is a failure unless the caller opted out explicitly.
const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP canvas-clip: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL canvas-clip: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
  process.exit(1);
};
const fail = (msg) => {
  throw new Error(msg);
};
const pass = (msg) => console.log(`PASS ${msg}`);

if (!existsSync(EDGE)) unavailable(`Edge not found at ${EDGE} (set F42_EDGE)`);
for (const url of [WEB, `${API}/health`]) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(5000) }); // any HTTP answer means it is up
  } catch {
    unavailable(`${url} is not reachable`);
  }
}

const DOCUMENT = {
  schemaVersion: 1,
  width: 300,
  height: 200,
  background: { color: "#FFFFFF" },
  clip: { x: 0, y: 0, width: 200, height: 200 },
  nodes: [
    { id: "g1", name: "Mask Group", parentId: null, type: "group", x: 0, y: 0, width: 200, height: 200, rotation: 0, opacity: 1, visible: true, permission: "protected", clip: { x: 50, y: 50, width: 80, height: 80, path: "M500 0L1000 1000L0 1000Z", fillRule: "nonzero" } },
    { id: "r1", name: "Masked Red", parentId: "g1", type: "rect", x: 0, y: 0, width: 200, height: 200, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#FF0000" },
    { id: "r2", name: "Artboard Spill", parentId: null, type: "rect", x: 180, y: 0, width: 120, height: 40, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#00FF00" },
  ],
};

const outDir = join(tmpdir(), "opencode", `canvas-clip-${Date.now()}`);
await mkdir(outDir, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
} catch (err) {
  unavailable(`Edge could not be launched: ${err?.message || err}`);
}
let designId = null;
let page = null;
let exitCode = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
  page = await context.newPage();

  // 1. Real login.
  try {
    await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
    await page.waitForTimeout(2800); // hydration
    await page.fill("#email", EMAIL);
    await page.fill("#password", PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30000 });
  } catch (err) {
    await browser.close().catch(() => {});
    unavailable(`login as ${EMAIL} failed (${String(err?.message || err).split("\n")[0]})`);
  }
  pass("login");

  // 2. Deterministic design through the API.
  const created = await page.request.post(`${API}/canvas/designs`, { data: { name: `Clip regression ${Date.now()}` } });
  if (!created.ok()) fail(`POST /canvas/designs -> ${created.status()} ${await created.text()}`);
  const body = await created.json();
  designId = body.design?.id ?? body.id;
  if (!designId) fail("POST /canvas/designs returned no id");
  const put = await page.request.put(`${API}/canvas/designs/${designId}`, { data: { version: 1, document: DOCUMENT } });
  if (!put.ok()) fail(`PUT /canvas/designs/${designId} -> ${put.status()} ${await put.text()}`);
  pass(`design ${designId} created and filled`);

  const openEditor = async () => {
    await page.goto(`${WEB}/canvas/${designId}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Export" }).waitFor({ timeout: 30000 });
    await page.locator("button[aria-pressed]", { hasText: "Artboard Spill" }).waitFor({ timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1000); // images / stage paint
  };
  const selectLayer = (name) => page.locator("button[aria-pressed]", { hasText: name }).click();
  const xInput = () => page.getByTestId("inspector-x");
  const setX = async (name, value) => {
    await selectLayer(name);
    const input = xInput();
    await input.fill(String(value));
    await input.blur();
    await page.getByText("Saved", { exact: true }).waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
  };
  const expectX = async (name, value) => {
    await selectLayer(name);
    const got = await xInput().inputValue();
    if (Number(got) !== value) fail(`${name}: X is ${got} after reload, expected ${value}`);
    pass(`${name} X=${value} after save + reload`);
  };

  // Export through the real menu; decode the PNG in the page and sample pixels.
  let n = 0;
  const exportAndSample = async (points) => {
    await page.getByRole("button", { name: "Export" }).click();
    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.getByTestId("export-png-1x").click();
    const download = await downloadPromise;
    const file = join(outDir, `export-${++n}.png`);
    await download.saveAs(file);
    const { readFile } = await import("node:fs/promises");
    const b64 = (await readFile(file)).toString("base64");
    const result = await page.evaluate(
      async ({ b64, points }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        return { w: c.width, h: c.height, px: points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data)) };
      },
      { b64, points },
    );
    return { ...result, file };
  };
  const isColor = ([r, g, b], want) => {
    const hi = (v) => v >= 240;
    const lo = (v) => v <= 15;
    return want === "green" ? lo(r) && hi(g) && lo(b) : want === "red" ? hi(r) && lo(g) && lo(b) : hi(r) && hi(g) && hi(b);
  };
  const check = (label, px, want, file) => {
    if (!isColor(px, want)) fail(`${label}: expected ${want}, got rgba(${px.join(",")}) in ${file}`);
    pass(`${label} is ${want} rgba(${px.join(",")})`);
  };

  // 3-4. Initial export.
  await openEditor();
  let r = await exportAndSample([[190, 20], [250, 20], [90, 90], [55, 60]]);
  if (r.w !== 300 || r.h !== 200) fail(`export size ${r.w}x${r.h}, expected 300x200 (${r.file})`);
  pass(`export size 300x200 (${r.file})`);
  check("artboard clip (190,20)", r.px[0], "green", r.file);
  check("artboard clip (250,20)", r.px[1], "white", r.file);
  check("vector mask (90,90)", r.px[2], "red", r.file);
  check("vector mask (55,60)", r.px[3], "white", r.file);

  // 5. Edit through the UI, save, reload, export.
  await setX("Artboard Spill", 190);
  await page.reload({ waitUntil: "networkidle" });
  await openEditor();
  await expectX("Artboard Spill", 190);
  r = await exportAndSample([[190, 20], [250, 20]]);
  if (r.w !== 300 || r.h !== 200) fail(`export size ${r.w}x${r.h}, expected 300x200 (${r.file})`);
  check("after edit: artboard clip (190,20)", r.px[0], "green", r.file);
  check("after edit: artboard clip (250,20)", r.px[1], "white", r.file);

  await setX("Masked Red", 5);
  await openEditor();
  await expectX("Masked Red", 5);
  r = await exportAndSample([[90, 90], [55, 60]]);
  check("after edit: vector mask (90,90)", r.px[0], "red", r.file);
  check("after edit: vector mask (55,60)", r.px[1], "white", r.file);

  console.log(`PASS canvas-clip: all assertions held; exports in ${outDir}`);
} catch (err) {
  console.error(`FAIL canvas-clip: ${err?.stack || err}`);
  exitCode = 1;
} finally {
  // Delete the design on pass AND fail, so a failed run leaves no orphan. Best effort: the server may be what failed.
  if (designId && page) {
    try {
      await page.goto("about:blank"); // close the editor before its design goes away
      const del = await page.request.delete(`${API}/canvas/designs/${designId}`);
      console.log(del.ok() ? `cleanup: deleted design ${designId}` : `cleanup: could not delete design ${designId} (${del.status()})`);
    } catch (err) {
      console.error(`cleanup: could not delete design ${designId}: ${err?.message || err}`);
    }
  }
  await browser.close().catch(() => {});
}
process.exit(exitCode);
