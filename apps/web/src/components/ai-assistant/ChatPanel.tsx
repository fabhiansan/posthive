"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SendIcon } from "lucide-react";
import { AssistantMessageText } from "@/components/assistant/AssistantMessageText";
import { InlineAlert } from "@/components/InlineAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { formatTime } from "@/lib/datetime";
import { planQuarterErrorMessage, type PlanDetail } from "@/lib/planQuarter";

interface Props {
  plan: PlanDetail;
  canManage: boolean;
  /** Sends one message; throws when it failed (the words stay in the box and the error is shown). */
  onSend: (text: string) => Promise<unknown>;
  /** What sits under the last message: the setup controls while collecting, the proposal of a revision once the plan is active. */
  children?: ReactNode;
  /** The setup controls: hidden until the person opens them with "Tell me basics" beside Send. */
  basics?: ReactNode;
  /** Whether the plan has brand context from the planning conversation to show as a source. */
  hasBrandContext?: boolean;
}

function composerState(plan: PlanDetail, canManage: boolean): { disabled: boolean; placeholder: string; hint: string | null } {
  if (!canManage) return { disabled: true, placeholder: "View only", hint: "View only — Plan the Quarter with AI is managed by Marketing in Team Mode." };
  if (plan.status === "confirmed") return { disabled: true, placeholder: "Generating your plan…", hint: "Your plan is being generated. You can ask for changes once it is ready." };
  if (plan.status === "active") {
    return plan.pendingRevision
      ? { disabled: true, placeholder: "Apply or discard the proposed changes first", hint: "A proposal is waiting. Apply or discard it before asking for more changes." }
      : { disabled: false, placeholder: "Ask the AI to propose plan changes…", hint: null };
  }
  return { disabled: false, placeholder: "Ask the assistant", hint: null };
}

/** The saved conversation, the controls the assistant is asking for (children) and the box to answer in. */
export function ChatPanel({ plan, canManage, onSend, children, basics, hasBrandContext = false }: Props) {
  const basicsId = useId();
  const [basicsOpen, setBasicsOpen] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const state = composerState(plan, canManage);

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [plan.messages.length, sending, plan.pendingRevision?.id]);

  async function submit() {
    const message = text.trim();
    if (!message || sending || state.disabled) return;
    setSending(message);
    setError(null);
    try {
      await onSend(message);
      setText("");
    } catch (e) {
      setError(planQuarterErrorMessage(e, "Couldn't send your message. Try again."));
    } finally {
      setSending(null);
    }
  }

  return (
    <section aria-label="Chat" className="card flex min-h-[32rem] flex-col overflow-hidden xl:h-[calc(100vh-16rem)]">
      <div role="group" aria-label="Context sources" className="flex flex-wrap items-center gap-1.5 border-b border-border px-3.5 py-2.5 type-body-r-xs text-muted">
        <span>Reads</span>
        {hasBrandContext && <Badge>Brand context</Badge>}
        <Badge>Pillars</Badge>
      </div>
      <div ref={log} role="log" aria-live="polite" aria-label="Conversation" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {plan.messages.map((m) => (
          <div key={m.id} className={cn("flex flex-col gap-1", m.role === "user" ? "items-end" : "items-start")}>
            <div
              data-role={m.role}
              className={cn(
                "max-w-[90%] rounded-2xl px-3.5 py-2.5 type-body-r-s",
                m.role === "user" ? "bg-accent text-accent-fg whitespace-pre-wrap" : "border border-border bg-bg text-fg",
              )}
            >
              {m.role === "user" ? m.content : <AssistantMessageText text={m.content} />}
            </div>
            <span className="type-body-r-xs text-muted">{m.role === "user" ? "You" : "AI Assistant"} · {formatTime(new Date(m.createdAt))} WIB</span>
          </div>
        ))}
        {sending && (
          <>
            <div className="flex flex-col items-end gap-1">
              <div data-role="user" className="max-w-[90%] rounded-2xl bg-accent px-3.5 py-2.5 type-body-r-s whitespace-pre-wrap text-accent-fg">{sending}</div>
            </div>
            <p className="type-body-r-s text-muted">AI Assistant is working on it…</p>
          </>
        )}
        {basics && basicsOpen && <div id={basicsId}>{basics}</div>}
        {children}
      </div>

      <div className="flex flex-col gap-2 border-t border-border p-3">
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        {state.hint && <p className="type-body-r-xs text-muted">{state.hint}</p>}
        <div className="flex items-end gap-2">
          <Textarea
            aria-label="Message to the AI Assistant"
            rows={2}
            value={text}
            disabled={state.disabled || sending !== null}
            placeholder={state.placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            className="max-h-40 min-h-[3.25rem] resize-none"
          />
          {basics && (
            <Button type="button" variant="secondary" aria-expanded={basicsOpen} aria-controls={basicsOpen ? basicsId : undefined} onClick={() => setBasicsOpen((o) => !o)}>
              Tell me basics
            </Button>
          )}
          <Button type="button" size="icon" aria-label="Send" disabled={state.disabled || sending !== null || !text.trim()} onClick={() => void submit()}>
            <SendIcon />
          </Button>
        </div>
      </div>
    </section>
  );
}
