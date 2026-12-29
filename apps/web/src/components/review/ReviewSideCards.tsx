"use client";

import { useEffect, useId, useRef, type Ref } from "react";
import { CircleHelpIcon, PlusIcon, XIcon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { recordTimes, type PreviousRejectionRecord } from "@/lib/previousRejections";
import { publishingLine, type ReviewCategory, type ReviewCommentItem, type ReviewPage } from "@/lib/review";
import { CATEGORY_LABEL } from "@/lib/revision";
import { numberedPins } from "@/lib/spatialReview";

const CATEGORY_OPTIONS: { id: ReviewCategory; label: string }[] = [
  { id: "text_data", label: "Text / data" },
  { id: "design", label: "Design" },
];

function ReadOnlyField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-bg px-3 py-2">
      <p className="type-body-r-xxs text-muted">{label}</p>
      <p className="whitespace-pre-wrap wrap-break-word type-body-r-m text-fg">{children}</p>
    </div>
  );
}

/** An input box in the card's own look: the label inside, the border red on an error. */
const boxClass = (error: string | null | undefined) =>
  cn("rounded-lg border bg-bg px-3 pt-2 focus-within:ring-2 focus-within:ring-neutral-950 focus-within:ring-offset-1 focus-within:ring-offset-surface", error ? "border-red-600" : "border-border focus-within:border-neutral-950");

const bareClass = "resize-none border-0 bg-transparent px-0 py-1 type-body-r-m focus:border-0 focus:ring-0";

function Helper({ id, error, children }: { id: string; error?: string | null; children: React.ReactNode }) {
  return (
    <p id={id} role={error ? "alert" : undefined} className={cn("mt-2 flex items-center gap-1.5 type-body-r-xs", error ? "text-red-600" : "text-muted")}>
      <CircleHelpIcon aria-hidden="true" className="size-4 shrink-0" />
      {error ?? children}
    </p>
  );
}

/** "What needs revision?": two independent options, both may be on. Picked ones are yellow, the others grey. */
export function ReviewCategoryCard({ picked, onToggle, error, disabled, firstRef, lockedReasons }: {
  picked: readonly ReviewCategory[];
  onToggle: (category: ReviewCategory) => void;
  error: string | null;
  disabled: boolean;
  firstRef: Ref<HTMLButtonElement>;
  /** Categories that cannot be turned off right now, with the accessible reason (e.g. pinned design comments keep Design on). */
  lockedReasons?: Partial<Record<ReviewCategory, string>>;
}) {
  const id = useId();
  const locks = CATEGORY_OPTIONS.filter(({ id: category }) => lockedReasons?.[category]);
  return (
    <Card className="gap-3 px-5">
      <h2 id={`${id}-title`} className="type-body-sb-m text-fg">What needs revision?</h2>
      <p id={`${id}-desc`} className="type-body-r-xs text-muted">Select the areas that need changes. You can select both.</p>
      <div role="group" aria-labelledby={`${id}-title`} aria-describedby={error ? `${id}-error` : `${id}-desc`} className="flex flex-wrap gap-2">
        {CATEGORY_OPTIONS.map(({ id: category, label }, i) => {
          const selected = picked.includes(category);
          const lockReason = lockedReasons?.[category];
          const locked = Boolean(lockReason);
          return (
            <button
              key={category}
              ref={i === 0 ? firstRef : undefined}
              type="button"
              aria-pressed={selected}
              disabled={disabled}
              aria-disabled={locked ? "true" : undefined}
              title={lockReason}
              aria-describedby={lockReason ? `${id}-locked-${category}` : undefined}
              onClick={() => { if (!locked) onToggle(category); }}
              className={cn("chip", selected ? "chip-active" : "bg-neutral-50 text-muted", locked && "cursor-not-allowed")}
            >
              {label}
            </button>
          );
        })}
      </div>
      {locks.map(({ id: category }) => (
        <p key={category} id={`${id}-locked-${category}`} className="type-body-r-xs text-muted">{lockedReasons?.[category]}</p>
      ))}
      {error && <p id={`${id}-error`} role="alert" className="type-body-r-xs text-red-600">{error}</p>}
    </Card>
  );
}

