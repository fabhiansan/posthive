import { describe, expect, it } from "vitest";
import { canvasDeck, canvasDocument } from "./canvas.js";
import { buildRevisionArt, mediaHash, revisionMediaProblem, sameUrls, slideByTarget, removeRevisionStudio, deleteRevisionStudioForPosts, RevisionStudioUnsupported } from "./revisionStudio.js";

const page = (n: number, width = 1080, height = 1350) => ({ assetId: `asset-${n}`, width, height });

describe("revisionMediaProblem", () => {
  it("accepts 1 to 20 uploaded PNG/JPG files", () => {
    expect(revisionMediaProblem(["/uploads/a.png", "/uploads/b.JPG", "/uploads/c.jpeg"])).toBeNull();
    expect(revisionMediaProblem(Array.from({ length: 20 }, (_, i) => `/uploads/${i}.png`))).toBeNull();
  });

  it.each([
    ["nothing", []],
    ["not a list", "/uploads/a.png"],
    ["21 files", Array.from({ length: 21 }, (_, i) => `/uploads/${i}.png`)],
    ["a video", ["/uploads/a.png", "/uploads/v.mp4"]],
    ["a pdf", ["/uploads/a.pdf"]],
    ["an outside address", ["https://example.com/a.png"]],
    ["a private canvas file", ["/uploads/.canvas-private/ws/a.png"]],
    ["a webp", ["/uploads/a.webp"]],
  ])("refuses %s", (_label, urls) => {
    expect(revisionMediaProblem(urls)).toEqual(expect.any(String));
  });
});

describe("buildRevisionArt", () => {
  it("makes a v1 document with one selectable full-page image for one picture, and one editable image field", () => {
    const { art, manifest, slideIds } = buildRevisionArt([page(1)]);
    expect(canvasDocument.safeParse(art).success).toBe(true);
    expect(art).toMatchObject({ schemaVersion: 1, width: 1080, height: 1350, nodes: [{ type: "image", assetId: "asset-1", permission: "image", fit: "contain", x: 0, y: 0, width: 1080, height: 1350 }] });
    expect(manifest).toEqual({ schemaVersion: 1, fields: [{ nodeId: "page-image", kind: "image" }] });
    expect(slideIds).toEqual(["slide-1"]);
  });

  it("makes a v2 deck in order for several pictures, a repeated picture being its own page", () => {
    const { art, manifest, slideIds } = buildRevisionArt([page(1), page(2), page(1)]);
    expect(canvasDeck.safeParse(art).success).toBe(true);
    const deck = art as { slides: Array<{ nodes: Array<{ assetId: string }> }>; slideIds: string[] };
    expect(deck.slides.map((s) => s.nodes[0].assetId)).toEqual(["asset-1", "asset-2", "asset-1"]);
    expect(slideIds).toEqual(["slide-1", "slide-2", "slide-3"]);
    expect(deck.slideIds).toEqual(slideIds);
    const imageFields = [{ nodeId: "page-image", kind: "image" }];
    expect(manifest).toMatchObject({ schemaVersion: 2, slideIds, slides: [{ fields: imageFields }, { fields: imageFields }, { fields: imageFields }] });
  });

  it("uses one common artboard (widest by tallest) for mixed sizes, each picture contained", () => {
    const { art } = buildRevisionArt([page(1, 1080, 1080), page(2, 1200, 800)]);
    const deck = art as { slides: Array<{ width: number; height: number; nodes: Array<{ width: number; height: number; fit: string }> }> };
    for (const s of deck.slides) {
      expect([s.width, s.height]).toEqual([1200, 1080]);
      expect(s.nodes[0]).toMatchObject({ width: 1200, height: 1080, fit: "contain" });
    }
  });

  it("clamps an artboard to 8192", () => {
    const { art } = buildRevisionArt([page(1, 9000, 100)]);
    expect(art).toMatchObject({ width: 8192, height: 100 });
  });

  it.each([0, 21])("refuses %i pages", (n) => {
    expect(() => buildRevisionArt(Array.from({ length: n }, (_, i) => page(i)))).toThrow(RevisionStudioUnsupported);
  });
});

