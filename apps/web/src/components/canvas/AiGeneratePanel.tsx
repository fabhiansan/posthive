"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CheckIcon, CircleAlertIcon, CopyIcon, ImageIcon, PencilIcon, RotateCwIcon, SparklesIcon, TypeIcon } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { useToast } from "@/components/Toast";
import { NativeSelect } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import {
  AI_LENGTHS, AI_TONES, AI_TYPES, cleanMarketing, IMAGE_ASPECTS, IMAGE_STYLES, PROMPT_MAX, aiErrorMessage, aiImageError, dataUrlToPngBlob, generateImage, generateText, isAbortError,
  type AiApplyResult, type AiCapture, type AiLength, type AiSuggestion, type MarketingAiContext, type AiTarget, type AiTargetCheck, type AiTone, type AiType,
  type ImageAspectRatio, type ImageStyle,
} from "@/lib/aiGenerate";
import { TONE } from "@/lib/tone";
import { cn } from "@/lib/cn";

/** What an editor gives the panel. Everything is read live, so the panel never holds a copy of the design. */
export interface AiEditorBridge {
  /** The selection, slide and post words as they are at this moment (called on Generate, Regenerate and Try again). */
  capture(): AiCapture;
  /** Whether a "layer" target can still be applied to (live, on every render). */
  checkTarget(target: AiTarget): AiTargetCheck;
  /** Replaces only the text of the target layer, as one undoable step. */
  onApplyToLayer(target: AiTarget, text: string): AiApplyResult;
  /** Adds a text layer on the slide that is on screen now, as one undoable step. */
  onAddTextLayer(target: AiTarget, text: string): AiApplyResult;
  /** Whether "Use as background" can work right now (live, on every render). Absent: the editor does not support it. */
  checkImageBackground?(): AiTargetCheck;
  /** Puts the PNG in as the design's background and saves it. Resolves `ok` only once the change is real (applied and saved). */
  onApplyImageBackground?(png: Blob): Promise<AiApplyResult>;
  /** Marketing's post words for an image request, read at the click. Only Marketing's editor has it; absent: the request carries no context. */
  imageContext?(): MarketingAiContext | undefined;
}

/** Used when a shell has no editor behind it: it can write a prompt but cannot place anything. */
export const NO_EDITOR: AiEditorBridge = {
  capture: () => ({ target: { mode: "new", slideId: "" }, context: {} }),
  checkTarget: () => ({ valid: true }),
  onApplyToLayer: () => ({ ok: false, message: "There is no design open to apply this to." }),
  onAddTextLayer: () => ({ ok: false, message: "There is no design open to add this to." }),
  checkImageBackground: () => ({ valid: false, reason: "There is no design open to apply this to." }),
  onApplyImageBackground: async () => ({ ok: false, message: "There is no design open to apply this to." }),
};

/** The Text side: the text typed, the three suggestions and the error. */
function useTextSession() {
  const [prompt, setPrompt] = useState("");
  const [type, setType] = useState<AiType>("headline");
  const [tone, setTone] = useState<AiTone>("professional");
  const [length, setLength] = useState<AiLength>("short");
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<AiSuggestion[]>([]);
  const [target, setTarget] = useState<AiTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const generate = useCallback(async (capture: AiCapture) => {
    const text = prompt.trim();
    if (busy.current || !text) return; // a second click while one request runs is ignored
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const list = await generateText({ prompt: text, type, tone, length, context: capture.context });
      if (!alive.current) return;
      setSuggestions(list);
      setTarget(capture.target);
      setAppliedId(null);
    } catch (err) {
      // The old suggestions (and the target they are bound to) stay; the settings are never touched.
      if (alive.current) setError(aiErrorMessage(err));
    } finally {
      busy.current = false;
      if (alive.current) setLoading(false);
    }
  }, [prompt, type, tone, length]);

  return { prompt, setPrompt, type, setType, tone, setTone, length, setLength, loading, suggestions, target, error, appliedId, setAppliedId, generate };
}