/**
 * "Content": the title, the caption and where/when it goes out. Read-only boxes of the ACTUAL post unless Text / data is picked;
 * then the title and caption become inputs that start at the actual values. Typing here is a suggestion, never an edit of the post.
 */
export function ReviewContentCard({ page, editable = false, title, text, onTitle, onText, titleError, textError, disabled = false, titleRef, textRef }: {
  page: ReviewPage;
  editable?: boolean;
  title?: string;
  text?: string;
  onTitle?: (value: string) => void;
  onText?: (value: string) => void;
  titleError?: string | null;
  textError?: string | null;
  disabled?: boolean;
  titleRef?: Ref<HTMLInputElement>;
  textRef?: Ref<HTMLTextAreaElement>;
}) {
  const id = useId();
  const helpId = `${id}-help`;
  return (
    <Card className="gap-4 px-5">
      <h2 className="type-body-sb-m text-fg">Content</h2>
      {editable ? (
        <>
          <div>
            <div className={boxClass(titleError)}>
              <label htmlFor={`${id}-title`} className="block type-body-r-xxs text-muted">Content title</label>
              <Input id={`${id}-title`} ref={titleRef} value={title ?? ""} disabled={disabled} aria-invalid={titleError ? true : undefined} aria-describedby={titleError ? `${id}-title-error` : undefined} onChange={(e) => onTitle?.(e.target.value)} className="h-auto border-0 bg-transparent px-0 py-1 type-body-r-m focus:border-0 focus:ring-0" />
            </div>
            {titleError && <Helper id={`${id}-title-error`} error={titleError}>{null}</Helper>}
          </div>
          <div>
            <div className={boxClass(textError)}>
              <label htmlFor={`${id}-text`} className="block type-body-r-xxs text-muted">Caption</label>
              <Textarea id={`${id}-text`} ref={textRef} rows={6} value={text ?? ""} disabled={disabled} aria-invalid={textError ? true : undefined} aria-describedby={helpId} onChange={(e) => onText?.(e.target.value)} className={bareClass} />
            </div>
            <Helper id={helpId} error={textError}>Only your changes are sent as suggestions. The post itself is not edited.</Helper>
          </div>
        </>
      ) : (
        <>
          <ReadOnlyField label="Content title">{page.content.title?.trim() || "—"}</ReadOnlyField>
          <div>
            <ReadOnlyField label="Caption">{page.content.text?.trim() || "—"}</ReadOnlyField>
            <p className="mt-2 flex items-center gap-1.5 type-body-r-xs text-muted">
              <CircleHelpIcon aria-hidden="true" className="size-4 shrink-0" />
              Read Only
            </p>
          </div>
        </>
      )}
      <ReadOnlyField label="Publishing">{publishingLine(page)}</ReadOnlyField>
    </Card>
  );
}

function RecordBlock({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="type-body-sb-xs text-muted">{label}</p>
      {children}
    </div>
  );
}

const noteClass = "whitespace-pre-wrap wrap-break-word type-body-r-s text-fg";

