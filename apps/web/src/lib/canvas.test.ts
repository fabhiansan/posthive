// Loading a design's images is the one place stored data meets a credentialed request. These tests pin that the
// request can only ever go to <API base>/canvas/assets/<valid id>/content, and that a bad id or a bad API base is
// refused before anything is sent. Node environment, a stubbed fetch, no DOM.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "../../../canvas/src/limits";
import { sameOverrides } from "../../../canvas/src/document";
import { ASSET_ID, AssetLoadError, STORAGE_UNSUPPORTED_MESSAGE, addSlideCopy, assetContentUrl, canvasProblem, canvasReturnPath, createDesign, deleteDesign, deleteSlideAt, designDeck, getDesign, importAssetUrl, isCanvasDeck, listDesigns, loadAsset, loadImportAsset, moveSlideBy, previewFigImport, sameInstanceOverrides, saveDesign, slideIdsOf, startFigImport, storedArt, supportingAssetToCanvasAsset, type FigUploadEvent, type InstanceOverrides } from "./canvas";

const png = () => new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }), { status: 200 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;
let decodeFails = false;

beforeEach(() => {
  fetchMock = vi.fn(async () => png());
  vi.stubGlobal("fetch", fetchMock);
  decodeFails = false;
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = async () => {
        if (decodeFails) throw new Error("bad image");
      };
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (err) {
    return err instanceof AssetLoadError ? err.code : `other: ${String(err)}`;
  }
  return "resolved";
};

describe("the id pattern", () => {
  it("is the engine's pattern", () => {
    expect(ASSET_ID.source).toBe(LIMITS.id.source);
    expect(ASSET_ID.flags).toBe(LIMITS.id.flags);
  });
});

describe("loadAsset takes an id and nothing else", () => {
  const HOSTILE: unknown[] = [
    "https://evil.example/x.png",
    "http://localhost:3001/user/me",
    "//evil.example/x",
    "/user/me",
    "/canvas/assets/abc/content",
    "..",
    "../x",
    "..%2fx",
    "a/b",
    "a\\b",
    "a?b",
    "a#b",
    "a%2e%2e",
    "a%2Fb",
    "abc\n",
    "abc\r\n",
    "a b",
    " abc",
    "",
    "x".repeat(65),
    "ａｂｃ", // fullwidth letters
    "a∕b", // a division slash that looks like /
    "a／b", // fullwidth solidus
    "a\u0000b",
    "javascript:alert(1)",
    "data:text/plain,x",
    undefined,
    null,
    5,
    {},
    [],
    ["abc"],
    { toString: () => "abc" },
  ];

  it.each(HOSTILE.map((id) => [JSON.stringify(id) ?? String(id), id]))("refuses %s before any request is made", async (_label, id) => {
    expect(await code(loadAsset(id as string))).toBe("INVALID_ID");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks the id before it looks at the API address", () => {
    expect(() => assetContentUrl("../x", "")).toThrowError(expect.objectContaining({ code: "INVALID_ID" }));
    expect(() => assetContentUrl("abc", "")).toThrowError(expect.objectContaining({ code: "BAD_API_BASE" }));
  });

  it.each(["abc", "a-b_c", "x".repeat(64), "550e8400-e29b-41d4-a716-446655440000", "ckx1y2z3a0000abcd", "A1"])("sends exactly one credentialed request for %s", async (id) => {
    const img = await loadAsset(id);
    expect(img).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`http://localhost:3001/canvas/assets/${id}/content`, { credentials: "include", cache: "no-store" });
  });
});

describe("the API address", () => {
  it.each([
    ["http://localhost:3001", "http://localhost:3001/canvas/assets/abc/content"],
    ["http://127.0.0.1:3001", "http://127.0.0.1:3001/canvas/assets/abc/content"],
    ["https://api.yourdomain.com", "https://api.yourdomain.com/canvas/assets/abc/content"],
    ["https://marketing.playmates.dev/api", "https://marketing.playmates.dev/api/canvas/assets/abc/content"], // the prefix is kept
    ["https://marketing.playmates.dev/api/", "https://marketing.playmates.dev/api/canvas/assets/abc/content"], // a trailing slash does not double
    ["https://marketing.playmates.dev/api///", "https://marketing.playmates.dev/api/canvas/assets/abc/content"],
    ["https://x.example/", "https://x.example/canvas/assets/abc/content"],
    ["HTTPS://X.EXAMPLE/api", "https://x.example/api/canvas/assets/abc/content"],
  ])("accepts %s and builds %s", (base, expected) => {
    expect(assetContentUrl("abc", base)).toBe(expected);
  });

  it.each([
    ["empty", ""],
    ["spaces", "   "],
    ["a relative path", "/api"],
    ["a protocol-relative address", "//evil.example"],
    ["no scheme", "api.example.com"],
    ["no scheme, with a path", "api.example.com/api"],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:text/plain,x"],
    ["ftp", "ftp://x/api"],
    ["a single slash after the scheme", "http:/x"],
    ["no slashes after the scheme", "http:x"],
    ["backslashes", "https:\\\\x\\api"],
    ["a query", "https://x/api?x=1"],
    ["an empty query", "https://x/api?"],
    ["a hash", "https://x/api#h"],
    ["credentials", "https://user:pass@x/api"],
    ["a username only", "https://user@x/api"],
    ["surrounding spaces", " https://x/api "],
    ["a space inside", "https://x y/api"],
    ["no host", "https:///api"],
    ["a number", 5],
    ["null", null],
    // (undefined is not listed: as an argument it means "use the configured API_BASE", which the tests below set to bad values)
  ])("refuses %s as BAD_API_BASE", (_label, base) => {
    expect(() => assetContentUrl("abc", base as string)).toThrowError(expect.objectContaining({ code: "BAD_API_BASE" }));
  });

  describe("through the real configuration (NEXT_PUBLIC_API_URL)", () => {
    async function withBase(value: string | undefined) {
      vi.resetModules();
      if (value === undefined) delete process.env.NEXT_PUBLIC_API_URL;
      else vi.stubEnv("NEXT_PUBLIC_API_URL", value);
      return import("./canvas");
    }
    const original = process.env.NEXT_PUBLIC_API_URL;
    afterEach(() => {
      if (original === undefined) delete process.env.NEXT_PUBLIC_API_URL;
      else process.env.NEXT_PUBLIC_API_URL = original;
    });

    it("unset: the same default the whole app uses", async () => {
      const mod = await withBase(undefined);
      await mod.loadAsset("abc");
      expect(fetchMock).toHaveBeenCalledWith("http://localhost:3001/canvas/assets/abc/content", expect.anything());
    });

    it("production style, with a prefix and a trailing slash: one slash only", async () => {
      const mod = await withBase("https://marketing.playmates.dev/api/");
      await mod.loadAsset("abc");
      expect(fetchMock).toHaveBeenCalledWith("https://marketing.playmates.dev/api/canvas/assets/abc/content", { credentials: "include", cache: "no-store" });
    });

    it.each([["empty (a build with the variable declared but not set)", ""], ["a relative path", "/api"], ["no scheme", "api.example.com"]])("%s: fails explicitly and sends nothing", async (_label, value) => {
      const mod = await withBase(value);
      const err = await mod.loadAsset("abc").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(mod.AssetLoadError);
      expect((err as AssetLoadError).code).toBe("BAD_API_BASE");
      expect((err as AssetLoadError).message).toMatch(/API address is not configured/);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

describe("answers", () => {
  it("one expired access token: the shared refresh runs, then the same address is asked once more", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 })).mockResolvedValueOnce(json({ user: {} })).mockResolvedValueOnce(png());
    await loadAsset("abc");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [first, session, retry] = fetchMock.mock.calls;
    expect(session[0]).toBe("http://localhost:3001/auth/session");
    expect(retry[0]).toBe(first[0]);
    expect(retry[1]).toEqual({ credentials: "include", cache: "no-store" });
  });

  it("a second 401 is a failure, with no loop", async () => {
    fetchMock.mockImplementation(async (url: string) => (String(url).includes("/auth/session") ? json({ user: {} }) : new Response("", { status: 401 })));
    expect(await code(loadAsset("abc"))).toBe("FAILED");
    const assetCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes("/canvas/assets/"));
    expect(assetCalls).toHaveLength(2);
  });

  it("404 is NOT_FOUND, other answers and a lost connection are FAILED, an undecodable image is FAILED", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    const missing = await loadAsset("abc").catch((e: AssetLoadError) => e);
    expect(missing).toMatchObject({ code: "NOT_FOUND", message: "This image no longer exists." });

    fetchMock.mockResolvedValueOnce(new Response("", { status: 500 }));
    expect(await code(loadAsset("abc"))).toBe("FAILED");

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await code(loadAsset("abc"))).toBe("FAILED");

    decodeFails = true;
    const unreadable = await loadAsset("abc").catch((e: AssetLoadError) => e);
    expect(unreadable).toMatchObject({ code: "FAILED", message: "The image could not be read." });
  });

  // Phase 7: a server whose storage cannot serve private images answers 501 CANVAS_STORAGE_UNSUPPORTED. That was a retryable
  // "FAILED" ("check your connection", with a Try again that could never work); it is its own, final code now.
  it("501 (the server's storage cannot serve images) is UNSUPPORTED: not a connection problem, and asked for once, not retried", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: "CANVAS_STORAGE_UNSUPPORTED" }), { status: 501 }));
    const err = await loadAsset("abc").catch((e: AssetLoadError) => e);
    expect(err).toMatchObject({ code: "UNSUPPORTED", message: STORAGE_UNSUPPORTED_MESSAGE });
    expect(fetchMock).toHaveBeenCalledTimes(1); // no refresh, no second attempt
    expect(STORAGE_UNSUPPORTED_MESSAGE).not.toMatch(/connection/i);
    // the wording the user chose, and nothing technical in it
    expect(STORAGE_UNSUPPORTED_MESSAGE).toBe("Image previews are unavailable in this environment. You can continue editing, but image layers may appear as placeholders.");
  });
});

