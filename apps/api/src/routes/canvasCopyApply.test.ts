// PUT /canvas/instances/:id with `copyApply` (Generate Design, Keep): the server makes the change itself, from the stored deck and the post's
// CURRENT saved Copywriting, and writes nothing unless every check passes. A plain save is unchanged (canvas.test.ts).
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  userId: "u1",
  workspace: "ws-1",
  role: "member" as string | null,
  approval: true,
  design: null as null | Record<string, any>,
  post: null as null | Record<string, any>,
  writes: [] as Array<Record<string, any>>,
  // What ran inside a transaction, in order: "lock" (SELECT ... FOR UPDATE on the post), "post-read", "write" (the design update).
  log: [] as string[],
  inTx: false,
  // A PostJob update that is in flight and has not committed: it holds the post's row lock until `release()`, like Postgres does.
  held: null as null | { postId: string; promise: Promise<void>; release: () => void },
  waited: false,
  onWait: null as null | (() => void),
}));

vi.mock("../lib/prisma.js", () => {
  const db = {
    postJob: {
      // the member "decided post" guard asks with `contentContains`; the post lookup asks by id and workspace
      findFirst: async ({ where }: { where: Record<string, any> }) => {
        if (where.content) return null;
        if (h.inTx) h.log.push("post-read");
        return h.post && h.post.id === where.id && h.post.workspaceId === where.workspaceId ? h.post : null;
      },
    },
    designAsset: { count: async () => 0 },
    design: {
      findFirst: async ({ where }: { where: Record<string, any> }) => {
        const d = h.design;
        return d && d.id === where.id && d.workspaceId === where.workspaceId && d.createdByUserId === where.createdByUserId && where.kind === "instance" ? d : null;
      },
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        if (!h.design || h.design.version !== where.version || h.design.archivedAt) return { count: 0 };
        if (h.inTx) h.log.push("write");
        h.writes.push(data);
        h.design.overrides = data.overrides;
        h.design.version += 1;
        return { count: 1 };
      },
    },
    // SELECT ... FOR UPDATE on the post: waits while another transaction holds the row, then the next read sees what it committed.
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (!strings.join("?").includes('FROM "PostJob"') || !strings.join("?").includes("FOR UPDATE")) throw new Error("unexpected raw query");
      h.log.push("lock");
      if (h.held && h.held.postId === values[0]) {
        h.waited = true;
        h.onWait?.();
        await h.held.promise;
      }
      return [{ id: values[0] }];
    },
  };
  return {
    prisma: {
      ...db,
      $transaction: async (fn: (tx: typeof db) => unknown) => {
        h.inTx = true;
        try {
          return await fn(db);
        } finally {
          h.inTx = false;
        }
      },
    },
  };
});
vi.mock("../lib/auth/withAuth.js", async () => {
  const real = await vi.importActual<typeof import("../lib/auth/withAuth.js")>("../lib/auth/withAuth.js");
  return {
    ...real,
    withAuth: async () => {},
    getUser: () => ({ id: h.userId }),
    getWorkspaceId: () => h.workspace,
    getWorkspaceRole: async () => h.role,
    getWorkspaceAccess: async () => ({ role: h.role, approvalRequired: h.approval }),
    requireContentEditorRole: async () => (h.role === "owner" || h.role === "admin" || h.role === "member" ? null : { error: "no", code: "FORBIDDEN" }),
  };
});

import { canvasRoutes } from "./canvas.js";
import { addNode, createDocument, createText, updateNode, type NodePatch } from "../../../canvas/src/document";
import { buildDeckManifest, buildManifest, canvasDocument } from "../lib/canvas.js";
import { copywritingVersion, type PostCopywriting } from "../lib/copywriting.js";

type Layer = { id: string; binding?: string; max?: number; permission?: "text" | "protected"; text?: string };
function pageDoc(layers: Layer[]) {
  let doc = createDocument();
  for (const l of layers) {
    doc = addNode(doc, { ...createText(doc), id: l.id, name: `Layer ${l.id}`, permission: l.permission ?? "text", text: l.text ?? `orig-${l.id}` });
    doc = updateNode(doc, l.id, { marketingBinding: l.binding, maxChars: l.max } as NodePatch);
  }
  return canvasDocument.parse(JSON.parse(JSON.stringify(doc)));
}
const FULL: Layer[] = [{ id: "h", binding: "field_headline", max: 30 }, { id: "h2", binding: "field_headline" }, { id: "b", binding: "field_body" }];
const copy = (...slides: Array<Partial<PostCopywriting["slides"][number]>>): PostCopywriting => ({ version: 1, slides: slides.map((s) => ({ headline: "", body: "", description: "", ...s })) });

