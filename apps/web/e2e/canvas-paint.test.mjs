// F4.3 browser regression: native gradients, several paints, node blend, save/reopen and PNG export.
// Also proves a legacy single-paint document opens and can be edited (first paint edit upgrades it).
// Needs the API (3001) and web (3000) dev servers, a designer login and Edge. Missing prerequisites FAIL unless `--allow-skip`.
// Run: pnpm --filter web test:e2e [-- --allow-skip]
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const WEB = process.env.F43_WEB || process.env.F42_WEB || "http://localhost:3000";
const API = process.env.F43_API || process.env.F42_API || "http://localhost:3001";
const EMAIL = process.env.F43_EMAIL || process.env.F42_EMAIL || "designer@gmail.com";
const PASSWORD = process.env.F43_PASSWORD || process.env.F42_PASSWORD || "F41Verify!2026";
const EDGE = process.env.F43_EDGE || process.env.F42_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.F43_ALLOW_SKIP === "1" || process.env.F42_ALLOW_SKIP === "1";

const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP canvas-paint: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL canvas-paint: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
  process.exit(1);
};
const fail = (msg) => {
  throw new Error(msg);
};
const pass = (msg) => console.log(`PASS ${msg}`);

if (!existsSync(EDGE)) unavailable(`Edge not found at ${EDGE} (set F43_EDGE or F42_EDGE)`);
for (const url of [WEB, `${API}/health`]) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(5000) });
  } catch {
    unavailable(`${url} is not reachable`);
  }
}

