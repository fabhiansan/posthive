import { useEffect } from "react";

const ORIGIN = "http://returnto.invalid";

/**
 * Only same-site absolute paths. Blocks open redirects and login loops.
 * Parses the value the way a browser does: it drops tabs and newlines inside a URL, so
 * "/\t/evil.com" becomes "//evil.com". Keep in sync with apps/api/src/lib/auth/returnTo.ts.
 */
export function safeReturnTo(value: string | null | undefined): string | null {
  if (!value || !value.startsWith("/")) return null;
  let path: string;
  try {
    const url = new URL(value, ORIGIN);
    if (url.origin !== ORIGIN) return null;
    path = url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
  if (/^\/(login|register)(\/|\?|#|$)/.test(path)) return null;
  return path;
}

export function loginUrl(returnTo?: string | null): string {
  const safe = safeReturnTo(returnTo);
  return safe ? `/login?returnTo=${encodeURIComponent(safe)}` : "/login";
}

// ── The page a person was on, kept in this browser ──────────────────────────
// A logout (or a sign-in that ended) and a new login must not send the person back to the Dashboard: the same account
// lands where it left. Only a same-site path is kept (never a token or form content), under the account's id, so
// another account on the same browser starts at the Dashboard.

const LAST_PAGE_KEY = "ph_last_page";

/** Pages whose address carries a one-time flow (the OAuth approval of the Claude connector): never a place to come back to. */
const NOT_REMEMBERED = /^\/mcp-connect(\/|\?|#|$)/;

export function rememberLastPage(userId: string, path: string): void {
  const safe = safeReturnTo(path);
  if (!safe || NOT_REMEMBERED.test(safe)) return;
  try {
    localStorage.setItem(LAST_PAGE_KEY, JSON.stringify({ userId, path: safe }));
  } catch { /* storage full or blocked: the person simply lands on the Dashboard */ }
}

/** Where this account was last, or null (another account, nothing kept, or an unsafe value). */
export function lastPageOf(userId: string): string | null {
  try {
    const kept = JSON.parse(localStorage.getItem(LAST_PAGE_KEY) ?? "null") as { userId?: unknown; path?: unknown } | null;
    return kept && kept.userId === userId && typeof kept.path === "string" ? safeReturnTo(kept.path) : null;
  } catch {
    return null;
  }
}

// ── Unsaved-changes registry ────────────────────────────────────────────────
// Pages with in-progress forms register here so a session expiry can warn
// instead of silently throwing the user to /login.

const dirtyKeys = new Set<string>();

export function setDirty(key: string, dirty: boolean): void {
  if (dirty) dirtyKeys.add(key);
  else dirtyKeys.delete(key);
}

export function hasUnsavedChanges(): boolean {
  return dirtyKeys.size > 0;
}

export function resetDirtyForTests(): void {
  dirtyKeys.clear();
}

export function useUnsavedChanges(key: string, dirty: boolean): void {
  useEffect(() => {
    setDirty(key, dirty);
    return () => setDirty(key, false);
  }, [key, dirty]);
}

// ── Sign-out events ─────────────────────────────────────────────────────────
// The server ended the session (its 7-day cap, or it was revoked): the shell goes to /login, or asks first when a form
// has unsaved changes.

type Listener = () => void;
const listeners = new Set<Listener>();

export function onSessionExpired(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function notifySessionExpired(): void {
  listeners.forEach((fn) => fn());
}
