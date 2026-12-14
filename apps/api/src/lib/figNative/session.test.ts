import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Worker } from "node:worker_threads";
import {
  __resetFigNativeForTests,
  __setFigWorkerFactoryForTests,
  beginFigPersist,
  convertImportFrame,
  endFigPersist,
  heartbeatFigImport,
  openFigImport,
  prewarmFigWorker,
  releaseFigImport,
  sweepFigNative,
  sweepFigTempDirs,
} from "./session.js";

let root = "";
let workers: EventEmitter[] = [];
let terminated = 0;
let hangConvert = false;
let hangOpen = false;

function fakeWorker(): Worker {
  const worker = new EventEmitter() as unknown as Worker & {
    postMessage: (message: { id?: number; op?: string }) => void;
    terminate: () => Promise<number>;
  };
  workers.push(worker as unknown as EventEmitter);
  worker.postMessage = (message) => {
    const reply = (result: unknown) => setImmediate(() => (worker as unknown as EventEmitter).emit("message", { id: message.id, ok: true, result }));
    if (message.op === "open" && !hangOpen) {
      reply({ pages: [{ id: "0:1", name: "Page 1" }], sha256: "a".repeat(64), sizeBytes: 10, timings: { sessionMs: 1, parserInitMs: 2, readMs: 3 } });
    } else if (message.op === "convert" && !hangConvert) {
      reply({ frame: { id: "1:1" } });
    }
  };
  worker.terminate = async () => {
    terminated++;
    return 1;
  };
  worker.unref = () => worker;
  worker.ref = () => worker;
  return worker;
}

async function stagedFile(): Promise<string> {
  const file = path.join(root, `${Date.now()}-${crypto.randomUUID()}.fig`);
  await fs.writeFile(file, "fig");
  return file;
}

const scope = { userId: "user_1", workspaceId: "ws_1" };
const open = async () => openFigImport({ ...scope, stagedPath: await stagedFile(), fileName: "demo.fig", sha256: "", sizeBytes: 3 });
const openAs = async (userId: string, workspaceId = "ws_1") =>
  openFigImport({ userId, workspaceId, stagedPath: await stagedFile(), fileName: "demo.fig", sha256: "", sizeBytes: 3 });
const tempOf = (importId: string) => path.join(root, `f3-${importId}`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const exists = (file: string) => fs.stat(file).then(() => true, () => false);

/** Teardown deletes files after the slot is released, so a test waits for them instead of racing it. */
async function gone(file: string): Promise<void> {
  const deadline = Date.now() + 3000; // bounded poll (under the 5 s test timeout): a loaded runner can take seconds, a real leak still fails
  while (Date.now() < deadline && (await exists(file))) await sleep(5);
  expect(await exists(file)).toBe(false);
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "fig-native-"));
  process.env.FIG_IMPORT_STAGING_DIR = root;
  workers = [];
  terminated = 0;
  hangConvert = false;
  hangOpen = false;
  __setFigWorkerFactoryForTests(fakeWorker);
});

afterEach(async () => {
  await __resetFigNativeForTests();
  __setFigWorkerFactoryForTests(null);
  delete process.env.FIG_IMPORT_STAGING_DIR;
  delete process.env.FIG_NATIVE_IDLE_TTL_MS;
  delete process.env.FIG_NATIVE_MAX_TTL_MS;
  delete process.env.FIG_NATIVE_OP_TIMEOUT_MS;
  delete process.env.FIG_NATIVE_MAX_SESSIONS;
  await fs.rm(root, { recursive: true, force: true });
});