// 800x200 artboard: linear, radial, two fills + two strokes, then a multiplied layer over a blue base.
const NEW_DOCUMENT = {
  schemaVersion: 1,
  width: 800,
  height: 200,
  background: { color: "#FFFFFF" },
  nodes: [
    {
      id: "linear", name: "Linear fill", parentId: null, type: "rect", x: 0, y: 0, width: 200, height: 200,
      rotation: 0, opacity: 1, visible: true, permission: "protected",
      fills: [{
        type: "linear-gradient",
        stops: [{ position: 0, color: "#FF0000", opacity: 1 }, { position: 1, color: "#0000FF", opacity: 1 }],
        start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 },
      }],
    },
    {
      id: "radial", name: "Radial fill", parentId: null, type: "rect", x: 200, y: 0, width: 200, height: 200,
      rotation: 0, opacity: 1, visible: true, permission: "protected",
      fills: [{
        type: "radial-gradient",
        stops: [{ position: 0, color: "#FF0000", opacity: 1 }, { position: 1, color: "#0000FF", opacity: 1 }],
        center: { x: 0.5, y: 0.5 }, radius: 0.5,
      }],
    },
    {
      id: "multi", name: "Multi paint", parentId: null, type: "rect", x: 400, y: 0, width: 200, height: 200,
      rotation: 0, opacity: 1, visible: true, permission: "protected",
      fills: [
        { type: "solid", color: "#FF0000" },
        { type: "solid", color: "#0000FF", opacity: 0.5 },
      ],
      strokes: [
        { paint: { type: "solid", color: "#FFFF00" }, width: 16 },
        { paint: { type: "solid", color: "#00FF00" }, width: 6 },
      ],
    },
    { id: "blend-base", name: "Blend base", parentId: null, type: "rect", x: 600, y: 0, width: 200, height: 200, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#0000FF" },
    { id: "blend-top", name: "Blend top", parentId: null, type: "rect", x: 600, y: 0, width: 200, height: 200, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#FFFF00", blendMode: "multiply" },
  ],
};

// Legacy singular fill + stroke; the first fill edit must still work and turn the fill into an array.
const LEGACY_DOCUMENT = {
  schemaVersion: 1,
  width: 200,
  height: 100,
  background: { color: "#FFFFFF" },
  nodes: [{
    id: "legacy", name: "Legacy box", parentId: null, type: "rect", x: 10, y: 10, width: 100, height: 80,
    rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#FF0000", stroke: "#000000", strokeWidth: 4,
  }],
};

const outDir = join(tmpdir(), "opencode", `canvas-paint-${Date.now()}`);
await mkdir(outDir, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
} catch (err) {
  unavailable(`Edge could not be launched: ${err?.message || err}`);
}

let page = null;
let designIds = [];
let exitCode = 0;
try {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true });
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

  const createDesign = async (name, document) => {
    const created = await page.request.post(`${API}/canvas/designs`, { data: { name } });
    if (!created.ok()) fail(`POST /canvas/designs -> ${created.status()} ${await created.text()}`);
    const body = await created.json();
    const id = body.design?.id ?? body.id;
    if (!id) fail("POST /canvas/designs returned no id");
    designIds.push(id);
    const put = await page.request.put(`${API}/canvas/designs/${id}`, { data: { version: 1, document } });
    if (!put.ok()) fail(`PUT /canvas/designs/${id} -> ${put.status()} ${await put.text()}`);
    pass(`design ${id} created (${name})`);
    return id;
  };

  const openEditor = async (id, layer) => {
    await page.goto(`${WEB}/canvas/${id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Export" }).waitFor({ timeout: 30000 });
    await page.locator("button[aria-pressed]", { hasText: layer }).waitFor({ timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1000);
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

  let n = 0;
  const exportAndSample = async (points, label) => {
    await page.getByRole("button", { name: "Export" }).click();
    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.getByTestId("export-png-1x").click();
    const download = await downloadPromise;
    const file = join(outDir, `${label || `export-${++n}`}.png`);
    await download.saveAs(file);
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
  const near = ([r, g, b], [wr, wg, wb], tol = 12) => Math.abs(r - wr) <= tol && Math.abs(g - wg) <= tol && Math.abs(b - wb) <= tol;
  const check = (label, px, want, file, tol) => {
    if (!near(px, want, tol)) fail(`${label}: expected rgb(${want.join(",")}), got rgba(${px.join(",")}) in ${file}`);
    pass(`${label} is rgb(${want.join(",")}) rgba(${px.join(",")})`);
  };

  // ── New paint document ───────────────────────────────────────────────────────────────────────────────────────────
  const designId = await createDesign(`F4.3 paint ${Date.now()}`, NEW_DOCUMENT);
  await openEditor(designId, "Linear fill");
  await page.screenshot({ path: join(outDir, "01-new-paints.png") });

  await selectLayer("Linear fill");
  if ((await page.getByTestId("inspector-fill-0-type").inputValue()) !== "linear-gradient") fail("linear fill type is not linear-gradient");
  if (!(await page.getByTestId("inspector-fill-0-summary").innerText()).includes("Linear gradient, 2 stops")) fail("linear fill summary is wrong");
  if ((await page.getByTestId("inspector-fill-0-custom-handles").count()) !== 0) fail("standard linear handles reported custom");
  pass("linear paint is editable and shown as a standard 2-stop gradient");

  await selectLayer("Radial fill");
  if ((await page.getByTestId("inspector-fill-0-type").inputValue()) !== "radial-gradient") fail("radial fill type is not radial-gradient");
  if (Number(await page.getByTestId("inspector-fill-0-center-x").inputValue()) !== 50) fail("radial center X is not 50%");
  if (Number(await page.getByTestId("inspector-fill-0-radius").inputValue()) !== 50) fail("radial radius is not 50%");
  pass("radial paint is editable with center and radius");

  await selectLayer("Multi paint");
  if ((await page.getByTestId("inspector-fills-count").innerText()).trim() !== "2/8") fail("multi fill count is not 2/8");
  if ((await page.getByTestId("inspector-strokes-count").innerText()).trim() !== "2/4") fail("multi stroke count is not 2/4");
  pass("two fills and two strokes are preserved in the Inspector");

  await selectLayer("Blend top");
  if ((await page.getByTestId("inspector-node-blend").inputValue()) !== "multiply") fail("blend top is not multiply");
  pass("node blend is editable and shows multiply");

  let r = await exportAndSample([[10, 100], [190, 100], [300, 100], [350, 5], [500, 100], [500, 2], [500, 6], [700, 100]], "new-paints");
  if (r.w !== 800 || r.h !== 200) fail(`export size ${r.w}x${r.h}, expected 800x200 (${r.file})`);
  pass(`export size 800x200 (${r.file})`);
  check("linear left", r.px[0], [255, 0, 0], r.file, 20);
  check("linear right", r.px[1], [0, 0, 255], r.file, 20);
  check("radial centre", r.px[2], [255, 0, 0], r.file, 20);
  check("radial outer", r.px[3], [0, 0, 255], r.file, 20);
  check("two fills composite", r.px[4], [127, 0, 127], r.file, 10);
  check("top stroke", r.px[5], [0, 255, 0], r.file, 20);
  check("lower stroke", r.px[6], [255, 255, 0], r.file, 20);
  check("multiply blend", r.px[7], [0, 0, 0], r.file, 15);

  // Save/reopen: move the linear layer, then prove its position and gradient survive.
  await setX("Linear fill", 20);
  await page.reload({ waitUntil: "networkidle" });
  await openEditor(designId, "Linear fill");
  await expectX("Linear fill", 20);
  await selectLayer("Linear fill");
  if ((await page.getByTestId("inspector-fill-0-type").inputValue()) !== "linear-gradient") fail("linear gradient was lost after save/reopen");
  await page.screenshot({ path: join(outDir, "02-after-reload.png") });
  r = await exportAndSample([[30, 100], [5, 100]], "after-reload");
  check("moved linear fill", r.px[0], [255, 0, 0], r.file, 20);
  check("moved linear background", r.px[1], [255, 255, 255], r.file, 5);
  pass("gradient and position survived save + reload");

  // ── Legacy singular paint document ───────────────────────────────────────────────────────────────────────────────
  const legacyId = await createDesign(`F4.3 legacy ${Date.now()}`, LEGACY_DOCUMENT);
  await openEditor(legacyId, "Legacy box");
  await selectLayer("Legacy box");
  if ((await page.getByTestId("inspector-legacy-note").count()) !== 1) fail("legacy fill note missing");
  if ((await page.getByTestId("inspector-stroke-legacy-note").count()) !== 1) fail("legacy stroke note missing");
  if ((await page.getByTestId("inspector-fills-count").innerText()).trim() !== "1/8") fail("legacy fill count is not 1/8");
  const legacyColor = await page.getByTestId("inspector-fill-0-color").inputValue();
  if (legacyColor.toLowerCase() !== "#ff0000") fail(`legacy fill color is ${legacyColor}, expected #ff0000`);
  pass("legacy singular fill + stroke is readable");

  await setX("Legacy box", 30);
  await selectLayer("Legacy box");
  await page.getByTestId("inspector-fill-0-color").evaluate((el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, "#00FF00");
  await page.getByText("Saving...", { exact: true }).waitFor({ timeout: 5000 }).catch(() => {});
  await page.getByText("Saved", { exact: true }).waitFor({ timeout: 15000 });
  if ((await page.getByTestId("inspector-fill-0-color").inputValue()).toLowerCase() !== "#00ff00") fail("legacy fill color did not change in the Inspector");
  if ((await page.getByTestId("inspector-legacy-note").count()) !== 1) fail("single opaque colour should stay in the legacy form");
  pass("legacy fill edit saved in the single-colour form");

  await page.reload({ waitUntil: "networkidle" });
  await openEditor(legacyId, "Legacy box");
  await expectX("Legacy box", 30);
  await selectLayer("Legacy box");
  if ((await page.getByTestId("inspector-legacy-note").count()) !== 1) fail("legacy note missing after reload");
  if ((await page.getByTestId("inspector-fill-0-color").inputValue()).toLowerCase() !== "#00ff00") fail("edited legacy color was lost after reload");
  await page.screenshot({ path: join(outDir, "03-legacy-reopened.png") });
  r = await exportAndSample([[50, 50], [5, 5]], "legacy");
  if (r.w !== 200 || r.h !== 100) fail(`legacy export size ${r.w}x${r.h}, expected 200x100 (${r.file})`);
  check("legacy edited fill", r.px[0], [0, 255, 0], r.file, 10);
  check("legacy background", r.px[1], [255, 255, 255], r.file, 5);
  pass("legacy document edit survived save, reload and PNG export");

  console.log(`PASS canvas-paint: all assertions held; artifacts in ${outDir}`);
} catch (err) {
  console.error(`FAIL canvas-paint: ${err?.stack || err}`);
  if (page) await page.screenshot({ path: join(outDir, "failure.png") }).catch(() => {});
  exitCode = 1;
} finally {
  if (page) {
    for (const id of designIds) {
      try {
        await page.goto("about:blank");
        const del = await page.request.delete(`${API}/canvas/designs/${id}`);
        console.log(del.ok() ? `cleanup: deleted design ${id}` : `cleanup: could not delete design ${id} (${del.status()})`);
      } catch (err) {
        console.error(`cleanup: could not delete design ${id}: ${err?.message || err}`);
      }
    }
  }
  await browser.close().catch(() => {});
}
process.exit(exitCode);
