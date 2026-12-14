import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { deleteFigStaging, figStagingRoot, startFigStagingCleanup } from "../figImport/staging.js";
import { FigNativeError } from "./types.js";
import type { PreviewAssets } from "./previewAssets.js";
import type {
  ConversionPlan,
  FrameSummary,
  ImportPage,
  ImportScope,
  OpenedImport,
  OpenTimings,
} from "./types.js";

const OP_TIMEOUT_MS = 60_000;
/** A session with no request for this long is abandoned (the web page heartbeats to keep it). */
const IDLE_TTL_MS = 2 * 60_000;
/** Nothing, heartbeat included, keeps a session past this age. */
const MAX_TTL_MS = 30 * 60_000;
const SWEEP_MS = 15_000;
const TEMP_SWEEP_MS = 5 * 60_000;
const MAX_UPLOAD_BYTES = 50_000_000;
const RPC_CODES = new Set([
  "FIG_INVALID",
  "FIG_LIMIT",
  "FIG_TOO_LARGE",
  "FIG_BUSY",
  "FIG_TIMEOUT",
  "FIG_WORKER_FAILED",
  "FIG_UNSUPPORTED",
  "FIG_NOT_FOUND",
  "FIG_NO_FRAMES",
  "FIG_NO_PAGES",
  "FIG_FRAME_LIMIT",
  "FIG_TEXT_LIMIT",
  "FIG_FRAME_TOO_LARGE",
  "FIG_CONVERT_FAILED",
]);

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveImport {
  importId: string;
  scope: ImportScope;
  stagedPath: string;
  tempDir: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  pages: ImportPage[];
  createdAt: number;
  lastUsedAt: number;
  hardExpiresAt: number;
  spawnedAt: number;
  readyAt?: number;
  worker: Worker;
  pending: Map<number, Pending>;
  nextId: number;
  closed: boolean;
  /** Set while the route persists the plan from the temp dir: nothing may tear the session down under it. */
  persisting: boolean;
  /** Prepared PNGs of this session's preview, by image hash; their files live in `tempDir` and go with it. */
  previewAssets: PreviewAssets;
}

/** Live sessions by id; at most one per (user, workspace). */
const sessions = new Map<string, ActiveImport>();
/** Scopes whose open is in flight: claimed synchronously, so two concurrent opens of one scope cannot both start. */
const claims = new Set<string>();
let cleanupStarted = false;
let cleanupTimer: NodeJS.Timeout | null = null;
let tempCleanupTimer: NodeJS.Timeout | null = null;
let workerFactory: () => Worker = () => startWorker();

/**
 * A booted-ahead worker that belongs to no session and belongs to no scope. The parser has no close/reset
 * for a document session, so a worker serves exactly one session and is terminated with it; `discard` then
 * boots the next one. Only `prewarmFigWorker` turns this on (the API process, never the route tests).
 */
interface Warm {
  worker: Worker;
  readyAt?: number;
}
let warm: Warm | null = null;
let warmEnabled = false;
let warmStartTimer: NodeJS.Timeout | null = null;

function spawnWarm(): void {
  // With a session open its own discard boots the next one: never two workers at once.
  if (!warmEnabled || warm || sessions.size > 0 || claims.size > 0) return;
  let worker: Worker;
  try {
    worker = workerFactory();
  } catch {
    return; // the next open spawns on demand
  }
  const entry: Warm = { worker };
  warm = entry;
  const drop = () => {
    if (warm !== entry) return; // claimed by a session: it owns the worker's fate now
    warm = null;
    void worker.terminate().catch(() => undefined);
  };
  worker.on("message", (data: unknown) => {
    const message = data as { id?: unknown; ready?: unknown } | null;
    if (!message || message.id !== undefined) return;
    if (message.ready === true) entry.readyAt = performance.now();
    else if (message.ready === false) drop();
  });
  worker.on("error", drop);
  worker.on("exit", drop);
  worker.unref?.();
}

function takeWarm(): Warm | null {
  const entry = warm;
  warm = null;
  entry?.worker.ref?.();
  return entry;
}

function stopWarm(): void {
  if (warmStartTimer) clearTimeout(warmStartTimer);
  warmStartTimer = null;
  const entry = warm;
  warm = null;
  if (entry) void entry.worker.terminate().catch(() => undefined);
}