describe("loadImportAsset: the prepared images of a Figma import preview", () => {
  const IMPORT = "550e8400-e29b-41d4-a716-446655440000";
  const HASH = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

  it("builds one validated address under the API base and sends one credentialed request", async () => {
    expect(importAssetUrl(IMPORT, HASH, "https://marketing.playmates.dev/api/")).toBe(`https://marketing.playmates.dev/api/canvas/imports/${IMPORT}/assets/${HASH}`);
    const img = await loadImportAsset(IMPORT, HASH);
    expect(img).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(`http://localhost:3001/canvas/imports/${IMPORT}/assets/${HASH}`, { credentials: "include", cache: "no-store" });
  });

  it.each([
    ["a path in the import id", "../x", HASH],
    ["a slash in the import id", "a/b", HASH],
    ["an empty import id", "", HASH],
    ["a query in the hash", IMPORT, "a?b"],
    ["a path in the hash", IMPORT, "../x"],
    ["an encoded dot in the hash", IMPORT, "a%2e%2e"],
    ["an empty hash", IMPORT, ""],
    ["a hash over 64 characters", IMPORT, "a".repeat(65)],
  ])("refuses %s before any request is made", async (_label, importId, hash) => {
    expect(await code(loadImportAsset(importId, hash))).toBe("INVALID_ID");
    expect(() => importAssetUrl(importId, hash)).toThrowError(expect.objectContaining({ code: "INVALID_ID" }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a bad API base", () => {
    expect(() => importAssetUrl(IMPORT, HASH, "/api")).toThrowError(expect.objectContaining({ code: "BAD_API_BASE" }));
  });

  it("shares the 401 retry, the 404 and the decode failure with loadAsset", async () => {
    fetchMock.mockResolvedValueOnce(new Response("", { status: 401 })).mockResolvedValueOnce(json({ user: {} })).mockResolvedValueOnce(png());
    await loadImportAsset(IMPORT, HASH);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      `http://localhost:3001/canvas/imports/${IMPORT}/assets/${HASH}`,
      "http://localhost:3001/auth/session",
      `http://localhost:3001/canvas/imports/${IMPORT}/assets/${HASH}`,
    ]);
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await code(loadImportAsset(IMPORT, HASH))).toBe("NOT_FOUND");
    decodeFails = true;
    expect(await code(loadImportAsset(IMPORT, HASH))).toBe("FAILED");
  });
});

describe("previewFigImport passes the imported document through", () => {
  it("returns art and frameIds untouched", async () => {
    const art = { schemaVersion: 2, format: "carousel", slides: [], slideIds: [] };
    fetchMock.mockResolvedValueOnce(json({ art, frameIds: ["1:2", "1:3"], warnings: [], counts: { convertedNodes: 1 } }));
    const res = await previewFigImport("imp", ["1:2", "1:3"]);
    expect(fetchMock.mock.calls[0][0]).toBe("http://localhost:3001/canvas/imports/imp/preview");
    expect(JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string)).toEqual({ frameIds: ["1:2", "1:3"] });
    expect(res.art).toEqual(art);
    expect(res.frameIds).toEqual(["1:2", "1:3"]);
  });
});

