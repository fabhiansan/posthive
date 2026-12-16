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
