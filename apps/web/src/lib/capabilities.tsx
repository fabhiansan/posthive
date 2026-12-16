"use client";

// The tab's view of the API's capabilities (F4.3): /health is polled (public, no auth) so an old tab learns that a
// new version has rolled out and offers Reload instead of failing later. Nothing here reloads or flips the UI on
// its own: the editor keeps the capabilities of the FIRST successful answer for the whole session (until reload);
// a failed or not-yet-made first answer leaves them optimistic, because the API's own gates are the authority.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { API_BASE } from "./api";

export const HEALTH_POLL_MS = 60_000;

/** What `GET /health` answers (public route; a failed request is only a poll that missed). */
export interface Health {
  ok: boolean;
  build: string | null;
  paintWrite: boolean;
  deckWrite: boolean;
  /** Whether the server has the LinkedIn profile app / Company Pages app set up (an old API leaves them out). */
  linkedinPersonal?: boolean;
  linkedinPages?: boolean;
}

/** What the UI runs on. */
export interface Capabilities {
  paintWrite: boolean;
  deckWrite: boolean;
  linkedinPersonal: boolean;
  linkedinPages: boolean;
}

export const OPTIMISTIC: Capabilities = { paintWrite: true, deckWrite: true, linkedinPersonal: true, linkedinPages: true };

/** The tab is behind only when the server reports a different, non-empty build id. */
export function buildMismatch(serverBuild: string | null | undefined, localBuild: string | undefined): boolean {
  return Boolean(serverBuild && localBuild && serverBuild !== localBuild);
}

/** Why the reload banner must show, or null for none: a behind tab first, then a paint capability that changed since this tab loaded. */
export function bannerReason(initial: Capabilities | null, latest: Health | null, localBuild: string | undefined): "build" | "paint-on" | "paint-off" | null {
  if (!latest) return null;
  if (buildMismatch(latest.build, localBuild)) return "build";
  // With no successful answer yet the capabilities are optimistic and there is no "initial load" to compare against.
  if (initial && latest.paintWrite !== initial.paintWrite) return latest.paintWrite ? "paint-on" : "paint-off";
  return null;
}

const CapabilitiesCtx = createContext<Capabilities | null>(null);

/** The capabilities this tab runs on (optimistic until the first /health answer). */
export function useCapabilities(): Capabilities {
  return useContext(CapabilitiesCtx) ?? OPTIMISTIC;
}

const WatchCtx = createContext<{ initial: Capabilities | null; latest: Health | null }>({ initial: null, latest: null });

/** The provider's live view: the frozen capabilities and the newest health answer (null until one arrives). */
export const useHealthWatch = () => useContext(WatchCtx);

export function CapabilitiesProvider({ children }: { children: ReactNode }) {
  const [initial, setInitial] = useState<Capabilities | null>(null);
  const [latest, setLatest] = useState<Health | null>(null);

  useEffect(() => {
    let live = true;
    const poll = () => {
      if (document.visibilityState !== "visible") return; // never a request for a tab nobody sees
      fetch(`${API_BASE}/health`, { cache: "no-store" })
        .then((r) => (r.ok ? (r.json() as Promise<Health>) : Promise.reject(new Error(String(r.status)))))
        .then((h) => {
          if (!live) return;
          setLatest(h);
          setInitial((c) => c ?? { paintWrite: !!h.paintWrite, deckWrite: !!h.deckWrite, linkedinPersonal: h.linkedinPersonal ?? true, linkedinPages: h.linkedinPages ?? true });
        })
        .catch(() => {}); // a failed poll changes nothing: the API gate is the authority
    };
    poll();
    const timer = setInterval(poll, HEALTH_POLL_MS);
    const onVisible = () => document.visibilityState === "visible" && poll();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return (
    <WatchCtx.Provider value={{ initial, latest }}>
      <CapabilitiesCtx.Provider value={initial}>{children}</CapabilitiesCtx.Provider>
    </WatchCtx.Provider>
  );
}