describe("helpers", () => {
  const T = (...urls: string[]) => urls.map((mediaUrl, i) => ({ id: `t${i + 1}`, mediaUrl }));

  it("maps a target to the page of the same picture, and leaves out targets past the last page", () => {
    expect(slideByTarget(T("/uploads/a.png", "/uploads/b.png", "/uploads/c.png"), ["slide-1", "slide-2"], ["/uploads/a.png", "/uploads/b.png"])).toEqual({ t1: "slide-1", t2: "slide-2" });
    expect(slideByTarget([], ["slide-1"], ["/uploads/a.png"])).toEqual({});
  });

  it("leaves a comment unmapped when its picture was replaced, reordered or dropped", () => {
    const targets = T("/uploads/a.png", "/uploads/b.png", "/uploads/c.png");
    const slides = ["slide-1", "slide-2", "slide-3"];
    expect(slideByTarget(targets, slides, ["/uploads/a.png", "/uploads/NEW.png", "/uploads/c.png"])).toEqual({ t1: "slide-1", t3: "slide-3" }); // replaced
    expect(slideByTarget(targets, slides, ["/uploads/b.png", "/uploads/a.png", "/uploads/c.png"])).toEqual({ t3: "slide-3" }); // reordered
    expect(slideByTarget(targets, slides.slice(0, 2), ["/uploads/a.png", "/uploads/b.png"])).toEqual({ t1: "slide-1", t2: "slide-2" }); // fewer pictures
  });

  it("hashes the ordered addresses", () => {
    expect(mediaHash(["/uploads/a.png", "/uploads/b.png"])).toBe(mediaHash(["/uploads/a.png", "/uploads/b.png"]));
    expect(mediaHash(["/uploads/a.png", "/uploads/b.png"])).not.toBe(mediaHash(["/uploads/b.png", "/uploads/a.png"]));
  });

  it("compares URL lists exactly", () => {
    expect(sameUrls(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameUrls(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameUrls("a", ["a"])).toBe(false);
  });
});

// An in-memory stand-in for the four tables the clean-up touches: links, designs (instances and bases) and Canvas submissions.
type Link = { id: string; postJobId: string; instanceId: string; baseDesignId: string; createdByUserId: string };
function fakeDb(links: Link[], submitted: string[] = []) {
  const designs = new Map<string, { id: string; kind: string; archivedAt: Date | null }>();
  for (const l of links) {
    designs.set(l.instanceId, { id: l.instanceId, kind: "instance", archivedAt: null });
    designs.set(l.baseDesignId, { id: l.baseDesignId, kind: "template", archivedAt: null });
  }
  const rows = [...links];
  const hit = (l: Link, w: Record<string, unknown>): boolean => {
    if (Array.isArray(w.AND)) return (w.AND as Record<string, unknown>[]).every((x) => hit(l, x));
    if ("postJobId" in w) return (w.postJobId as { in: string[] }).in.includes(l.postJobId);
    if ("createdByUserId" in w) return l.createdByUserId === w.createdByUserId;
    if ("id" in w) { const f = w.id as { gt?: string; in?: string[] }; return f.in ? f.in.includes(l.id) : l.id > (f.gt as string); }
    return true;
  };
  const db = {
    revisionStudioLink: { findMany: async ({ where, take }: { where: Record<string, unknown>; take: number }) => rows.filter((l) => hit(l, where)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, take) },
    designSubmission: { findMany: async ({ where }: { where: { instanceId: { in: string[] } } }) => submitted.filter((i) => where.instanceId.in.includes(i)).map((instanceId) => ({ instanceId })) },
    design: {
      updateMany: async ({ where, data }: { where: { id: { in: string[] } }; data: { archivedAt: Date } }) => { for (const id of where.id.in) designs.get(id)!.archivedAt = data.archivedAt; return { count: where.id.in.length }; },
      deleteMany: async ({ where }: { where: { id: { in: string[] }; kind: string } }) => {
        for (const id of where.id.in) {
          const d = designs.get(id);
          if (!d || d.kind !== where.kind) continue;
          designs.delete(id);
          for (let i = rows.length - 1; i >= 0; i--) if (rows[i].instanceId === id || rows[i].baseDesignId === id) rows.splice(i, 1); // the link cascades
        }
        return { count: 0 };
      },
    },
  };
  return { db: db as never, designs, rows };
}
const link = (n: number, postJobId = `p${n}`): Link => ({ id: `l${n}`, postJobId, instanceId: `i${n}`, baseDesignId: `b${n}`, createdByUserId: "u1" });

describe("removeRevisionStudio", () => {
  it("deletes the hidden instance, its base and the link of the matching posts, and nothing of other posts", async () => {
    const f = fakeDb([link(1), link(2), link(3)]);
    expect([...(await deleteRevisionStudioForPosts(f.db, ["p1", "p2"]))]).toEqual([]);
    expect([...f.designs.keys()].sort()).toEqual(["b3", "i3"]);
    expect(f.rows.map((l) => l.id)).toEqual(["l3"]);
  });

  it("does nothing for no posts", async () => {
    const f = fakeDb([link(1)]);
    await deleteRevisionStudioForPosts(f.db, []);
    expect(f.rows).toHaveLength(1);
  });

  it("archives an instance a Canvas submission points at, keeps its link and base (the base stays hidden), and reports the post", async () => {
    const f = fakeDb([link(1), link(2)], ["i1"]);
    expect([...(await deleteRevisionStudioForPosts(f.db, ["p1", "p2"]))]).toEqual(["p1"]);
    expect(f.designs.get("i1")!.archivedAt).toBeInstanceOf(Date);
    expect(f.designs.has("b1")).toBe(true);
    expect(f.rows.map((l) => l.id)).toEqual(["l1"]);
    expect(f.designs.has("i2") || f.designs.has("b2")).toBe(false);
  });

  it("goes through every page of links (more than 500) without reading a kept link again", async () => {
    const f = fakeDb(Array.from({ length: 1201 }, (_, i) => link(i, "pp")).map((l, i) => ({ ...l, id: `l${String(i).padStart(5, "0")}` })), ["i0"]);
    expect([...(await removeRevisionStudio(f.db, { postJobId: { in: ["pp"] } }))]).toEqual(["pp"]);
    expect(f.rows).toHaveLength(1);
  });

  it("can match by person (the account deletion's own pages)", async () => {
    const f = fakeDb([link(1), { ...link(2), createdByUserId: "u2" }]);
    await removeRevisionStudio(f.db, { createdByUserId: "u1" });
    expect(f.rows.map((l) => l.id)).toEqual(["l2"]);
  });
});