function PreviousRecord({ record }: { record: PreviousRejectionRecord }) {
  const empty = !record.note && record.categories.length === 0 && record.suggestions.length === 0 && record.slides.length === 0;
  return (
    <section aria-label={`Submission #${record.number} rejection`} className="flex flex-col gap-3 rounded-lg border border-border bg-bg px-3 py-3">
      <div>
        <p className="type-body-sb-s text-fg">Submission #{record.number}{record.submitter ? ` · by ${record.submitter}` : ""}</p>
        <p className="type-body-r-xs text-muted">{recordTimes(record)}</p>
      </div>
      {record.categories.length > 0 && (
        <RecordBlock label="What needed revision">
          <ul className="flex flex-wrap gap-2">
            {record.categories.map((c) => (
              <li key={c} className="rounded-md border border-red-200 bg-red-50 px-2 py-0.5 type-body-m-xs text-red-600">{CATEGORY_LABEL[c]}</li>
            ))}
          </ul>
        </RecordBlock>
      )}
      {record.note && <RecordBlock label="General note"><p className={noteClass}>{record.note}</p></RecordBlock>}
      {record.suggestions.length > 0 && (
        <RecordBlock label="Text / data suggestions">
          <div className="flex flex-col gap-2">
            {record.suggestions.map((s) => (
              <div key={s.key} className="rounded-lg border border-border bg-surface px-3 py-2">
                <p className="type-body-sb-xs text-fg">{s.label}</p>
                <p className="type-body-r-xxs text-muted">Original</p>
                <p className={noteClass}>{s.original || "—"}</p>
                <p className="mt-1 type-body-r-xxs text-muted">Proposed</p>
                <p className={noteClass}>{s.proposed}</p>
              </div>
            ))}
          </div>
        </RecordBlock>
      )}
      {record.slides.length > 0 && (
        <RecordBlock label="Design comments">
          <div className="flex flex-col gap-2">
            {record.slides.map((slide) => (
              <div key={slide.targetId} className="rounded-lg border border-border bg-surface px-3 py-2">
                <p className="type-body-sb-xs text-fg">{slide.label}</p>
                <ul className="flex flex-col gap-1">
                  {slide.comments.map((c) => <li key={c.id} className={noteClass}>“{c.body}”</li>)}
                </ul>
              </div>
            ))}
          </div>
        </RecordBlock>
      )}
      {empty && <p className="type-body-r-s text-muted">No feedback was saved with this rejection.</p>}
    </section>
  );
}

/**
 * Only on a resubmission: what each earlier rejected submission said, oldest first (read-only, never copied into this review).
 * `records` is null while loading or when the history could not be read: the latest rejection's `text` is shown then.
 */
export function PreviousRejectionCard({ text, records }: { text: string | null; records?: readonly PreviousRejectionRecord[] | null }) {
  const list = records ?? [];
  return (
    <Card className="gap-3 px-5">
      <h2 className="type-body-sb-m text-fg">Previous rejection</h2>
      {list.length > 0 ? (
        <div className="flex flex-col gap-3">{list.map((r) => <PreviousRecord key={r.id} record={r} />)}</div>
      ) : text ? (
        <p className="whitespace-pre-wrap wrap-break-word type-body-r-s text-fg">{text}</p>
      ) : null}
    </Card>
  );
}

/** One boxed textarea with its label and helper line, shared by the three comment cards. */
function NoteBox({ label, value, onChange, error, disabled, textareaRef, placeholder, helper, rows = 5 }: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  error: string | null;
  disabled: boolean;
  textareaRef: Ref<HTMLTextAreaElement>;
  placeholder: string;
  helper: string;
  rows?: number;
}) {
  const id = useId();
  const helpId = `${id}-help`;
  return (
    <div>
      <div className={boxClass(error)}>
        <label htmlFor={id} className="block type-body-r-xs text-muted">{label}</label>
        <Textarea id={id} ref={textareaRef} rows={rows} value={value} disabled={disabled} placeholder={placeholder} aria-invalid={error ? true : undefined} aria-describedby={helpId} onChange={(e) => onChange(e.target.value)} className={bareClass} />
      </div>
      <Helper id={helpId} error={error}>{helper}</Helper>
    </div>
  );
}

/** "Comment General / Note": one note for the whole submission, below Content. It does not replace the slides' Design comments. */
export function ReviewGeneralNoteCard({ value, onChange, error, disabled, textareaRef }: {
  value: string;
  onChange: (text: string) => void;
  error: string | null;
  disabled: boolean;
  textareaRef: Ref<HTMLTextAreaElement>;
}) {
  return (
    <Card className="gap-4 px-5">
      <h2 className="type-body-sb-m text-fg">Comment General / Note</h2>
      <NoteBox label="General note for Marketing" value={value} onChange={onChange} error={error} disabled={disabled} textareaRef={textareaRef} placeholder="Write a note about the whole post…" helper="Optional unless Text / data has no suggested change" />
    </Card>
  );
}

