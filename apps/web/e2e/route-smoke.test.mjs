// Browser test: the Next dev router resolves nested and dynamic routes (a stale `.next/dev` once 404'd all of them).
//
// Run from the repo root or apps/web: node apps/web/e2e/route-smoke.test.mjs
// Requirements: Edge installed (E2E_EDGE overrides the path) and the web dev server on E2E_WEB (default http://localhost:3000).
// Only the server's answer for each page is checked (status + the not-found page). Every API call (http://localhost:3001/*)
// is aborted in the browser: no API, database or login is used, and nothing is created or changed.
import { chromium } from "playwright-core";

const WEB = process.env.E2E_WEB || "http://localhost:3000";
const EDGE = process.env.E2E_EDGE || "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const ROUTES = ["/templates", "/templates/upload", "/templates/route-probe-id", "/canvas", "/canvas/route-probe-id", "/canvas/reviews", "/jobs/import"];
const NOT_FOUND = /NEXT_HTTP_ERROR_FALLBACK;404|This page could not be found/;

const check = (cond, msg) => { if (!cond) throw new Error(msg); };

const browser = await chromium.launch({ executablePath: EDGE, headless: true });
try {
  const context = await browser.newContext();
  await context.route("http://localhost:3001/**", (route) => route.abort());
  const page = await context.newPage();
  for (const path of ROUTES) {
    for (const step of ["load", "reload"]) {
      const res = step === "load" ? await page.goto(WEB + path, { waitUntil: "domcontentloaded" }) : await page.reload({ waitUntil: "domcontentloaded" });
      check(res, `${step} ${path}: no response`);
      check(res.status() === 200, `${step} ${path}: HTTP ${res.status()} (Next router 404? restart the web dev server with a clean .next/dev)`);
      check(!NOT_FOUND.test(await res.text()), `${step} ${path}: the server sent the not-found page`);
      console.log(`PASS ${step} ${path}`);
    }
  }
} finally {
  await browser.close();
}
