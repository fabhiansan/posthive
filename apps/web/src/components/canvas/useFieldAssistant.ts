"use client";

import { useEffect, useRef, useState } from "react";
import { canvasProblem } from "@/lib/canvas";
import { designFieldProblem, fieldErrorMessage, isQuickAction, requestDesignField, type FieldAction } from "@/lib/designField";
import { isAbortError, isAiUsage, quotaUsage, type AiUsage } from "@/lib/generateDesign";

/** The selected field of the active slide, as the editor reads it now. Only a layer the design team opened to Marketing is ever one. */
export interface FieldTarget {
  /** `slide:nodeId`: another key is another field. */
  key: string;
  /** 1-based. */
  slide: number;
  nodeId: string;
  kind: "text" | "image";
  /** field_headline / field_body / field_desc / field_photo, else the layer's name. */
  label: string;
  /** The text the layer shows now (text fields). */
  text: string;
  /** The layer's own `maxChars` (text fields), or null. */
  limit: number | null;
  /** The saved Copywriting says exactly this text for this layer (so "as written"). */
  asWritten: boolean;
  /** The asset a photo layer shows now. */
  assetId: string | null;
}

export interface FieldHost {
  instanceId: string;
  postId: string | null;
  target: FieldTarget | null;
  /** The deck right now (read after an await, where a value captured in a render is old). */
  currentDeck(): unknown;
  /** Saves pending changes without changing anything; answers the version the server holds, or why not. */
  prepare(): Promise<{ ok: true; version: number; deck: unknown } | { ok: false; message: string }>;
  /** Replaces the selected layer's text: ONE history step, nothing else of the layer changes. */
  applyText(text: string): { ok: true } | { ok: false; message: string };
  /** Makes one of the post's photos a Canvas image the stage can draw; answers its asset id. */
  loadPhoto(supportingUrl: string): Promise<string>;
  /** Puts the photo on the selected photo layer: ONE history step, only its asset, fit and focal point change. */
  applyPhoto(assetId: string): { ok: true } | { ok: false; message: string };
  /** The usage the server answered (or null: read it again). */
  onUsage(usage: AiUsage | null): void;
}

export interface FieldAlternatives {
  action: FieldAction;
  items: string[];
}

export interface FieldAssistantState {
  target: FieldTarget | null;
  /** The action in flight (text) or the photo's address being put on the layer; null when idle. */
  busy: FieldAction | "photo" | null;
  photoUrl: string | null;
  error: string | null;
  notice: string | null;
  /** The answers still waiting for a Use (only while they are for the field and text they were made for). */
  alternatives: FieldAlternatives | null;
  /** Asks the AI for the selected field; a quick change applies its one answer at once, the others wait for Use. */
  run(action: FieldAction, instruction?: string): Promise<boolean>;
  /** Applies one of the alternatives to the selected field only. */
  use(index: number): void;
  /** Puts one of the post's photos (by its stored address) on the selected photo field. No AI request. */
  pickPhoto(supportingUrl: string): Promise<void>;
}