/** The focus request the page sends to the Design comments list (a new pin, selected pin or refusal). */
export interface CommentFocusRequest {
  commentId: string | null;
  tick: number;
  /** Explicit fallback target: the Add comment button (after removing the last/no-next draft). */
  fallback?: "add";
}

/**
 * "Design comments": every comment on the selected slide (the Admin's persisted ones read-only, plus unsent drafts),
 * using the same records as the pins above. Pinned comments show their pin number; choosing a pin or a comment keeps
 * both selected. Distinct from Canvas Studio.
 */
export function ReviewDesignCommentsCard({
  targetId, comments, selectedCommentId, onSelectComment, onDraftChange, onRemoveDraft, onSaveDraft, onAddPlain, error, errorCommentId, disabled, slideLabel, focusRequest,
}: {
  targetId: string;
  /** All unified comments (persisted + drafts) of the submission; only this target's are listed and numbered. */
  comments: readonly ReviewCommentItem[];
  selectedCommentId: string | null;
  onSelectComment: (commentId: string) => void;
  onDraftChange: (draftId: string, body: string) => void;
  onRemoveDraft: (draftId: string) => void;
  /** Stores the comment on the server so a reload or another reviewer sees it. */
  onSaveDraft: (draftId: string) => void;
  onAddPlain: () => void;
  error: string | null;
  errorCommentId?: string | null;
  disabled: boolean;
  /** "Slide 2 of 4" / "Page 1 of 5": which slide the list is for; absent for a lone image. */
  slideLabel?: string;
  focusRequest?: CommentFocusRequest | null;
}) {
  const id = useId();
  const here = comments.filter((c) => c.targetId === targetId);
  const pinOf = new Map(numberedPins(comments, targetId).map(({ comment, pin }) => [comment.id, pin]));
  const draftRefs = useRef(new Map<string, HTMLTextAreaElement>());
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const addRef = useRef<HTMLButtonElement>(null);

  const focusTick = focusRequest?.tick ?? 0;
  useEffect(() => {
    if (!focusTick) return;
    const wanted = focusRequest?.commentId ?? selectedCommentId;
    const direct = wanted ? draftRefs.current.get(wanted) ?? itemRefs.current.get(wanted) ?? null : null;
    const selected = selectedCommentId ? draftRefs.current.get(selectedCommentId) ?? itemRefs.current.get(selectedCommentId) ?? null : null;
    const firstDraft = here.find((c) => c.draft);
    const fallback = firstDraft ? draftRefs.current.get(firstDraft.id) ?? null : addRef.current;
    const target = direct ?? (focusRequest?.fallback === "add" ? addRef.current : selected ?? fallback);
    if (!target) return;
    target.focus();
    target.scrollIntoView?.({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a new focus request moves focus
  }, [focusTick]);

  return (
    <Card className="gap-4 px-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="type-body-sb-m text-fg">Design comments</h2>
        {slideLabel && <p className="type-body-r-xs text-muted">{slideLabel}</p>}
      </div>
      {here.length === 0 ? (
        <p className="type-body-r-s text-muted">No comments on this slide yet.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {here.map((c) => {
            const pin = pinOf.get(c.id);
            const selected = c.id === selectedCommentId;
            const invalid = Boolean(errorCommentId) && errorCommentId === c.id;
            const who = c.draft ? "Draft" : c.authorName ?? "Admin";
            const itemLabel = c.draft ? (pin ? `Pin ${pin}, draft` : "Draft comment") : pin ? `Pin ${pin}, comment by ${who}` : `Comment by ${who}`;
            return (
              <li
                key={c.id}
                aria-current={selected ? "true" : undefined}
                className={cn(
                  "rounded-lg border p-3",
                  selected ? "border-brand-700 bg-brand-100 ring-2 ring-brand-700 ring-offset-1 ring-offset-surface" : "border-border bg-bg",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) itemRefs.current.set(c.id, el);
                      else itemRefs.current.delete(c.id);
                    }}
                    aria-label={itemLabel}
                    aria-pressed={selected}
                    onClick={() => onSelectComment(c.id)}
                    className="flex items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface type-body-sb-xs text-fg"
                  >
                    {pin ? (
                      <span aria-hidden="true" className={cn("inline-flex size-6 items-center justify-center rounded-full type-body-sb-xxs", selected ? "bg-brand-500 text-neutral-950" : "bg-neutral-900 text-white")}>
                        {pin}
                      </span>
                    ) : null}
                    <span>{pin ? `Pin ${pin}` : "Comment"}</span>
                    <span className="type-body-r-xs text-muted">{who}</span>
                  </button>
                  {c.draft && (
                    <button
                      type="button"
                      aria-label={`Remove draft comment${pin ? ` (pin ${pin})` : ""}`}
                      disabled={disabled}
                      onClick={() => onRemoveDraft(c.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 type-body-r-xs text-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <XIcon aria-hidden="true" className="size-3.5" /> Remove
                    </button>
                  )}
                </div>
                {c.draft && (
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <p role="status" className={cn("type-body-r-xs", c.saveState === "failed" ? "text-red-600" : "text-muted")}>
                      {c.saveState === "saved" ? "Saved" : c.saveState === "saving" ? "Saving\u2026" : c.saveState === "failed" ? `Save failed: ${c.saveError ?? "try again."}` : "Not saved yet"}
                    </p>
                    <button
                      type="button"
                      aria-label={`${c.saveState === "failed" ? "Retry save comment" : c.hasServerId ? "Save changes to comment" : "Save comment"}${pin ? ` (pin ${pin})` : ""}`}
                      disabled={disabled || c.saveState === "saved" || c.saveState === "saving" || c.body.trim() === ""}
                      onClick={() => onSaveDraft(c.id)}
                      className="inline-flex items-center rounded-md border border-border bg-surface px-2 py-1 type-body-sb-xs text-fg outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {c.saveState === "failed" ? "Retry" : c.hasServerId ? "Save changes" : "Save"}
                    </button>
                  </div>
                )}
                {c.draft ? (
                  <Textarea
                    ref={(el) => {
                      if (el) draftRefs.current.set(c.id, el);
                      else draftRefs.current.delete(c.id);
                    }}
                    rows={3}
                    value={c.body}
                    disabled={disabled}
                    placeholder="Write feedback on this slide…"
                    aria-label={`Comment for Marketing${pin ? ` — pin ${pin}` : ""}`}
                    aria-invalid={invalid ? true : undefined}
                    aria-describedby={invalid && error ? `${id}-error` : undefined}
                    onChange={(e) => onDraftChange(c.id, e.target.value)}
                    onFocus={() => onSelectComment(c.id)}
                    className={cn(
                      "mt-2 min-h-0 resize-y type-body-r-m border-border focus:border-neutral-950 focus:ring-0 focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface aria-invalid:border-red-600",
                      invalid && "border-red-600",
                    )}
                  />
                ) : (
                  <p className="mt-2 whitespace-pre-wrap wrap-break-word type-body-r-m text-fg">{c.body}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          ref={addRef}
          type="button"
          disabled={disabled}
          onClick={onAddPlain}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1.5 type-body-sb-xs text-fg outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50"
        >
          <PlusIcon aria-hidden="true" className="size-4" /> Add comment without pin
        </button>
      </div>
      {error && <Helper id={`${id}-error`} error={error}>{null}</Helper>}
    </Card>
  );
}

/** "Comment": the one textarea of a legacy submission with no slide targets. */
export function ReviewCommentCard({ value, onChange, error, disabled, textareaRef }: {
  value: string;
  onChange: (text: string) => void;
  error: string | null;
  disabled: boolean;
  textareaRef: Ref<HTMLTextAreaElement>;
}) {
  return (
    <Card className="gap-4 px-5">
      <h2 className="type-body-sb-m text-fg">Comment</h2>
      <NoteBox label="Comment for Marketing (required to reject)" value={value} onChange={onChange} error={error} disabled={disabled} textareaRef={textareaRef} placeholder="Write feedback…" helper="Required" />
    </Card>
  );
}
