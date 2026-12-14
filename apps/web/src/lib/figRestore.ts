import type { FigImportOpened } from "@/lib/canvas";

/**
 * What the Upload Template wizard keeps in sessionStorage so Studio's Back lands on Review with the same live import session.
 * `picked: null` is the pending marker (a convert is in flight or its answer was lost): it never counts as "unchanged".
 * Every call is guarded: storage may be blocked or full, and the page then only loses the restore.
 */
export interface FigRestoreBundle {
  designId: string;
  importId: string | null;
  opened: FigImportOpened;
  pageId: string | null;
  picked: string[] | null;
  version: number | null;
}

const key = (designId: string) => `posthive:fig-import-session:${designId}`;

function read(designId: string): FigRestoreBundle | null {
  try {
    const raw = sessionStorage.getItem(key(designId));
    if (!raw) return null;
    const b = JSON.parse(raw) as Partial<FigRestoreBundle> | null;
    if (!b || b.designId !== designId || !b.opened || typeof b.opened !== "object") return null;
    return {
      designId,
      importId: typeof b.importId === "string" ? b.importId : null,
      opened: b.opened,
      pageId: typeof b.pageId === "string" ? b.pageId : null,
      picked: Array.isArray(b.picked) && b.picked.every((x) => typeof x === "string") ? b.picked : null,
      version: typeof b.version === "number" ? b.version : null,
    };
  } catch {
    return null;
  }
}

function write(bundle: FigRestoreBundle): void {
  try { sessionStorage.setItem(key(bundle.designId), JSON.stringify(bundle)); } catch { /* only the restore is lost */ }
}

function remove(designId: string): void {
  try { sessionStorage.removeItem(key(designId)); } catch { /* nothing to remove */ }
}

/** The server session is gone: forget its id, keep the design, the picks and the version. */
function clearSession(designId: string): void {
  const b = read(designId);
  if (b) write({ ...b, importId: null });
}

export const figRestore = { key, read, write, remove, clearSession };

/** The same frame ids, in any order. */
export function samePicked(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length || new Set(a).size !== a.length || new Set(b).size !== b.length) return false;
  const set = new Set(a);
  return b.every((x) => set.has(x));
}
