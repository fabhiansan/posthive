// Browser test: the AI Assistant mode switch is held while One post "Create draft" is in flight.
//
// Run from the repo root or apps/web: node apps/web/e2e/one-post-mode-switch.test.mjs
// Requirements: Edge installed (E2E_EDGE overrides the path) and the web dev server on E2E_WEB (default http://localhost:3000).
// Every API call (http://localhost:3001/*) is answered by a route stub in the browser: no API, database or AI is used, and the
// API/web services are never started or restarted.
import { chromium } from "playwright-core";

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const API = "http://localhost:3001";
const EDGE = process.env.E2E_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";

const pass = (msg) => console.log(`PASS ${msg}`);
const check = (cond, msg) => { if (!cond) throw new Error(msg); };
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

const NOW = "2026-12-01T00:00:00.000Z";
const BRAND = { brandDescription: "", targetAudience: "", tone: "", keyMessages: "" };
const USER = { id: "u1", email: "owner@example.test", name: "Stub Owner", hasPassword: true, avatarUrl: null, timezone: "Asia/Jakarta", emailVerified: true, role: "owner" };
const WORKSPACE = { id: "ws-1", name: "Stub Workspace", plan: "pro", planStatus: "active", trialEndsAt: null, memberCount: 1, role: "owner", isActive: true, createdAt: NOW, approvalRequired: false };
const PLAN = {
  id: "p1", status: "collecting", quarter: null, period: null, confirmedSettings: null, distributionExplanation: null, version: 1,
  items: [], pendingRevision: null, revisions: [], createdAt: NOW, updatedAt: NOW,
  messages: [{ id: "m1", role: "assistant", content: "Hi! Which quarter are we planning?", createdAt: NOW }],
  brandContext: null,
  draftSettings: { quarter: "2027-Q1", platforms: [], accountsByPlatform: {}, postsPerWeek: null, frequencyScope: null, objective: null, contentLanguage: "en", brandContext: BRAND, suggestedFields: [] },
};
const PLAN_CONTEXT = {
  canView: true, canManage: true, workspace: { id: "ws-1", name: "Stub Workspace" },
  quarter: { current: "2027-Q1", options: ["2027-Q1", "2027-Q2"], suggested: "2027-Q1" },
  platforms: [{ platform: "linkedin", label: "LinkedIn", accounts: [{ id: "a1", displayName: "Stub LinkedIn", platform: "linkedin" }] }],
  templates: [],
  suggestedDefaults: { quarter: "2027-Q1", platforms: [], accountsByPlatform: {}, postsPerWeek: null, frequencyScope: null, objective: null, contentLanguage: "en", brandContext: BRAND },
  frequency: { min: 1, max: 7 },
};
const ONE_POST_CONTEXT = {
  canView: true, canManage: true, workspace: { id: "ws-1", name: "Stub Workspace" },
  accounts: [{ id: "a1", platform: "linkedin", displayName: "Stub LinkedIn" }],
  templates: [],
};
const PROPOSAL = {
  title: "Port safety", pillar: "Educational", category: "Tips/How To", format: "single", caption: "Wear PPE on the dock.",
  keyPoints: ["PPE first"], photoSuggestions: ["Dock at dawn"], copywriting: { version: 1, slides: [{ headline: "Safety first", body: "Wear PPE.", description: "Stay safe" }] }, suggestedTemplateId: null, suggestedTemplate: null,
};

