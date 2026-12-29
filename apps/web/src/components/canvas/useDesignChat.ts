"use client";

import { useEffect, useRef, useState } from "react";
import { boundedMessages, chatErrorMessage, designChatProblem, requestDesignChat, responseUsage, type ChatScope, type DesignChatSuggestion } from "@/lib/designChat";
import { isAbortError, quotaUsage, type AiUsage } from "@/lib/generateDesign";

export type SuggestionStatus = "pending" | "applied" | "skipped";
export interface ChatSuggestion extends DesignChatSuggestion {
  status: SuggestionStatus;
}
export type ChatEntry = { id: number; role: "user"; content: string } | { id: number; role: "assistant"; content: string; suggestions: ChatSuggestion[] };

export interface ChatHost {
  instanceId: string;
  postId: string | null;
  /** What the next question is about (read when it is sent). */
  scope: ChatScope;
  /** Saves pending changes without changing anything; answers the version the server holds, or why not. */
  prepare(): Promise<{ ok: true; version: number; deck: unknown } | { ok: false; message: string }>;
  /** Applies these text changes to the design as ONE undoable step, all or none. */
  applyChanges(changes: DesignChatSuggestion[]): Promise<{ ok: true } | { ok: false; message: string }>;
  /** The usage the server answered (or null: read it again). */
  onUsage(usage: AiUsage | null): void;
}

export interface DesignChatState {
  /** The conversation of this Studio session (it lives with the editor, so another tab or view never loses it). */
  entries: ChatEntry[];
  /** The question being answered (shown while the AI works; it joins the conversation only once answered). */
  pending: string | null;
  /** Why the last question could not be answered. */
  error: string | null;
  /** Why the last Apply did not happen, per answer. Nothing was changed. */
  applyErrors: Readonly<Record<number, string>>;
  /** A suggestion is being put on the design. */
  applying: boolean;
  /** Asks the assistant; true once it answered. */
  send(text: string): Promise<boolean>;
  /** Applies one suggestion (by id) of an answer, or every pending one of it (no id), all or none. */
  apply(entryId: number, suggestionId?: string): Promise<void>;
  /** Leaves one suggestion unchanged and marks it skipped. */
  skip(entryId: number, suggestionId: string): void;
}

export function useDesignChat(host: ChatHost): DesignChatState {
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applyErrors, setApplyErrors] = useState<Record<number, string>>({});
  const [applying, setApplying] = useState(false);
  const hostRef = useRef(host);
  hostRef.current = host;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const lock = useRef(false);
  const applyLock = useRef(false);
  const run = useRef<{ controller: AbortController } | null>(null);
  const seq = useRef(0);

  // Leaving the editor cancels the wait (the server does not count it).
  useEffect(() => () => run.current?.controller.abort(), []);

  const send = async (raw: string): Promise<boolean> => {
    const h = hostRef.current;
    const text = raw.trim();
    if (lock.current || applyLock.current || text === "") return false;
    if (!h.postId) {
      setError("Open this design from a post to ask the assistant.");
      return false;
    }
    const controller = new AbortController();
    const mine = { controller };
    run.current = mine;
    lock.current = true;
    const live = () => run.current === mine;
    const scope = h.scope;
    const asked = entriesRef.current.map((e) => ({ role: e.role, content: e.content }));
    setPending(text);
    setError(null);
    try {
      const ready = await h.prepare();
      if (!live()) return false;
      if (!ready.ok) {
        setError(ready.message);
        return false;
      }
      const res = await requestDesignChat({ instanceId: h.instanceId, postId: h.postId, instanceVersion: ready.version, scope, messages: boundedMessages([...asked, { role: "user", content: text }]) }, controller.signal);
      if (!live()) return false;
      // One response is one request: the server's count after it (or, without it, read it again).
      hostRef.current.onUsage(responseUsage(res));
      const bad = designChatProblem(res, scope);
      if (bad) {
        setError(bad);
        return false;
      }
      const userId = ++seq.current;
      const answerId = ++seq.current;
      setEntries((list) => [
        ...list,
        { id: userId, role: "user", content: text },
        { id: answerId, role: "assistant", content: res.message, suggestions: res.suggestions.map((s) => ({ ...s, status: "pending" as const })) },
      ]);
      return true;
    } catch (err) {
      if (!live() || isAbortError(err)) return false;
      // A refusal for the quota carries the count; any other failure is not charged, so what the server holds is read again.
      hostRef.current.onUsage(quotaUsage(err));
      setError(chatErrorMessage(err));
      return false;
    } finally {
      if (live()) {
        run.current = null;
        lock.current = false;
        setPending(null);
      }
    }
  };

  const setStatus = (entryId: number, ids: Set<string>, status: SuggestionStatus) =>
    setEntries((list) => list.map((e) => (e.id === entryId && e.role === "assistant" ? { ...e, suggestions: e.suggestions.map((s) => (ids.has(s.id) && s.status === "pending" ? { ...s, status } : s)) } : e)));

  const apply = async (entryId: number, suggestionId?: string) => {
    if (applyLock.current) return;
    const entry = entriesRef.current.find((e) => e.id === entryId);
    if (!entry || entry.role !== "assistant") return;
    const chosen = entry.suggestions.filter((s) => s.status === "pending" && (suggestionId === undefined || s.id === suggestionId));
    if (chosen.length === 0) return;
    applyLock.current = true;
    setApplying(true);
    setApplyErrors(({ [entryId]: _old, ...rest }) => rest);
    try {
      const done = await hostRef.current.applyChanges(chosen.map(({ status: _status, ...s }) => s));
      if (done.ok) setStatus(entryId, new Set(chosen.map((s) => s.id)), "applied");
      else setApplyErrors((e) => ({ ...e, [entryId]: done.message }));
    } finally {
      applyLock.current = false;
      setApplying(false);
    }
  };

  const skip = (entryId: number, suggestionId: string) => {
    if (applyLock.current) return;
    setStatus(entryId, new Set([suggestionId]), "skipped");
  };

  return { entries, pending, error, applyErrors, applying, send, apply, skip };
}
