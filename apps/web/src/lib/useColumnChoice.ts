"use client";

import { useCallback, useState } from "react";
import { DEFAULT_COLUMNS, sanitizeColumns, type ColumnKey } from "./analytics-posts";

const KEY = (userId: string, workspaceId: string) => `lilt.analytics.columns.${userId}.${workspaceId}`;

function read(key: string): readonly ColumnKey[] {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? sanitizeColumns(JSON.parse(raw)) : DEFAULT_COLUMNS;
  } catch {
    return DEFAULT_COLUMNS; // storage blocked, or not JSON: the default, never a crash
  }
}

/**
 * The columns the person chose for the Posts table, kept in this browser for this person and this workspace. `save` writes a choice
 * (after making it safe); `reset` goes back to the design's default and forgets the stored one. A browser that refuses storage still
 * works for the visit.
 */
export function useColumnChoice(userId: string, workspaceId: string): { columns: readonly ColumnKey[]; save: (next: readonly ColumnKey[]) => void; reset: () => void } {
  const key = KEY(userId, workspaceId);
  const [state, setState] = useState<{ key: string; columns: readonly ColumnKey[] }>(() => ({ key, columns: typeof window === "undefined" ? DEFAULT_COLUMNS : read(key) }));
  // another person or workspace: read its own choice (derived during render, not in an effect, so there is no frame with the old one)
  const columns = state.key === key ? state.columns : read(key);
  if (state.key !== key) setState({ key, columns });

  const save = useCallback((next: readonly ColumnKey[]) => {
    const safe = sanitizeColumns(next);
    setState({ key, columns: safe });
    try { window.localStorage.setItem(key, JSON.stringify(safe)); } catch { /* the choice lasts for this visit only */ }
  }, [key]);
  const reset = useCallback(() => {
    setState({ key, columns: DEFAULT_COLUMNS });
    try { window.localStorage.removeItem(key); } catch { /* nothing stored to forget */ }
  }, [key]);
  return { columns, save, reset };
}