export function useFieldAssistant(host: FieldHost): FieldAssistantState {
  const [busy, setBusy] = useState<FieldAssistantState["busy"]>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState<(FieldAlternatives & { key: string; fromText: string }) | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;
  const lock = useRef(false);
  const run = useRef<{ controller: AbortController } | null>(null);
  const target = host.target;

  // Another field (or none): the request still running is stopped (the server does not count it) and nothing of the old field is shown.
  const key = target?.key ?? null;
  useEffect(() => {
    run.current?.controller.abort();
    run.current = null;
    lock.current = false;
    setBusy(null);
    setPhotoUrl(null);
    setError(null);
    setNotice(null);
    setSaved(null);
  }, [key]);
  // Leaving the editor cancels the wait.
  useEffect(() => () => run.current?.controller.abort(), []);

  /** True while `t` is still the selected field and (for text) still shows the text the request was made for. */
  const same = (t: FieldTarget) => {
    const now = hostRef.current.target;
    return now !== null && now.key === t.key && now.text === t.text && now.assetId === t.assetId;
  };

  const runAction = async (action: FieldAction, instruction?: string): Promise<boolean> => {
    const h = hostRef.current;
    const t = h.target;
    if (lock.current || !t || t.kind !== "text") return false;
    if (!h.postId) {
      setError("Open this design from a post to use the AI on a field.");
      return false;
    }
    const controller = new AbortController();
    const mine = { controller };
    run.current = mine;
    lock.current = true;
    const live = () => run.current === mine;
    setBusy(action);
    setError(null);
    setNotice(null);
    setSaved(null);
    try {
      const ready = await h.prepare();
      if (!live()) return false;
      if (!ready.ok) {
        setError(ready.message);
        return false;
      }
      const body = { instanceId: h.instanceId, postId: h.postId, instanceVersion: ready.version, slide: t.slide, nodeId: t.nodeId, action, fromText: t.text, ...(action === "custom" ? { instruction: instruction?.trim() ?? "" } : {}) };
      const res = await requestDesignField(body, controller.signal);
      if (!live()) return false; // another field was selected (or the editor closed) while the AI worked: the answer is dropped
      // One response is one request: the server's count after it (or, without it, read it again).
      hostRef.current.onUsage(isAiUsage(res?.usage) ? res.usage : null);
      const bad = designFieldProblem(res, body);
      if (bad) {
        setError(bad);
        return false;
      }
      // What the AI worked from must still be what the field shows, and the design must not have moved meanwhile.
      if (!same(t) || hostRef.current.currentDeck() !== ready.deck) {
        setError("The field changed while the AI was working. Try again.");
        return false;
      }
      if (isQuickAction(action)) {
        const done = hostRef.current.applyText(res.results[0]);
        if (!done.ok) {
          setError(done.message);
          return false;
        }
        setNotice(`${t.label} was changed. Undo brings the old text back.`);
        return true;
      }
      setSaved({ action, items: res.results, key: t.key, fromText: t.text });
      return true;
    } catch (err) {
      if (!live() || isAbortError(err)) return false;
      // A refusal for the quota carries the count; any other failure is not charged, so what the server holds is read again.
      hostRef.current.onUsage(quotaUsage(err));
      setError(fieldErrorMessage(err));
      return false;
    } finally {
      if (live()) {
        run.current = null;
        lock.current = false;
        setBusy(null);
      }
    }
  };

  const use = (index: number) => {
    const t = hostRef.current.target;
    if (lock.current || !t || !saved || saved.key !== t.key || saved.fromText !== t.text) return;
    const text = saved.items[index];
    if (text === undefined) return;
    const done = hostRef.current.applyText(text);
    if (!done.ok) return setError(done.message);
    setError(null);
    setSaved(null);
    setNotice(`${t.label} was changed. Undo brings the old text back.`);
  };

  const pickPhoto = async (supportingUrl: string) => {
    const h = hostRef.current;
    const t = h.target;
    if (lock.current || !t || t.kind !== "image" || !h.postId) return;
    const controller = new AbortController();
    const mine = { controller };
    run.current = mine;
    lock.current = true;
    const live = () => run.current === mine;
    setBusy("photo");
    setPhotoUrl(supportingUrl);
    setError(null);
    setNotice(null);
    try {
      const assetId = await h.loadPhoto(supportingUrl);
      if (!live()) return;
      if (!same(t)) {
        setError("The photo field changed while the photo was being prepared. Try again.");
        return;
      }
      const done = hostRef.current.applyPhoto(assetId);
      if (!done.ok) return setError(done.message);
      setNotice("Photo replaced. Undo brings the old one back.");
    } catch (err) {
      if (live()) setError(canvasProblem(err, "The photo could not be used. Try again."));
    } finally {
      if (live()) {
        run.current = null;
        lock.current = false;
        setBusy(null);
        setPhotoUrl(null);
      }
    }
  };

  const alternatives = saved && target && saved.key === target.key && saved.fromText === target.text ? { action: saved.action, items: saved.items } : null;
  return { target, busy, photoUrl, error, notice, alternatives, run: runAction, use, pickPhoto };
}
