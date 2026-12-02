// F3 performance measurement: real parser/session path, no database writes.
// Run: FIG_F3_FIXTURES_DIR=<dir> pnpm --filter api fig:f3-measure
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { figStagingRoot } from "../src/lib/figImport/staging.js";
import { canvasDocument } from "../src/lib/canvas.js";
import { prepareExtractedAsset } from "../src/lib/figNative/assets.js";
import { finalizeImportDocument } from "../src/lib/figNative/convert.js";
import { convertImportFrame, listImportFrames, openFigImport, releaseFigImport, startFigNativeCleanup } from "../src/lib/figNative/session.js";
import type { FrameSummary } from "../src/lib/figNative/types.js";

const FIXTURES = process.env.FIG_F3_FIXTURES_DIR ?? path.join(tmpdir(), "posthive-f3-fixtures");
const OUT = process.env.FIG_F3_MEASURE_OUT ?? path.join(tmpdir(), `posthive-f3-measure-${Date.now()}`);
const MAX_BYTES = 50_000_000;
const FIXTURES_TO_RUN = ["circle-text.fig", "demo.fig", "gold-preview.fig", "material3.fig", "nuxtui.fig"];

const ms = (n: number) => Math.round(n * 10) / 10;
const mb = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10;

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await run();
  return { value, ms: performance.now() - started };
}

function watchRss() {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 50);
  timer.unref();
  return { stop: () => { clearInterval(timer); return peak; } };
}

async function measure(file: string) {
  const filePath = path.join(FIXTURES, file);
  const info = await stat(filePath);
  const result: Record<string, unknown> = { file, bytes: info.size };
  if (info.size > MAX_BYTES) {
    return { ...result, rejected: "FIG_TOO_LARGE", limit: MAX_BYTES, note: "rejected by the 50 MB upload cap before reading/parsing" };
  }

  const root = figStagingRoot();
  await mkdir(root, { recursive: true });
  const stagedPath = path.join(root, `${Date.now()}-${randomUUID()}.fig`);
  await copyFile(filePath, stagedPath);

  const rss = watchRss();
  const wallStart = performance.now();
  let opened: Awaited<ReturnType<typeof openFigImport>> | undefined;
  try {
    const open = await timed(() =>
      openFigImport({ userId: "measure-user", workspaceId: "measure-workspace", stagedPath, fileName: file, sha256: "", sizeBytes: info.size }),
    );
    opened = open.value;
    result.openMs = ms(open.ms);
    result.sessionMs = ms(open.value.timings.sessionMs);
    result.pages = open.value.pages.length;

    const pages: Array<{ id: string; name: string; loadMs: number; countMs: number; frames: FrameSummary[] }> = [];
    let chosen: { pageId: string; frame: FrameSummary } | undefined;
    for (const page of open.value.pages) {
      const listed = await timed(() => listImportFrames(open.value.importId, { userId: "measure-user", workspaceId: "measure-workspace" }, page.id));
      pages.push({ id: page.id, name: page.name, loadMs: ms(listed.value.timings.loadPageMs), countMs: ms(listed.value.timings.countMs), frames: listed.value.frames });
      if (!chosen) {
        const frame = listed.value.frames.find((f) => !f.overCap && !f.overTextCap && f.nodeCount > 1);
        if (frame) chosen = { pageId: page.id, frame };
      }
    }
    result.pageLoads = pages.map((p) => ({ page: p.name, loadMs: p.loadMs, countMs: p.countMs, frames: p.frames.length, overCap: p.frames.filter((f) => f.overCap).length }));

    if (!chosen) {
      result.convert = { skipped: "no frame under the 500 node / 80,000 character caps" };
      result.totalMs = ms(performance.now() - wallStart);
      result.peakRssMb = mb(rss.stop());
      return result;
    }

    result.frame = { id: chosen.frame.id, name: chosen.frame.name, page: chosen.pageId, nodeCount: chosen.frame.nodeCount, textChars: chosen.frame.textChars, width: chosen.frame.width, height: chosen.frame.height };
    const converted = await timed(() => convertImportFrame(open.value!.importId, { userId: "measure-user", workspaceId: "measure-workspace" }, chosen!.frame.id));
    const plan = converted.value;
    result.convertMs = ms(converted.ms);
    result.convert = plan.timings;
    result.counts = plan.counts;
    result.warnings = { rows: plan.warnings.length, ...plan.warningSummary };
    result.unsupported = plan.unsupported.length;
    result.assets = { count: plan.assets.length, bytes: plan.assets.reduce((n, a) => n + a.bytes, 0) };

    const assetIds = new Map<string, string>();
    const assetDir = path.join(OUT, "assets");
    await mkdir(assetDir, { recursive: true });
    const assetStart = performance.now();
    let assetsWritten = 0;
    for (const [i, asset] of plan.assets.entries()) {
      const prepared = await prepareExtractedAsset(asset);
      await writeFile(path.join(assetDir, `${i}.png`), prepared.png);
      assetsWritten += prepared.png.length;
      assetIds.set(asset.hash, `measure-asset-${i}`);
    }
    result.assetMs = ms(performance.now() - assetStart);
    result.assets.writtenBytes = assetsWritten;

    const finalized = await timed(() => finalizeImportDocument(plan, assetIds));
    result.finalizeMs = ms(finalized.ms);
    const validated = canvasDocument.safeParse(finalized.value.document);
    result.schemaValid = validated.success;
    if (!validated.success) result.schemaError = validated.error.issues[0]?.message;
    result.documentBytes = Buffer.byteLength(JSON.stringify(finalized.value.document));
    result.finalWarnings = finalized.value.warnings.length;

    result.totalMs = ms(performance.now() - wallStart);
    result.peakRssMb = mb(rss.stop());
    result.persistence = { measured: false, note: "no database/storage writes in this measurement; asset bytes were written to a temp dir, Design row payload measured as documentBytes" };
    return result;
  } finally {
    if (opened) await releaseFigImport(opened.importId, { userId: "measure-user", workspaceId: "measure-workspace" }).catch(() => {});
    else await import("../src/lib/figImport/staging.js").then(({ deleteFigStaging }) => deleteFigStaging(stagedPath)).catch(() => {});
    rss.stop();
  }
}

async function main() {
  await mkdir(OUT, { recursive: true });
  startFigNativeCleanup();
  const rows: Array<Record<string, unknown>> = [];
  for (const file of FIXTURES_TO_RUN) {
    try {
      rows.push(await measure(file));
    } catch (error) {
      rows.push({ file, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const payload = { fixtures: FIXTURES, output: OUT, ranAt: new Date().toISOString(), rows };
  await writeFile(path.join(OUT, "results.json"), JSON.stringify(payload, null, 2));
  console.log(JSON.stringify(payload, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
