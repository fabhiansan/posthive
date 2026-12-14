// F5 browser journey for Upload Template (/templates/upload) -> Review -> Studio -> Template information -> Publish, driven by
// the real 7-frame .fig sample, with the eight reference screens captured at 1440x1024 (and the responsive ones at 820x1180
// and 390x844) into e2e/artifacts/f5-fidelity-*.png.
// Journey: /templates -> Upload Template; the entry has exactly three choices and no stepper (the .fig requirements show only for
// .fig); Marketing is refused; .fig upload, three frames chosen in a known order; the review renders REAL previews (POST
// /canvas/imports/:id/preview 200, data:image/png thumbnails + large image, import details + warnings); Import & Open Studio
// (no saving modal, then /canvas/<id>); the slide navigator (3 slides, delete slide 2, autosave PUT 200); /canvas home shows no Make
// template link for the unlinked design, and /templates/upload?design=<id> (where the design's Publish dialog hands over) shows
// Template information (no stepper) -> Review template creates the DRAFT template (one POST /templates, one attach, one design
// revision POST .../publish, no template status PATCH, landing on /templates/<id>); then that page's Publish link -> the publish
// page (summary, permissions, version, checklist, footer); confirm
// modal -> Yes, publish -> publishing modal advances -> /templates/<id> with Published status. Everything is removed at the end
// in reverse order (unpublish, template, design) and verified through fresh GETs.
// Needs the API (3001, CANVAS_PAINT_WRITE=1 and CANVAS_DECK_WRITE=1) and web (3000) dev servers, the seeded designer and
// marketing logins, the fixture and Edge. Missing prerequisites FAIL unless `--allow-skip`.
// Run: pnpm --filter web test:e2e:f5-upload [-- --allow-skip]
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const env = (name, fallback) => process.env[`F5_${name}`] || fallback;
const WEB = env("WEB", "http://localhost:3000");
const API = env("API", "http://localhost:3001");
const DESIGNER = env("EMAIL", "designer@gmail.com");
const MARKETING = env("MARKETING_EMAIL", "marketing@gmail.com");
const PASSWORD = env("PASSWORD", "F41Verify!2026");
const EDGE = env("EDGE", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = env("FIXTURE", resolve(here, "../../../docs/canvas/figma-import/references/designer-sample-01.fig"));
const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.F5_ALLOW_SKIP === "1";
const READ_MS = 120_000; // upload + parse of the .fig
const CONVERT_MS = 260_000; // the page's own deadline is 240 s; this only adds slack to see its answer
const DATA_PNG = "data:image/png;base64,";

const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP canvas-f5-upload: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL canvas-f5-upload: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
  process.exit(1);
};
const fail = (msg) => {
  throw new Error(msg);
};
let passes = 0;
const pass = (msg) => {
  passes++;
  console.log(`PASS ${msg}`);
};
const check = (cond, msg) => {
  if (!cond) fail(msg);
};

if (!existsSync(FIXTURE)) unavailable(`fixture not found at ${FIXTURE} (set F5_FIXTURE)`);
if (!existsSync(EDGE)) unavailable(`Edge not found at ${EDGE} (set F5_EDGE)`);
for (const url of [WEB, `${API}/health`]) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(60000) });
  } catch {
    unavailable(`${url} is not reachable`);
  }
}
try {
  const health = await (await fetch(`${API}/health`, { signal: AbortSignal.timeout(10000) })).json();
  if (health.paintWrite !== true || health.deckWrite !== true) unavailable(`the API reports paintWrite/deckWrite off: ${JSON.stringify(health)}`);
} catch (err) {
  unavailable(`GET ${API}/health did not answer capabilities (${err?.message || err})`);
}

const artifacts = join(here, "artifacts");
await mkdir(artifacts, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
} catch (err) {
  unavailable(`Edge could not be launched: ${err?.message || err}`);
}

const MAIN = [1440, 1024];
const RESPONSIVE = [[820, 1180], [390, 844]];
const created = { designId: null, templateId: null };
const started = Date.now();
const shotsTaken = [];
const overflowLog = [];
const measured = [];
let page = null;
let marketingPage = null;
let exitCode = 0;

const api = async (p, method, path, data) => {
  const res = await p.request.fetch(`${API}${path}`, { method, ...(data === undefined ? {} : { data }) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status(), json, text };
};

async function login(context, email) {
  const p = await context.newPage();
  p.setDefaultTimeout(30000);
  try {
    await p.goto(`${WEB}/login`, { waitUntil: "networkidle" });
    await p.waitForTimeout(2800);
    await p.fill("#email", email);
    await p.fill("#password", PASSWORD);
    await p.click('button[type="submit"]');
    await p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 90000 });
  } catch (err) {
    await browser.close().catch(() => {});
    unavailable(`login as ${email} failed (${String(err?.message || err).split("\n")[0]})`);
  }
  return p;
}