describe("canvasProblem: a plain sentence for a failed Canvas call", () => {
  const apiError = (status: number, message: string) => Object.assign(new Error(message), { status });

  it("a lost connection (fetch's own TypeError, no status) says the person seems to be offline", () => {
    expect(canvasProblem(new TypeError("Failed to fetch"))).toMatch(/offline/i);
    expect(canvasProblem(new TypeError("Load failed"))).toMatch(/offline/i); // Safari's wording
    expect(canvasProblem(new TypeError("NetworkError when attempting to fetch resource."))).toMatch(/offline/i); // Firefox's
    expect(canvasProblem(new TypeError("fetch failed"))).toMatch(/offline/i); // Node's (server-side rendering)
    expect(canvasProblem(new TypeError("The network connection was lost."))).toMatch(/offline/i); // Safari's other wording
  });

  it("429 and 503 (the limits and the sign-in gate, which send Retry-After) and 5xx each have their own sentence, never the raw text", () => {
    expect(canvasProblem(apiError(429, "Rate limit exceeded — slow down and try again shortly"))).toMatch(/too fast/i);
    expect(canvasProblem(apiError(503, "Sign-in is busy — try again in a moment"))).toMatch(/busy/i);
    expect(canvasProblem(apiError(500, "Internal Server Error"))).toMatch(/problem on its side/i);
    expect(canvasProblem(apiError(502, "Bad Gateway"))).toMatch(/problem on its side/i);
  });

  it("a 501 is the server saying on purpose that it cannot do this (an upload on storage that is not local): the person gets the one plain sentence, never the server's text and never 'a problem on its side'", () => {
    const sent = "Canvas image assets need local storage (STORAGE_PROVIDER=local). R2 and Supabase private storage is not supported yet.";
    const shown = canvasProblem(apiError(501, sent), "The image could not be added.");
    expect(shown).toBe(STORAGE_UNSUPPORTED_MESSAGE); // the fixed sentence, so neither the setting's name nor "a problem on its side" can appear
    expect(canvasProblem(apiError(501, "501 error"))).toBe(STORAGE_UNSUPPORTED_MESSAGE); // whatever the body said, or did not
    expect(canvasProblem(apiError(500, "Internal Server Error"))).toMatch(/problem on its side/i); // only 501 is special
  });

  it("a TypeError that is not a network failure is a bug in the page, not 'offline': it gets the generic sentence", () => {
    expect(canvasProblem(new TypeError("Cannot read properties of undefined (reading 'name')"), "The image could not be added.")).toBe("The image could not be added.");
    expect(canvasProblem(new TypeError("x is not a function"))).toBe("Something went wrong. Try again.");
    // a bug that merely MENTIONS fetch or network is still a bug, not a lost connection
    expect(canvasProblem(new TypeError("Cannot read properties of undefined (reading 'fetch')"))).toBe("Something went wrong. Try again.");
    expect(canvasProblem(new TypeError("network.connect is not a function"))).toBe("Something went wrong. Try again.");
  });

  it("what the server says on purpose (a 400 or 409) is kept: it says what to fix", () => {
    expect(canvasProblem(apiError(409, "This design was changed somewhere else."))).toBe("This design was changed somewhere else.");
    expect(canvasProblem(apiError(400, "The name is too long."))).toBe("The name is too long.");
  });

  it("apiFetch's own empty '404 error' text is replaced by the caller's fallback, and a plain Error without a status keeps its words", () => {
    expect(canvasProblem(apiError(404, "404 error"), "The design could not be deleted.")).toBe("The design could not be deleted.");
    expect(canvasProblem(new Error("The file is larger than 10 MB."), "x")).toBe("The file is larger than 10 MB."); // ours, says what it means
    expect(canvasProblem("a string", "fallback")).toBe("fallback");
    expect(canvasProblem(undefined)).toBe("Something went wrong. Try again.");
  });
});

