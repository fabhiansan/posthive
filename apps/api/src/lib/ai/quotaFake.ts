import type { QuotaDb } from "./quota.js";

type Row = { used: number; reserved: number };
type Held = { workspaceId: string; period: string; expiresAt: Date };

/**
 * An in-memory stand-in for what lib/ai/quota.ts uses of Prisma, for tests (the real SQL runs in quotaDb.test.ts). A "transaction" runs one at
 * a time (the AiUsage row lock) and is rolled back if a statement throws.
 */
export function createQuotaFake(limit = 200) {
  const state = {
    limit,
    rows: new Map<string, Row>(),
    reservations: new Map<string, Held>(),
    statements: [] as string[],
    failOn: null as string | null,
  };
  const key = (ws: unknown, period: unknown) => `${ws}|${period}`;
  const count = (ws: unknown, period: unknown) => [...state.reservations.values()].filter((r) => r.workspaceId === ws && r.period === period).length;
  const name = (strings: TemplateStringsArray) => {
    const n = /ai-quota:(\w+)/.exec(strings[0]!)?.[1] ?? "";
    state.statements.push(n);
    if (state.failOn === n) throw new Error(`fake ${n} failure`);
    return n;
  };
  // Parameters by position, as quota.ts binds them: (ws, period) first for the lock and the recounts, (id, ws, period) for the deletes.
  const db = {
    workspace: {
      findUnique: async ({ where, select }: { where: { id: string }; select: { aiUsage: { where: { period: string } } } }) => {
        const row = state.rows.get(key(where.id, select.aiUsage.where.period));
        return { aiMonthlyRequestLimit: state.limit, aiUsage: row ? [{ used: row.used }] : [] };
      },
    },
    $queryRaw: async (strings: TemplateStringsArray, ...v: unknown[]) => {
      if (name(strings) !== "lock") throw new Error("unknown query");
      return state.rows.has(key(v[0], v[1])) ? [{ id: "row" }] : [];
    },
    $executeRaw: async (strings: TemplateStringsArray, ...v: unknown[]) => {
      const n = name(strings);
      if (n === "ensure") {
        const k = key(v[1], v[2]);
        if (!state.rows.has(k)) state.rows.set(k, { used: 0, reserved: 0 });
        return 1;
      }
      if (n === "reclaim") {
        let deleted = 0;
        for (const [id, r] of state.reservations) {
          if (r.workspaceId === v[0] && r.period === v[1] && r.expiresAt.getTime() <= (v[2] as Date).getTime()) {
            state.reservations.delete(id);
            deleted += 1;
          }
        }
        return deleted;
      }
      if (n === "hold") {
        if (state.reservations.has(v[0] as string)) throw new Error("duplicate reservation id");
        state.reservations.set(v[0] as string, { workspaceId: v[1] as string, period: v[2] as string, expiresAt: v[3] as Date });
        return 1;
      }
      if (n === "settle" || n === "release") {
        const held = state.reservations.get(v[0] as string);
        if (!held || held.workspaceId !== v[1] || held.period !== v[2]) return 0;
        state.reservations.delete(v[0] as string);
        return 1;
      }
      const r = state.rows.get(key(n === "reserve" ? v[1] : v[0], n === "reserve" ? v[2] : v[1]));
      if (!r) return 0;
      if (n === "reserve") {
        if (r.used + r.reserved >= state.limit) return 0;
        r.reserved += 1;
      } else if (n === "sync" || n === "recount") {
        r.reserved = count(v[0], v[1]);
      } else if (n === "charge") {
        r.used += 1;
        r.reserved = count(v[0], v[1]);
      } else throw new Error(`unknown statement ${n}`);
      return 1;
    },
    $transaction: (() => {
      let tail: Promise<unknown> = Promise.resolve();
      return (fn: (tx: unknown) => Promise<unknown>) => {
        const run = tail.then(async () => {
          const rows = new Map([...state.rows].map(([k, r]) => [k, { ...r }]));
          const held = new Map(state.reservations);
          try {
            return await fn(db);
          } catch (err) {
            state.rows.clear();
            rows.forEach((r, k) => state.rows.set(k, r));
            state.reservations.clear();
            held.forEach((r, k) => state.reservations.set(k, r));
            throw err;
          }
        });
        tail = run.catch(() => {});
        return run;
      };
    })(),
  };
  return {
    db: db as unknown as QuotaDb,
    state,
    row: (ws: string, period: string) => state.rows.get(key(ws, period)),
    held: (ws: string, period: string) => [...state.reservations.entries()].filter(([, r]) => r.workspaceId === ws && r.period === period),
  };
}
