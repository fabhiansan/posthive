"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "../context/AuthContext";
import { loginUrl } from "../lib/session";
import { SessionWatcher } from "./SessionWatcher";

export function AuthGuard({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  // Someone who was signed in here and no longer is (logout, session ended) logs in to the Dashboard
  const wasSignedIn = useRef(false);
  if (user) wasSignedIn.current = true;

  useEffect(() => {
    if (!loading && !user) {
      // Only a link opened while signed out (an e-mail link, an invite) comes back to its own page
      router.replace(wasSignedIn.current ? "/login" : loginUrl(pathname + window.location.search));
    }
  }, [user, loading, router, pathname]);

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="w-6 h-6 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
      </div>
    );
  }

  if (!user) return null;

  return (
    <>
      <SessionWatcher />
      {children}
    </>
  );
}