describe("design calls", () => {
  const last = () => fetchMock.mock.calls.at(-1) as [string, RequestInit];

  it("create sends an empty object, or just the name", async () => {
    fetchMock.mockImplementation(async () => json({ design: { id: "d1" } }, 201));
    await createDesign();
    expect(last()[0]).toBe("http://localhost:3001/canvas/designs");
    expect(last()[1]).toMatchObject({ method: "POST", body: "{}", credentials: "include" });
    // The API only creates a design from a JSON body (a request with no content type is refused with 415).
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" });
    await createDesign("Spring sale");
    expect(last()[1].body).toBe('{"name":"Spring sale"}');
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("supportingAssetToCanvasAsset posts only the stored url, as JSON, to the encoded post's bridge route", async () => {
    fetchMock.mockImplementation(async () => json({ id: "asset-1", width: 3, height: 2, url: "/canvas/assets/asset-1/content" }, 201));
    const asset = await supportingAssetToCanvasAsset("p/1?x", "/uploads/a.jpg");
    expect(asset).toEqual({ id: "asset-1", width: 3, height: 2, url: "/canvas/assets/asset-1/content" });
    expect(last()[0]).toBe("http://localhost:3001/canvas/posts/p%2F1%3Fx/supporting-assets/canvas-asset");
    expect(last()[1]).toMatchObject({ method: "POST", body: '{"url":"/uploads/a.jpg"}', credentials: "include" });
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("supportingAssetToCanvasAsset throws the server's refusal with its status", async () => {
    fetchMock.mockImplementation(async () => json({ error: "That photo is no longer available. Upload it again.", code: "SUPPORTING_ASSET_UNAVAILABLE" }, 404));
    const err = await supportingAssetToCanvasAsset("p1", "/uploads/a.png").catch((e: unknown) => e);
    expect(err).toMatchObject({ message: "That photo is no longer available. Upload it again.", status: 404 });
  });

  it("get, save and delete address the design by an encoded id", async () => {
    fetchMock.mockImplementation(async () => json({ ok: true }));
    await getDesign("a/b?c");
    expect(last()[0]).toBe("http://localhost:3001/canvas/designs/a%2Fb%3Fc");
    await saveDesign("d1", { version: 3, document: { schemaVersion: 1, width: 1, height: 1, background: { color: "#FFFFFF" }, nodes: [] }, name: "A" });
    expect(last()[0]).toBe("http://localhost:3001/canvas/designs/d1");
    expect(last()[1].method).toBe("PUT");
    // The server answers the paint writes differently per build (F4.3): a save always says it came from a paint client.
    expect(last()[1].headers).toMatchObject({ "X-Canvas-Paint": "1" });
    expect(JSON.parse(last()[1].body as string)).toEqual({ version: 3, document: { schemaVersion: 1, width: 1, height: 1, background: { color: "#FFFFFF" }, nodes: [] }, name: "A" });
    await deleteDesign("d1");
    expect(last()[1].method).toBe("DELETE");
    await listDesigns();
    expect(last()[0]).toBe("http://localhost:3001/canvas/designs");
  });

  it("a failed call carries the status and the server's message for the autosave to read", async () => {
    fetchMock.mockResolvedValue(json({ error: "This design was changed somewhere else.", code: "VERSION_CONFLICT" }, 409));
    const err = await saveDesign("d1", { version: 1, document: { schemaVersion: 1, width: 1, height: 1, background: { color: "#FFFFFF" }, nodes: [] } }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 409, message: "This design was changed somewhere else.", data: { code: "VERSION_CONFLICT" } });
  });
});

describe("revisions and the template link (phase 4)", () => {
  const last = () => fetchMock.mock.calls.at(-1) as [string, RequestInit];

  it("publish names only the version and the preview URLs, to the design's own address", async () => {
    fetchMock.mockImplementation(async () => json({ revision: { number: 1, designVersion: 3, createdAt: "2026-11-17T00:00:00Z" } }, 201));
    const { publishDesign } = await import("./canvas");
    await publishDesign("d1", 3, ["/p/0.png", "/p/1.png"]);
    expect(last()[0]).toBe("http://localhost:3001/canvas/designs/d1/publish");
    expect(last()[1]).toMatchObject({ method: "POST", body: '{"version":3,"previews":["/p/0.png","/p/1.png"]}', credentials: "include" });
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" }); // the API refuses anything but JSON
    expect(Object.keys(JSON.parse(last()[1].body as string))).toEqual(["version", "previews"]); // never a document, a manifest or a number
  });

  it("a preview upload is multipart (file: preview.png) to the design's encoded previews address and returns the url", async () => {
    fetchMock.mockImplementation(async () => json({ url: "/canvas-previews/d%2F1/a.png" }, 201));
    const { uploadDesignPreview } = await import("./canvas");
    const blob = new Blob(["x"], { type: "image/png" });
    await expect(uploadDesignPreview("d/1", blob)).resolves.toBe("/canvas-previews/d%2F1/a.png");
    expect(last()[0]).toBe("http://localhost:3001/canvas/designs/d%2F1/previews");
    expect(last()[1]).toMatchObject({ method: "POST", credentials: "include" });
    const form = last()[1].body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect((form.get("file") as File).name).toBe("preview.png");
    expect(last()[1].headers).not.toHaveProperty("Content-Type"); // the browser sets the multipart boundary
  });

  it("create-for-template is one POST with an empty object, to the template's own address (the server makes and links the design)", async () => {
    fetchMock.mockImplementation(async () => json({ design: { id: "d9", name: "Case Study", version: 1 } }, 201));
    const { createDesignForTemplate } = await import("./canvas");
    const res = await createDesignForTemplate("t/1?x");
    expect(res.design.id).toBe("d9");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(last()[0]).toBe("http://localhost:3001/canvas/templates/t%2F1%3Fx/design");
    expect(last()[1]).toMatchObject({ method: "POST", body: "{}", credentials: "include" });
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" });
  });

  it("attach and detach address the template by an encoded id", async () => {
    fetchMock.mockImplementation(async () => json({ ok: true }));
    const { attachDesign, detachDesign } = await import("./canvas");
    await attachDesign("t/1?x", "d1");
    expect(last()[0]).toBe("http://localhost:3001/canvas/templates/t%2F1%3Fx/design");
    expect(last()[1]).toMatchObject({ method: "PUT", body: '{"designId":"d1"}' });
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" });
    await detachDesign("t1");
    expect(last()[0]).toBe("http://localhost:3001/canvas/templates/t1/design");
    expect(last()[1].method).toBe("DELETE");
  });

  it.each(["NO_CHANGES", "INVALID_PUBLISH", "UNKNOWN_ASSET", "TEMPLATE_HAS_DESIGN", "DESIGN_LINKED", "DESIGN_NEEDS_REVISION", "SOURCE_REQUIRED", "VERSION_CONFLICT"])(
    "a refusal with the code %s reaches the page with its status, message and code",
    async (code) => {
      fetchMock.mockImplementation(async () => json({ error: `refused: ${code}`, code }, 409)); // a fresh Response each call: a body can be read once
      const { publishDesign, attachDesign, detachDesign } = await import("./canvas");
      for (const call of [() => publishDesign("d1", 1, ["/p/0.png"]), () => attachDesign("t1", "d1"), () => detachDesign("t1")]) {
        const err = await call().catch((e: unknown) => e);
        expect(err).toMatchObject({ status: 409, message: `refused: ${code}`, data: { code } });
      }
    },
  );
});

describe("Marketing's designs: instances (phase 5)", () => {
  const last = () => fetchMock.mock.calls.at(-1) as [string, RequestInit];
  const body = () => JSON.parse(last()[1].body as string) as Record<string, unknown>;

  it("customize names only the template, as JSON, to the instances address", async () => {
    fetchMock.mockImplementation(async () => json({ instance: { id: "i1", name: "Case Study", version: 1, createdAt: "2026-11-18T00:00:00Z", baseRevision: { number: 2, createdAt: "2026-11-18T00:00:00Z" } } }, 201));
    const { createInstance } = await import("./canvas");
    const res = await createInstance("tpl-1");
    expect(res.instance.id).toBe("i1");
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances");
    expect(last()[1]).toMatchObject({ method: "POST", credentials: "include" });
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" }); // the API refuses anything but JSON
    expect(body()).toEqual({ templateId: "tpl-1" }); // never a revision, a kind, a workspace or an author
  });

  it("get and delete address the design by an encoded id", async () => {
    fetchMock.mockImplementation(async () => json({ instance: { overrides: [], submitted: null }, ok: true }));
    const { getInstance, deleteInstance } = await import("./canvas");
    await getInstance("a/b?c");
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/a%2Fb%3Fc");
    expect(last()[1]).toMatchObject({ credentials: "include" });
    await deleteInstance("i1");
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/i1");
    expect(last()[1].method).toBe("DELETE");
  });

  it("save sends the whole deck of changes, the version, and a name only when one is given", async () => {
    fetchMock.mockImplementation(async () => json({ version: 2 }));
    const { saveInstance } = await import("./canvas");
    const one: import("./canvas").InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "head", text: "Hello" }, { nodeId: "photo", assetId: "asset-2" }]] };
    await saveInstance("i1", { version: 1, overrides: one });
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/i1");
    expect(last()[1]).toMatchObject({ method: "PUT", credentials: "include" });
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" });
    expect(body()).toEqual({ version: 1, overrides: one });
    const empty: import("./canvas").InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[]] };
    await saveInstance("i1", { version: 2, overrides: empty, name: "Spring launch" });
    expect(body()).toEqual({ version: 2, overrides: empty, name: "Spring launch" }); // an empty deck is sent, not left out: a missing list is never "no change"
    await saveInstance("i1", { version: 3, overrides: empty, backgroundApply: { slide: 0, nodeId: "bg" } });
    expect(body()).toEqual({ version: 3, overrides: empty, backgroundApply: { slide: 0, nodeId: "bg" } }); // only when asked for (the AI background apply)
  });

  it("the first page asks for no cursor and no limit; the next pages carry the cursor the server gave", async () => {
    fetchMock.mockImplementation(async () => json({ instances: [], nextCursor: null }));
    const { listInstances } = await import("./canvas");
    await listInstances();
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances");
    await listInstances(null);
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances");
    await listInstances("abc_DEF-123");
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances?cursor=abc_DEF-123");
    await listInstances("abc", 20);
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances?limit=20&cursor=abc");
  });

  it("a cursor is passed on exactly as the server wrote it, and cannot add a parameter or change the path", async () => {
    fetchMock.mockImplementation(async () => json({ instances: [], nextCursor: null }));
    const { listInstances } = await import("./canvas");
    await listInstances("a&limit=1000#x/../y");
    const url = new URL(last()[0]);
    expect(url.pathname).toBe("/canvas/instances");
    expect([...url.searchParams.keys()]).toEqual(["cursor"]);
    expect(url.searchParams.get("cursor")).toBe("a&limit=1000#x/../y"); // encoded, so it stays one value
  });

  it.each(["NO_CANVAS_REVISION", "INVALID_OVERRIDES", "DUPLICATE_NODE", "UNKNOWN_NODE", "LOCKED_NODE", "TEXT_TOO_LONG", "UNKNOWN_ASSET", "INVALID_NAME", "VERSION_CONFLICT", "INVALID_LIMIT", "INVALID_CURSOR"])(
    "a refusal with the code %s reaches the page with its status, message and code",
    async (code) => {
      fetchMock.mockImplementation(async () => json({ error: `refused: ${code}`, code }, code === "VERSION_CONFLICT" || code === "NO_CANVAS_REVISION" ? 409 : 400));
      const { createInstance, saveInstance, listInstances } = await import("./canvas");
      for (const call of [() => createInstance("t"), () => saveInstance("i", { version: 1, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[]] } }), () => listInstances()]) {
        const err = await call().catch((e: unknown) => e);
        expect(err).toMatchObject({ message: `refused: ${code}`, data: { code } });
      }
    },
  );

  it("a 404 (another person's design, or one that is gone) carries its status, which the editor shows as 'doesn't exist'", async () => {
    fetchMock.mockImplementation(async () => json({ error: "Design not found" }, 404));
    const { getInstance } = await import("./canvas");
    expect(await getInstance("i1").catch((e: unknown) => e)).toMatchObject({ status: 404 });
  });
});

