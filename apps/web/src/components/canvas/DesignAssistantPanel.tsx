"use client";

// The Assistant tab's design chat (Step 9): ask about the whole design or one field, read before → after suggestions and choose Apply or Skip
// for each. Receiving an answer changes nothing; every change goes through `state.apply` (one Undo step, all or none).
import { useEffect, useRef, useState } from "react";
import { SparklesIcon } from "lucide-react";
import { AssistantMessageText } from "@/components/assistant/AssistantMessageText";
import { InlineAlert } from "@/components/InlineAlert";
import { Spinner } from "@/components/Spinner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { CHAT_MESSAGE_MAX } from "@/lib/designChat";
import type { AiUsage } from "@/lib/generateDesign";
import { TONE } from "@/lib/tone";
import type { ChatEntry, ChatSuggestion, DesignChatState } from "./useDesignChat";

const PROMPTS = ["Focus on safety", "Make a Bahasa version", "Check against caption"] as const;
const count = (n: number) => n.toLocaleString("en-US");

export interface DesignAssistantPanelProps {
  state: DesignChatState;
  /** What the next question is about: the whole design, or one field (its name). */
  scope: { kind: "design" } | { kind: "field"; label: string };
  onWholeDesign(): void;
  /** Opens Generate the design (setup, variants). */
  onGenerate(): void;
  /** This month's AI requests as the server counts them; null when it could not say (no number is shown then). */
  usage: AiUsage | null;
  /** Show which slide a suggestion is for. */
  multiSlide: boolean;
}

function SuggestionCard({ s, multiSlide, disabled, onApply, onSkip }: { s: ChatSuggestion; multiSlide: boolean; disabled: boolean; onApply(): void; onSkip(): void }) {
  return (
    <li data-testid="chat-suggestion" data-status={s.status} className={cn("rounded-xl border border-border bg-surface p-3", s.status !== "pending" && "opacity-70")}>
      <div className="flex items-center justify-between gap-2">
        <code className="type-mono-r-xs text-fg">{s.field}</code>
        {multiSlide && <span className="type-body-r-xs text-muted">Slide {s.slide}</span>}
      </div>
      <del className="mt-2 block break-words whitespace-pre-wrap type-body-r-s text-muted">{s.before === "" ? "Empty" : s.before}</del>
      <ins className="mt-1 block break-words whitespace-pre-wrap no-underline type-body-r-s text-fg">{s.after}</ins>
      <div className="mt-2 flex items-center gap-2">
        {s.status === "pending" ? (
          <>
            <Button type="button" size="sm" disabled={disabled} onClick={onApply}>
              Apply
            </Button>
            <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={onSkip}>
              Skip
            </Button>
          </>
        ) : (
          <span className={cn("rounded-full border px-2 py-0.5 type-body-r-xs", s.status === "applied" ? TONE.success : "border-border bg-bg text-muted")}>{s.status === "applied" ? "Applied" : "Skipped"}</span>
        )}
      </div>
    </li>
  );
}

function Message({ entry, state, multiSlide }: { entry: ChatEntry; state: DesignChatState; multiSlide: boolean }) {
  if (entry.role === "user") {
    return <div className="ml-8 self-end rounded-2xl rounded-br-sm bg-brand-100 px-3 py-2 break-words whitespace-pre-wrap type-body-r-s text-fg">{entry.content}</div>;
  }
  const pending = entry.suggestions.filter((s) => s.status === "pending");
  const error = state.applyErrors[entry.id];
  return (
    <div className="mr-4 flex flex-col gap-2 self-start rounded-2xl rounded-bl-sm border border-border px-3 py-2" data-testid="chat-answer">
      {entry.content !== "" && <div className="type-body-r-s text-fg"><AssistantMessageText text={entry.content} /></div>}
      {entry.suggestions.length > 0 && (
        <ul className="flex flex-col gap-2">
          {entry.suggestions.map((s) => (
            <SuggestionCard key={s.id} s={s} multiSlide={multiSlide} disabled={state.applying} onApply={() => void state.apply(entry.id, s.id)} onSkip={() => state.skip(entry.id, s.id)} />
          ))}
        </ul>
      )}
      {error && <InlineAlert tone="danger">{error}</InlineAlert>}
      {pending.length > 1 && (
        <div>
          <Button type="button" size="sm" variant="secondary" disabled={state.applying} onClick={() => void state.apply(entry.id)}>
            Apply all
          </Button>
        </div>
      )}
    </div>
  );
}