/** Boots the first warm worker (after `delayMs`, so it does not compete with server start-up) and keeps one ready. */
export function prewarmFigWorker(delayMs = 0): void {
  if (process.env.FIG_NATIVE_WARM === "0") return;
  warmEnabled = true;
  if (delayMs <= 0) return spawnWarm();
  warmStartTimer = setTimeout(spawnWarm, delayMs);
  warmStartTimer.unref();
}

/** Test seam: a fake worker can answer `open` without parsing a file. */
export function __setFigWorkerFactoryForTests(factory: (() => Worker) | null): void {
  workerFactory = factory ?? (() => startWorker());
}

const envMs = (name: string, fallback: number) => {
  const configured = Number(process.env[name]);
  return Number.isFinite(configured) && configured > 0 ? configured : fallback;
};
const idleTtlMs = () => envMs("FIG_NATIVE_IDLE_TTL_MS", IDLE_TTL_MS);
const maxTtlMs = () => envMs("FIG_NATIVE_MAX_TTL_MS", MAX_TTL_MS);
const opTimeoutMs = () => envMs("FIG_NATIVE_OP_TIMEOUT_MS", OP_TIMEOUT_MS);
// shortcut: the cap is a plain count sized for per-worker heap ceilings (each worker can reserve up to 1.5 GB), so lower it on small hosts.
const maxSessions = () => Math.floor(envMs("FIG_NATIVE_MAX_SESSIONS", 2));
const scopeKey = (scope: ImportScope) => JSON.stringify([scope.userId, scope.workspaceId]);

const expiresAtOf = (record: ActiveImport) => Math.min(record.lastUsedAt + idleTtlMs(), record.hardExpiresAt);
const isExpired = (record: ActiveImport, now: number) => now >= expiresAtOf(record);

/** Extends the idle lease after work, never once the session is closed or expired. */
function refresh(record: ActiveImport): void {
  const now = Date.now();
  if (!record.closed && !isExpired(record, now)) record.lastUsedAt = now;
}

function ownError(error: unknown): FigNativeError {
  if (error instanceof FigNativeError) return error;
  return new FigNativeError("FIG_WORKER_FAILED", 500, "The Figma import failed.");
}

const abortError = () => new FigNativeError("FIG_ABORTED", 499, "The import was cancelled.");

function rejectPending(record: ActiveImport, error: FigNativeError): void {
  for (const [id, pending] of record.pending) {
    record.pending.delete(id);
    clearTimeout(pending.timer);
    pending.reject(error);
  }
}

function terminate(record: ActiveImport): void {
  if (record.closed) return;
  record.closed = true;
  rejectPending(record, new FigNativeError("FIG_WORKER_FAILED", 500, "The Figma import was closed."));
  void record.worker.terminate().catch(() => undefined);
}

/** The one teardown: idempotent, and it only ever removes the record itself, so a late discard cannot clear a newer session. */
async function discard(record: ActiveImport): Promise<void> {
  if (record.persisting) return; // the route's release after endFigPersist tears it down
  if (sessions.get(record.importId) === record) sessions.delete(record.importId);
  terminate(record);
  spawnWarm(); // boots the next worker (only when no session or open is left) while the files are removed
  await deleteFigStaging(record.stagedPath);
  await fs.rm(record.tempDir, { recursive: true, force: true }).catch(() => undefined);
}

function rpc<T>(record: ActiveImport, op: string, args: Record<string, unknown>): Promise<T> {
  if (record.closed) return Promise.reject(new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired."));
  const id = record.nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      record.pending.delete(id);
      const error = new FigNativeError("FIG_TIMEOUT", 504, "The Figma file took too long to process.");
      reject(error);
      void discard(record);
    }, opTimeoutMs());
    timer.unref();
    record.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    record.worker.postMessage({ id, op, args });
  });
}