export interface ImageVariation {
  id: string;
  /** An object URL of `blob`, revoked by the session when the previews are replaced, cancelled or the shell unmounts. */
  url: string;
  blob: Blob;
  width: number;
  height: number;
}
export interface ImageProblem {
  /** "prompt": the prompt itself was refused (its own card); "other": anything else (same card, other words). */
  kind: "prompt" | "other";
  message: string;
}

/**
 * The Image side of the tab. Previews live in browser memory only (object URLs of PNG blobs); nothing is stored until a variation
 * is applied. Every request carries a token: a response or error that is no longer the newest request (superseded, cancelled, or
 * the shell unmounted) is dropped without touching state, and anything it already created is revoked.
 */
function useImageSession() {
  const [prompt, setPrompt] = useState("");
  const [style, setStyle] = useState<ImageStyle>("Photo");
  const [aspect, setAspect] = useState<ImageAspectRatio>("1:1");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<ImageVariation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<ImageProblem | null>(null);
  const [applying, setApplying] = useState(false);
  const token = useRef(0);
  const ctrl = useRef<AbortController | null>(null);
  const urls = useRef<string[]>([]);
  const applyBusy = useRef(false);
  const alive = useRef(true);

  const revoke = useCallback((list: string[] = urls.current) => {
    list.forEach((u) => URL.revokeObjectURL(u));
    if (list === urls.current) urls.current = [];
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      token.current++;
      ctrl.current?.abort();
      revoke();
    };
  }, [revoke]);

  /** `context` is read from the editor at each click (Generate, Regenerate, Try again), so it is never older than the form. */
  const generate = useCallback(async (context?: MarketingAiContext) => {
    const text = prompt.trim();
    if (!text || applyBusy.current) return;
    ctrl.current?.abort();
    const mine = ++token.current;
    const ac = new AbortController();
    ctrl.current = ac;
    revoke();
    setResults([]);
    setSelectedId(null);
    setError(null);
    setLoading(true);
    try {
      const previews = await generateImage({ prompt: text, style, aspectRatio: aspect, ...(context ? { context: { marketing: context } } : {}) }, ac.signal);
      if (mine !== token.current) return;
      const created: string[] = [];
      let items: ImageVariation[];
      try {
        items = previews.map((p, i) => {
          const blob = dataUrlToPngBlob(p.dataUrl);
          const url = URL.createObjectURL(blob);
          created.push(url);
          return { id: `v${mine}-${i}`, url, blob, width: p.width, height: p.height };
        });
      } catch {
        revoke(created);
        throw Object.assign(new Error("Could not read the previews"), { code: "AI_INVALID_RESPONSE" });
      }
      urls.current = created;
      setResults(items);
      setSelectedId(items[0].id);
    } catch (err) {
      if (mine !== token.current || isAbortError(err)) return;
      const e = aiImageError(err);
      setError({ kind: e.promptRejected ? "prompt" : "other", message: e.message });
    } finally {
      if (mine === token.current) {
        ctrl.current = null;
        setLoading(false);
      }
    }
  }, [prompt, style, aspect, revoke]);

  /** Stops the request in flight and goes back to an editable form: prompt, style and ratio stay; previews and errors go. */
  const cancel = useCallback(() => {
    token.current++;
    ctrl.current?.abort();
    ctrl.current = null;
    revoke();
    setLoading(false);
    setResults([]);
    setSelectedId(null);
    setError(null);
  }, [revoke]);

  /** Leaves the error card for the prompt: the error goes, prompt, style and ratio stay. */
  const editPrompt = useCallback(() => setError(null), []);

  /** Hands the selected variation (a PNG blob) to the editor. Never throws; the answer says whether the design changed. */
  const apply = useCallback(
    async (bridge: AiEditorBridge): Promise<AiApplyResult> => {
      const picked = results.find((r) => r.id === selectedId);
      if (!picked || applyBusy.current || !bridge.onApplyImageBackground) return { ok: false, message: "Couldn't update the background." };
      applyBusy.current = true;
      setApplying(true);
      try {
        return await bridge.onApplyImageBackground(picked.blob);
      } catch {
        return { ok: false, message: "Couldn't update the background. Try again." };
      } finally {
        applyBusy.current = false;
        if (alive.current) setApplying(false);
      }
    },
    [results, selectedId],
  );

  return { prompt, setPrompt, style, setStyle, aspect, setAspect, loading, results, selectedId, setSelectedId, error, applying, generate, cancel, editPrompt, apply };
}