export function DesignAssistantPanel({ state, scope, onWholeDesign, onGenerate, usage, multiSlide }: DesignAssistantPanelProps) {
  const [text, setText] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const { entries, pending, error } = state;
  const exhausted = usage !== null && usage.used >= usage.limit;
  const busy = pending !== null;
  const off = busy || exhausted || state.applying;

  // The newest message is in view.
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries.length, pending]);

  const ask = (q: string) => {
    if (off || q.trim() === "") return;
    void state.send(q).then((ok) => ok && setText((now) => (now === q ? "" : now)));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="design-chat">
      <div ref={list} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex items-center justify-end border-b border-border px-4 py-2">
          <button type="button" className="type-body-r-xs text-muted underline hover:text-fg" onClick={onGenerate}>
            Generate variants
          </button>
        </div>
        <div className="flex flex-col gap-3 p-4" aria-live="polite">
          {entries.length === 0 && !busy ? (
            <div className="flex flex-col items-center gap-3 pt-6 text-center">
              <span className="flex size-9 items-center justify-center rounded-xl bg-brand-100 text-brand-800">
                <SparklesIcon aria-hidden className="size-4" />
              </span>
              <div>
                <h3 className="type-body-sb-s text-fg">Ask about this design</h3>
                <p className="mt-1 type-body-r-xs text-muted">Change the tone, focus or language. You review every change before it lands on the canvas.</p>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {PROMPTS.map((p) => (
                  <button key={p} type="button" className="chip" disabled={off} onClick={() => ask(p)}>
                    {p}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            entries.map((e) => <Message key={e.id} entry={e} state={state} multiSlide={multiSlide} />)
          )}
          {busy && (
            <>
              <div className="ml-8 self-end rounded-2xl rounded-br-sm bg-brand-100 px-3 py-2 break-words whitespace-pre-wrap type-body-r-s text-fg">{pending}</div>
              <p role="status" className="flex items-center gap-2 type-body-r-xs text-muted">
                <Spinner /> Thinking…
              </p>
            </>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-border bg-surface p-3">
        {(error || exhausted) && (
          <div className="flex max-h-40 flex-col gap-2 overflow-y-auto">
            {error && <InlineAlert tone="danger">{error}</InlineAlert>}
            {exhausted && usage && (
              <InlineAlert tone="warning" role="status">
                You’ve used all {count(usage.limit)} AI requests for this month. The limit resets next month. You can still edit the design by hand.
              </InlineAlert>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 type-body-r-xs text-muted">
          <span>Asking about</span>
          {scope.kind === "design" ? (
            <>
              <span className="rounded-full border border-border bg-bg px-2 py-0.5 text-fg">Whole design</span>
              <span>· select a field to narrow it</span>
            </>
          ) : (
            <>
              <span className="inline-flex items-center gap-1 rounded-full border border-brand-400 bg-brand-100 px-2 py-0.5 text-brand-800">
                <SparklesIcon aria-hidden className="size-3" /> {scope.label}
              </span>
              <button type="button" className="underline hover:text-fg" onClick={onWholeDesign}>
                whole design
              </button>
            </>
          )}
        </div>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            ask(text);
          }}
        >
          <Textarea
            rows={2}
            maxLength={CHAT_MESSAGE_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                ask(text);
              }
            }}
            disabled={busy}
            aria-label="Message to the assistant"
            placeholder="Ask the assistant…"
            className="min-w-0 flex-1"
          />
          <Button type="submit" size="sm" disabled={off || text.trim() === ""}>
            Send
          </Button>
        </form>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 type-body-r-xs text-muted">
          <span>Changes only unlocked fields</span>
          {usage && (
            <span data-testid="ai-usage">
              {count(usage.used)} of {count(usage.limit)} used
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
