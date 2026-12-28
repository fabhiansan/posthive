// A stand-in for the review tables in route tests that replace Prisma (like fakeActivity.ts): an in-memory store with the few query shapes
// the review routes use, and a `$transaction` that really rolls back (it restores the rows it held when the callback throws), so a
// test can say "nothing changed" instead of "nothing was called".
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

function match(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (k === "AND") return (v as Row[]).every((w) => match(row, w));
    if (k === "OR") return (v as Row[]).some((w) => match(row, w));
    const x = row[k];
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if ("in" in v) return v.in.includes(x);
      if ("lt" in v) return x < v.lt;
      if ("not" in v) return x !== null && x !== undefined && x !== v.not;
    }
    return x === v;
  });
}

const sorted = (rows: Row[], orderBy?: Row) => {
  const [key, dir] = Object.entries(orderBy ?? {})[0] ?? [];
  return key ? [...rows].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (dir === "desc" ? -1 : 1)) : [...rows];
};

export const fakeReview = {
  posts: [] as Row[],
  subs: [] as Row[],
  targets: [] as Row[],
  comments: [] as Row[],
  /** the Admin's saved Design comment drafts (ReviewCommentDraft) */
  drafts: [] as Row[],
  users: [] as Row[],
  /** every write, in order: "post.update", "contentSubmission.updateMany", "reviewComment.createMany", ... */
  writes: [] as string[],
  /** make the comment insert fail (a database error after both status writes) */
  failComments: false,
  /** make the slide targets insert fail */
  failTargets: false,
  /** make the guarded post write find no row (someone answered a moment ago) */
  stalePost: false,
  seq: 0,
  reset() {
    Object.assign(fakeReview, { posts: [], subs: [], targets: [], comments: [], drafts: [], users: [], writes: [], failComments: false, failTargets: false, stalePost: false, seq: 0 });
  },
  tables() {
    const f = fakeReview;
    const withTarget = (t: Row) => ({
      ...t,
      comments: f.comments
        .filter((c) => c.targetId === t.id)
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    });
    return {
      postJob: {
        findFirst: async ({ where }: any) => f.posts.find((p) => match(p, where)) ?? null,
        findMany: async ({ where }: any) => f.posts.filter((p) => match(p, where)),
        update: async ({ where, data }: any) => {
          f.writes.push("post.update");
          const row = f.stalePost ? undefined : f.posts.find((p) => match(p, where));
          if (!row) throw Object.assign(new Error("No record was found for an update."), { code: "P2025" });
          Object.assign(row, data);
          return { ...row, targets: row.targets ?? [] };
        },
      },
      contentSubmission: {
        findFirst: async ({ where, orderBy }: any) => sorted(f.subs.filter((s) => match(s, where)), orderBy)[0] ?? null,
        findMany: async ({ where }: any) => f.subs.filter((s) => match(s, where)),
        count: async ({ where }: any) => f.subs.filter((s) => match(s, where)).length,
        updateMany: async ({ where, data }: any) => {
          f.writes.push("contentSubmission.updateMany");
          const rows = f.subs.filter((s) => match(s, where));
          // like Prisma, a key set to undefined is not written
          rows.forEach((r) => Object.assign(r, Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined))));
          return { count: rows.length };
        },
      },
      reviewSlideTarget: {
        findFirst: async ({ where }: any) => f.targets.find((t) => match(t, where)) ?? null,
        findMany: async ({ where, orderBy }: any) => sorted(f.targets.filter((t) => match(t, where)), orderBy).map(withTarget),
        count: async ({ where }: any) => f.targets.filter((t) => match(t, where)).length,
        createMany: async ({ data }: any) => {
          f.writes.push("reviewSlideTarget.createMany");
          if (f.failTargets) throw new Error("targets insert failed");
          const fresh = (data as Row[]).filter((d) => !f.targets.some((t) => t.submissionId === d.submissionId && t.position === d.position));
          fresh.forEach((d) => f.targets.push({ id: `tg-${++f.seq}`, posterUrl: null, width: null, height: null, ...d }));
          return { count: fresh.length };
        },
      },
      reviewComment: {
        createMany: async ({ data }: any) => {
          f.writes.push("reviewComment.createMany");
          if (f.failComments) throw new Error("insert failed");
          for (const d of data as Row[]) {
            f.comments.push({ id: `cm-${++f.seq}`, createdAt: new Date("2030-01-01T00:00:00Z"), categories: ["text_data", "design"], anchorX: null, anchorY: null, ...d });
          }
          return { count: (data as Row[]).length };
        },
      },
      reviewCommentDraft: {
        findMany: async ({ where, orderBy }: any) => [...f.drafts.filter((d) => match(d, where))].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || (a.id < b.id ? -1 : 1)),
        findFirst: async ({ where }: any) => f.drafts.find((d) => match(d, where)) ?? null,
        findFirstOrThrow: async ({ where }: any) => {
          const row = f.drafts.find((d) => match(d, where));
          if (!row) throw new Error("No ReviewCommentDraft found");
          return { ...row };
        },
        findUnique: async ({ where }: any) => {
          const k = where.submissionId_clientKey;
          return f.drafts.find((d) => d.submissionId === k.submissionId && d.clientKey === k.clientKey) ?? null;
        },
        count: async ({ where }: any) => f.drafts.filter((d) => match(d, where)).length,
        create: async ({ data }: any) => {
          f.writes.push("reviewCommentDraft.create");
          const now = new Date(`2030-01-01T00:00:${String(++f.seq % 60).padStart(2, "0")}Z`);
          const row = { id: `dr-${f.seq}`, anchorX: null, anchorY: null, version: 1, createdAt: now, updatedAt: now, ...data };
          f.drafts.push(row);
          return { ...row };
        },
        updateMany: async ({ where, data }: any) => {
          f.writes.push("reviewCommentDraft.updateMany");
          const rows = f.drafts.filter((d) => match(d, where));
          for (const r of rows) Object.assign(r, Object.fromEntries(Object.entries(data).filter(([k]) => k !== "version")), { version: r.version + 1 });
          return { count: rows.length };
        },
        deleteMany: async ({ where }: any) => {
          const keep = f.drafts.filter((d) => !match(d, where));
          const count = f.drafts.length - keep.length;
          if (count > 0) f.writes.push("reviewCommentDraft.deleteMany"); // an empty delete is not a write worth asserting
          f.drafts.splice(0, f.drafts.length, ...keep);
          return { count };
        },
      },
      $queryRaw: async () => [],      user: { findMany: async ({ where }: any) => f.users.filter((u) => match(u, where)) },
    };
  },
  /** Runs `fn` against the tables; a throw puts every row back as it was. */
  async transaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const f = fakeReview;
    const before = structuredClone({ posts: f.posts, subs: f.subs, targets: f.targets, comments: f.comments, drafts: f.drafts });
    try {
      return await fn(f.tables());
    } catch (err) {
      Object.assign(f, before);
      throw err;
    }
  },
};