describe("figNative import sessions", () => {
  it("allows one import at a time per user and workspace", async () => {
    await open();
    await expect(open()).rejects.toMatchObject({ code: "FIG_BUSY" });
  });

  it("releases the slot and staged files when the request aborts during open", async () => {
    hangOpen = true;
    const file = await stagedFile();
    const controller = new AbortController();
    const pending = openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3, signal: controller.signal });
    // Abort only once open has spawned its worker and is waiting on it; a fixed sleep can fire earlier on a loaded
    // runner, where open's pre-worker abort check releases the slot but (by design) leaves the staged file to the route.
    const deadline = Date.now() + 3000;
    while (workers.length === 0 && Date.now() < deadline) await sleep(2);
    expect(workers).toHaveLength(1);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "FIG_ABORTED" });
    await gone(file);
    expect(terminated).toBe(1);
    hangOpen = false;
    await expect(open()).resolves.toBeTruthy();
  });

  it("answers the lease and the open stage timings", async () => {
    const before = Date.now();
    const opened = await open();
    expect(opened.hardExpiresAt - before).toBeGreaterThanOrEqual(30 * 60_000);
    expect(opened.expiresAt - before).toBeGreaterThanOrEqual(2 * 60_000);
    expect(opened.expiresAt).toBeLessThan(opened.hardExpiresAt);
    expect(opened.timings).toMatchObject({ sessionMs: 1, parserInitMs: 2, readMs: 3 });
    expect(opened.timings.validationMs).toBeTypeOf("number");
    expect(opened.timings.openMs).toBeTypeOf("number");
  });

  it("hides a session from another workspace and user", async () => {
    const opened = await open();
    await expect(convertImportFrame(opened.importId, { userId: "user_2", workspaceId: "ws_1" }, "1:1")).rejects.toMatchObject({ code: "FIG_NOT_FOUND" });
    await expect(convertImportFrame(opened.importId, { userId: "user_1", workspaceId: "ws_2" }, "1:1")).rejects.toMatchObject({ code: "FIG_NOT_FOUND" });
  });

  it("deletes the staged file and temp directory on release", async () => {
    const file = await stagedFile();
    const opened = await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
    const temp = path.join(root, `f3-${opened.importId}`);
    await expect(fs.stat(file)).resolves.toBeTruthy();
    await expect(fs.stat(temp)).resolves.toBeTruthy();
    await releaseFigImport(opened.importId, scope);
    await expect(fs.stat(file)).rejects.toBeTruthy();
    await expect(fs.stat(temp)).rejects.toBeTruthy();
    expect(terminated).toBe(1);
  });

  it("ignores a release for another workspace", async () => {
    const file = await stagedFile();
    const opened = await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
    await releaseFigImport(opened.importId, { userId: "user_2", workspaceId: "ws_1" });
    await expect(fs.stat(file)).resolves.toBeTruthy();
  });
});