/** Answers every API call of /assistant in the browser. `drafts` decides what POST /one-post/drafts does. */
async function stubApi(context, drafts) {
  const unhandled = [];
  const state = { chats: 0, draftRequests: 0 };
  await context.route(`${API}/**`, async (route) => {
    const req = route.request();
    const origin = req.headers().origin || WEB;
    const cors = {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type",
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    };
    const json = (status, body) => route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(body) });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const { pathname } = new URL(req.url());
    const key = `${req.method()} ${pathname}`;
    switch (key) {
      case "GET /health": return json(200, { ok: true, build: null, paintWrite: true, deckWrite: true });
      case "GET /notifications/unread-count": return json(200, { unread: 0 });
      case "GET /auth/session": return json(200, { user: USER });
      case "GET /workspaces": return json(200, { workspaces: [WORKSPACE] });
      case "GET /accounts": return json(200, []);
      case "GET /jobs": return json(200, { items: [] });
      case "GET /feedback/unread": return json(200, { unread: 0 });
      case "GET /feedback/mine": return json(200, []);
      case "GET /plan-quarter/context": return json(200, PLAN_CONTEXT);
      case "GET /plan-quarter/plans":
        return json(200, { plans: [{ id: PLAN.id, quarter: null, status: PLAN.status, objective: null, itemCount: 0, draftCreatedCount: 0, createdAt: NOW, updatedAt: NOW }] });
      case "GET /plan-quarter/plans/p1": return json(200, { plan: PLAN });
      case "GET /one-post/context": return json(200, ONE_POST_CONTEXT);
      case "POST /one-post/chat": {
        state.chats += 1;
        return state.chats === 1
          ? json(200, { status: "need_more_info", reply: "Who is this post for?" })
          : json(200, { status: "proposed", reply: "Here is your draft.", proposal: PROPOSAL, preserved: [] });
      }
      case "POST /one-post/drafts": {
        state.draftRequests += 1;
        return drafts(json, state);
      }
      default:
        unhandled.push(key);
        return json(404, { error: `stub: ${key}` });
    }
  });
  return { state, unhandled };
}

const modeButtons = (page) => ({
  plan: page.getByRole("button", { name: "Plan a quarter", exact: true }),
  onePost: page.getByRole("button", { name: "One post from scratch", exact: true }),
});
const planContent = (page) => page.getByRole("group", { name: "Context sources" });

/** Opens /assistant, goes to One post, answers two chat turns, selects the account and returns the Create draft button. */
async function reachCreateStep(page) {
  const modes = modeButtons(page);
  await page.goto(`${WEB}/assistant`, { waitUntil: "domcontentloaded" });
  await planContent(page).waitFor({ timeout: 60000 });
  check((await modes.plan.getAttribute("aria-pressed")) === "true", "Plan a quarter is the default mode");
  check((await modes.onePost.getAttribute("aria-pressed")) === "false", "One post is not the default mode");
  check(await modes.plan.isEnabled() && await modes.onePost.isEnabled(), "mode buttons are enabled when nothing is in flight");
  pass("opens /assistant on Plan a quarter with both mode buttons enabled");

  await modes.onePost.click();
  await page.getByText(/Apa yang ingin kamu posting/).waitFor();
  check(await planContent(page).count() === 0, "Plan content is gone after switching to One post");
  check((await modes.onePost.getAttribute("aria-pressed")) === "true", "One post is pressed after the switch");
  pass("switching modes works when no creation is in flight");

  const box = page.getByLabel("Message to the AI Assistant");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await box.fill("A post about port safety");
  await send.click();
  await page.getByText("Who is this post for?").waitFor();
  await box.fill("For port operations teams");
  await send.click();
  const panel = page.getByRole("region", { name: "Proposed draft" });
  await panel.getByLabel("Title").waitFor();
  pass("two chat turns produce a proposal");

  await panel.getByRole("group", { name: "Channels", exact: true }).getByRole("button", { name: /Stub LinkedIn/ }).click();
  const create = panel.getByRole("button", { name: "Create draft" });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === "Create draft");
    return !!b && !b.disabled;
  });
  return { modes, panel, create };
}

/** The page learns the request is over from an effect, a beat after the result text: wait for both mode buttons. */
const waitEnabled = (page) => page.waitForFunction(() => {
  const modes = [...document.querySelectorAll("button")].filter((b) => ["Plan a quarter", "One post from scratch"].includes(b.textContent?.trim() ?? ""));
  return modes.length === 2 && modes.every((b) => !b.disabled);
});

