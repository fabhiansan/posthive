// F4.4 browser regression: group transforms (nudge moves the whole subtree incl. nested groups and clips, others untouched)
// and the nested Layers tree (chevrons, indentation, collapse/expand), undo/redo in one step, reload persistence and PNG export.
// Needs the API (3001) and web (3000) dev servers, a designer login and Edge. Missing prerequisites FAIL unless `--allow-skip`.
// Run: pnpm --filter web test:e2e [-- --allow-skip]
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const WEB = process.env.F44_WEB || process.env.F43_WEB || process.env.F42_WEB || "http://localhost:3000";
const API = process.env.F44_API || process.env.F43_API || process.env.F42_API || "http://localhost:3001";
const EMAIL = process.env.F44_EMAIL || process.env.F43_EMAIL || process.env.F42_EMAIL || "designer@gmail.com";
const PASSWORD = process.env.F44_PASSWORD || process.env.F43_PASSWORD || process.env.F42_PASSWORD || "F41Verify!2026";
const EDGE = process.env.F44_EDGE || process.env.F43_EDGE || process.env.F42_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
// Real-design leg: everything runs against a COPY of the imported "Grid 12 Column" design; the source is only read.
const REAL_DESIGN_ID = process.env.F44_REAL_DESIGN_ID || "cmx72q3ay0007urx61scozu8v";
const REQUIRE_REAL = process.env.F44_REQUIRE_REAL === "1";

const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.F44_ALLOW_SKIP === "1" || process.env.F43_ALLOW_SKIP === "1" || process.env.F42_ALLOW_SKIP === "1";

const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP canvas-group: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL canvas-group: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
  process.exit(1);
};
const fail = (msg) => {
  throw new Error(msg);
};
const pass = (msg) => console.log(`PASS ${msg}`);

if (!existsSync(EDGE)) unavailable(`Edge not found at ${EDGE} (set F44_EDGE or F42_EDGE)`);
for (const url of [WEB, `${API}/health`]) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(5000) });
  } catch {
    unavailable(`${url} is not reachable`);
  }
}

