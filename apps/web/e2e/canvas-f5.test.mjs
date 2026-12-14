// F5 browser regression: Canvas design -> upload wizard (Publish dialog hand-over URL) -> template detail (auto-attach + first revision) -> publish -> Marketing instance.
// Covers: no Make template link on Canvas home for an unlinked design; /templates/upload?design=<id> (where the design's Publish dialog
// hands over) opening the upload page at its details step with the design loaded; Review template creating the template, attaching the
// design exactly once, publishing its first design revision and landing on /templates/<id> (still a draft; the picker still works afterwards);
// the Canvas-backed visibility sentence (present for a Canvas-only template, absent for a normal Figma one); the Publish link to the
// Publish Template page; Marketing customizing the published template, editing a permitted text field in the UI and
// the server refusing an edit of a locked layer; the "Review" entry point of the instance editor (the existing hand-off).
// Everything runs on a COPY of the imported "Grid 12 Column" design (the source is only read).
// NOT covered: actually submitting for review / the designer's decision. A submission is an immutable snapshot (DB triggers) and an
// instance that has one is archived, never deleted, and pins the design (DESIGN_IN_USE), so it would leave undeletable data behind.
// The submit/approve/reject contract is covered by the API integration tests (routes/canvasReview) and the unit tests.
// Needs the API (3001) and web (3000) dev servers, the seeded designer and marketing logins and Edge. Missing prerequisites FAIL unless `--allow-skip`.
// Run: pnpm --filter web test:e2e:f5 [-- --allow-skip]
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const env = (name, fallback) => process.env[`F5_${name}`] || fallback;
const WEB = env("WEB", "http://localhost:3000");
const API = env("API", "http://localhost:3001");
const DESIGNER = env("EMAIL", "designer@gmail.com");
const MARKETING = env("MARKETING_EMAIL", "marketing@gmail.com");
const PASSWORD = env("PASSWORD", "F41Verify!2026");
const EDGE = env("EDGE", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe");
const REAL_DESIGN_ID = env("REAL_DESIGN_ID", "cmx72q3ay0007urx61scozu8v");
const ALLOW_SKIP = process.argv.includes("--allow-skip") || process.env.F5_ALLOW_SKIP === "1";

const unavailable = (why) => {
  if (ALLOW_SKIP) {
    console.log(`SKIP canvas-f5: ${why} (--allow-skip)`);
    process.exit(0);
  }
  console.error(`FAIL canvas-f5: ${why}. Start the prerequisites, or pass --allow-skip to skip.`);
  process.exit(1);
};
const fail = (msg) => {
  throw new Error(msg);
};
const pass = (msg) => console.log(`PASS ${msg}`);
const check = (cond, msg) => {
  if (!cond) fail(msg);
};

if (!existsSync(EDGE)) unavailable(`Edge not found at ${EDGE} (set F5_EDGE)`);
for (const url of [WEB, `${API}/health`]) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(60000) });
  } catch {
    unavailable(`${url} is not reachable`);
  }
}

const artifacts = join(dirname(fileURLToPath(import.meta.url)), "artifacts");
await mkdir(artifacts, { recursive: true });

let browser;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
} catch (err) {
  unavailable(`Edge could not be launched: ${err?.message || err}`);
}

const stamp = Date.now();
const DESIGN_NAME = `F5 e2e ${stamp}`;
const HEADLINE = "F5 Headline"; // the one layer the design team opens to Marketing
const LOCKED = "F5 Locked text"; // a layer that stays protected
const NEW_TEXT = `F5 Marketing edit ${stamp}`;
const created = { designId: null, templateId: null, normalId: null, instanceId: null };
let designer = null;
let marketing = null;
let exitCode = 0;

const api = async (page, method, path, data) => {
  const res = await page.request.fetch(`${API}${path}`, { method, ...(data === undefined ? {} : { data }) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status(), json, text };
};

async function login(context, email) {
  const page = await context.newPage();
  try {
    await page.goto(`${WEB}/login`, { waitUntil: "networkidle" });
    await page.waitForTimeout(2800);
    await page.fill("#email", email);
    await page.fill("#password", PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 90000 });
  } catch (err) {
    await browser.close().catch(() => {});
    unavailable(`login as ${email} failed (${String(err?.message || err).split("\n")[0]})`);
  }
  return page;
}