describe("design review (phase 6)", () => {
  const last = () => fetchMock.mock.calls.at(-1) as [string, RequestInit];
  const body = () => JSON.parse(last()[1].body as string) as Record<string, unknown>;

  it("submitting names the saved version and, only when there is one, the note: never a document, overrides or revision", async () => {
    fetchMock.mockImplementation(async () => json({ submission: { id: "s1", number: 1, createdAt: "x" }, review: { id: "r1", status: "pending" } }, 201));
    const { submitInstance } = await import("./canvas");
    await submitInstance("i1", 3);
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/i1/submit");
    expect(last()[1]).toMatchObject({ method: "POST", credentials: "include" });
    expect(last()[1].headers).toMatchObject({ "Content-Type": "application/json" }); // the API refuses anything but JSON
    expect(body()).toEqual({ version: 3 });
    await submitInstance("i1", 3, "For the launch");
    expect(body()).toEqual({ version: 3, note: "For the launch" });
    await submitInstance("i1", 3, ""); // an empty note is no note
    expect(body()).toEqual({ version: 3 });
  });

  it("the design's id is encoded, so it cannot change the path", async () => {
    fetchMock.mockImplementation(async () => json({ submissions: [], nextCursor: null }));
    const { listSubmissions, getSubmission, submitInstance } = await import("./canvas");
    await listSubmissions("a/b?c");
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/a%2Fb%3Fc/submissions");
    await listSubmissions("i1", "2");
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/i1/submissions?cursor=2");
    await getSubmission("i1", 4);
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/i1/submissions/4");
    await submitInstance("a/b", 1).catch(() => {});
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances/a%2Fb/submit");
  });

  it("the archived list is asked for with archived=1, next to a cursor, and active is the default", async () => {
    fetchMock.mockImplementation(async () => json({ instances: [], nextCursor: null }));
    const { listInstances } = await import("./canvas");
    await listInstances(null, undefined, true);
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances?archived=1");
    await listInstances("c1", undefined, true);
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances?cursor=c1&archived=1");
    await listInstances("c1", undefined, false);
    expect(last()[0]).toBe("http://localhost:3001/canvas/instances?cursor=c1");
  });

  it("the design team's calls: the summary, a queue view with its cursor, one review, and a decision with an optional comment", async () => {
    fetchMock.mockImplementation(async () => json({ reviews: [], nextCursor: null, pending: 0, latestSubmittedAt: null, ok: true }));
    const { reviewSummaryCount, listReviews, getReview, decideReview } = await import("./canvas");
    await reviewSummaryCount();
    expect(last()[0]).toBe("http://localhost:3001/canvas/reviews/summary");
    await listReviews("pending");
    expect(last()[0]).toBe("http://localhost:3001/canvas/reviews?status=pending");
    await listReviews("decided", "abc_1");
    expect(last()[0]).toBe("http://localhost:3001/canvas/reviews?status=decided&cursor=abc_1");
    await getReview("r/1");
    expect(last()[0]).toBe("http://localhost:3001/canvas/reviews/r%2F1");
    await decideReview("r1", "approve");
    expect(last()[0]).toBe("http://localhost:3001/canvas/reviews/r1/decision");
    expect(last()[1]).toMatchObject({ method: "POST", credentials: "include" });
    expect(body()).toEqual({ decision: "approve" });
    await decideReview("r1", "request_changes", "Shorter");
    expect(body()).toEqual({ decision: "request_changes", comment: "Shorter" });
  });

  it("archiving answers with archived: true, and a plain delete without it", async () => {
    const { deleteInstance } = await import("./canvas");
    fetchMock.mockImplementation(async () => json({ ok: true, archived: true }));
    expect(await deleteInstance("i1")).toEqual({ ok: true, archived: true });
    fetchMock.mockImplementation(async () => json({ ok: true }));
    expect((await deleteInstance("i1")).archived).toBeUndefined();
  });

  it.each(["NO_CHANGES", "NO_REVIEWER", "VERSION_CONFLICT", "UNKNOWN_ASSET", "NOT_PENDING", "DESIGN_ARCHIVED"])("a refusal with the code %s reaches the page with its status and code", async (code) => {
    fetchMock.mockImplementation(async () => json({ error: `refused: ${code}`, code }, code === "DESIGN_ARCHIVED" ? 404 : 409));
    const { submitInstance, decideReview } = await import("./canvas");
    for (const call of [() => submitInstance("i", 1), () => decideReview("r", "approve")]) {
      expect(await call().catch((e: unknown) => e)).toMatchObject({ message: `refused: ${code}`, data: { code } });
    }
  });
});