const PAGE = pageDoc(FULL);
const single = (overrides: unknown = { schemaVersion: 1, fields: [] }) => ({
  id: "d1", workspaceId: "ws-1", kind: "instance", createdByUserId: "u1", version: 3, name: "Mine", archivedAt: null, document: null, overrides,
  baseRevision: { document: PAGE, manifest: buildManifest(PAGE).manifest },
});
const deckRow = (pages = [PAGE, PAGE], overrides?: unknown) => {
  const deck = { schemaVersion: 2, format: "carousel", slides: pages, slideIds: pages.map((_, i) => `p${i + 1}`) };
  return {
    ...single(overrides ?? { schemaVersion: 2, format: "carousel", slides: pages.length, fields: pages.map(() => []), baseSlideIds: deck.slideIds, slideIds: deck.slideIds.map((s) => `s-${s}`) }),
    document: deck,
    baseRevision: { document: deck, manifest: buildDeckManifest(deck as never).manifest },
  };
};
const post = (copywriting: unknown, over: Record<string, unknown> = {}, content: Record<string, unknown> = {}) => ({
  id: "p1", workspaceId: "ws-1", status: "draft", approvalStatus: null, userId: "u1", scheduledFor: null,
  content: JSON.stringify({ canvasInstanceId: "d1", format: "single", ...(copywriting === undefined ? {} : { copywriting }), ...content }), ...over,
});

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  await app.register(canvasRoutes, { storage: {}, gate: false } as never);
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(() => {
  h.role = "member";
  h.approval = true;
  h.design = single();
  h.post = post(copy({ headline: "Hello", body: "" }));
  h.writes = [];
  h.log = [];
  h.held = null;
  h.waited = false;
  h.onWait = null;
});

const NONE = { schemaVersion: 2, format: "single", slides: 1, fields: [[]] };
const t = (nodeId: string, toText: string, fromText = `orig-${nodeId}`, slide = 1) => ({ slide, nodeId, fromText, toText });
const OK_TARGETS = [t("h", "Hello"), t("h2", "Hello"), t("b", "")];
const put = (body: Record<string, unknown>) => app.inject({ method: "PUT", url: "/canvas/instances/d1", payload: { version: 3, overrides: NONE, ...body } });
const apply = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  put({ ...extra, copyApply: { postId: "p1", copywritingVersion: copywritingVersion(copy({ headline: "Hello", body: "" })), targets: OK_TARGETS, ...over } });
const code = async (res: Awaited<ReturnType<typeof apply>>) => (res.json() as { code?: string }).code;