try {
  const designerCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, deviceScaleFactor: 1 });
  const marketingCtx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, deviceScaleFactor: 1 });
  designer = await login(designerCtx, DESIGNER);
  marketing = await login(marketingCtx, MARKETING);
  pass(`login as designer (${DESIGNER}) and Marketing (${MARKETING})`);

  // ── 1. An unlinked design: a copy of the real design with one editable and one protected text layer ─────────────────
  let document;
  const src = await api(designer, "GET", `/canvas/designs/${REAL_DESIGN_ID}`);
  const sourceDoc = src.json?.design?.document;
  if (src.status === 200 && Array.isArray(sourceDoc?.nodes)) {
    document = structuredClone(sourceDoc);
    const byId = new Map(document.nodes.map((n) => [n.id, n]));
    const shown = (n) => {
      for (let at = n, steps = 0; at; steps++) {
        if (!at.visible || steps > byId.size) return false;
        at = at.parentId ? byId.get(at.parentId) : null;
      }
      return true;
    };
    const texts = document.nodes.filter((n) => n.type === "text" && shown(n));
    if (texts.length < 2) fail(`the source design ${REAL_DESIGN_ID} has fewer than two visible text layers`);
    Object.assign(texts[0], { name: HEADLINE, permission: "text" });
    Object.assign(texts[1], { name: LOCKED, permission: "protected" });
    pass(`using a copy of the real design ${REAL_DESIGN_ID} (${document.nodes.length} layers; source is only read)`);
  } else {
    console.log(`SKIP real-design source ${REAL_DESIGN_ID} (GET -> ${src.status}): using a synthetic document`);
    const text = (id, name, y, permission) => ({
      id, name, parentId: null, type: "text", x: 40, y, width: 400, height: 60, rotation: 0, opacity: 1, visible: true, permission,
      text: name, fontFamily: "Inter", fontSize: 32, fontStyle: "400", align: "left", lineHeight: 1.2, letterSpacing: 0, fill: "#000000",
    });
    document = { schemaVersion: 1, width: 800, height: 600, background: { color: "#FFFFFF" }, nodes: [text("t-head", HEADLINE, 40, "text"), text("t-lock", LOCKED, 140, "protected")] };
  }
  const headId = document.nodes.find((n) => n.name === HEADLINE).id;
  const lockedId = document.nodes.find((n) => n.name === LOCKED).id;

  const made = await api(designer, "POST", "/canvas/designs", { name: DESIGN_NAME });
  check(made.status === 201, `POST /canvas/designs -> ${made.status} ${made.text}`);
  created.designId = made.json.design.id;
  const put = await api(designer, "PUT", `/canvas/designs/${created.designId}`, { version: 1, document });
  check(put.status === 200, `PUT /canvas/designs/${created.designId} -> ${put.status} ${put.text}`);
  pass(`unlinked design ${created.designId} created and filled (no revision yet)`);

  // ── 2. Canvas home: no Make template action any more (the Publish dialog hands over to the upload page) ─────────────
  await designer.goto(`${WEB}/canvas`, { waitUntil: "networkidle" });
  await designer.getByText(DESIGN_NAME).first().waitFor({ timeout: 15000 }); // the design is listed, so a missing link is meaningful
  check((await designer.getByRole("link", { name: `Make template from ${DESIGN_NAME}` }).count()) === 0, "Canvas home still shows a Make template link for the unlinked design");
  check((await designer.locator(`a[href="/templates/upload?design=${created.designId}"]`).count()) === 0, "Canvas home still links the unlinked design to the upload page");
  pass("Canvas home shows no Make template link for the unlinked design");

  // ── 3. The upload page, then the detail page where the design attaches once ─────────────────────────────────────
  const attaches = [];
  designer.on("request", (r) => {
    if (r.method() === "PUT" && /\/canvas\/templates\/[^/]+\/design$/.test(new URL(r.url()).pathname)) attaches.push(r.url());
  });
  await designer.goto(`${WEB}/templates/upload?design=${created.designId}`, { waitUntil: "domcontentloaded" }); // where the Publish dialog hands over
  await designer.waitForURL((u) => u.pathname === "/templates/upload" && u.searchParams.get("design") === created.designId, { timeout: 15000 });
  await designer.locator("#upload-category").waitFor({ timeout: 30000 }); // the details step: the design was loaded
  const backToEditor = designer.getByRole("link", { name: "Back to editor" });
  await backToEditor.waitFor({ timeout: 10000 });
  check((await backToEditor.getAttribute("href")) === `/canvas/${created.designId}`, `the upload page is not on the design: Back to editor points at ${await backToEditor.getAttribute("href")}`);
  pass("/templates/upload?design=<id> opens at the details step with the design loaded");

  // Free categories, read from the form itself (the library may hold templates already). The pillar is the option's group.
  const free = await designer.$$eval("#upload-category option", (opts) =>
    opts.filter((o) => o.value && !o.disabled).map((o) => ({ value: o.value, pillar: o.parentElement?.tagName === "OPTGROUP" && o.parentElement.label !== "No pillar" ? o.parentElement.label : null })));
  if (free.length < 2) fail(`need two free template categories, the library has ${free.length}`);
  const [canvasCat, normalCat] = free;
  await designer.selectOption("#upload-category", canvasCat.value);
  await designer.screenshot({ path: join(artifacts, "f5-01-make-template-upload.png") });
  await designer.getByRole("button", { name: "Review template", exact: true }).click();
  await designer.waitForURL((u) => /^\/templates\/(?!upload$)[^/]+$/.test(u.pathname), { timeout: 60000 }); // created as a draft, the design attached and its first revision published: lands on Template Information
  created.templateId = new URL(designer.url()).pathname.split("/")[2];
  check(attaches.length === 1, `expected exactly one attach request, saw ${attaches.length}`);
  check(new URL(attaches[0]).pathname === `/canvas/templates/${created.templateId}/design`, `attach went to ${attaches[0]}`);
  await designer.goto(`${WEB}/templates/${created.templateId}`, { waitUntil: "networkidle" });
  await designer.getByRole("link", { name: "Open in Canvas" }).waitFor({ timeout: 30000 }); // attached
  check(!new URL(designer.url()).search, `the address still carries ${new URL(designer.url()).search}`);
  let tpl = (await api(designer, "GET", "/templates")).json.templates.find((t) => t.id === created.templateId);
  check(tpl?.designId === created.designId && tpl.published === false && tpl.canvasRevision === 1, `template after attach: ${JSON.stringify(tpl)}`);
  pass(`Review template creates ${created.templateId} and lands on its Template Information page; the design attached exactly once (1 PUT), template is a draft with design revision 1`);

  // ── 4. Visibility sentence; a normal Figma template is unaffected ─────────────────────────────────────────────────
  const sentence = designer.getByText("This template is made in Canvas and is not returned by the public API/MCP unless a valid Figma link is added.");
  await sentence.waitFor({ timeout: 10000 });
  await designer.screenshot({ path: join(artifacts, "f5-02-template-detail.png") });
  pass("the Canvas-backed visibility sentence is shown for a template without a Figma link");

  // The wizard already made revision 1 (checked above); Publish here is an enabled link to the Publish Template page (publishing
  // the template later) and no blocked reason shows.
  const publishLink = designer.getByRole("link", { name: "Publish", exact: true });
  await publishLink.waitFor({ timeout: 15000 });
  check((await publishLink.getAttribute("href")) === `/templates/${created.templateId}/publish`, `Publish links to ${await publishLink.getAttribute("href")}`);
  check((await designer.getByRole("button", { name: "Publish", exact: true }).count()) === 0, "a disabled Publish button is shown for a template with a linked design");
  check((await designer.locator("#publish-reason").count()) === 0, "a publish-blocked reason is shown for a template with a linked design");
  pass("Publish is an enabled link to the Publish Template page on Template Information, no blocked reason");

  // No second attach on reload; then the normal picker still works (unlink, open the picker, link again).
  await designer.reload({ waitUntil: "networkidle" });
  await designer.getByRole("link", { name: "Open in Canvas" }).waitFor({ timeout: 15000 });
  check(attaches.length === 1, `a reload attached again (${attaches.length} attach requests)`);
  await designer.getByRole("button", { name: "Remove link" }).first().click();
  await designer.getByRole("alertdialog").getByRole("button", { name: "Remove link" }).click();
  await designer.getByRole("button", { name: "Link existing design" }).click();
  const picker = designer.getByRole("group", { name: "Choose a design to link" });
  await picker.waitFor({ timeout: 10000 });
  await picker.locator("li", { hasText: DESIGN_NAME }).getByRole("button", { name: "Link" }).click();
  await designer.getByRole("link", { name: "Open in Canvas" }).waitFor({ timeout: 15000 });
  check(attaches.length === 2, `expected one more attach through the picker, saw ${attaches.length} in total`);
  tpl = (await api(designer, "GET", "/templates")).json.templates.find((t) => t.id === created.templateId);
  check(tpl?.designId === created.designId, `template after relink: ${JSON.stringify(tpl)}`);
  pass("a reload does not attach again, and the normal picker (Remove link, Link existing design, Link) still works");

  const normal = await api(designer, "POST", "/templates", { pillar: normalCat.pillar, category: normalCat.value, linkUrl: `https://www.figma.com/design/F5e2e${stamp}/Normal-template` });
  check(normal.status === 201, `POST /templates (normal) -> ${normal.status} ${normal.text}`);
  created.normalId = normal.json.template.id;
  await designer.goto(`${WEB}/templates/${created.normalId}`, { waitUntil: "networkidle" });
  await designer.getByRole("heading", { name: "Canvas design" }).waitFor({ timeout: 15000 });
  check((await designer.getByText(/not returned by the public API/).count()) === 0, "a normal Figma template shows the Canvas-only sentence");
  check(!(await designer.getByRole("link", { name: "Open in Canvas" }).count()), "a normal template shows an attached Canvas design");
  pass("a normal (Figma, no Canvas design) template shows no Canvas sentence and no attached design");

  // ── 5. Revision 1 already exists (made by the wizard), then Publish ─────────────────────────────────────────────────
  await designer.goto(`${WEB}/templates/${created.templateId}`, { waitUntil: "networkidle" });
  const publish = designer.getByRole("link", { name: "Publish", exact: true }); // an enabled Publish is a link to the Publish Template page
  await publish.waitFor({ timeout: 15000 });
  await designer.getByText("Canvas design", { exact: true }).first().waitFor();
  await designer.getByText(/Revision 1/).first().waitFor({ timeout: 15000 });
  const statusDone = designer.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith(`/templates/${created.templateId}/status`), { timeout: 30000 });
  await publish.click();
  await designer.waitForURL((u) => u.pathname === `/templates/${created.templateId}/publish`, { timeout: 30000 });
  await designer.getByRole("button", { name: "Publish Template", exact: true }).click();
  await designer.getByRole("alertdialog").getByRole("button", { name: "Yes, publish" }).click();
  check((await statusDone).status() === 200, "PATCH status did not answer 200");
  await designer.getByRole("button", { name: "Unpublish" }).waitFor({ timeout: 15000 });
  tpl = (await api(designer, "GET", "/templates")).json.templates.find((t) => t.id === created.templateId);
  check(tpl?.published === true && tpl.canvasRevision === 1, `template after publish: ${JSON.stringify(tpl)}`);
  check((await designer.getByText(/not returned by the public API\/MCP/).count()) === 1, "the visibility sentence disappeared after publishing");
  pass("Publish succeeds with the design's revision 1 (template published, canvasRevision 1, sentence still shown)");

  // ── 6. Marketing: customize the published template, edit a permitted field, hit a locked one ───────────────────
  await marketing.goto(`${WEB}/canvas`, { waitUntil: "networkidle" });
  const customize = marketing.getByRole("button", { name: `Customize: ${canvasCat.value}` });
  await customize.waitFor({ timeout: 20000 });
  await customize.click();
  await marketing.waitForURL((u) => /^\/canvas\/[^/]+$/.test(u.pathname), { timeout: 30000 });
  created.instanceId = new URL(marketing.url()).pathname.split("/").pop();
  await marketing.getByRole("heading", { name: "Fields" }).waitFor({ timeout: 30000 });
  const fieldBtn = marketing.getByRole("button", { name: new RegExp(HEADLINE) });
  await fieldBtn.waitFor({ timeout: 15000 });
  check((await marketing.getByRole("button", { name: new RegExp(LOCKED) }).count()) === 0, "a protected layer is listed as a field");
  await marketing.getByText(/layers? (is|are) locked by the design team/).waitFor({ timeout: 5000 });
  check(!(await marketing.getByLabel("Marketing access").count()), "Marketing is offered the Marketing access control");
  pass(`Customize opened instance ${created.instanceId}: only "${HEADLINE}" is a field, the rest is reported locked, no access control offered`);

  await fieldBtn.click();
  const saved = marketing.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `/canvas/instances/${created.instanceId}`, { timeout: 30000 });
  await marketing.getByRole("textbox", { name: "Text", exact: true }).fill(NEW_TEXT);
  const savedRes = await saved;
  check(savedRes.status() === 200, `autosave of the permitted edit answered ${savedRes.status()}`);
  await marketing.screenshot({ path: join(artifacts, "f5-03-marketing-instance.png") });
  const read = async () => (await api(marketing, "GET", `/canvas/instances/${created.instanceId}`)).json.instance;
  let inst = await read();
  const fieldsOf = (i) => (Array.isArray(i.overrides) ? i.overrides : i.overrides.fields[0]);
  check(fieldsOf(inst).some((o) => o.nodeId === headId && (o.node?.text ?? o.text) === NEW_TEXT), `the permitted edit was not stored: ${JSON.stringify(inst.overrides)}`);
  pass("the permitted text edit autosaves (PUT 200) and is stored as an override");

  const before = { version: inst.version, overrides: fieldsOf(inst) };
  const bad = await api(marketing, "PUT", `/canvas/instances/${created.instanceId}`, {
    version: inst.version,
    overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[...before.overrides, { nodeId: lockedId, text: "F5 should be refused" }]] },
  });
  check(bad.status === 400 && bad.json?.code === "LOCKED_NODE", `a locked-layer edit must be refused with 400 LOCKED_NODE, got ${bad.status} ${bad.text}`);
  inst = await read();
  check(inst.version === before.version && !fieldsOf(inst).some((o) => o.nodeId === lockedId), "the refused edit changed the stored design");
  pass("the server refuses an edit of a locked layer (400 LOCKED_NODE) and stores nothing");

  // The existing review entry point: the editor's Review button hands over to Compose's confirm dialog. Not confirmed (see header).
  const review = marketing.getByRole("button", { name: "Review", exact: true });
  await review.waitFor({ timeout: 10000 });
  check(await review.isEnabled(), "Review is disabled although the design has unsubmitted changes");
  await review.click();
  await marketing.waitForURL((u) => u.pathname === "/compose" && u.search.includes(`design=${created.instanceId}`), { timeout: 30000 });
  const confirm = marketing.getByRole("alertdialog", { name: "Submit for design Review" });
  await confirm.waitFor({ timeout: 15000 });
  await confirm.getByRole("button", { name: "Submit", exact: true }).waitFor();
  // The instance loads after the dialog opens; Submit enables once it is ready.
  await confirm.locator("button:enabled", { hasText: /^Submit$/ }).waitFor({ timeout: 15000 }).catch(() => fail("Submit stays disabled in the review confirmation"));
  pass("the editor's Review button opens the existing Compose confirmation (Submit for design Review) with Submit enabled");
  console.log("SKIP submit / designer decision: a submission is immutable and archives the instance, so it cannot be cleaned up; covered by the API integration tests (routes/canvasReview)");
  await marketing.keyboard.press("Escape");
} catch (err) {
  exitCode = 1;
  console.error(`FAIL canvas-f5: ${err?.message || err}`);
  if (designer) await designer.screenshot({ path: join(artifacts, "f5-failure-designer.png") }).catch(() => {});
  if (marketing) await marketing.screenshot({ path: join(artifacts, "f5-failure-marketing.png") }).catch(() => {});
} finally {
  // Order matters: the instance pins the revision, the template links the design.
  const steps = [
    ["instance", marketing, created.instanceId, "/canvas/instances"],
    ["template", designer, created.templateId, "/templates"],
    ["normal template", designer, created.normalId, "/templates"],
    ["design", designer, created.designId, "/canvas/designs"],
  ];
  for (const [what, page, id, base] of steps) {
    if (!page || !id) continue;
    try {
      const del = await api(page, "DELETE", `${base}/${id}`);
      const gone = base === "/templates" ? (await api(page, "GET", "/templates")).json?.templates?.every((t) => t.id !== id) : (await api(page, "GET", `${base}/${id}`)).status === 404;
      console.log(`CLEANUP ${what} ${id}: DELETE ${del.status}, gone=${gone}`);
      if (del.status !== 200 || !gone) exitCode = 1;
    } catch (err) {
      console.log(`CLEANUP ${what} ${id}: failed (${err?.message || err})`);
      exitCode = 1;
    }
  }
  await browser.close().catch(() => {});
}
process.exit(exitCode);