// 800x600 artboard. G holds A, the nested group G2 (itself clipping B) and the gradient path P;
// C is a clipped group whose child D spills past the clip on both sides. No overlaps, so pixels are unambiguous.
const DOCUMENT = {
  schemaVersion: 1,
  width: 800,
  height: 600,
  background: { color: "#FFFFFF" },
  nodes: [
    { id: "g-outer", name: "Outer Group", parentId: null, type: "group", x: 20, y: 40, width: 540, height: 220, rotation: 0, opacity: 1, visible: true, permission: "protected" },
    { id: "rect-a", name: "Rect A", parentId: "g-outer", type: "rect", x: 40, y: 60, width: 120, height: 120, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#00FF00" },
    { id: "g-inner", name: "Inner Group", parentId: "g-outer", type: "group", x: 200, y: 60, width: 140, height: 140, rotation: 0, opacity: 1, visible: true, permission: "protected", clip: { x: 210, y: 70, width: 100, height: 100 } },
    { id: "rect-b", name: "Rect B", parentId: "g-inner", type: "rect", x: 200, y: 60, width: 160, height: 160, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#0000FF" },
    {
      id: "path-p", name: "Path P", parentId: "g-outer", type: "path", x: 400, y: 60, width: 160, height: 160, rotation: 0, opacity: 1, visible: true, permission: "protected",
      path: "M0 0L1000 0L1000 1000L0 1000Z",
      fills: [{ type: "linear-gradient", stops: [{ position: 0, color: "#FF0000", opacity: 1 }, { position: 1, color: "#0000FF", opacity: 1 }], start: { x: 0, y: 0.5 }, end: { x: 1, y: 0.5 } }],
      strokes: [{ paint: { type: "solid", color: "#FFFF00" }, width: 16 }],
    },
    { id: "g-clip", name: "Clip Group", parentId: null, type: "group", x: 600, y: 40, width: 200, height: 200, rotation: 0, opacity: 1, visible: true, permission: "protected", clip: { x: 620, y: 60, width: 120, height: 120, radius: 8 } },
    { id: "rect-d", name: "Rect D", parentId: "g-clip", type: "rect", x: 560, y: 80, width: 220, height: 80, rotation: 0, opacity: 1, visible: true, permission: "protected", fill: "#FF0000" },
  ],
};

// Rows of the Layers tree in display order with their nesting depth (the li carries it as --d).
const ROWS = [
  ["Clip Group", 0],
  ["Rect D", 1],
  ["Path P", 1],
  ["Inner Group", 1],
  ["Rect B", 2],
  ["Rect A", 1],
  ["Outer Group", 0],
];
const SUBTREE = ["g-outer", "rect-a", "g-inner", "rect-b", "path-p"]; // everything ArrowRight must move
const UNTOUCHED = ["g-clip", "rect-d"]; // everything ArrowRight must leave alone

const artifacts = join(dirname(fileURLToPath(import.meta.url)), "artifacts");
await mkdir(artifacts, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
} catch (err) {
  unavailable(`Edge could not be launched: ${err?.message || err}`);
}
let designId = null;
let realDesignId = null;
let page = null;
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

  // Deterministic design through the API.
  const created = await page.request.post(`${API}/canvas/designs`, { data: { name: `Group regression ${Date.now()}` } });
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
    await page.locator("button[aria-pressed]", { hasText: "Clip Group" }).waitFor({ timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(1000);
  };
  const selectLayer = (name) => page.locator("button[aria-pressed]", { hasText: name }).click();
  const rowLi = (name) => page.locator("li").filter({ has: page.locator("button[aria-pressed]", { hasText: name }) });
  const waitSaved = async () => {
    await page.getByText("Saving...", { exact: true }).waitFor({ timeout: 5000 }).catch(() => {});
    await page.getByText("Saved", { exact: true }).waitFor({ timeout: 15000 });
    await page.waitForTimeout(500);
  };
  const getDoc = async () => {
    const res = await page.request.get(`${API}/canvas/designs/${designId}`);
    if (!res.ok()) fail(`GET /canvas/designs/${designId} -> ${res.status()}`);
    const got = await res.json();
    return got.design?.document ?? got.document;
  };
  const nodeOf = (doc, id) => {
    const n = doc.nodes.find((x) => x.id === id);
    if (!n) fail(`node ${id} missing from the stored document`);
    return n;
  };
  const eq = (label, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) fail(`${label}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
  };
  // Two JSON values are the same regardless of key order (jsonb normalizes it) and of absent vs undefined keys.
  const sameValue = (a, b) => {
    if (a === b) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => sameValue(a[k], b[k]));
  };
  // The server may answer a beat behind the editor (a save still in flight): poll until it holds the expected state.
  const awaitServer = async (ok, label) => {
    for (let i = 0; i < 40; i++) {
      const doc = await getDoc();
      if (ok(doc)) return doc;
      await new Promise((r) => setTimeout(r, 250));
    }
    fail(`${label}: the stored document never reached the expected state`);
  };
  const signature = (doc) => doc.nodes.map((n) => `${n.id}:${n.parentId}:${n.visible}`).join(",");

  // API-side assertion: the subtree moved by dx, everything else (and every clip outside it) did not.
  const assertMoved = async (dx, label) => {
    const doc = await getDoc();
    const base = BASE;
    for (const id of SUBTREE) {
      const n = nodeOf(doc, id);
      const was = nodeOf(base, id);
      if (n.x !== was.x + dx || n.y !== was.y) fail(`${label}: ${id} moved to ${n.x},${n.y}, expected ${was.x + dx},${was.y}`);
    }
    const inner = nodeOf(doc, "g-inner");
    const innerBase = nodeOf(base, "g-inner");
    if (!inner.clip || inner.clip.x !== innerBase.clip.x + dx || inner.clip.y !== innerBase.clip.y) fail(`${label}: Inner Group's clip did not follow the nudge`);
    for (const id of UNTOUCHED) {
      const n = nodeOf(doc, id);
      const was = nodeOf(base, id);
      if (n.x !== was.x || n.y !== was.y) fail(`${label}: ${id} moved with the group (${n.x},${n.y}, expected ${was.x},${was.y})`);
    }
    eq(`${label}: Clip Group's clip unchanged`, nodeOf(doc, "g-clip").clip, nodeOf(base, "g-clip").clip);
    eq(`${label}: order/parentId/visible unchanged`, signature(doc), signature(base));
    const p = nodeOf(doc, "path-p");
    eq(`${label}: Path P fills unchanged`, p.fills, nodeOf(base, "path-p").fills);
    eq(`${label}: Path P strokes unchanged`, p.strokes, nodeOf(base, "path-p").strokes);
    pass(`${label}: subtree moved by ${dx}, the rest untouched`);
  };

  await openEditor();
  const BASE = await getDoc();

  // ── Layers tree: rows, nesting depth, chevrons, collapse/expand ──────────────────────────────────────────────────
  for (const [name, depth] of ROWS) {
    const li = rowLi(name);
    if ((await li.count()) !== 1) fail(`Layers row "${name}" is missing or duplicated`);
    const got = await li.evaluate((el) => el.style.getPropertyValue("--d"));
    if (got !== String(depth)) fail(`Layers row "${name}" sits at depth ${got}, expected ${depth}`);
  }
  pass("all seven rows present at their nesting depths");
  for (const name of ["Outer Group", "Inner Group"]) {
    const chev = page.getByRole("button", { name: `Collapse ${name}` });
    if ((await chev.getAttribute("aria-expanded")) !== "true") fail(`chevron of "${name}" is not expanded`);
  }
  pass("group chevrons report aria-expanded=true");
  await selectLayer("Outer Group");
  await page.screenshot({ path: join(artifacts, "01-layers-tree-group-selected.png") });

  await page.getByRole("button", { name: "Collapse Outer Group" }).click();
  for (const name of ["Rect A", "Inner Group", "Rect B", "Path P"]) await rowLi(name).waitFor({ state: "detached", timeout: 5000 });
  for (const name of ["Outer Group", "Clip Group"]) await rowLi(name).waitFor({ state: "visible", timeout: 5000 });
  const expand = page.getByRole("button", { name: "Expand Outer Group" });
  if ((await expand.getAttribute("aria-expanded")) !== "false") fail("chevron of Outer Group does not report collapsed");
  pass("collapsing Outer Group hides its descendants, other roots stay");
  await expand.click();
  for (const name of ["Rect A", "Inner Group", "Rect B", "Path P"]) await rowLi(name).waitFor({ state: "visible", timeout: 5000 });
  pass("expanding Outer Group brings the nested rows back");

  // ── Inspector: read-only group bounds, then the ArrowRight nudge through the whole subtree ───────────────────────
  const boundsInputs = page.locator("section").filter({ has: page.getByRole("heading", { name: "Group bounds" }) }).getByRole("spinbutton");
  const readBounds = async () => Promise.all([0, 1, 2, 3].map(async (i) => Number(await boundsInputs.nth(i).inputValue())));
  if ((await boundsInputs.count()) !== 4) fail("group bounds section is missing its four fields");
  if ((await boundsInputs.nth(0).evaluate((el) => el.disabled)) !== true) fail("group bounds X is editable");
  eq("group bounds of Outer Group", await readBounds(), [40, 60, 520, 160]);
  pass("Inspector shows the read-only group bounds (40,60 520x160)");

  await page.keyboard.press("ArrowRight");
  await waitSaved();
  await assertMoved(1, "after ArrowRight nudge");
  eq("group bounds follow the nudge", await readBounds(), [41, 60, 520, 160]);

  // ── Undo in ONE step, redo, undo back ────────────────────────────────────────────────────────────────────────────
  await page.keyboard.press("Control+z");
  await waitSaved();
  {
    const doc = await getDoc();
    for (const id of SUBTREE) eq(`undo restored ${id}`, [nodeOf(doc, id).x, nodeOf(doc, id).y], [nodeOf(BASE, id).x, nodeOf(BASE, id).y]);
    eq("undo restored Inner Group's clip", nodeOf(doc, "g-inner").clip, nodeOf(BASE, "g-inner").clip);
    eq("undo restored order/parentId/visible", signature(doc), signature(BASE));
    pass("one Ctrl+Z put the whole subtree back");
  }
  await page.keyboard.press("Control+y");
  await waitSaved();
  await assertMoved(1, "after Ctrl+Y redo");
  await page.keyboard.press("Control+z");
  await waitSaved();
  await assertMoved(0, "after final Ctrl+Z");
  await page.keyboard.press("Control+y");
  await waitSaved();
  await assertMoved(1, "after redo for reload");

  // ── Child selection: a leaf inside a group can still be nudged alone; one undo restores everything ───────────────
  // The snapshot is taken once the server reflects the redo state, so a late save cannot poison the comparison.
  const baseA = nodeOf(BASE, "rect-a");
  const childSnap = await awaitServer(
    (d) =>
      nodeOf(d, "rect-a").x === baseA.x + 1 &&
      nodeOf(d, "g-outer").x === nodeOf(BASE, "g-outer").x + 1 &&
      nodeOf(d, "g-inner").clip.x === nodeOf(BASE, "g-inner").clip.x + 1 &&
      nodeOf(d, "g-clip").x === nodeOf(BASE, "g-clip").x,
    "snapshot before the child nudge",
  );
  await selectLayer("Rect A");
  if ((await page.getByRole("heading", { name: "Group bounds" }).count()) !== 0) fail("the Inspector still shows Group bounds for the leaf Rect A");
  for (const field of ["x", "y"]) {
    if ((await page.getByTestId(`inspector-${field}`).count()) !== 1) fail(`the leaf Rect A has no ${field.toUpperCase()} field`);
  }
  pass("selecting Rect A shows the leaf's editable X/Y, not Group bounds");
  await page.keyboard.press("ArrowRight");
  await waitSaved();
  {
    const snapA = nodeOf(childSnap, "rect-a");
    const doc = await awaitServer(
      (d) =>
        nodeOf(d, "rect-a").x === snapA.x + 1 &&
        nodeOf(d, "g-outer").x === nodeOf(childSnap, "g-outer").x &&
        nodeOf(d, "rect-b").x === nodeOf(childSnap, "rect-b").x &&
        nodeOf(d, "g-clip").x === nodeOf(childSnap, "g-clip").x,
      "the child nudge",
    );
    // Rect A moved by exactly 1 (the poll above); erasing its x must leave the snapshot untouched.
    if (!sameValue(doc.nodes.map((n) => (n.id === "rect-a" ? { ...n, x: snapA.x } : n)), childSnap.nodes)) {
      fail(`after child nudge: more than Rect A changed: ${JSON.stringify(doc.nodes)} vs ${JSON.stringify(childSnap.nodes)}`);
    }
    if (!sameValue([doc.width, doc.height, doc.background], [childSnap.width, childSnap.height, childSnap.background])) fail("after child nudge: the artboard changed");
    pass("ArrowRight on the selected child moved only Rect A; G, G2, B, P and every clip are byte-identical");
  }
  await page.keyboard.press("Control+z");
  await waitSaved();
  const undone = await awaitServer((d) => sameValue(d, childSnap), "the child-nudge undo");
  if (!sameValue(undone, childSnap)) fail(`undo did not restore the pre-nudge document: ${JSON.stringify(undone)} vs ${JSON.stringify(childSnap)}`);
  pass("one Ctrl+Z restored the whole document");

  // ── Reload, reopen: the tree and the moved positions survive ─────────────────────────────────────────────────────
  await page.reload({ waitUntil: "networkidle" });
  await openEditor();
  for (const [name, depth] of ROWS) {
    const got = await rowLi(name).evaluate((el) => el.style.getPropertyValue("--d"));
    if (got !== String(depth)) fail(`after reload, Layers row "${name}" sits at depth ${got}, expected ${depth}`);
  }
  pass("Layers tree intact after reload");
  await assertMoved(1, "after reload + reopen");
  await page.screenshot({ path: join(artifacts, "02-reopened-moved.png") });

  // ── PNG export: the transform kept every paint, and the clips still bite ─────────────────────────────────────────
  let n = 0;
  const exportAndSample = async (points) => {
    await page.getByRole("button", { name: "Export" }).click();
    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.getByTestId("export-png-1x").click();
    const download = await downloadPromise;
    const file = join(artifacts, `export-${++n}.png`);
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
  const near = ([r, g, b], [wr, wg, wb], tol) => Math.abs(r - wr) <= tol && Math.abs(g - wg) <= tol && Math.abs(b - wb) <= tol;
  const check = (label, px, want, file, tol) => {
    if (!near(px, want, tol)) fail(`${label}: expected rgb(${want.join(",")}), got rgba(${px.join(",")}) in ${file}`);
    pass(`${label} is rgb(${want.join(",")}) rgba(${px.join(",")})`);
  };

  // Moved coordinates (subtree at +1). The path gradient is red at its left edge, blue at its right; the stroke band sits at y 52-68.
  const r = await exportAndSample([
    [5, 5], // background
    [100, 120], // Rect A (inside Outer Group) still green
    [251, 110], // Rect B through Inner Group's clip still blue
    [341, 200], // Rect B past Inner Group's clip still hidden
    [430, 140], // Path P fill left: mostly red
    [545, 140], // Path P fill right: mostly blue
    [481, 56], // Path P stroke band: yellow
    [701, 120], // Rect D through Clip Group's clip still red
    [581, 120], // Rect D spill left still clipped
    [761, 120], // Rect D spill right still clipped
  ]);
  if (r.w !== 800 || r.h !== 600) fail(`export size ${r.w}x${r.h}, expected 800x600 (${r.file})`);
  pass(`export size 800x600 (${r.file})`);
  check("background", r.px[0], [255, 255, 255], r.file, 5);
  check("Rect A inside group", r.px[1], [0, 255, 0], r.file, 10);
  check("Rect B inside nested clip", r.px[2], [0, 0, 255], r.file, 10);
  check("Rect B outside nested clip", r.px[3], [255, 255, 255], r.file, 5);
  {
    const [rr, gg, bb] = r.px[4];
    if (!(rr > 200 && bb < 60 && gg < 60)) fail(`Path P gradient left is not mostly red: rgba(${r.px[4].join(",")}) in ${r.file}`);
    pass(`Path P gradient left is mostly red rgba(${r.px[4].join(",")})`);
    const [r2, g2, b2] = r.px[5];
    if (!(b2 > 200 && r2 < 60 && g2 < 60)) fail(`Path P gradient right is not mostly blue: rgba(${r.px[5].join(",")}) in ${r.file}`);
    pass(`Path P gradient right is mostly blue rgba(${r.px[5].join(",")})`);
  }
  check("Path P stroke", r.px[6], [255, 255, 0], r.file, 20);
  check("Rect D inside clip", r.px[7], [255, 0, 0], r.file, 10);
  check("Rect D spill left clipped", r.px[8], [255, 255, 255], r.file, 5);
  check("Rect D spill right clipped", r.px[9], [255, 255, 255], r.file, 5);
  await page.screenshot({ path: join(artifacts, "03-after-export.png") });

  console.log("SKIP group resize/rotate via Transformer handles in the synthetic leg: the real-design leg below exercises them when the source design is available; transformSubtree is also unit-tested in apps/canvas/src/groups.test.ts");

  // ── Real-design leg: the same gestures against a COPY of the imported "Grid 12 Column" design ───────────────────
  // The source design is only read, never mutated. Every pointer target is derived from the rendered Transformer and
  // Stage through the CanvasStage dev hook (window.__liltCanvas); no hardcoded pixels anywhere.
  const runRealLeg = async () => {
    const src = await page.request.get(`${API}/canvas/designs/${REAL_DESIGN_ID}`);
    if (!src.ok()) {
      const why = `source design ${REAL_DESIGN_ID} unavailable (GET -> ${src.status()})`;
      if (REQUIRE_REAL) fail(`real-design leg: ${why} with F44_REQUIRE_REAL=1`);
      console.log(`SKIP real-design leg: ${why}`);
      return;
    }
    const sourceDoc = (await src.json()).design?.document;
    if (!sourceDoc?.nodes?.length) fail(`real-design leg: ${REAL_DESIGN_ID} has no document`);
    const made = await page.request.post(`${API}/canvas/designs`, { data: { name: `Real copy ${Date.now()}` } });
    if (!made.ok()) fail(`real-design leg: POST /canvas/designs -> ${made.status()} ${await made.text()}`);
    const madeBody = await made.json();
    realDesignId = madeBody.design?.id ?? madeBody.id;
    if (!realDesignId) fail("real-design leg: POST /canvas/designs returned no id");
    const put = await page.request.put(`${API}/canvas/designs/${realDesignId}`, { data: { version: 1, document: sourceDoc } });
    if (!put.ok()) fail(`real-design leg: PUT the source document into the copy -> ${put.status()} ${await put.text()}`);
    pass(`real-design leg: copy ${realDesignId} of ${REAL_DESIGN_ID} created (source untouched)`);

    const getRealDoc = async () => {
      const res = await page.request.get(`${API}/canvas/designs/${realDesignId}`);
      if (!res.ok()) fail(`real-design leg: GET /canvas/designs/${realDesignId} -> ${res.status()}`);
      const got = await res.json();
      return got.design?.document ?? got.document;
    };
    const nodeR = (doc, id) => {
      const n = doc.nodes.find((x) => x.id === id);
      if (!n) fail(`real-design leg: node ${id} missing from the stored document`);
      return n;
    };
    const awaitRealServer = async (ok, label) => {
      for (let i = 0; i < 40; i++) {
        const doc = await getRealDoc();
        if (ok(doc)) return doc;
        await new Promise((r) => setTimeout(r, 250));
      }
      fail(`real-design leg: ${label}: the stored document never reached the expected state`);
    };
    const subtreeIdsOf = (doc, id) => {
      const inTree = new Set([id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const n of doc.nodes) if (n.parentId !== null && inTree.has(n.parentId) && !inTree.has(n.id)) { inTree.add(n.id); grew = true; }
      }
      return doc.nodes.filter((n) => inTree.has(n.id)).map((n) => n.id);
    };
    // The engine's rounding (document.ts round2), so expected values are computed the same way it stores them.
    const r2 = (v) => Math.round(v * 100) / 100;
    // The whole-subtree translate of groups.ts moveSubtree: nodes and clips by (dx, dy), every other field re-held to round2.
    const movedTree = (base, ids, dx, dy) => ({
      ...base,
      nodes: base.nodes.map((n) => {
        if (!ids.includes(n.id)) return n;
        const next = { ...n, x: r2(n.x + dx), y: r2(n.y + dy), rotation: r2(n.rotation), width: r2(n.width), height: r2(n.height) };
        if (next.type === "text") next.fontSize = r2(next.fontSize);
        if (next.strokeWidth !== undefined) next.strokeWidth = r2(next.strokeWidth);
        if (next.strokes) next.strokes = next.strokes.map((st) => ({ ...st, width: r2(st.width) }));
        if (next.cornerRadius !== undefined) next.cornerRadius = r2(next.cornerRadius);
        if (next.clip) {
          const c = next.clip;
          const cx = r2(c.x + c.width / 2 + dx);
          const cy = r2(c.y + c.height / 2 + dy);
          next.clip = { ...c, x: r2(cx - c.width / 2), y: r2(cy - c.height / 2), width: r2(c.width), height: r2(c.height) };
        }
        return next;
      }),
    });

    // Screen positions, always derived from the rendered stage/transformer through the dev hook.
    const toPage = (pt) =>
      page.evaluate(({ x, y }) => {
        const hook = window.__liltCanvas;
        if (!hook?.stage) throw new Error("the CanvasStage dev hook is missing");
        const at = hook.stage.getAbsoluteTransform().point({ x, y });
        const r = hook.stage.container().getBoundingClientRect();
        return { x: r.left + at.x, y: r.top + at.y, scale: hook.stage.scaleX() };
      }, pt);
    const handlePage = (name) =>
      page.evaluate((n) => {
        const hook = window.__liltCanvas;
        if (!hook?.stage || !hook.transformer) throw new Error("the CanvasStage dev hook is missing");
        const tr = hook.transformer;
        tr.forceUpdate();
        const a = tr.findOne("." + n);
        if (!a) throw new Error(`no .${n} anchor on the rendered Transformer`);
        const at = tr.getAbsoluteTransform().point({ x: a.x(), y: a.y() });
        const r = hook.stage.container().getBoundingClientRect();
        return { x: r.left + at.x, y: r.top + at.y };
      }, name);
    // The Transformer positions itself in stage space from the rendered box; its centre is the box half-extents
    // pushed through its own transform (point({0,0}) is the box's top-left corner in Konva 10, not the centre).
    const transformerCentre = () =>
      page.evaluate(() => {
        const hook = window.__liltCanvas;
        const tr = hook.transformer;
        tr.forceUpdate();
        const at = tr.getAbsoluteTransform();
        const c = at.point({ x: tr.width() / 2, y: tr.height() / 2 });
        const corner = at.point({ x: 0, y: 0 });
        const r = hook.stage.container().getBoundingClientRect();
        return { x: r.left + c.x, y: r.top + c.y, cornerX: r.left + corner.x, cornerY: r.top + corner.y };
      });

    const openReal = async () => {
      await page.goto(`${WEB}/canvas/${realDesignId}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Export" }).waitFor({ timeout: 30000 });
      await page.getByRole("button", { name: "Logo-BW", exact: true }).waitFor({ timeout: 30000 });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(1200);
    };
    const selectReal = async (name) => {
      await page.getByRole("button", { name, exact: true }).click();
      await page.waitForTimeout(400); // the proxy and its Transformer re-attach on the next render
    };
    const readBounds = async () => {
      const inputs = page.locator("section").filter({ has: page.getByRole("heading", { name: "Group bounds" }) }).getByRole("spinbutton");
      if ((await inputs.count()) !== 4) fail("real-design leg: the Group bounds section is missing its four fields");
      return Promise.all([0, 1, 2, 3].map(async (i) => Number(await inputs.nth(i).inputValue())));
    };

    await openReal();
    const BASE = await getRealDoc();
    if (!sameValue(BASE, sourceDoc)) fail("real-design leg: the stored copy differs from the source document");
    pass("real-design leg: the copy stores the source document byte-equal (jsonb key order aside)");

    const LOGO = "31_51";
    const LOGO_TREE = subtreeIdsOf(BASE, LOGO);
    if (LOGO_TREE.length !== 21) fail(`real-design leg: the Logo-BW subtree is ${LOGO_TREE.length} nodes, expected the group + its 20 descendants`);
    if (BASE.nodes.filter((n) => n.path !== undefined).length !== 21) fail("real-design leg: expected 21 path nodes in the copied document");
    const GRADIENTS = ["31_38", "31_46"];
    for (const g of GRADIENTS) if (!nodeR(BASE, g).fills?.some((f) => f.type === "linear-gradient")) fail(`real-design leg: ${g} carries no gradient fill`);
    const clipPathsOf = (doc) => doc.nodes.filter((n) => n.clip?.path !== undefined).map((n) => n.id);
    if (JSON.stringify(clipPathsOf(BASE)) !== JSON.stringify(["0_5"])) fail(`real-design leg: expected only 0_5 to carry a path clip, got ${clipPathsOf(BASE)}`);

    // Whole-document paint preservation: every path d, every clip.path and both gradient paints vs the baseline.
    const assertPaints = (doc, label) => {
      for (const n of BASE.nodes) if (n.path !== undefined) eq(`real ${label}: path ${n.id} d unchanged`, nodeR(doc, n.id).path, n.path);
      for (const n of BASE.nodes) if (n.clip?.path !== undefined) eq(`real ${label}: clip.path of ${n.id} unchanged`, nodeR(doc, n.id).clip.path, n.clip.path);
      for (const g of GRADIENTS) eq(`real ${label}: gradient paints of ${g} unchanged`, nodeR(doc, g).fills, nodeR(BASE, g).fills);
    };
    // Everything outside `tree` must be byte-identical between doc and base, document order included.
    const assertRest = (doc, base, tree, label) => {
      eq(`real ${label}: order/parentId/visible unchanged`, signature(doc), signature(base));
      if (doc.nodes.length !== base.nodes.length) fail(`real ${label}: the node count changed`);
      for (let i = 0; i < base.nodes.length; i++) {
        if (doc.nodes[i].id !== base.nodes[i].id) fail(`real ${label}: the node order changed at ${i} (${doc.nodes[i].id} vs ${base.nodes[i].id})`);
        if (tree.includes(base.nodes[i].id)) continue;
        if (!sameValue(doc.nodes[i], base.nodes[i])) fail(`real ${label}: ${base.nodes[i].id} changed with the gesture: ${JSON.stringify(doc.nodes[i])} vs ${JSON.stringify(base.nodes[i])}`);
      }
    };

    // ── 1. Select Logo-BW and drag the group proxy by a screen delta ──────────────────────────────────────────────
    await selectReal("Logo-BW");
    const bounds0 = await readBounds();
    const want0 = [33.23, 33.17, 225.27, 62.11];
    for (let i = 0; i < 4; i++) if (Math.abs(bounds0[i] - want0[i]) > 0.06) fail(`real-design leg: Group bounds [${bounds0}] do not match the derived Logo-BW box ${want0}`);
    pass("real-design leg: the proxy is selected (Inspector Group bounds 33.23, 33.17 225.27x62.11)");

    const MOVE = { dx: 20, dy: 10 };
    const grab = await toPage({ x: bounds0[0] + bounds0[2] / 2, y: bounds0[1] + bounds0[3] / 2 });
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + MOVE.dx * grab.scale, grab.y + MOVE.dy * grab.scale, { steps: 12 });
    await page.mouse.up();
    await page.screenshot({ path: join(artifacts, "04-real-group-move.png") });
    // CDP pointer dispatching rounds to whole pixels, so the drag lands within ~1px of the intended screen delta:
    // measure the actual doc delta from one node, then require EVERY subtree node and clip to share exactly it.
    const moved = await awaitRealServer((d) => Math.abs(nodeR(d, "0_9").x - (nodeR(BASE, "0_9").x + MOVE.dx)) < 2.5, "the Logo-BW proxy drag");
    const dxM = nodeR(moved, "0_9").x - nodeR(BASE, "0_9").x;
    const dyM = nodeR(moved, "0_9").y - nodeR(BASE, "0_9").y;
    for (const id of LOGO_TREE) {
      const was = nodeR(BASE, id);
      const now = nodeR(moved, id);
      if (now.x !== r2(was.x + dxM) || now.y !== r2(was.y + dyM)) fail(`real-design leg: ${id} moved to ${now.x},${now.y}, expected the common delta (${dxM},${dyM})`);
    }
    {
      const was = nodeR(BASE, "0_5").clip;
      const now = nodeR(moved, "0_5").clip;
      const cx = r2(was.x + was.width / 2 + dxM);
      const cy = r2(was.y + was.height / 2 + dyM);
      if (Math.abs(now.x - r2(cx - was.width / 2)) > 0.02 || Math.abs(now.y - r2(cy - was.height / 2)) > 0.02) fail(`real-design leg: 0_5's clip did not follow the drag (${now.x},${now.y})`);
    }
    assertRest(moved, BASE, LOGO_TREE, "after the group move");
    const M1 = moved;
    pass(`real-design leg: the proxy drag moved the whole subtree by the same doc delta (${dxM},${dyM}), clips included, nothing else`);
    assertPaints(M1, "after the group move");

    // ── 2. Uniform resize through the visible bottom-right anchor, outward along the centre→anchor vector ─────────
    const anchor = await handlePage("bottom-right");
    const c1 = await transformerCentre();
    const vx = anchor.x - c1.x;
    const vy = anchor.y - c1.y;
    const vlen = Math.hypot(vx, vy);
    const outX = anchor.x + (vx / vlen) * 60;
    const outY = anchor.y + (vy / vlen) * 60;
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.down();
    await page.mouse.move(outX, outY, { steps: 14 });
    await page.mouse.up();
    await page.screenshot({ path: join(artifacts, "05-real-group-resize.png") });
    await waitSaved();
    const resized = await awaitRealServer((d) => nodeR(d, "0_16").width > nodeR(BASE, "0_16").width * 1.02, "the uniform resize");
    const leaves = LOGO_TREE.filter((id) => nodeR(BASE, id).type !== "group");
    const sxs = leaves.map((id) => nodeR(resized, id).width / nodeR(BASE, id).width);
    const sys = leaves.map((id) => nodeR(resized, id).height / nodeR(BASE, id).height);
    const s = sxs[0];
    if (Math.max(...sxs) - Math.min(...sxs) > 0.01) fail(`real-design leg: widths scaled unevenly: ${sxs}`);
    if (Math.max(...sys) - Math.min(...sys) > 0.01) fail(`real-design leg: heights scaled unevenly: ${sys}`);
    if (Math.abs(s - sys[0]) > 0.01) fail(`real-design leg: width scale ${s} != height scale ${sys[0]}`);
    if (s <= 1.02 || s > 3) fail(`real-design leg: the resize scale ${s} is not a moderate outward scale`);
    for (const id of LOGO_TREE) if (nodeR(resized, id).rotation !== nodeR(BASE, id).rotation) fail(`real-design leg: ${id} turned during the resize`);
    assertRest(resized, BASE, LOGO_TREE, "after the resize");
    assertPaints(resized, "after the resize");
    const boundsR = await readBounds();
    if (Math.abs(boundsR[2] - bounds0[2] * s) > 0.2 || Math.abs(boundsR[3] - bounds0[3] * s) > 0.2) fail(`real-design leg: the resized derived box is not the old box scaled by ${s}: ${boundsR}`);
    pass(`real-design leg: uniform resize s=${s.toFixed(3)}: every box scaled alike, rotations untouched`);
    await page.keyboard.press("Control+z");
    await waitSaved();
    await awaitRealServer((d) => sameValue(d, M1), "the resize undo");
    pass("real-design leg: one Ctrl+Z put the resized subtree back to the moved state");

    // ── 3. Group rotation through the .rotater handle: the centre→handle vector turned by +30° ────────────────────
    const rot = await handlePage("rotater");
    const c2 = await transformerCentre();
    const ang = (30 * Math.PI) / 180;
    const rvx = rot.x - c2.x;
    const rvy = rot.y - c2.y;
    const rotTarget = { x: c2.x + rvx * Math.cos(ang) - rvy * Math.sin(ang), y: c2.y + rvx * Math.sin(ang) + rvy * Math.cos(ang) };
    await page.mouse.move(rot.x, rot.y);
    await page.mouse.down();
    await page.mouse.move(rotTarget.x, rotTarget.y, { steps: 14 });
    await page.mouse.up();
    await page.screenshot({ path: join(artifacts, "06-real-group-rotation.png") });
    await waitSaved();
    const turned = await awaitRealServer((d) => Math.abs(nodeR(d, "0_9").rotation - (nodeR(BASE, "0_9").rotation + 30)) <= 2, "the group rotation");
    const delta = nodeR(turned, "0_9").rotation - nodeR(BASE, "0_9").rotation;
    if (Math.abs(delta - 30) > 2) fail(`real-design leg: the group rotated by ${delta}, expected about +30`);
    const rad = (delta * Math.PI) / 180;
    const rc = Math.cos(rad);
    const rs = Math.sin(rad);
    const pivot = { x: bounds0[0] + dxM + bounds0[2] / 2, y: bounds0[1] + dyM + bounds0[3] / 2 };
    for (const id of LOGO_TREE) {
      const was = nodeR(M1, id);
      const now = nodeR(turned, id);
      if (Math.abs(now.rotation - r2(was.rotation + delta)) > 0.02) fail(`real-design leg: ${id} rotated by ${now.rotation - was.rotation}, expected the common ${delta}`);
      const px = r2(pivot.x + rc * (was.x - pivot.x) - rs * (was.y - pivot.y));
      const py = r2(pivot.y + rs * (was.x - pivot.x) + rc * (was.y - pivot.y));
      if (Math.abs(now.x - px) > 0.06 || Math.abs(now.y - py) > 0.06) fail(`real-design leg: ${id} landed at ${now.x},${now.y}, expected ${px},${py} (rotation about the old box centre)`);
    }
    {
      const was = nodeR(M1, "0_5").clip;
      const now = nodeR(turned, "0_5").clip;
      const cx = r2(pivot.x + rc * (was.x + was.width / 2 - pivot.x) - rs * (was.y + was.height / 2 - pivot.y));
      const cy = r2(pivot.y + rs * (was.x + was.width / 2 - pivot.x) + rc * (was.y + was.height / 2 - pivot.y));
      if (Math.abs(now.x - r2(cx - was.width / 2)) > 0.06 || Math.abs(now.y - r2(cy - was.height / 2)) > 0.06) fail(`real-design leg: 0_5's clip centre did not follow the rotation (${now.x},${now.y})`);
      if (Math.abs((now.rotation ?? 0) - r2(delta)) > 0.02) fail(`real-design leg: 0_5's clip rotation is ${now.rotation}, expected ${r2(delta)}`);
    }
    assertRest(turned, BASE, LOGO_TREE, "after the rotation");
    assertPaints(turned, "after the rotation");
    pass(`real-design leg: rotation +${delta.toFixed(2)}° turned every subtree node alike about the old box centre; nothing else moved`);
    await page.keyboard.press("Control+z");
    await waitSaved();
    await awaitRealServer((d) => sameValue(d, M1), "the rotation undo");

    // ── 4. Child selection: the nested Bhumi Warih group and the field_body leaf move alone ───────────────────────
    const BHUMI = subtreeIdsOf(BASE, "0_15");
    if (BHUMI.length !== 11) fail(`real-design leg: the Bhumi Warih subtree is ${BHUMI.length} nodes, expected the group + its 10 letters`);
    await selectReal("Bhumi Warih");
    await page.keyboard.press("ArrowRight");
    await waitSaved();
    const childMoved = await awaitRealServer((d) => sameValue(d, movedTree(M1, BHUMI, 1, 0)), "the Bhumi Warih nudge");
    pass("real-design leg: ArrowRight moved only Bhumi Warih's subtree; the 0_4 branch and Logo-BW's box stayed");
    assertPaints(childMoved, "after the child nudge");
    await page.screenshot({ path: join(artifacts, "07-real-child-move.png") });
    await page.keyboard.press("Control+z");
    await waitSaved();
    await awaitRealServer((d) => sameValue(d, M1), "the child-nudge undo");

    await selectReal("field_body");
    await page.keyboard.press("ArrowRight");
    await waitSaved();
    const bodyX = nodeR(M1, "31_56").x;
    await awaitRealServer(
      (d) => nodeR(d, "31_56").x === bodyX + 1 && sameValue({ ...d, nodes: d.nodes.map((n) => (n.id === "31_56" ? { ...n, x: bodyX } : n)) }, M1),
      "the field_body nudge",
    );
    pass("real-design leg: ArrowRight moved only field_body by 1 doc unit");
    await page.keyboard.press("Control+z");
    await waitSaved();
    await awaitRealServer((d) => sameValue(d, M1), "the field_body undo");

    // ── 5. One gesture = one history step: the next Ctrl+Z undoes the WHOLE proxy drag; Ctrl+Y redoes it ──────────
    await page.keyboard.press("Control+z");
    await waitSaved();
    await awaitRealServer((d) => sameValue(d, BASE), "the group-move undo");
    pass("real-design leg: one more Ctrl+Z undid the entire proxy drag (one gesture, one history step)");
    await page.keyboard.press("Control+y");
    await waitSaved();
    await awaitRealServer((d) => sameValue(d, M1), "the group-move redo");
    pass("real-design leg: Ctrl+Y redid the group move exactly");

    // ── 6. Save/reload/reopen: one final small Logo-BW move, then the same state after reload and reopen ──────────
    await selectReal("Logo-BW");
    await page.keyboard.press("ArrowRight");
    await waitSaved();
    const F1 = await awaitRealServer((d) => sameValue(d, movedTree(M1, LOGO_TREE, 1, 0)), "the final Logo-BW move");
    pass("real-design leg: the final move is stored");
    assertPaints(F1, "after the final move");
    await page.reload({ waitUntil: "networkidle" });
    await openReal();
    const afterReload = await getRealDoc();
    if (!sameValue(afterReload, F1)) fail("real-design leg: the document changed across page.reload()");
    assertPaints(afterReload, "after reload");
    pass("real-design leg: reload kept the moved document and every paint");
    await page.goto(`${WEB}/canvas`, { waitUntil: "networkidle" });
    await openReal();
    if (!sameValue(await getRealDoc(), F1)) fail("real-design leg: the document changed across leave + reopen");
    pass("real-design leg: leaving to /canvas and reopening kept the moved document");
    await page.screenshot({ path: join(artifacts, "08-real-reopened.png") });

    // ── 7. PNG export: downloads, non-empty, exactly 1140x1140 (dependency-free IHDR read) ────────────────────────
    await page.getByRole("button", { name: "Export" }).click();
    const downloadPromise = page.waitForEvent("download", { timeout: 30000 });
    await page.getByTestId("export-png-1x").click();
    const download = await downloadPromise;
    const exportFile = join(artifacts, "real-export.png");
    await download.saveAs(exportFile);
    const png = await readFile(exportFile);
    if (png.length < 1000) fail(`real-design leg: the PNG export is only ${png.length} bytes`);
    if (png.subarray(1, 4).toString("latin1") !== "PNG") fail("real-design leg: the export is not a PNG");
    if (png.readUInt32BE(12) !== 0x49484452) fail("real-design leg: the PNG has no IHDR chunk");
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    if (w !== 1140 || h !== 1140) fail(`real-design leg: the PNG export is ${w}x${h}, expected 1140x1140`);
    pass(`real-design leg: PNG export is 1140x1140 (${png.length} bytes)`);
    await page.screenshot({ path: join(artifacts, "09-real-export.png") });

    console.log(`PASS real-design leg: group move, uniform resize, rotation, child moves, undo/redo, save/reload/reopen and export all held`);
  };
  await runRealLeg();

  console.log(`PASS canvas-group: all assertions held; artifacts in ${artifacts}`);
} catch (err) {
  console.error(`FAIL canvas-group: ${err?.stack || err}`);
  if (page) await page.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
  exitCode = 1;
} finally {
  if (page) {
    try {
      await page.goto("about:blank"); // close the editor before its designs go away
    } catch {}
  }
  for (const [what, id] of [["design", designId], ["real-design copy", realDesignId]]) {
    if (!id || !page) continue;
    try {
      const del = await page.request.delete(`${API}/canvas/designs/${id}`);
      console.log(del.ok() ? `cleanup: deleted ${what} ${id}` : `cleanup: could not delete ${what} ${id} (${del.status()})`);
    } catch (err) {
      console.error(`cleanup: could not delete ${what} ${id}: ${err?.message || err}`);
    }
  }
  await browser.close().catch(() => {});
}
process.exit(exitCode);
