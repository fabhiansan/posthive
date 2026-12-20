"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CheckIcon, CircleAlertIcon, CopyIcon, PencilIcon, RotateCwIcon, SparklesIcon } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { useToast } from "@/components/Toast";
import { NativeSelect } from "@/components/ui/native-select";
import {
  AI_LENGTHS, AI_TONES, AI_TYPES, PROMPT_MAX, aiErrorMessage, generateText,
  type AiApplyResult, type AiCapture, type AiLength, type AiSuggestion, type AiTarget, type AiTargetCheck, type AiTone, type AiType,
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
}

/** Used when a shell has no editor behind it: it can write a prompt but cannot place anything. */
export const NO_EDITOR: AiEditorBridge = {
  capture: () => ({ target: { mode: "new", slideId: "" }, context: {} }),
  checkTarget: () => ({ valid: true }),
  onApplyToLayer: () => ({ ok: false, message: "There is no design open to apply this to." }),
  onAddTextLayer: () => ({ ok: false, message: "There is no design open to add this to." }),
};

/**
 * Everything the tab remembers. The shell owns one, so the text typed, the three suggestions and the error survive a switch of
 * tab and the narrow-screen sheet opening or closing (the panel is rendered in both places).
 */
export function useAiGenerateSession() {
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
export type AiGenerateSession = ReturnType<typeof useAiGenerateSession>;

const MODE = "inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1.5 type-body-sb-s transition-colors";

export function AiGeneratePanel({ session, bridge = NO_EDITOR }: { session?: AiGenerateSession; bridge?: AiEditorBridge }) {
  const own = useAiGenerateSession();
  const s = session ?? own;
  const toast = useToast();
  const uid = useId();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const { loading, suggestions, target, error, appliedId } = s;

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
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4" aria-busy={loading}>
      <div role="group" aria-label="Generate" className="flex rounded-full border border-border bg-bg p-1">
        <button type="button" aria-pressed="true" className={cn(MODE, "bg-surface text-fg shadow-sm")}>Text</button>
        <button type="button" disabled aria-pressed="false" className={cn(MODE, "cursor-not-allowed text-muted opacity-70")}>
          Image
          <span className="rounded-full border border-border bg-surface px-1.5 type-body-sb-xs text-muted">Soon</span>
        </button>
      </div>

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
    </div>
  );
}
