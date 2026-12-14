"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Modal } from "./Modal";
import { hasUnsavedChanges, loginUrl, onSessionExpired, rememberLastPage } from "../lib/session";
import { useAuth } from "../context/AuthContext";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

/**
 * Mounted once inside AuthGuard. Does two things:
 *  1. Remembers the page the person is on (per account, in this browser), so a new login lands there and not on the Dashboard.
 *  2. When the server ends the session (its 7-day cap, or it was revoked): redirects to /login (with returnTo), or, if a
 *     form has unsaved changes, asks first so nothing is lost silently.
 * There is no idle timeout: someone who stops typing is not signed out.
 */
export function SessionWatcher() {
  const router = useRouter();
  const pathname = usePathname();
  const { user } = useAuth();
  const [pending, setPending] = useState(false);
  const redirected = useRef(false);

  const userId = user?.id;
  useEffect(() => {
    if (userId) rememberLastPage(userId, pathname + window.location.search);
  }, [userId, pathname]);

  const goToLogin = useCallback(() => {
    if (redirected.current) return;
    redirected.current = true;
    router.replace(loginUrl(pathname + window.location.search));
  }, [router, pathname]);

  const handleExpired = useCallback(() => {
    if (hasUnsavedChanges()) setPending(true);
    else goToLogin();
  }, [goToLogin]);

  useEffect(() => onSessionExpired(handleExpired), [handleExpired]);

  // Cookies are shared between tabs: once the user logged in elsewhere, close the dialog
  // and let them save here.
  useEffect(() => {
    if (!pending) return;
    const check = async () => {
      try {
        const r = await fetch(`${API_BASE}/auth/session`, { credentials: "include" });
        if (r.ok) setPending(false);
      } catch { /* still offline or signed out: keep the dialog */ }
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [pending]);

  return (
    <Modal open={pending} onClose={() => {}} maxWidth={440}>
      <div className="p-6" role="alertdialog" aria-labelledby="signed-out-title" aria-describedby="signed-out-desc">
        <h2 id="signed-out-title" className="mb-1 type-head-sb-5 text-fg">You were signed out</h2>
        <p id="signed-out-desc" className="mb-5 type-body-r-s text-muted">
          You have unsaved changes on this page. Log in again in a new tab, then come back here and save.
          Choosing &quot;Log in now&quot; discards them.
        </p>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" className="btn-secondary" onClick={goToLogin}>
            Log in now
          </button>
          <button type="button" className="btn-primary" onClick={() => window.open(loginUrl(null), "_blank")}>
            Log in in a new tab
          </button>
        </div>
      </div>
    </Modal>
  );
}