function startWorker(): Worker {
  const dev = import.meta.url.endsWith(".ts");
  const entry = dev ? new URL("./worker.ts", import.meta.url) : new URL("./worker.js", import.meta.url);
  const source = `
    const { parentPort, workerData } = require("node:worker_threads");
    (async () => {
      await (workerData.dev
        ? (await import("tsx/esm/api")).tsImport(workerData.url, workerData.parentUrl)
        : import(workerData.url));
      parentPort.postMessage({ ready: true });
    })().catch((error) => parentPort.postMessage({ ready: false, code: error && error.code === "FIG_INVALID" ? "FIG_INVALID" : "FIG_WORKER_FAILED" }));
  `;
  return new Worker(source, {
    eval: true,
    workerData: { dev, url: entry.href, parentUrl: import.meta.url },
    resourceLimits: { maxOldGenerationSizeMb: 1536 },
  });
}

function wire(record: ActiveImport): void {
  record.worker.on("message", (data: unknown) => {
    if (typeof data !== "object" || data === null) return;
    const message = data as {
      id?: unknown;
      ok?: unknown;
      result?: unknown;
      code?: unknown;
      status?: unknown;
      message?: unknown;
      details?: unknown;
      ready?: unknown;
    };
    if (message.id === undefined) {
      if (message.ready === true) record.readyAt = performance.now();
      if (message.ready === false) {
        const code = typeof message.code === "string" && RPC_CODES.has(message.code) ? (message.code as FigNativeError["code"]) : "FIG_WORKER_FAILED";
        rejectPending(record, new FigNativeError(code, 500, "The Figma import could not start."));
        void discard(record);
      }
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = record.pending.get(message.id);
    if (!pending) return;
    record.pending.delete(message.id);
    clearTimeout(pending.timer);
    if (message.ok === true) {
      pending.resolve(message.result);
      return;
    }
    const code = typeof message.code === "string" && RPC_CODES.has(message.code) ? (message.code as FigNativeError["code"]) : "FIG_WORKER_FAILED";
    const status = typeof message.status === "number" ? message.status : 500;
    const text = typeof message.message === "string" && message.message ? message.message : "The Figma import failed.";
    const details = typeof message.details === "object" && message.details !== null ? (message.details as Record<string, unknown>) : undefined;
    pending.reject(new FigNativeError(code, status, text, details));
  });
  record.worker.on("error", () => {
    if (record.closed) return;
    rejectPending(record, new FigNativeError("FIG_WORKER_FAILED", 500, "The Figma import failed."));
    void discard(record);
  });
  record.worker.on("exit", () => {
    if (record.closed) return;
    rejectPending(record, new FigNativeError("FIG_WORKER_FAILED", 500, "The Figma import stopped."));
    void discard(record);
  });
}

function scopeMatches(record: ActiveImport, scope: ImportScope): boolean {
  return record.scope.userId === scope.userId && record.scope.workspaceId === scope.workspaceId;
}

function live(importId: string, scope: ImportScope): ActiveImport {
  const record = sessions.get(importId);
  if (!record || record.closed || !scopeMatches(record, scope)) {
    throw new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired. Choose the file again.");
  }
  const now = Date.now();
  if (isExpired(record, now)) {
    void discard(record);
    throw new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired. Choose the file again.");
  }
  record.lastUsedAt = now;
  return record;
}

function safeFileName(value: string): string {
  const base = path.basename(value || "design.fig").replace(/[\u0000-\u001F\u007F-\u009F]/g, " ").trim();
  return Array.from(base || "design.fig").slice(0, 200).join("");
}

async function stagingFile(filePath: string): Promise<string> {
  const root = await fs.realpath(figStagingRoot());
  const file = await fs.realpath(filePath);
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !file.toLowerCase().endsWith(".fig")) {
    throw new FigNativeError("FIG_INVALID", 422, "The staged Figma file is not valid.");
  }
  return file;
}

