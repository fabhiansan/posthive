import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Worker } from "node:worker_threads";
import {
  __resetFigNativeForTests,
  __setFigWorkerFactoryForTests,
  convertImportFrame,
  openFigImport,
  releaseFigImport,
  sweepFigNative,
} from "./session.js";

let root = "";

function fakeWorker(): Worker {
  const worker = new EventEmitter() as unknown as Worker & {
    postMessage: (message: { id?: number; op?: string }) => void;
    terminate: () => Promise<number>;
  };
  worker.postMessage = (message) => {
    if (message.op !== "open") return;
    setImmediate(() =>
      (worker as unknown as EventEmitter).emit("message", {
        id: message.id,
        ok: true,
        result: { pages: [{ id: "0:1", name: "Page 1" }], sha256: "a".repeat(64), sizeBytes: 10, timings: { sessionMs: 1 } },
      }),
    );
  };
  worker.terminate = async () => 1;
  return worker;
}

async function stagedFile(): Promise<string> {
  const file = path.join(root, `${Date.now()}-${crypto.randomUUID()}.fig`);
  await fs.writeFile(file, "fig");
  return file;
}

const scope = { userId: "user_1", workspaceId: "ws_1" };

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "fig-native-"));
  process.env.FIG_IMPORT_STAGING_DIR = root;
  __setFigWorkerFactoryForTests(fakeWorker);
});

afterEach(async () => {
  await __resetFigNativeForTests();
  __setFigWorkerFactoryForTests(null);
  delete process.env.FIG_IMPORT_STAGING_DIR;
  delete process.env.FIG_NATIVE_TTL_MS;
  await fs.rm(root, { recursive: true, force: true });
});

describe("figNative import sessions", () => {
  it("allows one import at a time", async () => {
    const file = await stagedFile();
    await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
    const second = await stagedFile();
    await expect(openFigImport({ ...scope, stagedPath: second, fileName: "two.fig", sha256: "", sizeBytes: 3 })).rejects.toMatchObject({ code: "FIG_BUSY" });
  });

  it("hides a session from another workspace and user", async () => {
    const file = await stagedFile();
    const opened = await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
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
  });

  it("expires an idle session on the TTL sweep and removes its files", async () => {
    const file = await stagedFile();
    const opened = await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
    const temp = path.join(root, `f3-${opened.importId}`);
    process.env.FIG_NATIVE_TTL_MS = "1";
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await sweepFigNative(Date.now())).toBe(1);
    await expect(fs.stat(file)).rejects.toBeTruthy();
    await expect(fs.stat(temp)).rejects.toBeTruthy();
  });

  it("ignores a release for another workspace", async () => {
    const file = await stagedFile();
    const opened = await openFigImport({ ...scope, stagedPath: file, fileName: "demo.fig", sha256: "", sizeBytes: 3 });
    await releaseFigImport(opened.importId, { userId: "user_2", workspaceId: "ws_1" });
    await expect(fs.stat(file)).resolves.toBeTruthy();
  });
});
