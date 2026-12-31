"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { FileTextIcon, LoaderCircleIcon } from "lucide-react";
import { AccountPicker } from "@/components/AccountPicker";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { CopywritingCard } from "@/components/post-editor/CopywritingCard";
import { cn } from "@/lib/cn";
import { CATEGORIES, PILLARS, pillarFor, type Category } from "@/lib/contentTypes";
import type { PostCopywriting } from "@/lib/copywriting";
import {
  compatibleOnePostTemplates, manualFieldLabel, ONE_POST_CAPTION_MAX, ONE_POST_FORMAT_OPTIONS, onePostDraftProblem, platformsForAccounts,
  type OnePostContext, type OnePostField, type OnePostFormat, type OnePostProposal,
} from "@/lib/onePost";

const splitLines = (value: string): string[] => value.split("\n").map((line) => line.trim()).filter(Boolean);

/** One key-value row of the draft's details: the label on the left, the editable value on the right (stacked on a phone). */
function Row({ label, labelId, htmlFor, children }: { label: string; labelId?: string; htmlFor?: string; children: ReactNode }) {
  const Label = htmlFor ? "label" : "span";
  return (
    <div className="grid gap-1.5 border-b border-border py-2.5 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-4">
      <Label id={labelId} htmlFor={htmlFor} className="type-body-r-xs text-muted sm:pt-2">{label}</Label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * The photos the AI suggests as a checklist. Ticking is a reminder for this session only: nothing is saved or attached.
 * Ticks are by row, so two identical suggestions stay two rows; the parent remounts this when the suggestions change.
 */
function PhotoChecklist({ items, disabled }: { items: string[]; disabled: boolean }) {
  const [done, setDone] = useState<Set<number>>(() => new Set());
  const toggle = (index: number) => setDone((cur) => {
    const next = new Set(cur);
    if (!next.delete(index)) next.add(index);
    return next;
  });

  return (
    <fieldset className="min-w-0">
      <legend className="type-body-sb-xs text-muted">Photos to add</legend>
      {items.length > 0 && (
        <div className="mt-1.5 flex flex-col gap-1.5">
          {items.map((item, i) => {
            const checked = done.has(i);
            return (
              <label
                key={i}
                className={cn(
                  "flex items-start gap-2.5 rounded-xl border border-border bg-bg px-3 py-2 type-body-r-s text-fg",
                  disabled ? "cursor-not-allowed" : "cursor-pointer",
                  checked && "text-muted line-through",
                )}
              >
                <Checkbox className="mt-0.5" checked={checked} disabled={disabled} onCheckedChange={() => toggle(i)} />
                <span className="min-w-0">{item}</span>
              </label>
            );
          })}
        </div>
      )}
      <p className="mt-1.5 type-body-r-xs text-muted">AI can&apos;t supply real photos. You upload them in the draft&apos;s Materials.</p>
    </fieldset>
  );
}

/** A list field edited as one item per line; keeps an empty trailing line while the person types. */
function LinesField({ label, value, disabled, help, onChange }: {
  label: string;
  value: string[];
  disabled: boolean;
  help: string;
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState(value.join("\n"));
  const external = value.join("\n");

  useEffect(() => {
    setText((current) => (splitLines(current).join("\n") === external ? current : external));
  }, [external]);

  return (
    <div>
      <label className="block">
        <span className="type-body-sb-xs text-muted">{label}</span>
        <Textarea
          aria-label={label}
          className="mt-1.5 min-h-[5.25rem] max-h-64 resize-y field-sizing-content"
          rows={Math.min(8, Math.max(3, value.length + 1))}
          value={text}
          disabled={disabled}
          onChange={(e) => {
            setText(e.target.value);
            onChange(splitLines(e.target.value));
          }}
        />
      </label>
      <p className="mt-1 type-body-r-xs text-muted">{help}</p>
    </div>
  );
}

interface Props {
  context: OnePostContext;
  proposal: OnePostProposal | null;
  accountIds: readonly string[];
  preservedFields: readonly OnePostField[];
  canManage: boolean;
  draft: { id: string; editUrl: string } | null;
  /** Locks the fields and Create draft: the chat is answering or the draft is being created. */
  busy: boolean;
  /** Only the draft creation: drives the button's spinner. */
  creating: boolean;
  error: string | null;
  onEdit: (field: OnePostField, value: string | string[] | OnePostFormat | PostCopywriting | null) => void;
  onAccounts: (ids: string[]) => void;
  onCreate: () => void;
}

/** The proposed draft on the right of One post from scratch: every field editable, then Create draft. */
export function OnePostDraftPanel({ context, proposal, accountIds, preservedFields, canManage, draft, busy, creating, error, onEdit, onAccounts, onCreate }: Props) {
  const uid = useId();

  if (!proposal) {
    return (
      <section aria-label="Proposed draft" className="flex min-w-0 flex-col gap-4">
        <div className="card flex min-h-[32rem] flex-col p-4 md:p-5">
          <EmptyState
            icon={<FileTextIcon />}
            title="No draft yet"
            description="Tell the assistant what you want to post. Once the brief is clear, the proposed draft will appear here for you to edit before creating it."
          />
        </div>
      </section>
    );
  }

  const locked = !canManage || !!draft || busy;
  const platforms = platformsForAccounts(context.accounts, accountIds);
  const templates = compatibleOnePostTemplates(context.templates, platforms, proposal.category, proposal.format);
  const templateValue = proposal.suggestedTemplateId && templates.some((t) => t.id === proposal.suggestedTemplateId)
    ? proposal.suggestedTemplateId
    : "";
  const templateHelp = templates.length === 0
    ? platforms.length === 0
      ? "No published template fits this category and format yet — Path B."
      : "No compatible template for these accounts and this format — Path B."
    : platforms.length === 0
      ? "Showing templates for this category and format. Select accounts to check every channel."
      : "Only templates that fit the category, format and every selected account are shown.";

  const problem = onePostDraftProblem(proposal, accountIds);
  const canCreate = canManage && !busy && !draft && !problem;
  // Why the button is off, shown right above it and linked with aria-describedby.
  const reason = !canManage || draft
    ? null
    : creating
      ? "Creating the draft…"
      : busy
        ? "The assistant is answering. Create draft is available when it finishes."
        : problem && context.accounts.length === 0 && accountIds.length === 0
          ? "No account is available to you in this workspace, so a draft can't be created."
          : problem;
  const reasonId = `${uid}-create-reason`;
  const titleId = `${uid}-title`;
  const formatLabelId = `${uid}-pillar-format`;
  const templateId = `${uid}-template`;

  return (
    <section aria-label="Proposed draft" className="flex min-w-0 flex-col gap-4">
      <form
        aria-label="Proposed draft"
        className="card flex flex-col gap-4 p-4 md:p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (canCreate) onCreate();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="type-body-sb-s text-fg">Draft post</h3>
          <Badge variant="brand">From this chat</Badge>
        </div>

        <div className="border-t border-border">
          <Row label="Title" htmlFor={titleId}>
            <Input
              id={titleId}
              value={proposal.title}
              maxLength={200}
              disabled={locked}
              onChange={(e) => onEdit("title", e.target.value)}
            />
          </Row>

          <Row label="Pillar · format" labelId={formatLabelId}>
            <div role="group" aria-labelledby={formatLabelId}>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="type-body-r-xs text-muted">Content category</span>
                  <NativeSelect
                    aria-label="Content category"
                    containerClassName="mt-1"
                    value={proposal.category}
                    disabled={locked}
                    onChange={(e) => onEdit("category", e.target.value)}
                  >
                    {PILLARS.map((pillar) => (
                      <optgroup key={pillar} label={pillar}>
                        {CATEGORIES.filter((c) => pillarFor(c as Category) === pillar).map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </optgroup>
                    ))}
                    <optgroup label="No pillar">
                      {CATEGORIES.filter((c) => pillarFor(c as Category) === null).map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </optgroup>
                  </NativeSelect>
                </label>
                <label className="block">
                  <span className="type-body-r-xs text-muted">Format</span>
                  <NativeSelect
                    aria-label="Format"
                    containerClassName="mt-1"
                    value={proposal.format}
                    disabled={locked}
                    onChange={(e) => onEdit("format", e.target.value as OnePostFormat)}
                  >
                    {ONE_POST_FORMAT_OPTIONS.map((f) => (
                      <option key={f.value} value={f.value}>{f.label}</option>
                    ))}
                  </NativeSelect>
                </label>
              </div>
              <p className="mt-1.5 type-body-r-xs text-muted">
                Pillar: <Badge variant="plain">{proposal.pillar ?? "No pillar"}</Badge>
              </p>
            </div>
          </Row>

          <Row label="Channels">
            <p className="type-body-r-xs text-muted">One draft goes to every selected account, with the same caption and content.</p>
            <AccountPicker
              className="mt-2"
              accounts={context.accounts}
              value={[...accountIds]}
              onChange={onAccounts}
              label="Channels"
              disabled={locked}
              empty={<span>No accounts are available to you in this workspace.</span>}
            />
          </Row>

          <Row label="Suggested template" htmlFor={templateId}>
            <NativeSelect
              id={templateId}
              value={templateValue}
              disabled={locked || templates.length === 0}
              onChange={(e) => onEdit("suggestedTemplateId", e.target.value || null)}
            >
              <option value="">No template (Path B)</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </NativeSelect>
            <p className="mt-1 type-body-r-xs text-muted">{templateHelp}</p>
            <p className="mt-1 type-body-r-xs text-muted">A suggestion for reference only. Choosing a template does not attach it to the draft that is created.</p>
          </Row>
        </div>

        <label className="block">
          <span className="type-body-sb-xs text-muted">Caption draft</span>
          <Textarea
            aria-label="Caption draft"
            className="mt-1.5 resize-y"
            rows={6}
            maxLength={ONE_POST_CAPTION_MAX}
            value={proposal.caption}
            disabled={locked}
            onChange={(e) => onEdit("caption", e.target.value)}
          />
        </label>

        <LinesField
          label="Key Points"
          value={proposal.keyPoints}
          disabled={locked}
          help="One per line. Guidance for this post; not saved on the draft."
          onChange={(next) => onEdit("keyPoints", next)}
        />

        <PhotoChecklist key={JSON.stringify(proposal.photoSuggestions)} items={proposal.photoSuggestions} disabled={!canManage} />

        <div className="border-t border-border pt-4">
          <CopywritingCard copywriting={proposal.copywriting} format={proposal.format} locked={locked} onChange={(next) => onEdit("copywriting", next)} />
        </div>

        {preservedFields.length > 0 && (
          <InlineAlert tone="info">Your manual edits were kept: {preservedFields.map(manualFieldLabel).join(", ")}.</InlineAlert>
        )}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}

        {reason && <p id={reasonId} className="type-body-r-xs text-muted">{reason}</p>}
        <Button type="submit" disabled={!canCreate} aria-busy={creating} aria-describedby={reason ? reasonId : undefined}>
          {creating && <LoaderCircleIcon className="animate-spin" aria-hidden />}
          Create draft
        </Button>

        {draft && (
          <InlineAlert tone="success" role="status">
            Draft created. <Link href={draft.editUrl} className="font-semibold underline">Open draft</Link>
          </InlineAlert>
        )}
      </form>
    </section>
  );
}
