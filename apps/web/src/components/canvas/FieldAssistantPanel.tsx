"use client";

// The Assistant tab's Field Assistance view (Step 8): the selected field's context, Quick changes, Alternatives, a custom instruction and,
// for the Photo field, the post's photos. It asks nothing and changes nothing by itself: every change goes through `state` (one Undo step).
import { useId, useState } from "react";
import { CheckIcon, SparklesIcon } from "lucide-react";
import { assetUrl } from "@/lib/api";
import { InlineAlert } from "@/components/InlineAlert";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { FIELD_ACTIONS, FIELD_INSTRUCTION_MAX } from "@/lib/designField";
import { supportingPhotos, type SupportingAsset } from "@/lib/post-editor";
import type { FieldAssistantState } from "./useFieldAssistant";

/** `${length} / ${limit}` with a limit, else `${length} characters` (UTF-16 length, as the server counts it). */
export const countText = (length: number, limit: number | null): string => (limit !== null ? `${length} / ${limit}` : length === 1 ? "1 character" : `${length} characters`);

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="section-label">{title}</h3>
      {children}
    </section>
  );
}

export interface FieldAssistantPanelProps {
  state: FieldAssistantState;
  /** The post's PNG/JPG Supporting assets; null while the post is still loading. */
  photos: SupportingAsset[] | null;
  /** Why the post's photos could not be read (null: none). */
  photosError: string | null;
  /** The Supporting asset the photo layer shows now, when this Studio knows it. */
  currentPhoto: SupportingAsset | null;
  /** The workspace used all its AI requests this month: the AI buttons stay off. */
  exhausted: boolean;
  onWholeDesign(): void;
}