describe("PUT /canvas/instances/:id with copyApply", () => {
  it("writes the texts from the saved Copywriting: the layers that share a variable get the same value, an empty field clears its layer", async () => {
    const res = await apply();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ version: 4 });
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].overrides).toEqual({ schemaVersion: 1, fields: [{ nodeId: "h", text: "Hello" }, { nodeId: "h2", text: "Hello" }, { nodeId: "b", text: "" }] });
    expect((h.design!.baseRevision as { document: unknown }).document).toBe(PAGE); // the revision (and so the template) is untouched
  });

  it("keeps every other stored override and a whole-layer override's other values", async () => {
    h.design = single({ schemaVersion: 1, fields: [{ nodeId: "h", text: "Old" }, { nodeId: "h2", text: "Old2" }] });
    const res = await apply({ targets: [t("h", "Hello", "Old"), t("h2", "Hello", "Old2"), t("b", "")] }, { overrides: { schemaVersion: 2, format: "single", slides: 1, fields: [[{ nodeId: "h", text: "Old" }, { nodeId: "h2", text: "Old2" }]] } });
    expect(res.statusCode).toBe(200);
    expect(h.writes[0].overrides.fields).toEqual([{ nodeId: "h", text: "Hello" }, { nodeId: "h2", text: "Hello" }, { nodeId: "b", text: "" }]);
  });

  it("accepts the body's overrides only when they are the stored ones or the same result", async () => {
    const stray = { ...NONE, fields: [[{ nodeId: "h", text: "Typed since" }]] };
    const res = await apply({}, { overrides: stray });
    expect(res.statusCode).toBe(422);
    expect(await code(res)).toBe("COPY_APPLY_INVALID");
    expect(h.writes).toHaveLength(0);
    const sameResult = { ...NONE, fields: [[{ nodeId: "h", text: "Hello" }, { nodeId: "h2", text: "Hello" }, { nodeId: "b", text: "" }]] };
    expect((await apply({}, { overrides: sameResult })).statusCode).toBe(200);
  });

  it("a carousel: every slide takes its own Copywriting slide, one write", async () => {
    h.design = deckRow();
    h.post = post(copy({ headline: "One", body: "B1" }, { headline: "Two", body: "" }), {}, { format: "carousel" });
    const cw = copy({ headline: "One", body: "B1" }, { headline: "Two", body: "" });
    const targets = [t("h", "One"), t("h2", "One"), t("b", "B1"), t("h", "Two", "orig-h", 2), t("h2", "Two", "orig-h2", 2), t("b", "", "orig-b", 2)];
    const res = await put({ overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], baseSlideIds: ["p1", "p2"], slideIds: ["s-p1", "s-p2"] }, copyApply: { postId: "p1", copywritingVersion: copywritingVersion(cw), targets } });
    expect(res.statusCode, res.body).toBe(200);
    expect(h.writes[0].overrides.fields.map((f: unknown[]) => f.length)).toEqual([3, 3]);
    expect(h.writes[0].overrides.baseSlideIds).toEqual(["p1", "p2"]);
  });

  it("refuses with nothing written: an old instance version, a changed Copywriting, a stale text, a missing or extra target", async () => {
    const stale = await put({ version: 2, copyApply: { postId: "p1", copywritingVersion: copywritingVersion(copy({ headline: "Hello" })), targets: OK_TARGETS } });
    expect([stale.statusCode, await code(stale)]).toEqual([409, "VERSION_CONFLICT"]); // the one 409: a real conflict of the design
    const changed = await apply({ copywritingVersion: copywritingVersion(copy({ headline: "Other" })) });
    expect([changed.statusCode, await code(changed)]).toEqual([422, "COPYWRITING_CHANGED"]); // not a 409: the autosave would read it as a version conflict
    for (const targets of [[t("h", "Hello", "someone else typed this"), t("h2", "Hello"), t("b", "")], [t("h", "Hello"), t("b", "")], [...OK_TARGETS, t("zzz", "x")], [...OK_TARGETS, t("h", "Hello")], [t("h", "Hello"), t("h2", "Hello"), t("b", "not empty")]]) {
      const res = await apply({ targets });
      expect([res.statusCode, await code(res)]).toEqual([422, "COPY_APPLY_INVALID"]);
    }
    expect(h.writes).toHaveLength(0);
  });

  it("a text over the strictest limit is refused", async () => {
    h.post = post(copy({ headline: "x".repeat(31) }));
    const res = await apply({ copywritingVersion: copywritingVersion(copy({ headline: "x".repeat(31) })), targets: [t("h", "x".repeat(31)), t("h2", "x".repeat(31)), t("b", "")] });
    expect([res.statusCode, await code(res)]).toEqual([422, "COPY_APPLY_INVALID"]);
  });

  it("refuses a design whose slides are not the template's pages (extra, duplicated, mismatched), and a template page that is not configured", async () => {
    const cw = copy({ headline: "A" }, { headline: "B" });
    h.post = post(cw, {}, { format: "carousel" });
    const targets = [t("h", "A"), t("h2", "A"), t("b", ""), t("h", "B", "orig-h", 2), t("h2", "B", "orig-h2", 2), t("b", "", "orig-b", 2)];
    const stored = (extra: Record<string, unknown>) => ({ schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], slideIds: ["s1", "s2"], ...extra });
    const send = (overrides: unknown) => put({ copyApply: { postId: "p1", copywritingVersion: copywritingVersion(cw), targets }, overrides });
    for (const bad of [{ baseSlideIds: ["p1", "p1"] }, { baseSlideIds: ["p2", "p1"] }]) {
      h.design = deckRow([PAGE, PAGE], stored(bad));
      const res = await send(stored(bad));
      expect([res.statusCode, await code(res)], JSON.stringify(bad)).toEqual([422, "COPY_MAPPING_INVALID"]);
    }
    h.design = deckRow([PAGE, pageDoc([{ id: "free" }])], stored({ baseSlideIds: ["p1", "p2"] }));
    expect(await code(await send(stored({ baseSlideIds: ["p1", "p2"] })))).toBe("COPY_MAPPING_INVALID");
    expect(h.writes).toHaveLength(0);
  });

  it("a bound layer that is protected blocks with an error naming the layer; the post's Copywriting must fit the pages", async () => {
    h.design = single();
    (h.design.baseRevision as { document: unknown; manifest: unknown }) = (() => {
      const locked = pageDoc([...FULL.slice(0, 2), { id: "b", binding: "field_body", permission: "protected" }]);
      return { document: locked, manifest: buildManifest(locked).manifest };
    })();
    const res = await apply();
    expect([res.statusCode, await code(res)]).toEqual([422, "COPY_MAPPING_INVALID"]);
    expect((res.json() as { error: string }).error).toContain("Layer b");
    h.design = single();
    // a SINGLE post with a second saved (inactive) Copywriting slide on a one-page design: only Slide 1 counts
    const saved = copy({ headline: "A" }, { headline: "B" });
    h.post = post(saved);
    expect((await apply({ copywritingVersion: copywritingVersion(saved), targets: [t("h", "A"), t("h2", "A"), t("b", "")] })).statusCode).toBe(200);
  });

  it("a single post applies only Slide 1: a target of an inactive saved slide is refused", async () => {
    const saved = copy({ headline: "A" }, { headline: "B" }, { headline: "C" });
    h.post = post(saved);
    const res = await apply({ copywritingVersion: copywritingVersion(saved), targets: [t("h", "A"), t("h2", "A"), t("b", ""), t("h", "B", "orig-h", 2)] });
    expect([res.statusCode, await code(res)]).toEqual([422, "COPY_APPLY_INVALID"]);
    expect(h.writes).toHaveLength(0);
  });

  it("the post's format must match the design's: a carousel post on a single template, and a single post (3 saved slides) on a carousel template, are refused", async () => {
    const three = copy({ headline: "A" }, { headline: "B" }, { headline: "C" });
    const withTargets = (targets: unknown[]) => ({ copywritingVersion: copywritingVersion(three), targets });
    h.post = post(three, {}, { format: "carousel" }); // repro A: single design
    let res = await apply(withTargets([t("h", "A"), t("h2", "A"), t("b", "")]));
    expect([res.statusCode, await code(res)]).toEqual([422, "FORMAT_MISMATCH"]);
    expect((res.json() as { error: string }).error).toContain("a carousel");
    h.design = deckRow(); // repro B: carousel design of two pages
    h.post = post(three, {}, { format: "single" });
    res = await put({ overrides: { schemaVersion: 2, format: "carousel", slides: 2, fields: [[], []], baseSlideIds: ["p1", "p2"], slideIds: ["s-p1", "s-p2"] }, copyApply: { postId: "p1", ...withTargets([t("h", "A"), t("h2", "A"), t("b", "")]) } });
    expect([res.statusCode, await code(res)]).toEqual([422, "FORMAT_MISMATCH"]);
    expect(h.writes).toHaveLength(0);
  });

  it("a post whose format is missing or invalid is refused, never defaulted", async () => {
    for (const format of [undefined, null, "", "Single", "video", 1]) {
      h.post = post(copy({ headline: "Hello", body: "" }), {}, { format });
      const res = await apply();
      expect([res.statusCode, await code(res)], String(format)).toEqual([422, "POST_FORMAT_INVALID"]);
    }
    expect(h.writes).toHaveLength(0);
  });

  it("the post must be this design's own, in this workspace, visible and editable", async () => {
    for (const [changed, status, expected] of [
      [{ workspaceId: "ws-other" }, 422, "POST_NOT_FOUND"],
      [{ content: JSON.stringify({ canvasInstanceId: "someone-elses", copywriting: copy({ headline: "Hello" }) }) }, 422, "POST_NOT_LINKED"],
      [{ content: JSON.stringify({ copywriting: copy({ headline: "Hello" }) }) }, 422, "POST_NOT_LINKED"],
      [{ status: "scheduled" }, 422, undefined],
      [{ approvalStatus: "pending" }, 422, "IN_REVIEW"],
      [{ content: JSON.stringify({ canvasInstanceId: "d1", copywriting: { version: 1, slides: [] } }) }, 422, "COPYWRITING_INVALID"],
    ] as const) {
      h.post = { ...post(copy({ headline: "Hello", body: "" })), ...changed };
      const res = await apply();
      expect([res.statusCode, ...(expected ? [await code(res)] : [])], JSON.stringify(changed)).toEqual([status, ...(expected ? [expected] : [])]);
    }
    h.post = null;
    const gone = await apply();
    expect([gone.statusCode, await code(gone)]).toEqual([422, "POST_NOT_FOUND"]); // the post is gone, not the design: never a 404 for the autosave
    expect(h.writes).toHaveLength(0);
  });

  it("another person's design, an archived one and a designer are refused", async () => {
    h.design = { ...single(), createdByUserId: "someone-else" };
    expect((await apply()).statusCode).toBe(404);
    h.design = { ...single(), archivedAt: new Date() };
    expect(await code(await apply())).toBe("DESIGN_ARCHIVED");
    h.design = single();
    h.role = "designer";
    expect((await apply()).statusCode).toBe(403);
    expect(h.writes).toHaveLength(0);
  });

  it("an owner of a workspace with no approval may apply; with approval on the approvers only review", async () => {
    h.role = "owner";
    h.approval = false;
    expect((await apply()).statusCode).toBe(200);
    h.design = single();
    h.approval = true;
    const approver = await apply();
    expect([approver.statusCode, await code(approver)]).toEqual([422, "FORBIDDEN"]); // not a 403: the autosave would read it as lost access
  });

  it("copyApply and backgroundApply cannot be mixed, and a malformed copyApply is a 400", async () => {
    const mixed = await apply({}, { backgroundApply: { slide: 1, nodeId: "h" } });
    expect([mixed.statusCode, await code(mixed)]).toEqual([422, "COPY_APPLY_INVALID"]);
    for (const bad of [{ targets: [] }, { postId: "" }, { targets: [{ slide: 0, nodeId: "h", fromText: "", toText: "" }] }, { targets: [{ slide: 1, nodeId: "h", fromText: "", toText: "x".repeat(5001) }] }, { extra: 1 }]) {
      expect((await apply(bad)).statusCode, JSON.stringify(bad).slice(0, 60)).toBe(400);
    }
  });

  it("a plain save without copyApply is unchanged", async () => {
    const res = await put({ overrides: { ...NONE, fields: [[{ nodeId: "h", text: "Typed" }]] } });
    expect(res.statusCode).toBe(200);
    expect(h.writes[0].overrides).toEqual({ schemaVersion: 1, fields: [{ nodeId: "h", text: "Typed" }] });
  });
});