export async function openFigImport(input: {
  userId: string;
  workspaceId: string;
  stagedPath: string;
  fileName: string;
  sha256: string;
  sizeBytes: number;
  signal?: AbortSignal;
}): Promise<OpenedImport> {
  const openStarted = performance.now();
  if (input.signal?.aborted) throw abortError();
  if (!input.userId || !input.workspaceId) throw new FigNativeError("FIG_INVALID", 422, "The import request is incomplete.");
  const scope: ImportScope = { userId: input.userId, workspaceId: input.workspaceId };
  const key = scopeKey(scope);
  const busy = () => new FigNativeError("FIG_BUSY", 503, "Another Figma file is being imported. Try again in a moment.");
  // Expired, non-persisting sessions go first (discard unlinks them synchronously); an expired persisting one still blocks.
  const now = Date.now();
  const pruned = [...sessions.values()]
    .filter((record) => !record.persisting && isExpired(record, now))
    .map((record) => discard(record).catch(() => undefined));
  if (claims.has(key) || [...sessions.values()].some((record) => scopeMatches(record, scope))) throw busy();
  if (sessions.size + claims.size >= maxSessions()) throw busy(); // never evicts a live session
  claims.add(key); // synchronous, before the first await: a concurrent open of this scope now answers busy
  let filePath: string;
  let fileSize: number;
  let tempDir: string | undefined;
  let importId: string;
  let validationMs: number;
  let worker: Worker;
  let readyAt: number | undefined;
  let warmWorker = false;
  let createdAt: number;
  let spawnedAt: number;
  try {
    await Promise.all(pruned);
    filePath = await stagingFile(input.stagedPath);
    fileSize = (await fs.stat(filePath)).size;
    if (fileSize > MAX_UPLOAD_BYTES) throw new FigNativeError("FIG_TOO_LARGE", 413, "A Figma file can be up to 50 MB.");
    validationMs = Math.round(performance.now() - openStarted);
    importId = crypto.randomUUID();
    tempDir = path.join(path.dirname(filePath), `f3-${importId}`);
    await fs.mkdir(tempDir, { recursive: true, mode: 0o700 });
    if (input.signal?.aborted) throw abortError();
    createdAt = Date.now();
    spawnedAt = performance.now();
    try {
      const warmed = takeWarm();
      worker = warmed ? warmed.worker : workerFactory();
      readyAt = warmed?.readyAt;
      warmWorker = warmed !== null;
    } catch {
      throw new FigNativeError("FIG_WORKER_FAILED", 500, "The Figma importer could not start.");
    }
  } catch (error) {
    claims.delete(key);
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  const record: ActiveImport = {
    importId,
    scope,
    stagedPath: filePath,
    tempDir,
    fileName: safeFileName(input.fileName),
    sha256: "",
    sizeBytes: fileSize,
    pages: [],
    createdAt,
    lastUsedAt: createdAt,
    hardExpiresAt: createdAt + maxTtlMs(),
    spawnedAt,
    readyAt,
    worker,
    pending: new Map(),
    nextId: 1,
    closed: false,
    persisting: false,
    previewAssets: new Map(),
  };
  claims.delete(key); // same synchronous block as the insert: the scope is never both free and unclaimed
  sessions.set(importId, record);
  wire(record);
  if (input.signal?.aborted) {
    await discard(record);
    throw abortError();
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    if (!input.signal) return;
    onAbort = () => reject(abortError());
    input.signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const result = await Promise.race([
      rpc<{
        pages: ImportPage[];
        sha256: string;
        sizeBytes: number;
        timings: OpenTimings;
      }>(record, "open", { filePath, tempDir }),
      aborted,
    ]);
    record.pages = result.pages;
    record.sha256 = result.sha256;
    record.sizeBytes = result.sizeBytes;
    refresh(record);
    const timings: OpenTimings = { ...result.timings, validationMs };
    // The wait this request paid: a worker that was ready before it was claimed costs 0.
    if (record.readyAt !== undefined) timings.workerBootMs = Math.max(0, Math.round(record.readyAt - record.spawnedAt));
    timings.warmWorker = warmWorker;
    timings.openMs = Math.round(performance.now() - openStarted);
    return {
      importId,
      fileName: record.fileName,
      sizeBytes: result.sizeBytes,
      sha256: result.sha256,
      pages: result.pages,
      expiresAt: expiresAtOf(record),
      hardExpiresAt: record.hardExpiresAt,
      timings,
    };
  } catch (error) {
    await discard(record);
    throw ownError(error);
  } finally {
    if (onAbort) input.signal?.removeEventListener("abort", onAbort);
  }
}

export async function listImportFrames(
  importId: string,
  scope: ImportScope,
  pageId: string,
): Promise<{ page: ImportPage; frames: FrameSummary[]; timings: { loadPageMs: number; countMs: number } }> {
  const record = live(importId, scope);
  try {
    const result = await rpc<{ page: ImportPage; frames: FrameSummary[]; timings: { loadPageMs: number; countMs: number } }>(record, "list", { pageId });
    refresh(record);
    return result;
  } catch (error) {
    throw ownError(error);
  }
}

/** Refreshes the idle lease without a worker call; it never moves the hard expiry. */
export function heartbeatFigImport(importId: string, scope: ImportScope): { importId: string; expiresAt: number; hardExpiresAt: number } {
  const record = live(importId, scope);
  return { importId, expiresAt: expiresAtOf(record), hardExpiresAt: record.hardExpiresAt };
}

export async function convertImportFrame(importId: string, scope: ImportScope, frameId: string): Promise<ConversionPlan> {
  const record = live(importId, scope);
  try {
    const plan = await rpc<ConversionPlan>(record, "convert", { frameId, sha256: record.sha256 });
    refresh(record); // the route still persists the plan's assets from the temp dir
    return plan;
  } catch (error) {
    throw ownError(error);
  }
}

/** The session's preview image store and its folder, for the owner only (the same 404 as every other session route). */
export function previewSession(importId: string, scope: ImportScope): { previewAssets: PreviewAssets; dir: string } {
  const record = live(importId, scope);
  return { previewAssets: record.previewAssets, dir: record.tempDir };
}

/** Marks the session as being persisted: release, expiry and the sweep leave it alone until endFigPersist ends it. */
export function beginFigPersist(importId: string, scope: ImportScope): void {
  live(importId, scope).persisting = true;
}

/** Clears the mark (call in a finally); the caller then releases the session. */
export function endFigPersist(importId: string): void {
  const record = sessions.get(importId);
  if (record) record.persisting = false;
}

export async function releaseFigImport(importId: string, scope?: ImportScope): Promise<void> {
  const record = sessions.get(importId);
  if (!record) return;
  if (scope && !scopeMatches(record, scope)) return;
  await discard(record);
}

export async function sweepFigNative(now = Date.now()): Promise<number> {
  const expired = [...sessions.values()].filter((record) => !record.persisting && isExpired(record, now));
  await Promise.all(expired.map((record) => discard(record)));
  return expired.length;
}

/**
 * Removes `f3-*` temp dirs a crashed process left behind. A live session is younger than the hard maximum and its dir's
 * mtime is never older than its creation, so only dirs whose mtime is past that maximum are touched.
 */
export async function sweepFigTempDirs(now = Date.now()): Promise<number> {
  const configured = figStagingRoot();
  const root = await fs.realpath(configured).catch(() => configured);
  const names = await fs.readdir(root).catch(() => [] as string[]);
  const liveDirs = new Set([...sessions.values()].map((record) => record.tempDir));
  let removed = 0;
  for (const name of names) {
    if (!/^f3-[0-9a-f-]{36}$/.test(name)) continue;
    const dir = path.join(root, name);
    if (liveDirs.has(dir)) continue;
    try {
      const stat = await fs.lstat(dir);
      if (!stat.isDirectory() || now - stat.mtimeMs <= maxTtlMs()) continue;
      await fs.rm(dir, { recursive: true, force: true });
      removed++;
    } catch {
      // The next sweep retries.
    }
  }
  return removed;
}

export function startFigNativeCleanup(): void {
  if (cleanupStarted) return;
  cleanupStarted = true;
  startFigStagingCleanup();
  void sweepFigNative();
  void sweepFigTempDirs();
  cleanupTimer = setInterval(() => void sweepFigNative(), SWEEP_MS);
  cleanupTimer.unref();
  tempCleanupTimer = setInterval(() => void sweepFigTempDirs(), TEMP_SWEEP_MS);
  tempCleanupTimer.unref();
}

export async function __resetFigNativeForTests(): Promise<void> {
  if (cleanupTimer) clearInterval(cleanupTimer);
  cleanupTimer = null;
  if (tempCleanupTimer) clearInterval(tempCleanupTimer);
  tempCleanupTimer = null;
  cleanupStarted = false;
  warmEnabled = false; // before the discard, so it boots no replacement
  stopWarm();
  const records = [...sessions.values()];
  sessions.clear();
  claims.clear();
  await Promise.all(
    records.map((record) => {
      record.persisting = false;
      return discard(record);
    }),
  );
}