/** The held state: both mode buttons disabled, still on One post, Plan cannot be activated. */
async function assertHeld(page, modes) {
  check(await modes.plan.isDisabled(), "Plan a quarter is disabled while creating");
  check(await modes.onePost.isDisabled(), "One post from scratch is disabled while creating");
  check((await modes.onePost.getAttribute("aria-pressed")) === "true", "still on One post while creating");
  check(await planContent(page).count() === 0, "Plan content is not shown while creating");
  // A click on a disabled button does nothing; Playwright's own click would wait for it to be enabled, so it is fired directly.
  await modes.plan.evaluate((el) => el.click());
  await page.waitForTimeout(300);
  check((await modes.onePost.getAttribute("aria-pressed")) === "true", "activating Plan did not switch modes");
  check(await planContent(page).count() === 0, "Plan content still not shown after activating Plan");
  check(await page.getByRole("region", { name: "Proposed draft" }).count() === 1, "the proposal stays on screen");
}

async function scenarioSuccess(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const held = deferred();
    const { state, unhandled } = await stubApi(context, async (json) => {
      await held.promise;
      return json(200, { draft: { id: "job1", editUrl: "/jobs/job1/edit" } });
    });
    const page = await context.newPage();
    const { modes, panel, create } = await reachCreateStep(page);

    await create.click();
    await page.waitForFunction(() => document.querySelector("[aria-busy='true']") !== null);
    check(state.draftRequests === 1, "exactly one draft request is in flight");
    await assertHeld(page, modes);
    pass("success path: both mode buttons disabled and the view held on One post while the request is pending");

    held.resolve();
    await panel.getByText(/Draft created/).waitFor();
    await panel.getByRole("link", { name: "Open draft" }).waitFor();
    await waitEnabled(page);
    check(await modes.plan.isEnabled() && await modes.onePost.isEnabled(), "mode buttons are enabled after success");
    check((await modes.onePost.getAttribute("aria-pressed")) === "true", "still on One post after success");
    check(await planContent(page).count() === 0, "Plan content is not shown after success");
    check(state.draftRequests === 1, "only one draft was requested");
    pass("success path: Draft created / Open draft stay on screen and the mode buttons are enabled again");

    await modes.plan.click();
    await planContent(page).waitFor();
    pass("success path: switching back to Plan works once the request is done");
    check(unhandled.length === 0, `unhandled API calls: ${unhandled.join(", ")}`);
  } finally {
    await context.close();
  }
}

async function scenarioFailure(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const held = deferred();
    const { state, unhandled } = await stubApi(context, async (json) => {
      await held.promise;
      return json(500, { error: "Draft service exploded.", code: "INTERNAL" });
    });
    const page = await context.newPage();
    const { modes, panel, create } = await reachCreateStep(page);

    const title = panel.getByLabel("Title");
    await title.fill("My edited title");
    await create.click();
    await page.waitForFunction(() => document.querySelector("[aria-busy='true']") !== null);
    check(state.draftRequests === 1, "exactly one draft request is in flight");
    await assertHeld(page, modes);
    pass("failure path: both mode buttons disabled and the view held on One post while the request is pending");

    held.resolve();
    await panel.getByText("Draft service exploded.").waitFor();
    await waitEnabled(page);
    check(await modes.plan.isEnabled() && await modes.onePost.isEnabled(), "mode buttons are enabled after the failure");
    check((await modes.onePost.getAttribute("aria-pressed")) === "true", "still on One post after the failure");
    check(await planContent(page).count() === 0, "Plan content is not shown after the failure");
    check((await title.inputValue()) === "My edited title", "the edited title is kept after the failure");
    check((await panel.getByLabel("Caption draft").inputValue()) === "Wear PPE on the dock.", "the caption is kept after the failure");
    check(await panel.getByText(/Draft created/).count() === 0, "no Draft created message after a failure");
    check(await create.isEnabled(), "Create draft can be retried after the failure");
    pass("failure path: the error, the proposal and the edits stay and the mode buttons are enabled again");
    check(unhandled.length === 0, `unhandled API calls: ${unhandled.join(", ")}`);
  } finally {
    await context.close();
  }
}

let browser;
let failed = false;
try {
  browser = await chromium.launch({ executablePath: EDGE, headless: true });
  await scenarioSuccess(browser);
  await scenarioFailure(browser);
  console.log("ALL PASS");
} catch (e) {
  failed = true;
  console.error(`FAIL ${e instanceof Error ? e.message : e}`);
} finally {
  await browser?.close().catch(() => {});
}
process.exit(failed ? 1 : 0);