describe("copyApply: the post's Copywriting is read under its row lock, in the one transaction of the design write", () => {
  const newer = copy({ headline: "Edited meanwhile", body: "" });
  // A save of the post's Copywriting that is running and has not committed: it holds the post's row lock until `commit`.
  const beginPostUpdate = () => {
    let release!: () => void;
    h.held = { postId: "p1", promise: new Promise<void>((r) => (release = r)), release: () => release() };
  };
  const commit = (copywriting: PostCopywriting) => {
    h.post = post(copywriting);
    h.held!.release();
  };
  // Starts a Keep that is made from "Hello" and waits until it is blocked on the lock; fails if it is answered without waiting (no lock).
  const keepWhileUpdating = async () => {
    beginPostUpdate();
    const blocked = new Promise<void>((r) => (h.onWait = r));
    const pending = Promise.resolve(apply());
    expect(await Promise.race([blocked.then(() => "waiting"), pending.then(() => "answered")])).toBe("waiting");
    return { pending }; // boxed: an async function would otherwise wait for the answer itself
  };

  it("a Keep racing a save of the Copywriting waits for it, reads the new text and is refused as stale: nothing is written", async () => {
    const { pending: keep } = await keepWhileUpdating();
    commit(newer);
    const res = await keep;
    expect([res.statusCode, await code(res)]).toEqual([422, "COPYWRITING_CHANGED"]);
    expect(h.writes).toHaveLength(0);
    expect([h.design!.version, h.design!.overrides]).toEqual([3, { schemaVersion: 1, fields: [] }]);
    expect(h.log).toEqual(["lock", "post-read"]); // the post was read AFTER the lock, so it was the committed text
  });

  it("a save that left the Copywriting as it was does not stop the Keep: it applies after the wait", async () => {
    const { pending: keep } = await keepWhileUpdating();
    commit(copy({ headline: "Hello", body: "" }));
    const res = await keep;
    expect([res.statusCode, res.json()]).toEqual([200, { version: 4 }]);
    expect(h.log).toEqual(["lock", "post-read", "write"]);
    expect(h.writes).toHaveLength(1);
  });

  it("the design write is part of the same locked transaction, and the design's own version is still checked in it", async () => {
    const { pending: keep } = await keepWhileUpdating();
    h.design!.version = 4; // the design was saved elsewhere while this waited
    commit(copy({ headline: "Hello", body: "" }));
    const res = await keep;
    expect([res.statusCode, await code(res)]).toEqual([409, "VERSION_CONFLICT"]);
    expect(h.writes).toHaveLength(0);
  });

  it("without a race it is lock, read, write; a plain save (no copyApply) takes no lock and no transaction", async () => {
    expect((await apply()).statusCode).toBe(200);
    expect(h.log).toEqual(["lock", "post-read", "write"]);
    h.log = [];
    expect((await put({ version: 4, overrides: { ...NONE, fields: [[{ nodeId: "h", text: "Typed" }]] } })).statusCode).toBe(200);
    expect(h.log).toEqual([]);
  });
});