describe("figNative per-scope sessions", () => {
  const userA = { userId: "user_a", workspaceId: "ws_1" };
  const userB = { userId: "user_b", workspaceId: "ws_1" };

  it("lets two users of one workspace import side by side, and releasing one leaves the other intact", async () => {
    const a = await openAs("user_a");
    const b = await openAs("user_b");
    expect(a.importId).not.toBe(b.importId);
    expect(workers).toHaveLength(2);
    expect(await exists(tempOf(a.importId))).toBe(true);
    expect(await exists(tempOf(b.importId))).toBe(true);
    expect(heartbeatFigImport(a.importId, userA).importId).toBe(a.importId);
    expect(heartbeatFigImport(b.importId, userB).importId).toBe(b.importId);
    await expect(convertImportFrame(a.importId, userA, "1:1")).resolves.toBeTruthy();
    await expect(convertImportFrame(b.importId, userB, "1:1")).resolves.toBeTruthy();
    await fs.writeFile(path.join(tempOf(b.importId), "asset.png"), "png");
    await releaseFigImport(a.importId, userA);
    await gone(tempOf(a.importId));
    expect(terminated).toBe(1);
    expect(heartbeatFigImport(b.importId, userB).importId).toBe(b.importId);
    await expect(convertImportFrame(b.importId, userB, "1:1")).resolves.toBeTruthy();
    expect(await fs.readFile(path.join(tempOf(b.importId), "asset.png"), "utf8")).toBe("png");
  });

  it("lets the same user import in another workspace", async () => {
    await open();
    await expect(openAs("user_1", "ws_2")).resolves.toBeTruthy();
    await expect(open()).rejects.toMatchObject({ code: "FIG_BUSY" });
  });

  it("answers the same 404 for another scope's session and leaves it alone on a foreign release", async () => {
    const a = await openAs("user_a");
    const b = await openAs("user_b");
    expect(() => heartbeatFigImport(a.importId, userB)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND", status: 404 }));
    await expect(convertImportFrame(a.importId, userB, "1:1")).rejects.toMatchObject({ code: "FIG_NOT_FOUND" });
    await releaseFigImport(a.importId, userB);
    expect(terminated).toBe(0);
    expect(heartbeatFigImport(a.importId, userA).importId).toBe(a.importId);
    expect(heartbeatFigImport(b.importId, userB).importId).toBe(b.importId);
  });

  it("caps the live sessions (default 2) without evicting one, and frees a place on release", async () => {
    const a = await openAs("user_a");
    await openAs("user_b");
    await expect(openAs("user_c")).rejects.toMatchObject({ code: "FIG_BUSY", status: 503 });
    expect((await fs.readdir(root)).filter((name) => name.startsWith("f3-"))).toHaveLength(2);
    expect(heartbeatFigImport(a.importId, userA).importId).toBe(a.importId); // nothing was evicted
    process.env.FIG_NATIVE_MAX_SESSIONS = "2";
    await releaseFigImport(a.importId, userA);
    await expect(openAs("user_c")).resolves.toBeTruthy();
    await expect(openAs("user_d")).rejects.toMatchObject({ code: "FIG_BUSY" });
    process.env.FIG_NATIVE_MAX_SESSIONS = "3"; // read at each open
    await expect(openAs("user_d")).resolves.toBeTruthy();
  });

  it("counts opens in flight against the cap", async () => {
    process.env.FIG_NATIVE_MAX_SESSIONS = "2";
    await openAs("user_a");
    const results = await Promise.allSettled([openAs("user_b"), openAs("user_c")]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((item) => item.status === "rejected")).toMatchObject([{ reason: { code: "FIG_BUSY" } }]);
    expect((await fs.readdir(root)).filter((name) => name.startsWith("f3-"))).toHaveLength(2);
  });

  it("prunes expired sessions before the cap refuses", async () => {
    process.env.FIG_NATIVE_MAX_SESSIONS = "2";
    process.env.FIG_NATIVE_IDLE_TTL_MS = "20";
    const a = await openAs("user_a");
    const b = await openAs("user_b");
    await sleep(40);
    await expect(openAs("user_c")).resolves.toBeTruthy();
    await gone(tempOf(a.importId));
    await gone(tempOf(b.importId));
    expect(terminated).toBe(2);
  });

  it("expires one session on the idle lease while the other keeps heartbeating", async () => {
    process.env.FIG_NATIVE_IDLE_TTL_MS = "300";
    const a = await openAs("user_a");
    const b = await openAs("user_b");
    await sleep(180);
    heartbeatFigImport(b.importId, userB);
    await sleep(180); // a: 360 ms idle, b: 180 ms
    expect(await sweepFigNative(Date.now())).toBe(1);
    await gone(tempOf(a.importId));
    expect(await exists(tempOf(b.importId))).toBe(true);
    expect(() => heartbeatFigImport(a.importId, userA)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND" }));
    expect(heartbeatFigImport(b.importId, userB).importId).toBe(b.importId);
    await expect(openAs("user_a")).resolves.toBeTruthy(); // a's scope is free again
  });

  it("ends one session at the hard maximum despite heartbeats while a younger one is unaffected", async () => {
    process.env.FIG_NATIVE_IDLE_TTL_MS = "60000";
    process.env.FIG_NATIVE_MAX_TTL_MS = "500";
    const a = await openAs("user_a");
    await sleep(200);
    const b = await openAs("user_b");
    heartbeatFigImport(a.importId, userA);
    await sleep(340); // a: 540 ms old, b: 340 ms
    heartbeatFigImport(b.importId, userB);
    expect(await sweepFigNative(Date.now())).toBe(1);
    await gone(tempOf(a.importId));
    expect(() => heartbeatFigImport(a.importId, userA)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND" }));
    expect(heartbeatFigImport(b.importId, userB).importId).toBe(b.importId);
    expect(await exists(tempOf(b.importId))).toBe(true);
  });

  it("keeps a persisting session out of every other scope's way, and only it out of the sweep", async () => {
    const a = await openAs("user_a");
    beginFigPersist(a.importId, userA);
    const b = await openAs("user_b");
    await expect(convertImportFrame(b.importId, userB, "1:1")).resolves.toBeTruthy();
    await expect(openAs("user_a")).rejects.toMatchObject({ code: "FIG_BUSY" });
    process.env.FIG_NATIVE_IDLE_TTL_MS = "1";
    await sleep(5);
    expect(await sweepFigNative(Date.now())).toBe(1); // b only
    await gone(tempOf(b.importId));
    expect(await exists(tempOf(a.importId))).toBe(true);
    expect(terminated).toBe(1);
    endFigPersist(a.importId);
    await releaseFigImport(a.importId, userA);
    await gone(tempOf(a.importId));
    expect(terminated).toBe(2);
  });

  it("does not let a late discard of an old session clear a newer one of the same scope", async () => {
    process.env.FIG_NATIVE_IDLE_TTL_MS = "20";
    const first = await openAs("user_a");
    await sleep(40);
    const second = await openAs("user_a"); // replaces the expired first
    process.env.FIG_NATIVE_IDLE_TTL_MS = "60000";
    await releaseFigImport(first.importId, userA);
    expect(heartbeatFigImport(second.importId, userA).importId).toBe(second.importId);
    expect(await exists(tempOf(second.importId))).toBe(true);
  });

  it("leaves the inspect slot alone in both directions", async () => {
    const { tryAcquireFigSlot } = await import("../figImport/inspect.js");
    const held = tryAcquireFigSlot();
    expect(held).toBeTypeOf("function");
    const a = await openAs("user_a"); // an inspect in flight does not block an open
    expect(tryAcquireFigSlot()).toBeNull(); // and the inspect slot is still taken
    held?.();
    const free = tryAcquireFigSlot(); // an open session does not hold it
    expect(free).toBeTypeOf("function");
    free?.();
    expect(heartbeatFigImport(a.importId, userA).importId).toBe(a.importId);
  });

  it("sweeps the temp dirs of every live session, not only one", async () => {
    process.env.FIG_NATIVE_MAX_TTL_MS = "60000";
    const a = await openAs("user_a");
    const b = await openAs("user_b");
    const old = new Date(Date.now() - 120_000);
    await fs.utimes(tempOf(a.importId), old, old);
    await fs.utimes(tempOf(b.importId), old, old);
    expect(await sweepFigTempDirs()).toBe(0);
    expect(await exists(tempOf(a.importId))).toBe(true);
    expect(await exists(tempOf(b.importId))).toBe(true);
  });
});

describe("figNative persisting guard", () => {
  it("defers release, expiry and the sweep until persistence ends, then releases", async () => {
    const file = await stagedFile();
    const opened = await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
    const temp = path.join(root, `f3-${opened.importId}`);
    await fs.writeFile(path.join(temp, "asset.png"), "png");
    beginFigPersist(opened.importId, scope);
    process.env.FIG_NATIVE_IDLE_TTL_MS = "1";
    await sleep(5);
    await releaseFigImport(opened.importId, scope); // a late DELETE
    expect(await sweepFigNative(Date.now())).toBe(0);
    await expect(open()).rejects.toMatchObject({ code: "FIG_BUSY" }); // an expired but persisting session is not replaced
    expect(await fs.readFile(path.join(temp, "asset.png"), "utf8")).toBe("png"); // still readable under the persist
    await expect(fs.stat(file)).resolves.toBeTruthy();
    expect(terminated).toBe(0);
    endFigPersist(opened.importId);
    await releaseFigImport(opened.importId, scope);
    await gone(temp);
    await gone(file);
    expect(terminated).toBe(1);
  });

  it("releases after a persistence that throws once the guard is cleared in a finally", async () => {
    const opened = await open();
    const temp = path.join(root, `f3-${opened.importId}`);
    await expect(
      (async () => {
        beginFigPersist(opened.importId, scope);
        try {
          throw new Error("design insert failed");
        } finally {
          endFigPersist(opened.importId);
        }
      })(),
    ).rejects.toThrow("design insert failed");
    await releaseFigImport(opened.importId, scope);
    await gone(temp);
    await expect(open()).resolves.toBeTruthy(); // the slot is free
  });
});

describe("figNative session lease", () => {
  it("expires an idle session on the sweep, removes its files and frees the slot", async () => {
    const file = await stagedFile();
    const opened = await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
    const temp = path.join(root, `f3-${opened.importId}`);
    expect(await sweepFigNative(Date.now())).toBe(0); // still leased
    process.env.FIG_NATIVE_IDLE_TTL_MS = "1";
    await sleep(5);
    expect(await sweepFigNative(Date.now())).toBe(1);
    await expect(fs.stat(file)).rejects.toBeTruthy();
    await expect(fs.stat(temp)).rejects.toBeTruthy();
    await expect(open()).resolves.toBeTruthy();
  });

  it("answers 404 for an idle-expired session and does not renew it", async () => {
    process.env.FIG_NATIVE_IDLE_TTL_MS = "30";
    const opened = await open();
    await sleep(50);
    expect(() => heartbeatFigImport(opened.importId, scope)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND", status: 404 }));
    await expect(convertImportFrame(opened.importId, scope, "1:1")).rejects.toMatchObject({ code: "FIG_NOT_FOUND" });
    await gone(path.join(root, `f3-${opened.importId}`));
    await expect(open()).resolves.toBeTruthy(); // the slot came back
  });

  it("ends a session at the hard maximum even when the idle lease is fresh", async () => {
    process.env.FIG_NATIVE_IDLE_TTL_MS = "60000";
    process.env.FIG_NATIVE_MAX_TTL_MS = "80";
    const opened = await open();
    const beat = heartbeatFigImport(opened.importId, scope);
    expect(beat.expiresAt).toBe(beat.hardExpiresAt); // the idle lease is capped by the hard expiry
    expect(beat.hardExpiresAt).toBe(opened.hardExpiresAt); // a heartbeat never moves it
    await sleep(100);
    expect(await sweepFigNative(Date.now())).toBe(1);
    expect(() => heartbeatFigImport(opened.importId, scope)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND" }));
  });

  it("renews the idle lease on a heartbeat, within the hard maximum", async () => {
    process.env.FIG_NATIVE_IDLE_TTL_MS = "250";
    const opened = await open();
    await sleep(150);
    const first = heartbeatFigImport(opened.importId, scope);
    expect(first).toMatchObject({ importId: opened.importId, hardExpiresAt: opened.hardExpiresAt });
    expect(first.expiresAt).toBeGreaterThanOrEqual(opened.expiresAt + 100); // the lease moved forward
    await sleep(150); // 300 ms after open: only the heartbeat kept it alive
    const second = heartbeatFigImport(opened.importId, scope);
    expect(second.expiresAt).toBeGreaterThanOrEqual(first.expiresAt);
    expect(second.expiresAt).toBeLessThanOrEqual(second.hardExpiresAt);
  });

  it("does not leak a session through a heartbeat of another person, workspace or id", async () => {
    const opened = await open();
    for (const other of [{ userId: "user_2", workspaceId: "ws_1" }, { userId: "user_1", workspaceId: "ws_2" }]) {
      expect(() => heartbeatFigImport(opened.importId, other)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND", status: 404 }));
    }
    expect(() => heartbeatFigImport("nope", scope)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND", status: 404 }));
    expect(heartbeatFigImport(opened.importId, scope).importId).toBe(opened.importId); // the owner's session was left alone
  });

  it("lets a new open replace an expired session instead of answering busy", async () => {
    const first = await open();
    process.env.FIG_NATIVE_IDLE_TTL_MS = "10";
    await sleep(20);
    const second = await open();
    expect(second.importId).not.toBe(first.importId);
    expect(terminated).toBe(1);
    await gone(path.join(root, `f3-${first.importId}`));
  });

  it("keeps a live session when an old one's late cleanup and events arrive", async () => {
    const first = await open();
    process.env.FIG_NATIVE_IDLE_TTL_MS = "300";
    await sleep(320);
    const second = await open(); // discards the expired first session, then owns the slot
    const temp = path.join(root, `f3-${second.importId}`);
    await releaseFigImport(first.importId, scope);
    expect(await sweepFigNative(Date.now())).toBe(0);
    workers[0].emit("exit", 1);
    workers[0].emit("error", new Error("late"));
    await sleep(10);
    expect(() => heartbeatFigImport(first.importId, scope)).toThrowError(expect.objectContaining({ code: "FIG_NOT_FOUND" }));
    expect(heartbeatFigImport(second.importId, scope).importId).toBe(second.importId);
    await expect(fs.stat(temp)).resolves.toBeTruthy();
    await expect(open()).rejects.toMatchObject({ code: "FIG_BUSY" }); // the second session still owns the slot
  });

  it("lets one of two concurrent opens win and leaves no temp dir for the other", async () => {
    const results = await Promise.allSettled([open(), open()]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((item) => item.status === "rejected")).toMatchObject([{ reason: { code: "FIG_BUSY" } }]);
    expect((await fs.readdir(root)).filter((name) => name.startsWith("f3-"))).toHaveLength(1);
  });
});

describe("figNative worker failures", () => {
  it("times out a slow call, kills the worker, removes the files and frees the slot", async () => {
    process.env.FIG_NATIVE_OP_TIMEOUT_MS = "30";
    hangConvert = true;
    const opened = await open();
    await expect(convertImportFrame(opened.importId, scope, "1:1")).rejects.toMatchObject({ code: "FIG_TIMEOUT", status: 504 });
    expect(terminated).toBe(1);
    await gone(path.join(root, `f3-${opened.importId}`));
    hangConvert = false;
    await expect(open()).resolves.toBeTruthy();
  });

  it.each(["exit", "error"])("cleans up when the worker emits %s during a call", async (event) => {
    hangConvert = true;
    const opened = await open();
    const pending = convertImportFrame(opened.importId, scope, "1:1");
    await sleep(5);
    workers[0].emit(event, event === "error" ? new Error("boom") : 1);
    await expect(pending).rejects.toMatchObject({ code: "FIG_WORKER_FAILED" });
    await gone(path.join(root, `f3-${opened.importId}`));
    hangConvert = false;
    await expect(open()).resolves.toBeTruthy();
  });

  it("ends a call that a cancel interrupts, and frees the slot", async () => {
    hangConvert = true;
    const opened = await open();
    const pending = convertImportFrame(opened.importId, scope, "1:1");
    await sleep(5);
    const rejected = expect(pending).rejects.toMatchObject({ code: "FIG_WORKER_FAILED" });
    await releaseFigImport(opened.importId, scope);
    await rejected;
    expect(terminated).toBe(1);
    await releaseFigImport(opened.importId, scope); // idempotent
    expect(terminated).toBe(1);
    hangConvert = false;
    await expect(open()).resolves.toBeTruthy();
  });

  it("frees the slot and files when the open call fails", async () => {
    __setFigWorkerFactoryForTests(() => {
      const worker = fakeWorker();
      worker.postMessage = (message) => {
        setImmediate(() => (worker as unknown as EventEmitter).emit("message", { id: (message as { id: number }).id, ok: false, code: "FIG_INVALID", status: 422, message: "bad" }));
      };
      return worker;
    });
    await expect(open()).rejects.toMatchObject({ code: "FIG_INVALID" });
    expect((await fs.readdir(root)).filter((name) => name.startsWith("f3-"))).toHaveLength(0);
    __setFigWorkerFactoryForTests(fakeWorker);
    await expect(open()).resolves.toBeTruthy();
  });
});

describe("figNative warm worker", () => {
  it("boots one worker ahead and gives it to the next session without spawning another", async () => {
    prewarmFigWorker();
    expect(workers).toHaveLength(1);
    workers[0].emit("message", { ready: true }); // it finished booting before the request
    const opened = await open();
    expect(workers).toHaveLength(1);
    expect(opened.timings).toMatchObject({ warmWorker: true, workerBootMs: 0 });
  });

  it("falls back to an on-demand worker when nothing was pre-warmed", async () => {
    const opened = await open();
    expect(workers).toHaveLength(1);
    expect(opened.timings.warmWorker).toBe(false);
    expect(workers).toHaveLength(1); // and boots no replacement while the pre-warm is off
    await releaseFigImport(opened.importId, scope);
    expect(workers).toHaveLength(1);
  });

  it("boots the replacement when the session is discarded, and only then", async () => {
    prewarmFigWorker();
    const first = await open();
    expect(workers).toHaveLength(1); // no second worker while a session is open
    await releaseFigImport(first.importId, scope);
    expect(terminated).toBe(1);
    expect(workers).toHaveLength(2);
    const second = await open();
    expect(workers).toHaveLength(2); // the replacement served it
    expect(second.timings.warmWorker).toBe(true);
  });

  it("does not hold the inspect slot, and an inspect in flight does not block the warm worker's session", async () => {
    const { tryAcquireFigSlot } = await import("../figImport/inspect.js");
    prewarmFigWorker();
    const inspecting = tryAcquireFigSlot();
    expect(inspecting).toBeTypeOf("function"); // the idle warm worker did not take it
    await expect(open()).resolves.toMatchObject({ timings: { warmWorker: true } });
    expect(workers).toHaveLength(1);
    inspecting?.();
  });

  it("keeps at most one warm worker across several sessions and boots exactly one after the last release", async () => {
    prewarmFigWorker();
    const a = await openAs("user_a"); // takes the warm worker
    const b = await openAs("user_b"); // no warm one left: on demand, and none is booted while sessions live
    expect(workers).toHaveLength(2);
    expect(b.timings.warmWorker).toBe(false);
    await releaseFigImport(a.importId, { userId: "user_a", workspaceId: "ws_1" });
    expect(workers).toHaveLength(2); // b is still open
    await releaseFigImport(b.importId, { userId: "user_b", workspaceId: "ws_1" });
    expect(workers).toHaveLength(3); // exactly one replacement
    expect(terminated).toBe(2);
    const c = await openAs("user_c");
    expect(workers).toHaveLength(3);
    expect(c.timings.warmWorker).toBe(true);
  });

  it.each([
    ["exit", 1],
    ["error", new Error("boom")],
    ["message", { ready: false, code: "FIG_WORKER_FAILED" }],
  ])("recovers when the warm worker dies (%s) by spawning on demand", async (event, payload) => {
    prewarmFigWorker();
    workers[0].emit(event, payload);
    await sleep(5);
    const opened = await open();
    expect(workers).toHaveLength(2);
    expect(opened.timings.warmWorker).toBe(false);
    if (event === "message") expect(terminated).toBe(1); // the failed boot was cleaned up
    await releaseFigImport(opened.importId, scope);
    expect(workers).toHaveLength(3); // and the next warm one was booted again
  });

  it("lets only one of two concurrent opens use the warm worker", async () => {
    prewarmFigWorker();
    const results = await Promise.allSettled([open(), open()]);
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((item) => item.status === "rejected")).toMatchObject([{ reason: { code: "FIG_BUSY" } }]);
    expect(workers).toHaveLength(1);
  });

  it("never hands an old session's worker to a new one, and its late events do nothing", async () => {
    prewarmFigWorker();
    const first = await open();
    await releaseFigImport(first.importId, scope);
    workers[0].emit("exit", 0);
    workers[0].emit("error", new Error("late"));
    await sleep(5);
    const second = await open();
    expect(workers).toHaveLength(2);
    expect(second.timings.warmWorker).toBe(true);
    expect(heartbeatFigImport(second.importId, scope).importId).toBe(second.importId);
  });

  it("terminates the warm worker on reset and boots no replacement", async () => {
    prewarmFigWorker();
    await __resetFigNativeForTests();
    expect(terminated).toBe(1);
    await expect(open()).resolves.toMatchObject({ timings: { warmWorker: false } });
    await __resetFigNativeForTests();
    expect(workers).toHaveLength(2); // the cold one; no replacement after the reset
  });

  it("delays the first boot and cancels it on reset", async () => {
    prewarmFigWorker(30);
    expect(workers).toHaveLength(0);
    await sleep(50);
    expect(workers).toHaveLength(1);
    await __resetFigNativeForTests();
    prewarmFigWorker(30);
    await __resetFigNativeForTests();
    await sleep(50);
    expect(workers).toHaveLength(1);
  });
});

describe("figNative orphan temp dirs", () => {
  it("removes f3 dirs older than the hard maximum and nothing else", async () => {
    process.env.FIG_NATIVE_MAX_TTL_MS = "60000";
    const mk = async (name: string, ageMs: number) => {
      const dir = path.join(root, name);
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, "asset.png"), "x");
      const at = new Date(Date.now() - ageMs);
      await fs.utimes(dir, at, at);
      return dir;
    };
    const orphan = await mk(`f3-${crypto.randomUUID()}`, 120_000);
    const fresh = await mk(`f3-${crypto.randomUUID()}`, 1_000);
    const foreign = await mk("keep-me", 120_000);
    const live = await open();
    const liveDir = path.join(root, `f3-${live.importId}`);
    const old = new Date(Date.now() - 120_000);
    await fs.utimes(liveDir, old, old); // even a stale-looking dir of the open session is never touched
    expect(await sweepFigTempDirs()).toBe(1);
    expect(await exists(orphan)).toBe(false);
    expect(await exists(fresh)).toBe(true);
    expect(await exists(foreign)).toBe(true);
    expect(await exists(liveDir)).toBe(true);
  });
});