/** Everything the tab remembers; the shell owns one. `mode` and the Image state survive tab switches and the sheet closing. */
export function useAiGenerateSession() {
  const text = useTextSession();
  const [mode, setMode] = useState<"text" | "image">("text");
  const image = useImageSession();
  return { ...text, mode, setMode, image };
}
export type AiGenerateSession = ReturnType<typeof useAiGenerateSession>;

const MODE = "inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 type-body-sb-s transition-colors";

export function AiGeneratePanel({ session, bridge = NO_EDITOR }: { session?: AiGenerateSession; bridge?: AiEditorBridge }) {
  const own = useAiGenerateSession();
  const s = session ?? own;
  const toast = useToast();
  const uid = useId();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const { loading, suggestions, target, error, appliedId } = s;
  const locked = s.image.loading; // the mode switch waits while images are being made

  const run = () => void s.generate(bridge.capture());
  const check: AiTargetCheck = target?.mode === "layer" ? bridge.checkTarget(target) : { valid: true };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copied");
    } catch {
      toast.error("Couldn't copy. Select the text and copy it yourself.");
    }
  };

  const place = (suggestion: AiSuggestion, mode: "layer" | "new") => {
    if (!target) return;
    // Revalidated at the click: the editor may have changed since the last render.
    const result = mode === "layer" ? bridge.onApplyToLayer(target, suggestion.text) : bridge.onAddTextLayer(target, suggestion.text);
    if (!result.ok) return void toast.error(result.message);
    s.setAppliedId(suggestion.id);
    toast.success(result.message ?? (mode === "layer" ? `${target.layerName || "Text layer"} updated` : "Text layer added"));
  };

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4", s.mode === "image" && "gap-3")} aria-busy={s.mode === "image" ? s.image.loading : loading}>
      <div role="group" aria-label="Generate" className="flex rounded-full border border-border bg-bg p-1">
        {(["text", "image"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={s.mode === m}
            disabled={locked}
            className={cn(MODE, s.mode === m ? "bg-surface text-fg shadow-sm" : "text-muted", locked && "cursor-not-allowed opacity-70")}
            onClick={() => s.setMode(m)}
          >
            {m === "text" ? <TypeIcon aria-hidden className="size-4" /> : <ImageIcon aria-hidden className="size-4" />}
            {m === "text" ? "Text" : "Image"}
          </button>
        ))}
      </div>

      {s.mode === "image" ? (
        <ImagePane s={s.image} bridge={bridge} />
      ) : (
      <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${uid}-prompt`} className="type-body-sb-s text-fg">What should it say?</label>
        <textarea
          id={`${uid}-prompt`}
          ref={promptRef}
          rows={4}
          maxLength={PROMPT_MAX}
          value={s.prompt}
          placeholder="e.g. A friendly headline for our spring sale"
          className="field resize-none"
          onChange={(e) => s.setPrompt(e.target.value)}
        />
        <p className="text-right type-body-r-xs text-muted">{s.prompt.length} / {PROMPT_MAX}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <span id={`${uid}-type`} className="type-body-sb-s text-fg">Type</span>
        <div role="group" aria-labelledby={`${uid}-type`} className="flex flex-wrap gap-1.5">
          {AI_TYPES.map((t) => (
            <button key={t.value} type="button" aria-pressed={s.type === t.value} className={cn("chip", s.type === t.value && "chip-active")} onClick={() => s.setType(t.value)}>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`${uid}-tone`} className="type-body-sb-s text-fg">Tone</label>
          <NativeSelect id={`${uid}-tone`} value={s.tone} onChange={(e) => s.setTone(e.target.value as AiTone)}>
            {AI_TONES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </NativeSelect>
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={`${uid}-length`} className="type-body-sb-s text-fg">Length</label>
          <NativeSelect id={`${uid}-length`} value={s.length} onChange={(e) => s.setLength(e.target.value as AiLength)}>
            {AI_LENGTHS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </NativeSelect>
        </div>
      </div>

      <button type="button" className="btn-primary w-full" disabled={loading || !s.prompt.trim()} aria-busy={loading} onClick={run}>
        {loading ? <><Spinner size="sm" label="Generating" /> Generating…</> : <><SparklesIcon className="size-4" /> Generate text</>}
      </button>

      {error && (
        <div role="alert" className={cn("flex flex-col gap-3 rounded-xl border p-3", TONE.danger)}>
          <div className="flex items-start gap-2">
            <CircleAlertIcon className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0">
              <p className="type-body-sb-s">Couldn&apos;t generate text</p>
              <p className="type-body-r-s">{error}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary px-3 py-1.5" disabled={loading} onClick={run}>
              <RotateCwIcon className="size-4" /> Try again
            </button>
            <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => promptRef.current?.focus()}>
              <PencilIcon className="size-4" /> Edit prompt
            </button>
          </div>
        </div>
      )}

      {suggestions.length > 0 && (
        <section aria-label="Suggestions" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="type-body-sb-s text-fg">{suggestions.length} suggestions</h3>
            <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 type-body-sb-s text-muted transition-colors hover:bg-neutral-100 hover:text-fg disabled:pointer-events-none disabled:opacity-50" disabled={loading} onClick={run}>
              <RotateCwIcon className="size-4" /> Regenerate
            </button>
          </div>
          {target?.mode === "layer" && !check.valid && (
            <p role="status" className={cn("rounded-xl border px-3 py-2 type-body-r-xs", TONE.warning)}>
              {check.reason ?? "The layer this was written for can't be changed any more."} You can still add it as a new text layer.
            </p>
          )}
          <ul className="flex flex-col gap-2">
            {suggestions.map((sg, i) => {
              const applied = appliedId === sg.id;
              const layerMode = target?.mode === "layer";
              return (
                <li key={sg.id} data-applied={applied || undefined} className={cn("flex flex-col gap-2 rounded-xl border p-3", applied ? "border-brand-400 bg-brand-100" : "border-border bg-surface")}>
                  <p className="whitespace-pre-wrap break-words type-body-r-s text-fg">{sg.text}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="type-body-sb-xs text-muted">Option {i + 1}</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-label={`Copy option ${i + 1}`}
                        title="Copy"
                        className="inline-flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-neutral-100 hover:text-fg"
                        onClick={() => void copy(sg.text)}
                      >
                        <CopyIcon className="size-4" />
                      </button>
                      {applied ? (
                        <button type="button" disabled className="btn-secondary px-3 py-1.5"><CheckIcon className="size-4" /> Applied</button>
                      ) : (
                        <>
                          {layerMode ? (
                            <button type="button" disabled={!check.valid} className="btn-secondary border-brand-300 bg-brand-100 px-3 py-1.5 text-brand-800 hover:bg-brand-100" onClick={() => place(sg, "layer")}>
                              <CheckIcon className="size-4" /> Apply to layer
                            </button>
                          ) : null}
                          {(!layerMode || !check.valid) && (
                            <button type="button" className={cn("btn-secondary px-3 py-1.5", !layerMode && "border-brand-300 bg-brand-100 text-brand-800 hover:bg-brand-100")} onClick={() => place(sg, "new")}>
                              <CheckIcon className="size-4" /> Add as text layer
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <p className="mt-auto type-body-r-xs text-muted">AI-generated copy can contain mistakes. Review before publishing.</p>
      </>
      )}
    </div>
  );
}

const SEGMENT_LABEL = "type-body-r-xs text-muted";
/** The Image tab's pill chips (taller than the shared `chip`; utilities win over the component class). */
const PILL = "h-9 justify-center rounded-full px-3";
const PILL_OFF = "type-body-r-xs";
const PILL_ON = "border-brand-400 ring-1 ring-brand-400 type-body-sb-xs";
const SMALL_LINK = "inline-flex items-center gap-1 rounded-lg px-2 py-1 type-body-r-xs text-muted transition-colors hover:bg-neutral-100 hover:text-fg";

/** The Image tab: describe, pick a style and ratio, get four variations, choose one as the background. */
function ImagePane({ s, bridge }: { s: AiGenerateSession["image"]; bridge: AiEditorBridge }) {
  const uid = useId();
  const toast = useToast();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const { loading, results, error, applying } = s;
  const hasResults = results.length > 0;
  const check: AiTargetCheck = bridge.checkImageBackground?.() ?? { valid: false, reason: "Replacing the background isn't available here." };
  const canApply = hasResults && !loading && !applying && check.valid && s.selectedId !== null;
  const note = hasResults && !check.valid ? (check.reason ?? "This design's background can't be replaced.") : null;
  const retry = () => void s.generate(cleanMarketing(bridge.imageContext?.()));

  const useAsBackground = async () => {
    const result = await s.apply(bridge);
    // The "Background updated" confirmation is the editor's: it shows over the canvas once the change is confirmed.
    if (!result.ok) toast.error(result.message);
  };

  return (
    <div className="flex flex-1 flex-col gap-3" aria-busy={loading}>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${uid}-prompt`} className={SEGMENT_LABEL}>Describe the image</label>
        <div className="relative">
        <textarea
          id={`${uid}-prompt`}
          ref={promptRef}
          rows={3}
          maxLength={PROMPT_MAX}
          value={s.prompt}
          disabled={loading}
          className={cn("field resize-none bg-surface pb-6", loading && "opacity-50")}
          onChange={(e) => s.setPrompt(e.target.value)}
        />
        <p className={cn("pointer-events-none absolute bottom-2 right-3 type-body-r-xs text-muted", loading && "opacity-50")}>{s.prompt.length} / {PROMPT_MAX}</p>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span id={`${uid}-style`} className={SEGMENT_LABEL}>Style</span>
        <div role="group" aria-labelledby={`${uid}-style`} className="flex flex-wrap gap-1.5">
          {IMAGE_STYLES.map((v) => (
            <button key={v} type="button" disabled={loading} aria-pressed={s.style === v} className={cn("chip", PILL, s.style === v ? ["chip-active", PILL_ON] : PILL_OFF, loading && "opacity-50")} onClick={() => s.setStyle(v)}>
              {v}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <span id={`${uid}-aspect`} className={SEGMENT_LABEL}>Aspect ratio</span>
        <div role="group" aria-labelledby={`${uid}-aspect`} className="flex flex-wrap gap-1.5">
          {IMAGE_ASPECTS.map((v) => (
            <button key={v} type="button" disabled={loading} aria-pressed={s.aspect === v} className={cn("chip", PILL, s.aspect === v ? ["chip-active", PILL_ON] : PILL_OFF, loading && "opacity-50")} onClick={() => s.setAspect(v)}>
              {v}
            </button>
          ))}
        </div>
      </div>

      <button
        type="button"
        className={cn("btn-primary h-11 w-full", loading && "bg-red-200 text-fg opacity-100 hover:bg-red-200")}
        disabled={loading || applying || !s.prompt.trim()}
        aria-busy={loading}
        onClick={retry}
      >
        {loading ? <><Spinner size="sm" label="Generating" /> Generating images…</> : <><SparklesIcon className="size-4" /> Generate images</>}
      </button>

      {error && (
        <div role="alert" className={cn("flex flex-col gap-3 rounded-xl border p-3", TONE.danger)}>
          <div className="flex items-start gap-3">
            <span aria-hidden className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-red-100">
              <CircleAlertIcon className="size-4" />
            </span>
            <div className="min-w-0 flex flex-col gap-2">
              <p className="type-body-sb-s">{error.kind === "prompt" ? "This prompt can't be used" : "Couldn't generate images"}</p>
              {error.kind === "prompt" ? (
                <>
                  <p className="type-body-r-s text-muted">We couldn&apos;t create images from this description. Try rewording it.</p>
                  <ul className="list-disc pl-4 type-body-r-xs text-muted">
                    <li>Describe the scene, not a person or brand</li>
                    <li>Avoid logos or copyrighted characters</li>
                    <li>Keep it under 300 characters</li>
                  </ul>
                </>
              ) : (
                <p className="type-body-r-s text-muted">{error.message}</p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary px-3 py-1.5" disabled={loading || !s.prompt.trim()} onClick={retry}>
              <RotateCwIcon className="size-4" /> Try again
            </button>
            <button type="button" className="btn-secondary px-3 py-1.5" onClick={() => { s.editPrompt(); promptRef.current?.focus(); }}>
              <PencilIcon className="size-4" /> Edit prompt
            </button>
          </div>
        </div>
      )}

      {(loading || hasResults) && (
        <section aria-label={loading ? "Creating variations" : "Variations"} className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="type-body-sb-s text-fg">{loading ? "Creating 4 variations…" : "4 variations"}</h3>
            {loading ? (
              <button type="button" className={SMALL_LINK} onClick={s.cancel}>
                Cancel
              </button>
            ) : (
              <button type="button" disabled={applying} className={cn(SMALL_LINK, "disabled:pointer-events-none disabled:opacity-50")} onClick={retry}>
                <RotateCwIcon className="size-3" /> Regenerate
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2">
            {loading
              ? [0, 1, 2, 3].map((i) => (
                  <div key={i} data-testid="image-skeleton" className="relative flex aspect-square flex-col items-center justify-center gap-2 rounded-xl bg-neutral-100 p-3">
                    <SparklesIcon aria-hidden className="size-6 text-neutral-400" />
                    {i === 0 && <Progress value={50} aria-label="Creating variation 1" indicatorClassName="bg-accent" className="absolute inset-x-3 bottom-3 w-auto" />}
                  </div>
                ))
              : results.map((r, i) => {
                  const on = r.id === s.selectedId;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      aria-pressed={on}
                      aria-label={`Variation ${i + 1}`}
                      disabled={applying}
                      className={cn("relative aspect-square overflow-hidden rounded-xl border-2 bg-neutral-100 transition-colors", on ? "border-accent ring-1 ring-accent" : "border-transparent hover:border-border")}
                      onClick={() => s.setSelectedId(r.id)}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- an in-memory blob preview: next/image cannot optimise it */}
                      <img src={r.url} alt="" className="size-full object-cover" />
                      <span aria-hidden className="absolute left-2 top-1/2 inline-flex -translate-y-1/2 items-center gap-0.5 rounded-full bg-black px-2 py-0.5 type-body-sb-xs text-white">
                        <SparklesIcon className="size-2.5" /> AI
                      </span>
                      {on && (
                        <span aria-hidden className="absolute right-2 top-2 inline-flex size-6 items-center justify-center rounded-full bg-accent text-accent-fg">
                          <CheckIcon className="size-4" />
                        </span>
                      )}
                    </button>
                  );
                })}
          </div>
        </section>
      )}

      {(loading || hasResults) && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="btn-secondary w-full flex-1 border-brand-300 bg-brand-100 text-brand-800 hover:bg-brand-100"
              disabled={!canApply}
              aria-busy={applying}
              aria-describedby={note ? `${uid}-note` : undefined}
              onClick={() => void useAsBackground()}
            >
              {applying ? <Spinner size="sm" label="Updating background" /> : <ImageIcon className="size-4" />} Use as background
            </button>
            {/* The square icon button of the reference has no confirmed action yet (spec §13): shown inert, never focusable. */}
            <span aria-hidden className={cn("inline-flex size-9.5 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-muted", loading && "opacity-50")}>
              <RotateCwIcon className="size-4" />
            </span>
          </div>
          {note && <p id={`${uid}-note`} className="type-body-r-xs text-muted">{note}</p>}
        </div>
      )}

      <p className="mt-auto type-body-r-xs text-muted">AI-generated images can contain mistakes. Review before publishing.</p>
    </div>
  );
}