describe("liveReview and canSubmitReview", () => {
  const base = (over: Partial<import("./canvas").ReviewSummary> = {}): import("./canvas").ReviewSummary => ({
    latestReviewStatus: "approved", hasChangesSinceSubmitted: false, submissionNumber: 1, submittedVersion: 2, workingVersion: 2, submittedAt: "x", latestReviewId: "r1", comment: null, decidedAt: "y", ...over,
  });
  const head = (text: string) => ({ nodeId: "head", text });
  const deck = (fields: Array<Array<{ nodeId: string; text: string }>>) => ({ schemaVersion: 2 as const, format: "single" as const, slides: 1, fields });
  // the engine's own comparison, as the editor passes it
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  it("nothing submitted: the server's facts, untouched (no changes to report)", async () => {
    const { liveReview } = await import("./canvas");
    const r = base({ latestReviewStatus: null, submissionNumber: null });
    expect(liveReview(r, null, { name: "N", overrides: deck([[head("x")]]) }, same)).toBe(r);
  });

  it("an edit sets the changes flag and NEVER touches the answer; reverting clears the flag; a rename counts", async () => {
    const { liveReview } = await import("./canvas");
    const submitted = { name: "N", overrides: deck([[head("A")]]) };
    for (const status of ["pending", "approved", "changes_requested"] as const) {
      const r = base({ latestReviewStatus: status });
      expect(liveReview(r, submitted, { name: "N", overrides: deck([[head("A")]]) }, same)).toMatchObject({ latestReviewStatus: status, hasChangesSinceSubmitted: false });
      expect(liveReview(r, submitted, { name: "N", overrides: deck([[head("B")]]) }, same)).toMatchObject({ latestReviewStatus: status, hasChangesSinceSubmitted: true });
      expect(liveReview(r, submitted, { name: "Renamed", overrides: deck([[head("A")]]) }, same)).toMatchObject({ latestReviewStatus: status, hasChangesSinceSubmitted: true });
    }
    // A, then B, then A again (typed locally, before any save): back to no changes
    const r = base();
    expect(liveReview(r, submitted, { name: "N", overrides: deck([[head("B")]]) }, same).hasChangesSinceSubmitted).toBe(true);
    expect(liveReview(r, submitted, { name: "N", overrides: deck([[head("A")]]) }, same).hasChangesSinceSubmitted).toBe(false);
  });

  it("does not change what it was given", async () => {
    const { liveReview } = await import("./canvas");
    const r = base();
    const before = JSON.stringify(r);
    liveReview(r, { name: "N", overrides: deck([[]]) }, { name: "X", overrides: deck([[head("A")]]) }, same);
    expect(JSON.stringify(r)).toBe(before);
  });

  it("can submit when nothing was submitted, or when there are changes; not otherwise (the same rule as the API's)", async () => {
    const { canSubmitReview } = await import("./canvas");
    expect(canSubmitReview({ latestReviewStatus: null, hasChangesSinceSubmitted: false })).toBe(true);
    for (const s of ["pending", "approved", "changes_requested"] as const) {
      expect(canSubmitReview({ latestReviewStatus: s, hasChangesSinceSubmitted: false }), s).toBe(false);
      expect(canSubmitReview({ latestReviewStatus: s, hasChangesSinceSubmitted: true }), s).toBe(true);
    }
  });
});

describe("sameInstanceOverrides: what counts as a change to a Marketing deck", () => {
  const one = (added?: unknown): InstanceOverrides => ({ schemaVersion: 2, format: "single", slides: 1, fields: [[]], ...(added === undefined ? {} : { added: added as never }) });
  const same = (a: InstanceOverrides, b: InstanceOverrides) => sameInstanceOverrides(a, b, () => true);

  it("the layers the person added count, and a missing list is the same as an empty one", () => {
    expect(same(one(), one([[]]))).toBe(true);
    expect(same(one([[]]), one([[{ id: "mine", type: "text", text: "Hi", permission: "protected" }]]))).toBe(false);
    expect(same(one([[{ id: "mine", type: "text", text: "Hi", permission: "protected" }]]), one([[{ id: "mine", type: "text", text: "Bye", permission: "protected" }]]))).toBe(false);
  });

  it("a design-team layer whose only change is a property counts, whatever order its keys are in", () => {
    const styled = { id: "head", type: "text", text: "Hi", permission: "text", fontSize: 30, fill: "#112233" };
    const a: InstanceOverrides = { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "head", node: styled } as never]] };
    const reordered = Object.fromEntries(Object.entries(styled).reverse());
    const real = (x: InstanceOverrides, y: InstanceOverrides) => sameInstanceOverrides(x, y, sameOverrides);
    expect(real(a, { ...a, fields: [[{ nodeId: "head", node: reordered } as never]] })).toBe(true);
    expect(real(a, { ...a, fields: [[{ nodeId: "head", node: { ...styled, fontSize: 31 } as never }]] })).toBe(false);
  });
});

