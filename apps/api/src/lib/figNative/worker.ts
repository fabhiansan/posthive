import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { imageHeader } from "@open-pencil/scene-graph/images";
import {
  buildFrameIr,
  ensurePageLoaded,
  initFigParser,
  listFrameCandidates,
  openParserSession,
} from "./parserAdapter.js";
import { convertFrameIr } from "./convert.js";
import { FIG_MESSAGES, FigError } from "../figImport/limits.js";
import { preflightCanvas } from "../figImport/worker.js";
import { parseZipDirectory } from "../figImport/zip.js";
import { FigNativeError } from "./types.js";
import type { ExtractedAsset, FigIrFrame } from "./types.js";

const port = parentPort;
if (!port) throw new Error("figNative worker has no parent port");

let session: ReturnType<typeof openParserSession>["session"] | null = null;
let tempDir: string | null = null;

function extension(format: string): string {
  if (format === "jpeg") return "jpg";
  if (format === "svg+xml") return "svg";
  return format || "bin";
}

async function extractAssets(ir: FigIrFrame, dir: string): Promise<ExtractedAsset[]> {
  const nodeIds = new Map<string, string[]>();
  for (const node of ir.nodes) {
    if (!node.image?.available) continue;
    const list = nodeIds.get(node.image.hash) ?? [];
    list.push(node.id);
    nodeIds.set(node.image.hash, list);
  }
  const assets: ExtractedAsset[] = [];
  for (const hash of ir.imageHashes) {
    const bytes = session?.graph.images.get(hash);
    if (!bytes) continue;
    const header = imageHeader(bytes);
    if (!header) continue;
    const format = String(header.type).replace(/^image\//, "");
    const tempPath = path.join(dir, `${hash}.${extension(format)}`);
    await fs.writeFile(tempPath, bytes, { mode: 0o600 });
    assets.push({
      hash,
      format,
      width: header.width,
      height: header.height,
      bytes: bytes.byteLength,
      tempPath,
      nodeIds: nodeIds.get(hash) ?? [],
    });
  }
  return assets;
}

async function handle(op: string, args: Record<string, unknown>): Promise<unknown> {
  if (op === "open") {
    if (session) throw new FigNativeError("FIG_BUSY", 503, "Another Figma file is being imported.");
    const filePath = String(args.filePath ?? "");
    const dir = String(args.tempDir ?? "");
    if (!filePath || !dir) throw new FigNativeError("FIG_INVALID", 422, "The staged Figma file is missing.");
    const readStarted = performance.now();
    const bytes = await fs.readFile(filePath);
    // The parser's own ZIP and kiwi inflate calls have no output cap: apply the inspector's directory and canvas checks first.
    preflightCanvas(parseZipDirectory(bytes));
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const initStarted = performance.now();
    await initFigParser();
    const started = performance.now();
    const opened = openParserSession(bytes);
    session = opened.session;
    tempDir = dir;
    await fs.mkdir(dir, { recursive: true });
    if (opened.pages.length === 0) throw new FigNativeError("FIG_NO_PAGES", 422, "This Figma file has no pages.");
    return {
      pages: opened.pages,
      sha256,
      sizeBytes: bytes.byteLength,
      timings: {
        sessionMs: Math.round(performance.now() - started),
        readMs: Math.round(initStarted - readStarted),
        parserInitMs: Math.round(started - initStarted),
      },
    };
  }

  if (!session) throw new FigNativeError("FIG_NOT_FOUND", 404, "This import has expired.");

  if (op === "list") {
    const pageId = String(args.pageId ?? "");
    const started = performance.now();
    ensurePageLoaded(session, pageId);
    const loaded = performance.now();
    const frames = listFrameCandidates(session, pageId);
    const page = session.pages.find((item) => item.id === pageId);
    if (!page) throw new FigNativeError("FIG_NOT_FOUND", 404, "That page is not part of this file.");
    if (frames.length === 0) throw new FigNativeError("FIG_NO_FRAMES", 422, "This page has no frames that can be imported.");
    return { page: { id: page.id, name: page.name }, frames, timings: { loadPageMs: Math.round(loaded - started), countMs: Math.round(performance.now() - loaded) } };
  }

  if (op === "convert") {
    const frameId = String(args.frameId ?? "");
    if (!tempDir) throw new FigNativeError("FIG_INVALID", 422, "The import staging directory is missing.");
    const started = performance.now();
    const ir = buildFrameIr(session, frameId);
    const built = performance.now();
    const plan = convertFrameIr(ir, String(args.sha256 ?? ""));
    plan.timings.buildIrMs = Math.round(built - started);
    plan.timings.loadPageMs = 0;
    plan.assets = await extractAssets(ir, tempDir);
    plan.frameKind = session.graph.getNode(frameId)?.type;
    plan.pageId = session.graph.pageOf(frameId);
    return plan;
  }

  throw new FigNativeError("FIG_INVALID", 422, "Unknown import operation.");
}

port.on("message", (message: { id?: unknown; op?: unknown; args?: unknown }) => {
  const id = message?.id;
  const op = typeof message?.op === "string" ? message.op : "";
  const args = typeof message?.args === "object" && message.args !== null ? (message.args as Record<string, unknown>) : {};
  void handle(op, args)
    .then((result) => port.postMessage({ id, ok: true, result }))
    .catch((error: unknown) => {
      if (error instanceof FigNativeError) {
        port.postMessage({ id, ok: false, code: error.code, status: error.status, message: error.message, details: error.details });
      } else if (error instanceof FigError) {
        port.postMessage({ id, ok: false, code: error.code, status: error.status, message: FIG_MESSAGES[error.code] });
      } else {
        port.postMessage({ id, ok: false, code: "FIG_WORKER_FAILED", status: 500, message: "The Figma import failed." });
      }
    });
});

void workerData;