try {
  const context = await browser.newContext({ viewport: { width: MAIN[0], height: MAIN[1] }, deviceScaleFactor: 1 });
  const marketingContext = await browser.newContext({ viewport: { width: MAIN[0], height: MAIN[1] }, deviceScaleFactor: 1 });
  page = await login(context, DESIGNER);
  marketingPage = await login(marketingContext, MARKETING);
  pass(`login as designer (${DESIGNER}) and Marketing (${MARKETING})`);

  const attaches = [];
  const creates = [];
  const statusPatches = [];
  const designPublishes = []; // the design's first revision (POST /canvas/designs/:id/publish)
  const previews = []; // every POST /canvas/imports/:id/preview, in order
  const assets = []; // every GET /canvas/imports/:id/assets/:hash
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() === "PUT" && /\/canvas\/templates\/[^/]+\/design$/.test(pathname)) attaches.push(pathname);
    if (r.method() === "POST" && pathname === "/templates") creates.push(r.postData());
    if (r.method() === "PATCH" && /^\/templates\/[^/]+\/status$/.test(pathname)) statusPatches.push(r.postData());
    if (r.method() === "POST" && /^\/canvas\/designs\/[^/]+\/publish$/.test(pathname)) designPublishes.push(pathname);
  });
  page.on("response", (r) => {
    const { pathname } = new URL(r.url());
    if (r.request().method() === "POST" && /^\/canvas\/imports\/[^/]+\/preview$/.test(pathname)) {
      let ids = [];
      try {
        ids = JSON.parse(r.request().postData() || "{}").frameIds ?? [];
      } catch {}
      previews.push({ status: r.status(), ids, body: r.text().catch(() => "") });
    }
    // Every prepared image of the review is a real PNG fetched over HTTP (never a data: URL).
    if (r.request().method() === "GET" && /^\/canvas\/imports\/[^/]+\/assets\/[^/]+$/.test(pathname)) assets.push({ path: pathname, status: r.status(), type: r.headers()["content-type"] ?? "" });
  });

  // The page and the dashboard shell must not scroll sideways at any size.
  const noOverflow = async (label) => {
    const m = await page.evaluate(() => {
      const shell = document.querySelector(".theme-dashboard");
      return { doc: document.documentElement.scrollWidth, inner: window.innerWidth, shell: shell ? shell.scrollWidth : 0, shellClient: shell ? shell.clientWidth : 0 };
    });
    overflowLog.push(`${label}: scrollWidth ${m.doc} <= innerWidth ${m.inner} (+1)`);
    if (m.doc > m.inner + 1 || m.shell > m.shellClient + 1) {
      // Name the widest offenders so a failure points at the element.
      const wide = await page.evaluate(() => [...document.querySelectorAll(".theme-dashboard *")].filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1 && !e.closest("[class*='overflow-x-auto']")).slice(0, 6).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 80)} right=${Math.round(e.getBoundingClientRect().right)}`));
      fail(`${label}: the page scrolls sideways (doc ${m.doc}, content ${m.shell}/${m.shellClient}, window ${m.inner}); wide: ${JSON.stringify(wide)}`);
    }
  };
  const settle = async (ready) => {
    await ready.first().waitFor({ timeout: 30000 });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {}); // a heartbeat or a poll may keep it busy: the locator is the real gate
    await page.waitForTimeout(400);
  };
  const png = async (file, w, h) => {
    const buf = await readFile(file);
    const size = { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    check(size.w === w && size.h === h, `${file} is ${size.w}x${size.h}, expected ${w}x${h}`);
    shotsTaken.push({ file, bytes: buf.length, w, h });
  };
  // One reference screen at 1440x1024; with `responsive`, also at 820x1180 and 390x844 (the page keeps its state across a resize).
  // Capture hygiene: the floating "Getting started" widget is dismissed with its own "Dismiss guide" control (expanding the
  // collapsed pill first), every scroller is back at the top and no element keeps focus (no focus ring over the content).
  const tidy = async () => {
    const pill = page.getByRole("button", { name: /^Getting started/ });
    if ((await pill.count()) > 0) await pill.first().click({ timeout: 3000 }).catch(() => {});
    const dismiss = page.getByRole("button", { name: "Dismiss guide", exact: true });
    if ((await dismiss.count()) > 0) await dismiss.first().click({ timeout: 3000 }).catch(() => {});
    // A toast (sonner) must not cover the page: close it with its own button, then wait until it has left.
    const toasts = page.locator("[data-sonner-toast]");
    if ((await toasts.count()) > 0) {
      for (const close of await toasts.getByRole("button", { name: /close|dismiss/i }).all()) await close.click({ timeout: 2000 }).catch(() => {});
      await toasts.first().waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    }
    check((await toasts.count()) === 0, "a toast is still on the page");
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll("*")) if (el.scrollTop > 0) el.scrollTop = 0;
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body && !document.activeElement.closest("[role=alertdialog]")) document.activeElement.blur();
    });
    await page.waitForTimeout(250);
    check((await page.getByText("Getting started", { exact: true }).count()) === 0, "the Getting started widget is still on the page");
  };
  // Objective fidelity measurements, printed at the end next to the overflow log.
  const measure = (label, value, ok) => {
    measured.push(`${ok ? "OK  " : "BAD "}${label}: ${value}`);
    check(ok, `${label}: ${value}`);
  };
  const rgbOf = (s) => (s.match(/\d+(\.\d+)?/g) ?? []).slice(0, 4).map(Number);
  // A dialog's panel is pure white; `button` is the control whose background must be the bright brand yellow (high red and green, low blue).
  const dialogLook = async (label, dialog, button) => {
    const panel = rgbOf(await dialog.evaluate((el) => getComputedStyle(el).backgroundColor));
    measure(`${label} dialog panel background`, `rgb(${panel.join(", ")})`, panel[0] === 255 && panel[1] === 255 && panel[2] === 255 && (panel[3] ?? 1) === 1);
    const c = rgbOf(await button.evaluate((el) => getComputedStyle(el).backgroundColor));
    measure(`${label} accent fill`, `rgb(${c.join(", ")})`, c[0] >= 220 && c[1] >= 160 && c[2] <= 60 && (c[3] ?? 1) === 1);
  };
  // A header subtitle must stay on one line at 1440 (height under 1.6 line-heights).
  const oneLine = async (label, text) => {
    const m = await page.getByText(text).first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { h: el.getBoundingClientRect().height, lh: parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5 };
    });
    measure(`${label} subtitle height`, `${m.h.toFixed(1)}px (line-height ${m.lh}px, limit ${(m.lh * 1.6).toFixed(1)}px)`, m.h < m.lh * 1.6);
  };
  const capture = async (nn, name, ready, responsive = false, extra = null) => {
    const sizes = responsive ? [MAIN, ...RESPONSIVE] : [MAIN];
    for (const [w, h] of sizes) {
      await page.setViewportSize({ width: w, height: h });
      await settle(ready);
      await tidy();
      await noOverflow(`screen ${nn} ${name} ${w}x${h}`);
      if (extra) {
        await extra(w, h);
        await tidy(); // scroll back to the top and blur before the screenshot
      }
      const file = join(artifacts, `f5-fidelity-${nn}-${name}-${w}x${h}.png`);
      await page.screenshot({ path: file });
      await png(file, w, h);
    }
    await page.setViewportSize({ width: MAIN[0], height: MAIN[1] });
    await page.waitForTimeout(300);
  };
  // Resolves when `ok` shows; fails with the text of the first page alert (Next's own route announcer is not one), or on timeout.
  const outcome = async (ok, what, timeout) => {
    const alert = page.locator("[role=alert]:not(#__next-route-announcer__)").filter({ hasText: /\S/ }).first();
    const won = await Promise.race([ok.first().waitFor({ timeout }).then(() => "ok", () => "timeout"), alert.waitFor({ timeout }).then(() => "alert", () => "timeout")]);
    if (won === "alert") fail(`${what}: ${((await alert.textContent()) ?? "").trim()}`);
    if (won === "timeout") fail(`${what}: nothing appeared within ${timeout / 1000} s`);
  };
  const stepper = () => page.getByRole("navigation", { name: "Upload template progress" });
  const continueBtn = () => page.getByRole("button", { name: "Continue with upload", exact: true });

  // ── 1. /templates -> Upload Template -> /templates/upload ────────────────────────────────────────────────
  await page.goto(`${WEB}/templates`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /^Upload Template$/ }).first().click();
  await page.waitForURL((u) => u.pathname === "/templates/upload", { timeout: 120000 }); // a cold dev compile of the route
  check((await page.getByRole("dialog").count()) === 0, "a dialog opened beside the page");
  await page.locator('input[name="start"]').first().waitFor({ timeout: 30000 });
  pass("/templates: Upload Template opens the page /templates/upload (no dialog)");

  // ── 2. The entry: exactly three choices, no stepper, the .fig requirements only for .fig ─────────────────
  const radios = await page.locator('input[name="start"]').evaluateAll((els) => els.map((e) => ({ value: e.value, checked: e.checked })));
  check(JSON.stringify(radios.map((r) => r.value)) === JSON.stringify(["fig", "choose", "blank"]) && radios[0].checked && radios.filter((r) => r.checked).length === 1, `the start choices are ${JSON.stringify(radios)}`);
  for (const title of ["Upload a Figma file (.fig)", "Choose an existing template", "Start from a blank canvas"]) {
    check((await page.getByText(title, { exact: true }).count()) === 1, `the choice "${title}" is not on the entry`);
  }
  check((await page.getByRole("radio", { name: /Figma link|Canvas design|existing Canvas/i }).count()) === 0, "a removed entry (Figma link / Canvas design) is still offered");
  check((await stepper().count()) === 0, "the entry shows the stepper");
  check((await page.getByText(/^(Upload file|Check import)$/).count()) === 0, "the entry shows stepper step titles");
  check(await page.getByRole("button", { name: "Continue with upload", exact: true }).isEnabled(), "Continue with upload is disabled on the entry");
  const requirements = page.getByRole("heading", { name: "Figma file requirements" });
  check((await requirements.count()) === 1, "the .fig choice does not show the Figma file requirements");
  await page.getByText("Choose an existing template", { exact: true }).click();
  check((await requirements.count()) === 0, "the requirements show for 'Choose an existing template'");
  await page.getByText("Start from a blank canvas", { exact: true }).click();
  check((await requirements.count()) === 0, "the requirements show for 'Start from a blank canvas'");
  await page.getByText("Upload a Figma file (.fig)", { exact: true }).click();
  await requirements.waitFor({ timeout: 5000 });
  check(await page.locator('input[name="start"][value="fig"]').isChecked(), "choosing .fig again did not check it");
  await capture("01", "entry", requirements, true);
  pass("entry: exactly 3 choices (fig, choose, blank), removed entries and the stepper absent, Figma file requirements only for .fig; screen 1 at 3 sizes without sideways scroll");

  await marketingPage.goto(`${WEB}/templates/upload`, { waitUntil: "domcontentloaded" });
  await marketingPage.waitForFunction(() => location.pathname !== "/templates/upload" || document.body.innerText.includes("Uploading templates is for the design team"), null, { timeout: 60000 });
  if (new URL(marketingPage.url()).pathname === "/templates/upload") {
    check(await marketingPage.getByText("Uploading templates is for the design team").isVisible(), "Marketing sees no explanation");
    check((await marketingPage.locator('input[name="start"], input[type="file"]').count()) === 0, "Marketing can see the upload choices");
    pass("Marketing opening /templates/upload gets the designer-only explanation and no upload controls");
  } else {
    pass(`Marketing opening /templates/upload is redirected to ${new URL(marketingPage.url()).pathname}`);
  }
  await marketingContext.close();
  marketingPage = null;

  // ── 3. .fig: upload (sent when chosen), frames found ──────────────────────────────────────────────────────
  await continueBtn().click();
  await stepper().waitFor({ timeout: 15000 });
  check((await page.locator('input[name="start"]').count()) === 0, "the entry choices are still shown on the upload step");
  const fileInput = page.locator('input[type="file"][accept=".fig"]');
  await fileInput.waitFor({ state: "attached", timeout: 15000 });
  check(await page.getByRole("button", { name: "Preview import", exact: true }).isDisabled(), "Preview import is enabled before a file is chosen");
  await fileInput.setInputFiles(FIXTURE);
  await page.getByText("Uploaded", { exact: true }).waitFor({ timeout: READ_MS });
  // More than one page: choose the first one that lists a frame.
  const found = page.getByText(/\d+ frames? found/);
  if ((await found.count()) === 0 && (await page.locator("#source-page").count()) > 0) {
    const options = await page.locator("#source-page option:not([disabled])").evaluateAll((os) => os.map((o) => o.value));
    for (const value of options) {
      await page.selectOption("#source-page", value);
      await page.waitForTimeout(500);
      if ((await found.count()) > 0) break;
    }
  }
  await outcome(found, "reading the .fig", READ_MS);
  check((await page.getByText("designer-sample-01.fig").count()) > 0, "the uploaded file card does not name the file");
  const previewBtn = page.getByRole("button", { name: "Preview import", exact: true });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Preview import" && !b.disabled), null, { timeout: 30000 });
  await capture("02", "upload", found, true);
  pass("the .fig is uploaded (Uploaded pill, frames found, stepper shown), Preview import enabled; screen 2 at 3 sizes");

  // ── 4. Review: choose three frames in a known order ───────────────────────────────────────────────────────
  await previewBtn.click();
  const framesSection = page.locator('section[aria-label="Frames"]');
  await framesSection.waitFor({ timeout: 30000 });
  const boxes = framesSection.locator('input[type="checkbox"]');
  const total = await boxes.count();
  const heading = (await framesSection.locator("h2").textContent()) ?? "";
  check(total === 7 && heading.includes("(7)"), `expected the 7-frame fixture, the list shows ${total} frames ("${heading.trim()}")`);
  // Nothing is chosen on arrival, so Clear is off until a first frame is picked; picking and clearing it must leave none ticked.
  // The one-frame path (the 1140x1140 "Grid 12 Column" has an image): the preview answer is a single document (no slides) with that
  // image, the stage draws it, its one asset is fetched as a 200 image/png, and there is no slide strip.
  await framesSection.locator("label", { hasText: "Grid 12 Column" }).locator('input[type="checkbox"]').check();
  const root = page.locator('[data-state]:has(> [aria-live="polite"])');
  const mainImg = root.locator('[role="img"]');
  const slideBtns = root.locator('button[aria-label^="Slide "]');
  const waitPreview = async (pred, what) => {
    for (let t = Date.now(); Date.now() - t < 30000; await page.waitForTimeout(100)) {
      const p = previews.find(pred);
      if (p) return p;
    }
    return fail(`no preview POST for ${what}`);
  };
  const one = await waitPreview((p) => p.ids.length === 1, "one frame");
  const oneBody = JSON.parse(await one.body);
  await page.locator('[data-state="ready"]:has(> [aria-live="polite"])').waitFor({ timeout: 60000 });
  check(one.status === 200 && oneBody.art && !("slides" in oneBody.art) && !JSON.stringify(oneBody.art).includes("data:"), `one-frame preview answer: status ${one.status}, art keys ${Object.keys(oneBody.art ?? {})}`);
  check((await mainImg.count()) === 1 && (await slideBtns.count()) === 0, `one-frame preview: ${await mainImg.count()} role=img, ${await slideBtns.count()} slide buttons (expected 1 and 0)`);
  const oneImages = oneBody.art.nodes.filter((n) => n.type === "image").map((n) => n.assetId);
  check(oneImages.length === 1 && assets.length === 1 && assets[0].path.endsWith(`/${oneImages[0]}`) && assets[0].status === 200 && /^image\/png\b/i.test(assets[0].type), `one-frame image asset: art images ${JSON.stringify(oneImages)}, GETs ${JSON.stringify(assets)}`);
  await page.waitForTimeout(500);
  await mainImg.screenshot({ path: join(artifacts, "f5-parity-review-grid-main.png") }); // the one frame with gradients, an image with corner radii, masks
  await framesSection.getByRole("button", { name: "Clear", exact: true }).click();
  check((await boxes.evaluateAll((els) => els.filter((e) => e.checked).length)) === 0, "Clear left frames ticked");
  check(await page.getByRole("button", { name: "Import & Open Studio" }).isDisabled(), "Import & Open Studio is enabled with no frame chosen");
  // Frames of another size are disabled once the first is chosen, so each pick takes the next enabled one.
  for (let n = 0; n < 3; n++) {
    const states = await boxes.evaluateAll((els) => els.map((e) => ({ on: e.checked, off: e.disabled })));
    const at = states.findIndex((s) => !s.on && !s.off);
    check(at >= 0, `only ${n} frames can be chosen (${JSON.stringify(states)})`);
    await boxes.nth(at).check();
  }
  const order = page.locator('section[aria-label="Slide order"] ol > li');
  await order.nth(2).waitFor({ timeout: 5000 });
  const names = async () => (await order.locator("span.truncate").allTextContents()).map((t) => t.trim());
  const before = await names();
  check(before.length === 3, `the slide order lists ${before.length} slides`);
  await page.getByRole("button", { name: "Move slide 1 down" }).click();
  const after = await names();
  check(after[0] === before[1] && after[1] === before[0] && after[2] === before[2], `reorder did not swap slide 1 and 2: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);
  pass(`3 frames chosen in a known order: ${JSON.stringify(after)} (slide 1 and 2 swapped from ${JSON.stringify(before)})`);

  // ── 5. Review: the shared-renderer previews (read-only Konva stages, never <img>) ──────────────────────────────
  // The strip's buttons are the slides, in the chosen order; each holds a read-only stage and carries the frame name as its title.
  const thumbBtns = slideBtns;
  const label = (n) => `Preview of ${n}`;
  // Ready only once the render of THIS choice has arrived and every image is settled.
  await page.locator('[data-state="ready"]:has(> [aria-live="polite"])').waitFor({ timeout: 90000 });
  await page.waitForFunction(
    (wanted) => {
      const labels = [...document.querySelectorAll('[data-state="ready"] ul[aria-label="Frames to import"] button')].map((b) => b.getAttribute("aria-label") ?? "");
      return labels.length === wanted && labels.every((l, i) => l === `Slide ${i + 1}`);
    },
    3,
    { timeout: 60000 },
  );
  check(previews.length > 0 && previews.every((p) => p.status === 200), `preview requests: ${JSON.stringify(previews.map((p) => p.status))} (expected only 200)`);
  const last = previews.at(-1);
  check(last.ids.length === 3, `the last preview request asked for ${last.ids.length} frames`);
  // 1. ready root: exactly one main role=img and one "Slide N" button per chosen frame, in order.
  check((await root.getAttribute("data-state")) === "ready", "the preview root is not ready");
  check((await mainImg.count()) === 1, `${await mainImg.count()} main role=img elements, expected 1`);
  check((await mainImg.getAttribute("aria-label")) === label(after[0]), `main label "${await mainImg.getAttribute("aria-label")}", expected "${label(after[0])}"`);
  const slideLabels = await slideBtns.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  const slideTitles = await slideBtns.evaluateAll((els) => els.map((e) => e.getAttribute("title")));
  check(JSON.stringify(slideLabels) === JSON.stringify(["Slide 1", "Slide 2", "Slide 3"]), `slide buttons: ${JSON.stringify(slideLabels)}`);
  check(JSON.stringify(slideTitles) === JSON.stringify(after), `slide titles ${JSON.stringify(slideTitles)} are not the chosen order ${JSON.stringify(after)}`);
  // 2. exactly one preview POST carries the ordered frameIds; its answer has `art` = a 3-slide deck and no data: URL.
  const ordered = previews.filter((p) => JSON.stringify(p.ids) === JSON.stringify(last.ids));
  check(ordered.length === 1, `${ordered.length} preview POSTs carry the final frameIds ${JSON.stringify(last.ids)}`);
  const deckBody = JSON.parse(await ordered[0].body);
  const artText = JSON.stringify(deckBody.art);
  check(deckBody.art && Array.isArray(deckBody.art.slides) && deckBody.art.slides.length === 3 && Array.isArray(deckBody.art.slideIds) && deckBody.art.slideIds.length === 3, `the answer's art is not a 3-slide deck: keys ${Object.keys(deckBody.art ?? {})}`);
  check(!artText.includes("data:"), "the preview answer's art contains a data: URL");
  // 3. every import asset is a 200 image/png fetch; the Review card holds no data: <img>.
  const imageIds = [...new Set(deckBody.art.slides.flatMap((s) => s.nodes.filter((n) => n.type === "image").map((n) => n.assetId)))];
  const nodeTypes = {};
  for (const s of deckBody.art.slides) for (const n of s.nodes) nodeTypes[n.type] = (nodeTypes[n.type] ?? 0) + 1;
  await writeFile(join(artifacts, "f5-parity-art.json"), JSON.stringify(deckBody.art, null, 1));
  measured.push(`INFO art: ${deckBody.art.slides.length} slides, node types ${JSON.stringify(nodeTypes)}, ${imageIds.length} image assets`);
  check(assets.length >= imageIds.length && assets.every((a) => a.status === 200 && /^image\/png\b/i.test(a.type)) && imageIds.every((id) => assets.some((a) => a.path.endsWith(`/${id}`))), `import assets ${JSON.stringify(assets)} vs the art's ${imageIds.length} images ${JSON.stringify(imageIds)}`);
  const dataImgs = await page.locator('img[src^="data:"]').count();
  check(dataImgs === 0 && (await root.locator("img").count()) === 0, `${dataImgs} data: <img> on the page, ${await root.locator("img").count()} <img> in the preview`);
  // Thumbnails mount lazily after ready (one per frame, only those near the strip's viewport): wait until each visible one has its 3 canvases (3 frames -> 9).
  await page.waitForFunction(() => {
    const ul = document.querySelector('ul[aria-label="Frames to import"]');
    const u = ul.getBoundingClientRect();
    const visible = [...ul.children].filter((li) => { const r = li.getBoundingClientRect(); return r.right > u.left - 100 && r.left < u.right + 100; }).length;
    return visible > 0 && ul.querySelectorAll("canvas").length === visible * 3;
  }, null, { timeout: 10000 });
  const stages = await root.locator("canvas").count();
  check(stages >= 4, `${stages} canvases in the preview, expected main + 3 slide stages`);
  // The details and the warnings come from the same answer.
  const details = page.locator('section[aria-labelledby="import-details"]');
  const warnings = page.locator('section[aria-labelledby="import-warnings"]');
  await details.waitFor({ timeout: 10000 });
  await warnings.waitFor({ timeout: 10000 });
  const detailText = (await details.innerText()).replace(/\s+/g, " ");
  const warningText = (await warnings.innerText()).replace(/\s+/g, " ");
  check(/Pages 3 \/ 7 selected/.test(detailText) && /Text elements/.test(detailText) && /Total layers/.test(detailText), `Import details: "${detailText}"`);
  check(/Import warnings/.test(warningText) && !/Warnings appear with the preview/.test(warningText), `Import warnings: "${warningText}"`);
  await capture("03", "review", thumbBtns.first(), true);
  await page.waitForTimeout(500); // the stages draw after the resize
  await page.screenshot({ path: join(artifacts, "f5-parity-review-1440x1024.png") });
  await png(join(artifacts, "f5-parity-review-1440x1024.png"), 1440, 1024);
  await mainImg.screenshot({ path: join(artifacts, "f5-parity-review-main-slide1.png") });
  await slideBtns.nth(1).click();
  await page.waitForTimeout(500);
  await mainImg.screenshot({ path: join(artifacts, "f5-parity-review-main-slide2.png") });
  await slideBtns.nth(0).click();
  await page.waitForTimeout(300);
  // 4. a click flips aria-pressed and the main stage's accessible name (`Preview of <frame name>`); the keyboard does the same.
  const pressed = async () => slideBtns.evaluateAll((els) => els.map((e) => e.getAttribute("aria-pressed")));
  check(JSON.stringify(await pressed()) === JSON.stringify(["true", "false", "false"]), `aria-pressed before: ${JSON.stringify(await pressed())}`);
  await slideBtns.nth(1).click();
  check(JSON.stringify(await pressed()) === JSON.stringify(["false", "true", "false"]) && (await mainImg.getAttribute("aria-label")) === label(after[1]), `after click: pressed ${JSON.stringify(await pressed())}, main "${await mainImg.getAttribute("aria-label")}" (expected "${label(after[1])}")`);
  await slideBtns.nth(2).focus();
  await page.keyboard.press("Enter");
  check(JSON.stringify(await pressed()) === JSON.stringify(["false", "false", "true"]) && (await mainImg.getAttribute("aria-label")) === label(after[2]), `after Enter: pressed ${JSON.stringify(await pressed())}, main "${await mainImg.getAttribute("aria-label")}"`);
  await slideBtns.nth(0).focus();
  await page.keyboard.press("Space");
  check(JSON.stringify(await pressed()) === JSON.stringify(["true", "false", "false"]) && (await mainImg.getAttribute("aria-label")) === label(after[0]), `after Space: pressed ${JSON.stringify(await pressed())}, main "${await mainImg.getAttribute("aria-label")}"`);
  // The final Review page (right before Import): ready, one main role=img, no <img> in the preview, no data: src anywhere; every image the chosen frames use was fetched (200).
  check((await root.getAttribute("data-state")) === "ready" && (await mainImg.count()) === 1 && (await root.locator("img").count()) === 0 && (await page.locator('[src^="data:"]').count()) === 0, "the final Review page is not ready / has an <img> / a data: src / not exactly one main role=img");
  check(imageIds.length === 0 || imageIds.every((id) => assets.some((a) => a.path.endsWith(`/${id}`) && a.status === 200)), "an image of the chosen frames was not fetched with a 200");
  measured.push(`INFO review preview: ${previews.length} POST(s) all 200, ordered POST 1 (ids ${last.ids.length}), art.slides=${deckBody.art.slides.length}, no "data:" in ${artText.length} chars of art; ${assets.length} asset GETs ${[...new Set(assets.map((a) => `${a.status} ${a.type}`))].join(", ")}; ${stages} canvases, ${dataImgs} data: <img>`);
  pass(`review: ${previews.length} preview POST(s) 200 (1 with the final ordered frameIds, art = 3-slide deck, no data: URL); one-frame answer is a single document; ${assets.length} import-asset GETs all 200 image/png; ready root with 1 role=img + Slide 1..3 in the chosen order; click and Enter/Space switch the main stage (aria-pressed + "Preview of <name>"); no <img>; details and warnings present; screen 3 at 3 sizes`);

  // ── 6. Import & Open Studio: no saving modal, straight to /canvas/<id> ────────────────────────────────────────
  await page.getByRole("button", { name: "Import & Open Studio" }).click();
  await page.waitForURL((u) => /^\/canvas\/[^/]+$/.test(u.pathname), { timeout: CONVERT_MS });
  created.designId = new URL(page.url()).pathname.split("/").pop();
  pass(`Import & Open Studio: no saving modal, then ${new URL(page.url()).pathname} (design ${created.designId})`);

  const ids = (await api(page, "GET", `/canvas/designs/${created.designId}`)).json?.design?.document?.slideIds;
  check(Array.isArray(ids) && ids.length === 3, `the design's slideIds are ${JSON.stringify(ids)}`);

  // ── 7. Studio: the slide navigator ─────────────────────────────────────────────────────────────────────────────
  const strip = page.getByRole("list", { name: "Slides" });
  await strip.waitFor({ timeout: 90000 });
  const thumbs3 = strip.getByRole("button", { name: /^Slide \d$/ });
  check((await thumbs3.count()) === 3, `the slide navigator shows ${await thumbs3.count()} slides`);
  const position = page.locator("p", { hasText: /^Slide \d+ \/ \d+$/ });
  const positionText = async () => ((await position.textContent()) ?? "").replace(/\s+/g, " ").trim();
  check((await positionText()) === "Slide 1 / 3", `the position reads "${await positionText()}"`);
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
  await tidy();
  await page.waitForTimeout(1500); // fonts + images drawn
  await page.screenshot({ path: join(artifacts, "f5-parity-studio-1440x1024.png") });
  await png(join(artifacts, "f5-parity-studio-1440x1024.png"), 1440, 1024);
  await thumbs3.nth(1).click();
  check((await thumbs3.nth(1).getAttribute("aria-pressed")) === "true" && (await positionText()) === "Slide 2 / 3", "slide 2 did not become active");
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(artifacts, "f5-parity-studio-slide2-1440x1024.png") });
  await png(join(artifacts, "f5-parity-studio-slide2-1440x1024.png"), 1440, 1024);
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `/canvas/designs/${created.designId}`, { timeout: 60000 });
  await page.getByRole("button", { name: "Delete slide" }).click();
  check((await thumbs3.count()) === 2, `after delete the navigator shows ${await thumbs3.count()} slides`);
  check((await saved).status() === 200, "autosave after deleting a slide did not answer 200");
  await page.getByText("Saved", { exact: true }).first().waitFor({ timeout: 30000 });
  const doc = (await api(page, "GET", `/canvas/designs/${created.designId}`)).json?.design?.document;
  check(Array.isArray(doc?.slides) && doc.slides.length === 2 && JSON.stringify(doc.slideIds) === JSON.stringify([ids[0], ids[2]]), `stored deck after delete: slideIds ${JSON.stringify(doc?.slideIds)}, slides ${doc?.slides?.length} (expected ${JSON.stringify([ids[0], ids[2]])})`);
  pass("Studio: 3-slide navigator, switched to slide 2 and deleted it: 2 slides remain in order, autosave PUT 200, status Saved, stored slideIds match");

  // ── 8. The design's Publish dialog hands over to /templates/upload?design=<id> -> Template information ───────────
  await page.goto(`${WEB}/canvas`, { waitUntil: "domcontentloaded" });
  await page.getByText(/\S/).first().waitFor({ timeout: 60000 });
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
  check((await page.locator(`a[href="/templates/upload?design=${created.designId}"]`).count()) === 0, "Canvas home still links the unlinked design to the upload page (Make template)");
  await page.goto(`${WEB}/templates/upload?design=${created.designId}`, { waitUntil: "domcontentloaded" });
  await page.waitForURL((u) => u.pathname === "/templates/upload" && u.searchParams.get("design") === created.designId, { timeout: 60000 });
  const category = page.locator("#upload-category");
  await category.waitFor({ timeout: 60000 });
  await page.getByRole("heading", { name: "Template Information", level: 1 }).waitFor({ timeout: 10000 });
  check((await stepper().count()) === 0, "the Template information screen shows the stepper");
  check((await page.locator('input[name="start"]').count()) === 0, "the Template information screen shows the entry choices");
  check(((await page.locator('[aria-label="Slides"]').first().textContent()) ?? "").trim() === "2", "the design's slide count (2) is not shown");
  check(await page.getByRole("link", { name: "Back to editor" }).isVisible(), "Back to editor is missing");
  const reviewBtn = page.getByRole("button", { name: "Review template", exact: true });
  check(await reviewBtn.isDisabled(), "Review template is enabled before a category is chosen");
  const free = await page.$$eval("#upload-category option", (opts) => opts.filter((o) => o.value && !o.disabled).map((o) => o.value));
  if (free.length < 1) fail("need a free template category, the library has none");
  await page.selectOption("#upload-category", free[0]);
  check(await reviewBtn.isEnabled(), "Review template stays disabled after a category is chosen");
  await capture("05", "template-info", reviewBtn, true, async (w) => {
    if (w === 1440) await oneLine("screen 05", "Add the details Marketing needs");
  });
  pass(`/canvas shows no Make template link; /templates/upload?design=${created.designId} opened Template information with the 2-slide design, no stepper, category "${free[0]}" chosen; screen 5 at 3 sizes`);

  // ── 9. Review template: one POST, one attach, one design revision, no template publish, lands on Template Information, then its Publish link ──
  await reviewBtn.click();
  await page.waitForURL((u) => /^\/templates\/(?!upload$)[^/]+$/.test(u.pathname), { timeout: 60000 });
  created.templateId = new URL(page.url()).pathname.split("/")[2];
  check(creates.length === 1, `expected one POST /templates, saw ${creates.length}`);
  check(attaches.length === 1 && attaches[0] === `/canvas/templates/${created.templateId}/design`, `attach requests: ${JSON.stringify(attaches)}`);
  check(designPublishes.length === 1 && designPublishes[0] === `/canvas/designs/${created.designId}/publish`, `design revision requests: ${JSON.stringify(designPublishes)}`);
  check(statusPatches.length === 0, `a publish request was sent while saving: ${JSON.stringify(statusPatches)}`);
  const draft = (await api(page, "GET", "/templates")).json?.templates?.find((t) => t.id === created.templateId);
  check(draft?.designId === created.designId && draft.published === false && draft.format === "carousel" && draft.slides === 2, `template after save: ${JSON.stringify(draft)}`);
  pass(`Review template created DRAFT ${created.templateId}: 1 POST /templates, 1 attach PUT, 1 design POST .../publish, 0 status PATCH, published=false, landed on /templates/${created.templateId}`);

  // ── 10. Template Information's Publish link, publish page, confirm modal, publishing modal, the template page ───
  await page.getByRole("link", { name: "Publish", exact: true }).click();
  await page.waitForURL((u) => u.pathname === `/templates/${created.templateId}/publish`, { timeout: 60000 });
  await page.getByRole("heading", { name: "Publish Template", level: 1 }).waitFor({ timeout: 60000 });
  const region = (name) => page.getByRole("region", { name, exact: true });
  for (const name of ["Template summary", "Publishing destination", "Permission overview", "Version information", "Review checklist"]) {
    await region(name).waitFor({ timeout: 30000 });
  }
  const permissions = region("Permission overview");
  await permissions.getByText("Editable text", { exact: true }).waitFor({ timeout: 30000 }); // the design has been read
  for (const tile of ["Editable text", "Editable image", "Locked"]) check(await permissions.getByText(tile, { exact: true }).isVisible(), `permission tile "${tile}" is missing`);
  const version = region("Version information");
  const versionText = (await version.innerText()).replace(/\s+/g, " ");
  check(/Revision/.test(versionText) && /Release type/.test(versionText) && /Revision 1/.test(versionText) && /First publication/.test(versionText), `Version information: "${versionText}"`);
  const summaryText = (await region("Template summary").innerText()).replace(/\s+/g, " ");
  check(summaryText.includes(free[0]) && /Carousel/.test(summaryText), `Template summary: "${summaryText}"`);
  check(((await region("Review checklist").innerText()) ?? "").includes("Design source"), "the review checklist does not list the design source");
  check(await page.getByRole("link", { name: "Save as Draft" }).isVisible(), "the footer has no Save as Draft");
  const publishBtn = page.getByRole("button", { name: "Publish Template", exact: true });
  check(await publishBtn.isVisible(), "the footer has no Publish Template button");
  await capture("07", "publish", publishBtn, true, async (w, h) => {
    // The review checklist at every size: its title, four visible rows, and none of the old tally / empty-source text.
    const card = region("Review checklist");
    const title = ((await card.getByRole("heading").first().textContent()) ?? "").trim();
    const rows = card.locator("li");
    const visibleRows = (await rows.evaluateAll((els) => els.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }).length));
    const titles = (await card.locator("li p:first-child").allTextContents()).map((t) => t.trim());
    const cardText = (await card.innerText()).replace(/\s+/g, " ");
    const pageText = (await page.locator("body").innerText()).replace(/\s+/g, " ");
    const stale = /0 of 5 ready/.test(pageText) || /No Figma link or Canvas revision yet/.test(pageText);
    measure(`screen 07 ${w} review checklist`, `title "${title}", ${visibleRows} visible rows ${JSON.stringify(titles)}, "0 of 5 ready"/"No Figma link or Canvas revision yet" on page: ${stale}`, title === "Review checklist" && visibleRows === 4 && titles.length === 4 && !stale && !/Template checklist/.test(pageText) && cardText.includes("Design source"));
    if (w !== 1440) return;
    await oneLine("screen 07", "Review the master, confirm permissions");
    // The footer sits outside the scroller: with the scroller at the very bottom it is still fully inside the window and covers nothing.
    const m = await publishBtn.evaluate((btn) => {
      const footer = btn.closest(".card"); // UploadFooter's bar; its wrapper sits right after the scroller
      const scroller = footer?.parentElement?.previousElementSibling;
      if (!footer || !scroller) return null;
      scroller.scrollTop = scroller.scrollHeight;
      const f = footer.getBoundingClientRect();
      const s = scroller.getBoundingClientRect();
      const mid = document.elementFromPoint(f.left + f.width / 2, f.top + f.height / 2);
      return { top: f.top, bottom: f.bottom, inner: window.innerHeight, scrollerBottom: s.bottom, atBottom: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1, covered: !(mid && footer.contains(mid)) };
    });
    check(m !== null, "the Publish footer or its content scroller was not found");
    measure("screen 07 footer visible at the scroller's bottom", `top ${m.top.toFixed(1)}, bottom ${m.bottom.toFixed(1)}, innerHeight ${m.inner}, scroller at bottom ${m.atBottom}`, m.top >= 0 && m.bottom <= m.inner && m.atBottom);
    measure("screen 07 content does not overlap the footer", `scroller bottom ${m.scrollerBottom.toFixed(1)} <= footer top ${m.top.toFixed(1)}, footer centre covered by other content ${m.covered}`, m.scrollerBottom <= m.top + 0.5 && !m.covered);
  });
  check(await publishBtn.isEnabled(), `Publish Template is disabled: "${await page.locator("#publish-reason").textContent().catch(() => null)}"`);
  pass("publish page: summary, destination, permission tiles (text / image / locked), version info (Revision 1, First publication), checklist and footer (Save as Draft + Publish Template); screen 7 at 3 sizes");

  await publishBtn.click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByText("Publish this template?").waitFor({ timeout: 10000 });
  await capture("06", "confirm", confirm.getByRole("button", { name: "Yes, publish" }), false, () => dialogLook("screen 06", confirm, confirm.getByRole("button", { name: "Yes, publish" })));
  check(statusPatches.length === 0, "the template was published before the confirmation");
  // Hold the last call (visible to Marketing) so the progress modal can be seen and captured; the request itself is real.
  const holdMs = 4000;
  await page.route(`**/templates/${created.templateId}/status`, async (route) => {
    await new Promise((r) => setTimeout(r, holdMs));
    await route.continue();
  });
  await confirm.getByRole("button", { name: "Yes, publish" }).click();
  const publishing = page.getByRole("alertdialog");
  await publishing.getByText("Publishing your template…").waitFor({ timeout: 10000 });
  const bar = publishing.getByRole("progressbar", { name: "Publishing progress" });
  await page.waitForFunction(() => /^[2-3] of 3 steps done$/.test(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuetext") ?? ""), null, { timeout: 30000 });
  const advanced = await bar.getAttribute("aria-valuetext");
  // The primary control of this dialog is the progress fill (the footer button is a disabled "Publishing…" by design): its fill is the accent.
  await capture("08", "publishing", publishing.getByText(/Keep this window open until then\./), false, async () => {
    await dialogLook("screen 08", publishing, bar.locator("> *").first());
    const btn = await publishing.getByRole("button", { name: "Publishing…" }).evaluate((el) => getComputedStyle(el).backgroundColor);
    measured.push(`INFO screen 08 disabled footer button background: ${btn}`);
  });
  await page.waitForURL((u) => u.pathname === `/templates/${created.templateId}`, { timeout: 60000 });
  await page.unroute(`**/templates/${created.templateId}/status`);
  await page.getByText("Published", { exact: true }).first().waitFor({ timeout: 30000 });
  check(statusPatches.length === 1 && JSON.parse(statusPatches[0]).published === true, `publish requests: ${JSON.stringify(statusPatches)}`);
  const live = (await api(page, "GET", "/templates")).json?.templates?.find((t) => t.id === created.templateId);
  check(live?.published === true && live.canvasRevision >= 1, `template after publish: ${JSON.stringify(live)}`);
  pass(`Publish Template -> confirm modal (screen 6) -> Yes, publish -> publishing modal advanced to "${advanced}" (screen 8) -> /templates/${created.templateId} with Published status, canvasRevision ${live.canvasRevision}`);
} catch (err) {
  exitCode = 1;
  console.error(`FAIL canvas-f5-upload: ${err?.message || err}`);
  if (page) await page.screenshot({ path: join(artifacts, "f5-upload-failure.png") }).catch(() => {});
} finally {
  // Leave the page first: a still-open parsed .fig session is released by the page hiding, so the next run is not FIG_BUSY.
  if (page) await page.goto("about:blank").catch(() => {});
  // ── 11. Reverse cleanup: unpublish, template, design; each verified through a fresh GET ─────────────────────────────
  if (page && created.templateId) {
    try {
      const tpl = (await api(page, "GET", "/templates")).json?.templates?.find((t) => t.id === created.templateId);
      if (tpl?.published) {
        const off = await api(page, "PATCH", `/templates/${created.templateId}/status`, { published: false });
        const now = (await api(page, "GET", "/templates")).json?.templates?.find((t) => t.id === created.templateId);
        console.log(`CLEANUP unpublish ${created.templateId}: PATCH ${off.status}, published=${now?.published}`);
        if (off.status !== 200 || now?.published !== false) exitCode = 1;
      }
    } catch (err) {
      console.log(`CLEANUP unpublish ${created.templateId}: failed (${err?.message || err})`);
      exitCode = 1;
    }
  }
  const steps = [
    ["template", created.templateId, "/templates"],
    ["design", created.designId, "/canvas/designs"],
  ];
  for (const [what, id, base] of steps) {
    if (!page || !id) continue;
    try {
      const del = await api(page, "DELETE", `${base}/${id}`);
      const gone = base === "/templates" ? (await api(page, "GET", "/templates")).json?.templates?.every((t) => t.id !== id) : (await api(page, "GET", `${base}/${id}`)).status === 404;
      console.log(`CLEANUP ${what} ${id}: DELETE ${del.status}, gone=${gone}`);
      if (del.status !== 200 || !gone) exitCode = 1;
      else if (exitCode === 0 && what === "design") pass(`reverse cleanup: template ${created.templateId} and design ${created.designId} deleted, both gone on a fresh GET`);
    } catch (err) {
      console.log(`CLEANUP ${what} ${id}: failed (${err?.message || err})`);
      exitCode = 1;
    }
  }
  await browser.close().catch(() => {});
}
console.log(`\n${exitCode === 0 ? "ALL PASS" : "FAILED"}: ${passes} PASS, ${exitCode === 0 ? 0 : 1} FAIL, ${((Date.now() - started) / 1000).toFixed(1)} s, ${shotsTaken.length} screenshots`);
for (const o of overflowLog) console.log(`OVERFLOW ${o}`);
for (const m of measured) console.log(`MEASURE ${m}`);
for (const s of shotsTaken) console.log(`SHOT ${s.file} ${s.w}x${s.h} ${(s.bytes / 1024).toFixed(1)} KB`);
process.exit(exitCode);