describe("which images a Marketing design draws (instanceSource.imageIds)", () => {
  const image = (id: string, assetId: string) => ({ id, type: "image", assetId });
  const record = (nodes: unknown[], overrides: unknown[]) => ({ document: { nodes }, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [overrides] } }) as never;

  // The first import of the hook file loads React and the UI kit; on a cold start that can pass vitest's 5 s default.
  it("is the images its revision draws plus the ones Marketing replaced them with, each once", { timeout: 30_000 }, async () => {
    const { instanceSource } = await import("../components/canvas/useCanvasBootstrap");
    const doc = [image("photo", "asset-1"), { id: "head", type: "text" }, image("logo", "asset-logo"), image("again", "asset-1")];
    expect(instanceSource.imageIds(record(doc, []))).toEqual(["asset-1", "asset-logo"]); // the base only, a repeat counted once
    expect(instanceSource.imageIds(record(doc, [{ nodeId: "photo", assetId: "asset-2" }]))).toEqual(["asset-1", "asset-logo", "asset-2"]);
    expect(instanceSource.imageIds(record(doc, [{ nodeId: "photo", assetId: "asset-1" }, { nodeId: "head", text: "Hi" }]))).toEqual(["asset-1", "asset-logo"]); // a replacement that is already drawn, and a text, add nothing
  });

  it("a design with no image asks for none", async () => {
    const { instanceSource } = await import("../components/canvas/useCanvasBootstrap");
    expect(instanceSource.imageIds(record([{ id: "head", type: "text" }], [{ nodeId: "head", text: "x" }]))).toEqual([]);
  });

  it("includes the images the person added to a slide, which belong to the design and not the revision", async () => {
    const { instanceSource } = await import("../components/canvas/useCanvasBootstrap");
    const mine = { id: "mine", type: "image", assetId: "asset-9", permission: "protected" };
    const withAdded = { document: { nodes: [image("photo", "asset-1")] }, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[]], added: [[mine, { id: "mine-text", type: "text", text: "Hi", permission: "protected" }]] } } as never;
    expect(instanceSource.imageIds(withAdded)).toEqual(["asset-1", "asset-9"]);
    const replaced = { document: { nodes: [image("photo", "asset-1")] }, overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "photo", node: { id: "photo", type: "image", assetId: "asset-7" } }]] } } as never;
    expect(instanceSource.imageIds(replaced)).toEqual(["asset-1", "asset-7"]); // a whole-layer replacement draws its own asset
  });
});

describe("a stashed design as a deck (designDeck) and what is saved back (storedArt)", () => {
  const doc = (id: string) => ({ schemaVersion: 1, width: 1080, height: 1080, background: { color: "#FFFFFF" }, nodes: [{ id, type: "text", text: id }] }) as never;

  it("reads a v1 single image as one slide", () => {
    const deck = designDeck(doc("a"), 1);
    expect(deck.slides).toHaveLength(1);
    expect(deck.slideIds).toEqual(["slide-1"]);
    expect(storedArt(deck, false)).toEqual(doc("a"));
  });

  it("materializes a legacy carousel by repeating its one document, with deterministic ids", () => {
    const deck = designDeck(doc("a"), 4);
    expect(deck.slides.map((s) => s.nodes[0].id)).toEqual(["a", "a", "a", "a"]);
    expect(deck.slideIds).toEqual(["legacy-slide-1", "legacy-slide-2", "legacy-slide-3", "legacy-slide-4"]);
    expect(storedArt(deck, true)).toBe(deck);
  });

  it("uses an existing v2 deck as it is, keeping each slide's own content and order", () => {
    const deck = { schemaVersion: 2 as const, format: "carousel" as const, slides: [doc("a"), doc("b")], slideIds: ["s2", "s1"] };
    expect(isCanvasDeck(deck)).toBe(true);
    const read = designDeck(deck, 9);
    expect(read.slides.map((s) => s.nodes[0].id)).toEqual(["a", "b"]);
    expect(read.slideIds).toEqual(["s2", "s1"]);
    expect(isCanvasDeck({ schemaVersion: 2, format: "carousel", slides: [doc("a")], slideIds: [] })).toBe(false);
  });

  it("clamps a legacy slide count to the editor's 20, and never below one", () => {
    expect(designDeck(doc("a"), 99).slides).toHaveLength(20);
    expect(designDeck(doc("a"), 0).slides).toHaveLength(1);
  });
});

describe("slideIdsOf: one preview identity per Marketing slide", () => {
  const deck = (patch: Partial<InstanceOverrides> = {}): InstanceOverrides => ({ schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], ...patch });

  it("keeps stored ids", () => {
    expect(slideIdsOf(deck({ slideIds: ["a", "b"] }))).toEqual(["a", "b"]);
  });

  it("derives unique ids from repeated bases, never reusing one", () => {
    expect(slideIdsOf(deck({ baseSlideIds: ["s1", "s1"] }))).toEqual(["s1", "s1-2"]);
  });

  it("falls back to positions when there is no base", () => {
    expect(slideIdsOf(deck({}))).toEqual(["slide-1", "slide-2"]);
  });

  it("gives a single image its one id", () => {
    expect(slideIdsOf({ schemaVersion: 2, format: "single", slides: 1, fields: [[]] })).toEqual(["slide-1"]);
  });
});

describe("editing a deck: add, delete and move keep each slide's own content and id", () => {
  const deck = () => ({
    schemaVersion: 2 as const,
    format: "carousel" as const,
    slides: [{ id: "a" }, { id: "b" }, { id: "c" }] as never[],
    slideIds: ["s-a", "s-b", "s-c"],
  });

  it("appends a copy of the ACTIVE slide at the end under a new id, leaving the others untouched", () => {
    const before = deck();
    const after = addSlideCopy(before, 1, "s-new");
    expect(after.slides.map((s) => (s as unknown as { id: string }).id)).toEqual(["a", "b", "c", "b"]);
    expect(after.slideIds).toEqual(["s-a", "s-b", "s-c", "s-new"]);
    expect(before.slides).toHaveLength(3); // pure
  });

  it("deletes only the chosen slide, in order, and refuses below two", () => {
    const after = deleteSlideAt(deck(), 1);
    expect(after.slides.map((s) => (s as unknown as { id: string }).id)).toEqual(["a", "c"]);
    expect(after.slideIds).toEqual(["s-a", "s-c"]);
    expect(deleteSlideAt({ ...deck(), slides: deck().slides.slice(0, 2), slideIds: ["s-a", "s-b"] }, 0).slides).toHaveLength(2);
  });

  it("moves a slide with its id and content, and stops at either end", () => {
    const right = moveSlideBy(deck(), 0, 1);
    expect(right.slides.map((s) => (s as unknown as { id: string }).id)).toEqual(["b", "a", "c"]);
    expect(right.slideIds).toEqual(["s-b", "s-a", "s-c"]);
    const left = moveSlideBy(deck(), 2, -1);
    expect(left.slides.map((s) => (s as unknown as { id: string }).id)).toEqual(["a", "c", "b"]);
    expect(moveSlideBy(deck(), 0, -1).slideIds).toEqual(["s-a", "s-b", "s-c"]);
    expect(moveSlideBy(deck(), 2, 1).slideIds).toEqual(["s-a", "s-b", "s-c"]);
  });

  it("adds nothing at 20 slides", () => {
    const full = { ...deck(), slides: Array.from({ length: 20 }, (_, i) => ({ id: String(i) })) as never[], slideIds: Array.from({ length: 20 }, (_, i) => `s${i}`) };
    expect(addSlideCopy(full, 0, "s-new")).toBe(full);
  });
});

