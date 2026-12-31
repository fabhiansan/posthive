"use client";

import { useEffect, useRef, useState } from "react";
import { SendIcon } from "lucide-react";
import { AssistantMessageText } from "@/components/assistant/AssistantMessageText";
import { InlineAlert } from "@/components/InlineAlert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { formatTime } from "@/lib/datetime";
import { onePostErrorMessage } from "@/lib/onePost";
import type { OnePostMessage } from "./useOnePost";

interface Props {
  messages: readonly OnePostMessage[];
  proposalExists: boolean;
  /** The person may not edit (view-only role), a draft is already saved, or the AI is busy. */
  disabled: boolean;
  sending: boolean;
  /** Sends one message; throws when it failed (the words stay in the box and the error is shown). */
  onSend: (text: string) => Promise<unknown>;
}

/** The One post conversation: the local messages and the box to answer in. */
export function OnePostChat({ messages, proposalExists, disabled, sending, onSend }: Props) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const busy = sending || pending !== null;
  const off = disabled || busy;

  useEffect(() => {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, pending]);

  async function submit() {
    const message = text.trim();
    if (!message || off) return;
    setPending(message);
    setError(null);
    try {
      await onSend(message);
      setText("");
    } catch (e) {
      setError(onePostErrorMessage(e, "Couldn't send your message. Try again."));
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-label="Chat" className="card flex min-h-[32rem] flex-col overflow-hidden xl:h-[calc(100vh-16rem)]">
      <div role="log" aria-live="polite" aria-label="Conversation" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {messages.map((m) => (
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
        {pending && (
          <>
            <div className="flex flex-col items-end gap-1">
              <div data-role="user" className="max-w-[90%] rounded-2xl bg-accent px-3.5 py-2.5 type-body-r-s whitespace-pre-wrap text-accent-fg">{pending}</div>
            </div>
            <p className="type-body-r-s text-muted">AI Assistant is working on it…</p>
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-border p-3">
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
        <div className="flex items-end gap-2">
          <Textarea
            aria-label="Message to the AI Assistant"
            rows={2}
            value={text}
            disabled={off}
            placeholder={proposalExists ? "Ask the AI to revise the draft…" : "Ask the assistant"}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            className="max-h-40 min-h-[3.25rem] resize-none"
          />
          <Button type="button" size="icon" aria-label="Send" disabled={off || !text.trim()} onClick={() => void submit()}>
            <SendIcon />
          </Button>
        </div>
      </div>
    </section>
  );
}
