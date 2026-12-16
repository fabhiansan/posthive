"use client";

import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { useAuth } from "./AuthContext";
import { apiFetch } from "../lib/api";

export interface Workspace {
  id: string;
  name: string;
  plan: string;
  planStatus: string;
  trialEndsAt: string | null;
  memberCount: number;
  role: string; // owner | admin | designer | member
  isActive: boolean;
  createdAt: string;
  /** When the signed-in person joined this workspace. */
  joinedAt?: string;
  approvalRequired?: boolean;
  /** May post to every account group (an admin always). Marketing limited to some groups cannot manage accounts and groups. */
  allGroups?: boolean;
}

interface WorkspaceContextValue {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  loading: boolean;
  refresh: () => void;
  switchWorkspace: (id: string) => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue>({
  workspaces: [],
  activeWorkspace: null,
  loading: true,
  refresh: () => {},
  switchWorkspace: async () => {},
});

export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);

  // `quiet`: a refresh in the background keeps what the person has when it fails, instead of emptying the page
  const load = useCallback(async (quiet = false) => {
    if (!user) {
      setWorkspaces([]);
      setLoading(false);
      return;
    }
    try {
      const data = await apiFetch<{ workspaces: Workspace[] }>("/workspaces");
      setWorkspaces(data.workspaces ?? []);
    } catch {
      if (!quiet) setWorkspaces([]);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    load();
  }, [load]);

  // An admin can switch approval on or off while a Marketing tab stays open: that tab would keep the old rule (Schedule
  // Post instead of Send for Approval) until a reload. Coming back to the tab asks again, at most once a minute.
  useEffect(() => {
    if (!user) return;
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 60_000) return;
      last = Date.now();
      void load(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [user, load]);

  const activeWorkspace = workspaces.find((w) => w.isActive) ?? workspaces[0] ?? null;

  async function switchWorkspace(id: string) {
    await apiFetch(`/workspaces/switch/${id}`, { method: "PATCH" });
    // Hard reload — clears all workspace-scoped client state
    window.location.href = "/dashboard";
  }

  return (
    <WorkspaceContext.Provider value={{ workspaces, activeWorkspace, loading, refresh: () => void load(), switchWorkspace }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  return useContext(WorkspaceContext);
}
