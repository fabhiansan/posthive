import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { tryAcquireFigSlot } from "../figImport/inspect.js";
import { deleteFigStaging, figStagingRoot, startFigStagingCleanup } from "../figImport/staging.js";
import { FigNativeError } from "./types.js";
import type {
  ConversionPlan,
  FrameSummary,
  ImportPage,
  ImportScope,
  OpenedImport,
} from "./types.js";

const OP_TIMEOUT_MS = 60_000;
const IDLE_TTL_MS = 15 * 60_000;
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
  worker: Worker;
  pending: Map<number, Pending>;
  nextId: number;
  closed: boolean;
  releaseSlot: () => void;
}

let active: ActiveImport | null = null;
let cleanupStarted = false;
let cleanupTimer: NodeJS.Timeout | null = null;
let workerFactory: () => Worker = () => startWorker();

/** Test seam: a fake worker can answer `open` without parsing a file. */
export function __setFigWorkerFactoryForTests(factory: (() => Worker) | null): void {
  workerFactory = factory ?? (() => startWorker());
}

const ttlMs = () => {
  const configured = Number(process.env.FIG_NATIVE_TTL_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : IDLE_TTL_MS;
};

function ownError(error: unknown): FigNativeError {
  if (error instanceof FigNativeError) return error;
  return new FigNativeError("FIG_WORKER_FAILED", 500, "The Figma import failed.");
}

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

async function discard(record: ActiveImport): Promise<void> {
  if (active?.importId === record.importId) active = null;
  record.releaseSlot();
  terminate(record);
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
    }, OP_TIMEOUT_MS);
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
  if (!active || active.importId !== importId || active.closed || !scopeMatches(active, scope)) {
    throw new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired. Choose the file again.");
  }
  if (Date.now() - active.lastUsedAt > ttlMs()) {
    const record = active;
    void discard(record);
    throw new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired. Choose the file again.");
  }
  active.lastUsedAt = Date.now();
  return active;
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
}): Promise<OpenedImport> {
  if (active) {
    if (Date.now() - active.lastUsedAt > ttlMs()) await discard(active);
    else throw new FigNativeError("FIG_BUSY", 503, "Another Figma file is being imported. Try again in a moment.");
  }
  if (!input.userId || !input.workspaceId) throw new FigNativeError("FIG_INVALID", 422, "The import request is incomplete.");
  const filePath = await stagingFile(input.stagedPath);
  const stat = await fs.stat(filePath);
  if (stat.size > MAX_UPLOAD_BYTES) throw new FigNativeError("FIG_TOO_LARGE", 413, "A Figma file can be up to 50 MB.");
  const importId = crypto.randomUUID();
  const tempDir = path.join(path.dirname(filePath), `f3-${importId}`);
  await fs.mkdir(tempDir, { recursive: true, mode: 0o700 });
  const releaseSlot = tryAcquireFigSlot();
  if (!releaseSlot) {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw new FigNativeError("FIG_BUSY", 503, "Another Figma file is being read. Try again in a moment.");
  }
  let worker: Worker;
  try {
    worker = workerFactory();
  } catch {
    releaseSlot();
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw new FigNativeError("FIG_WORKER_FAILED", 500, "The Figma importer could not start.");
  }
  const record: ActiveImport = {
    importId,
    scope: { userId: input.userId, workspaceId: input.workspaceId },
    stagedPath: filePath,
    tempDir,
    fileName: safeFileName(input.fileName),
    sha256: "",
    sizeBytes: stat.size,
    pages: [],
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    worker,
    pending: new Map(),
    nextId: 1,
    closed: false,
    releaseSlot,
  };
  active = record;
  wire(record);
  try {
    const result = await rpc<{
      pages: ImportPage[];
      sha256: string;
      sizeBytes: number;
      timings: { sessionMs: number };
    }>(record, "open", { filePath, tempDir });
    record.pages = result.pages;
    record.sha256 = result.sha256;
    record.sizeBytes = result.sizeBytes;
    record.lastUsedAt = Date.now();
    return {
      importId,
      fileName: record.fileName,
      sizeBytes: result.sizeBytes,
      sha256: result.sha256,
      pages: result.pages,
      timings: result.timings,
    };
  } catch (error) {
    await discard(record);
    throw ownError(error);
  }
}

export async function listImportFrames(
  importId: string,
  scope: ImportScope,
  pageId: string,
): Promise<{ page: ImportPage; frames: FrameSummary[]; timings: { loadPageMs: number; countMs: number } }> {
  const record = live(importId, scope);
  try {
    return await rpc(record, "list", { pageId });
  } catch (error) {
    throw ownError(error);
  }
}

export async function convertImportFrame(importId: string, scope: ImportScope, frameId: string): Promise<ConversionPlan> {
  const record = live(importId, scope);
  try {
    return await rpc<ConversionPlan>(record, "convert", { frameId, sha256: record.sha256 });
  } catch (error) {
    throw ownError(error);
  }
}

export async function releaseFigImport(importId: string, scope?: ImportScope): Promise<void> {
  if (!active || active.importId !== importId) return;
  if (scope && !scopeMatches(active, scope)) return;
  const record = active;
  active = null;
  record.releaseSlot();
  terminate(record);
  await deleteFigStaging(record.stagedPath);
  await fs.rm(record.tempDir, { recursive: true, force: true }).catch(() => undefined);
}

export async function sweepFigNative(now = Date.now()): Promise<number> {
  if (!active || now - active.lastUsedAt <= ttlMs()) return 0;
  const record = active;
  active = null;
  record.releaseSlot();
  terminate(record);
  await deleteFigStaging(record.stagedPath);
  await fs.rm(record.tempDir, { recursive: true, force: true }).catch(() => undefined);
  return 1;
}

export function startFigNativeCleanup(): void {
  if (cleanupStarted) return;
  cleanupStarted = true;
  startFigStagingCleanup();
  void sweepFigNative();
  cleanupTimer = setInterval(() => void sweepFigNative(), 60_000);
  cleanupTimer.unref();
}

export async function __resetFigNativeForTests(): Promise<void> {
  if (cleanupTimer) clearInterval(cleanupTimer);
  cleanupTimer = null;
  cleanupStarted = false;
  const record = active;
  active = null;
  if (record) {
    record.releaseSlot();
    terminate(record);
    await deleteFigStaging(record.stagedPath);
    await fs.rm(record.tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