describe("canvasReturnPath", () => {
  it("keeps the three known internal destinations and drops a trailing slash", () => {
    expect(canvasReturnPath("/canvas", "/fallback")).toBe("/canvas");
    expect(canvasReturnPath("/templates/t1/", "/fallback")).toBe("/templates/t1");
    expect(canvasReturnPath("/jobs/p1/edit", "/fallback")).toBe("/jobs/p1/edit");
  });

  it("keeps a post started in Add Content (?new=1, exactly), so it comes back to Add Content", () => {
    expect(canvasReturnPath("/jobs/p1/edit?new=1", "/fallback")).toBe("/jobs/p1/edit?new=1");
    for (const bad of ["/jobs/p1/edit?new=2", "/jobs/p1/edit?new=1&x=1", "/jobs/../edit?new=1", "//jobs/p1/edit?new=1"]) expect(canvasReturnPath(bad, "/fallback"), bad).toBe("/fallback");
  });

  it("keeps the template wizard's details step for one design id", () => {
    expect(canvasReturnPath("/templates/upload?design=abc_1", "/canvas")).toBe("/templates/upload?design=abc_1");
  });

  it("keeps the wizard's Review step for one design id, exactly in that shape", () => {
    expect(canvasReturnPath("/templates/upload?design=abc_1&step=review", "/canvas")).toBe("/templates/upload?design=abc_1&step=review");
  });

  it("keeps a post's revision page (the Marketing revision's return), and nothing looser", () => {
    expect(canvasReturnPath("/jobs/p1/revision", "/fallback")).toBe("/jobs/p1/revision");
    expect(canvasReturnPath("/jobs/p_1-x/revision/", "/fallback")).toBe("/jobs/p_1-x/revision");
    for (const bad of ["/jobs/p1/revision?x=1", "/jobs/p1/revision#x", "/jobs//revision", "/jobs/../revision", "/jobs/p1/x/revision", "/jobs/p1/revisions", "//jobs/p1/revision", "/jobs/p1/revision\\x", "https://evil/jobs/p1/revision", "/jobs/p%2F1/revision"]) {
      expect(canvasReturnPath(bad, "/fallback"), bad).toBe("/fallback");
    }
  });

  it("falls back for anything that is not one of them", () => {
    for (const bad of ["/templates/upload?step=review&design=abc", "/templates/upload?design=abc&step=review&x=1", "/templates/upload?design=abc&step=other", "/templates/upload?design=abc&step=review#x", "/templates/upload?design=abc&step=Review", "/templates/upload?design=abc%26step%3Dreview", "/templates/upload?design=a%2Fb&step=review", "//templates/upload?design=abc&step=review", "/templates/upload?design=abc&&step=review", "/templates/upload?design=abc&step=review/", "/templates/upload?design=abc&step=",
      "/templates/upload?design=abc&x=1", "/templates/upload?design=../x", "/templates/upload?design=", "/templates/upload?design=abc#x", "https://evil", "//evil", "\\evil", "/dashboard", "/templates/../x", "/jobs/p1/edit?x=1", "#", "", null, 42]) {
      expect(canvasReturnPath(bad as never, "/canvas")).toBe("/canvas");
    }
  });
});

describe("startFigImport: real upload events, apiFetch-shaped errors, 401 fallback", () => {
  class FakeXhr {
    static last: FakeXhr;
    upload: { onprogress?: (e: unknown) => void; onload?: () => void } = {};
    onload?: () => void;
    onerror?: () => void;
    status = 0;
    responseText = "";
    withCredentials = false;
    aborted = false;
    opened: string[] = [];
    constructor() {
      FakeXhr.last = this;
    }
    open(method: string, url: string) {
      this.opened = [method, url];
    }
    body?: unknown;
    send(body?: unknown) {
      this.body = body;
    }
    abort() {
      this.aborted = true;
    }
    answer(status: number, body: unknown) {
      this.status = status;
      this.responseText = typeof body === "string" ? body : JSON.stringify(body);
      this.onload?.();
    }
  }
  const OPENED = { importId: "imp-1", pages: [], timings: { sessionMs: 1 }, expiresAt: 1, hardExpiresAt: 2 };
  const file = () => new File(["fig"], "a.fig");

  beforeEach(() => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
  });

  it("posts with credentials, reports bytes, then parsing once the body is sent, and resolves the opened session", async () => {
    const events: FigUploadEvent[] = [];
    const pending = startFigImport(file(), undefined, (e) => events.push(e));
    const xhr = FakeXhr.last;
    expect(xhr.opened).toEqual(["POST", "http://localhost:3001/canvas/imports"]);
    expect(xhr.withCredentials).toBe(true);
    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 10, total: 40 });
    xhr.upload.onprogress?.({ lengthComputable: false, loaded: 99, total: 0 }); // not measurable: ignored
    xhr.upload.onload?.();
    xhr.answer(200, OPENED);
    await expect(pending).resolves.toEqual(OPENED);
    expect(events).toEqual([
      { stage: "uploading", loaded: 0, total: 3 },
      { stage: "uploading", loaded: 10, total: 40 },
      { stage: "parsing" },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the chosen .fig itself as multipart field 'file' (no re-pack, no rename)", async () => {
    const fig = file();
    const pending = startFigImport(fig);
    const body = FakeXhr.last.body as FormData;
    expect(body.get("file")).toBe(fig);
    expect([...body.keys()]).toEqual(["file"]);
    FakeXhr.last.answer(200, OPENED);
    await pending;
  });

  it("throws the server's refusal with status and data, like apiFetch", async () => {
    const pending = startFigImport(file());
    FakeXhr.last.answer(503, { error: "Busy.", code: "FIG_BUSY" });
    await expect(pending).rejects.toMatchObject({ message: "Busy.", status: 503, data: { code: "FIG_BUSY" } });
  });

  it("falls back once to apiFetch on a 401 and reports the retry as unmeasured", async () => {
    fetchMock.mockResolvedValueOnce(json(OPENED));
    const events: FigUploadEvent[] = [];
    const pending = startFigImport(file(), undefined, (e) => events.push(e));
    FakeXhr.last.answer(401, { error: "Unauthorized" });
    await expect(pending).resolves.toEqual(OPENED);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://localhost:3001/canvas/imports");
    expect(events.at(-1)).toEqual({ stage: "uploading", loaded: null, total: null });
  });

  it("aborts the request with an AbortError, and never sends when already aborted", async () => {
    const controller = new AbortController();
    const pending = startFigImport(file(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeXhr.last.aborted).toBe(true);
    await expect(startFigImport(file(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reports a lost connection as a TypeError without a status", async () => {
    const pending = startFigImport(file());
    FakeXhr.last.onerror?.();
    await expect(pending).rejects.toBeInstanceOf(TypeError);
  });
});