export function FieldAssistantPanel({ state, photos, photosError, currentPhoto, exhausted, onWholeDesign }: FieldAssistantPanelProps) {
  const uid = useId();
  const [instruction, setInstruction] = useState("");
  const { target, busy, error, notice, alternatives } = state;
  if (!target) return null;
  const isText = target.kind === "text";
  const length = target.text.length; // UTF-16, the server's count
  const over = target.limit !== null && length > target.limit;
  const off = busy !== null;
  const aiOff = off || exhausted;
  const photoList = photos ? supportingPhotos(photos) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="field-assistant">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="flex flex-col gap-5 p-4">
          <div className="rounded-xl border border-border p-3" data-testid="field-context">
            <div className="flex items-center justify-between gap-2">
              <code className="type-mono-r-xs text-fg" data-testid="field-label">{target.label}</code>
              {isText ? (
                <span className={cn("type-body-r-xs text-muted", over && "text-brand-800")} data-testid="field-count">{countText(length, target.limit)}</span>
              ) : (
                currentPhoto && <span className="min-w-0 truncate type-body-r-xs text-muted">{currentPhoto.name}</span>
              )}
            </div>
            {isText ? (
              <>
                <p className="mt-2 break-words whitespace-pre-wrap type-body-r-s text-fg">{target.text === "" ? <span className="text-muted">Empty</span> : target.text}</p>
                {target.asWritten && <p className="mt-1.5 type-body-r-xs text-muted">From Copywriting · Slide {target.slide}, as written.</p>}
                {over && <p className="mt-1.5 type-body-r-xs text-brand-800">Too long for this field. It will overflow the design.</p>}
              </>
            ) : (
              <p className="mt-2 type-body-r-xs text-muted">Pick one of this post’s photos. Only this photo field changes; the frame and the layout stay as they are.</p>
            )}
          </div>

          {isText ? (
            <>
              <Section id={`${uid}-quick`} title="Quick changes">
                <div className="flex flex-wrap gap-2">
                  {FIELD_ACTIONS.map((a) => (
                    <button key={a.action} type="button" className="chip" disabled={aiOff} aria-busy={busy === a.action} onClick={() => void state.run(a.action)}>
                      {a.label}
                    </button>
                  ))}
                </div>
              </Section>

              {alternatives && (
                <Section id={`${uid}-alternatives`} title="Alternatives">
                  <ul className="flex flex-col gap-2">
                    {alternatives.items.map((text, i) => (
                      <li key={`${i}-${text}`} className="flex items-start justify-between gap-2 rounded-xl border border-border p-3">
                        <span className="min-w-0 break-words whitespace-pre-wrap type-body-r-s text-fg">
                          {text}
                          <small className="mt-1 block type-body-r-xs text-muted">{countText(text.length, target.limit)}</small>
                        </span>
                        <Button type="button" size="sm" variant="secondary" disabled={off} onClick={() => state.use(i)}>
                          Use
                        </Button>
                      </li>
                    ))}
                  </ul>
                </Section>
              )}
            </>
          ) : (
            <Section id={`${uid}-photos`} title="Photos from this post">
              {photoList === null && !photosError && <p className="type-body-r-xs text-muted">Loading the post’s photos…</p>}
              {photosError && <InlineAlert tone="danger">{photosError}</InlineAlert>}
              {photoList !== null && photoList.length === 0 && <p className="type-body-r-xs text-muted">This post has no PNG or JPG photo yet. Upload one in Generate the design.</p>}
              {photoList && photoList.length > 0 && (
                <ul aria-label="Photos from this post" className="flex flex-wrap gap-2">
                  {photoList.map((a) => {
                    const current = currentPhoto?.url === a.url;
                    return (
                      <li key={a.url}>
                        <button
                          type="button"
                          aria-pressed={current}
                          aria-busy={state.photoUrl === a.url}
                          disabled={off}
                          onClick={() => void state.pickPhoto(a.url)}
                          className={cn("relative block size-16 overflow-hidden rounded-lg border bg-neutral-50 outline-none focus-visible:ring-2 focus-visible:ring-brand-400 disabled:opacity-60", current ? "border-brand-500 ring-2 ring-brand-400" : "border-border")}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={assetUrl(a.url)} alt={a.name} loading="lazy" className="size-full object-cover" />
                          {current && <CheckIcon aria-hidden className="absolute top-1 right-1 size-4 rounded-full bg-brand-500 p-0.5 text-neutral-950" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="type-body-r-xs text-muted">The crop keeps the main subject in the frame.</p>
            </Section>
          )}
        </div>
      </div>

      <div className="flex shrink-0 flex-col gap-2 border-t border-border bg-surface p-3">
        {busy !== null && <p role="status" className="type-body-r-xs text-muted">{busy === "photo" ? "Putting the photo on this field…" : `Changing ${target.label}…`}</p>}
        {(error || notice || exhausted) && (
          <div className="flex max-h-40 flex-col gap-2 overflow-y-auto">
            {error && <InlineAlert tone="danger">{error}</InlineAlert>}
            {notice && !error && <InlineAlert tone="info">{notice}</InlineAlert>}
            {isText && exhausted && <InlineAlert tone="warning" role="status">You’ve used all your AI requests for this month. You can still edit this field by hand in Properties.</InlineAlert>}
          </div>
        )}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 type-body-r-xs text-muted">
            <span>Asking about</span>
            <span className="inline-flex items-center gap-1 rounded-full border border-brand-400 bg-brand-100 px-2 py-0.5 text-brand-800">
              <SparklesIcon aria-hidden className="size-3" /> {target.label}
            </span>
            <button type="button" className="underline hover:text-fg" onClick={onWholeDesign}>
              whole design
            </button>
          </div>
          {isText && (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (aiOff || instruction.trim() === "") return;
                void state.run("custom", instruction).then((ok) => ok && setInstruction(""));
              }}
            >
              <Textarea
                rows={2}
                maxLength={FIELD_INSTRUCTION_MAX}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                disabled={off}
                aria-label="Instruction for this field"
                placeholder="Tell the AI how to change this field…"
              />
              <Button type="submit" size="sm" disabled={aiOff || instruction.trim() === ""} className="self-end">
                Send
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
