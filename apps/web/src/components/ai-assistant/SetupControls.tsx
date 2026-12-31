"use client";

import { useEffect, useState } from "react";
import { InlineAlert } from "@/components/InlineAlert";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { CONTENT_LANGUAGE_OPTIONS, contentLanguageOf, quarterText, type BrandContext, type ContentLanguage, type FrequencyScope, type PlanContext, type PlanDetail, type SettingsPatch } from "@/lib/planQuarter";

type Draft = PlanDetail["draftSettings"];

/** A setting the AI filled in and the person has not touched yet. `field` may be a whole setting or one key of the brand context. */
export const isSuggested = (draft: Draft, field: string): boolean =>
  draft.suggestedFields.some((f) => f === field || field.startsWith(`${f}.`) || f.startsWith(`${field}.`));

export function SuggestedBadge({ show }: { show: boolean }) {
  return show ? <Badge variant="brand" className="ml-2 align-middle">Suggested</Badge> : null;
}

const PRESETS = [1, 2, 3, 5, 7];

const SCOPES: Array<{ value: FrequencyScope; label: string }> = [
  { value: "all_platforms", label: "Across all selected platforms" },
  { value: "per_platform", label: "Per platform" },
];

const BRAND_FIELDS: Array<{ key: keyof BrandContext; label: string; placeholder: string }> = [
  { key: "brandDescription", label: "Brand description", placeholder: "Who the brand is and what it stands for" },
  { key: "targetAudience", label: "Target audience", placeholder: "Who the content is for" },
  { key: "tone", label: "Tone of voice", placeholder: "For example friendly and expert" },
  { key: "keyMessages", label: "Key messages", placeholder: "What the content must get across" },
];

function Chip({ selected, disabled, onClick, children, role }: { selected: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode; role?: "radio" }) {
  return (
    <button
      type="button"
      role={role}
      {...(role === "radio" ? { "aria-checked": selected } : { "aria-pressed": selected })}
      disabled={disabled}
      onClick={onClick}
      className={cn("chip", selected && "chip-active", disabled && "cursor-not-allowed opacity-60")}
    >
      {children}
    </button>
  );
}

/** Saves what is typed when the field is left; follows the plan when a chat answer changes it. */
function TextSetting({ id, label, value, suggested, multiline, disabled, placeholder, onCommit }: {
  id: string; label: string; value: string; suggested: boolean; multiline?: boolean; disabled: boolean; placeholder?: string; onCommit: (v: string) => void;
}) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  const commit = () => local.trim() !== value.trim() && onCommit(local.trim());
  const Field = multiline ? Textarea : Input;
  return (
    <div>
      <label htmlFor={id} className="type-body-sb-xs text-muted">
        {label}
        <SuggestedBadge show={suggested} />
      </label>
      <Field id={id} value={local} disabled={disabled} placeholder={placeholder} onChange={(e) => setLocal(e.target.value)} onBlur={commit} className="mt-1.5" {...(multiline ? { rows: 2 } : {})} />
    </div>
  );
}

interface Props {
  plan: PlanDetail;
  context: PlanContext;
  canManage: boolean;
  saving: boolean;
  error: string | null;
  /** Every change is a patch built from the settings as they are when it is applied. */
  onPatch: (build: (draft: Draft) => SettingsPatch) => void;
}

/** The questions with constrained answers, as controls under the assistant's prompt. Each change is saved at once. */
export function SetupControls({ plan, context, canManage, saving, error, onPatch }: Props) {
  const d = plan.draftSettings;
  const off = !canManage;
  const { min, max } = context.frequency;
  const presets = PRESETS.filter((n) => n >= min && n <= max);
  const quarters = d.quarter && !context.quarter.options.includes(d.quarter) ? [d.quarter, ...context.quarter.options] : context.quarter.options;
  const [custom, setCustom] = useState(d.postsPerWeek === null ? "" : String(d.postsPerWeek));
  useEffect(() => setCustom(d.postsPerWeek === null ? "" : String(d.postsPerWeek)), [d.postsPerWeek]);
  const customN = Number(custom);
  const customBad = custom !== "" && (!Number.isInteger(customN) || customN < min || customN > max);

  const togglePlatform = (platform: string) =>
    onPatch((cur) => {
      const on = cur.platforms.includes(platform);
      const platforms = on ? cur.platforms.filter((p) => p !== platform) : [...cur.platforms, platform];
      const accountsByPlatform = Object.fromEntries(Object.entries(cur.accountsByPlatform).filter(([p]) => platforms.includes(p)));
      return { platforms, accountsByPlatform };
    });
  const toggleAccount = (platform: string, id: string) =>
    onPatch((cur) => {
      const have = cur.accountsByPlatform[platform] ?? [];
      return { accountsByPlatform: { ...cur.accountsByPlatform, [platform]: have.includes(id) ? have.filter((a) => a !== id) : [...have, id] } };
    });

  return (
    <form aria-label="Plan settings" className="flex flex-col gap-4 rounded-2xl border border-border bg-surface p-4" onSubmit={(e) => e.preventDefault()}>
      <div className="flex items-center justify-between gap-2">
        <p className="type-body-sb-s text-fg">Tell me the basics</p>
        <span className="type-body-r-xs text-muted" aria-live="polite">{saving ? "Saving…" : ""}</span>
      </div>
      {error && <InlineAlert tone="danger">{error}</InlineAlert>}

      <div>
        <label htmlFor="pq-quarter" className="type-body-sb-xs text-muted">
          Planning quarter
          <SuggestedBadge show={isSuggested(d, "quarter")} />
        </label>
        <NativeSelect id="pq-quarter" containerClassName="mt-1.5" value={d.quarter ?? ""} disabled={off} onChange={(e) => onPatch(() => ({ quarter: e.target.value }))}>
          <option value="" disabled>Choose a quarter</option>
          {quarters.map((q) => <option key={q} value={q}>{quarterText(q)}</option>)}
        </NativeSelect>
        <p className="mt-1 type-body-r-xs text-muted">Dates are in WIB (Asia/Jakarta).</p>
      </div>

      <fieldset>
        <legend className="type-body-sb-xs text-muted">
          Platforms
          <SuggestedBadge show={isSuggested(d, "platforms")} />
        </legend>
        {context.platforms.length === 0 ? (
          <InlineAlert tone="warning" className="mt-1.5">No connected platform can be planned yet. Connect an account in Workspace Settings first.</InlineAlert>
        ) : (
          <div className="mt-1.5 flex flex-wrap gap-2">
            {context.platforms.map((p) => (
              <Chip key={p.platform} selected={d.platforms.includes(p.platform)} disabled={off} onClick={() => togglePlatform(p.platform)}>{p.label}</Chip>
            ))}
          </div>
        )}
      </fieldset>

      {d.platforms.map((platform) => {
        const info = context.platforms.find((p) => p.platform === platform);
        if (!info) return null;
        const picked = d.accountsByPlatform[platform] ?? [];
        return (
          <fieldset key={platform}>
            <legend className="type-body-sb-xs text-muted">
              {info.label} accounts
              <SuggestedBadge show={isSuggested(d, "accountsByPlatform")} />
            </legend>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {info.accounts.map((a) => (
                <Chip key={a.id} selected={picked.includes(a.id)} disabled={off} onClick={() => toggleAccount(platform, a.id)}>{a.displayName}</Chip>
              ))}
            </div>
            {picked.length === 0 && <p className="mt-1 type-body-r-xs text-muted">Choose at least one account. Several accounts of one platform share one plan item.</p>}
          </fieldset>
        );
      })}

      <fieldset>
        <legend className="type-body-sb-xs text-muted">
          Posts per week
          <SuggestedBadge show={isSuggested(d, "postsPerWeek")} />
        </legend>
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          {presets.map((n) => (
            <Chip key={n} selected={d.postsPerWeek === n} disabled={off} onClick={() => onPatch(() => ({ postsPerWeek: n }))}>{n} / week</Chip>
          ))}
          <Input
            type="number"
            aria-label="Custom posts per week"
            aria-invalid={customBad || undefined}
            min={min}
            max={max}
            value={custom}
            disabled={off}
            placeholder="Custom"
            onChange={(e) => setCustom(e.target.value)}
            onBlur={() => custom !== "" && !customBad && customN !== d.postsPerWeek && onPatch(() => ({ postsPerWeek: customN }))}
            className="w-24"
          />
        </div>
        {customBad && <p className="mt-1 type-body-r-xs text-red-600">Use a whole number from {min} to {max}.</p>}
      </fieldset>

      <fieldset>
        <legend className="type-body-sb-xs text-muted">
          Frequency applies
          <SuggestedBadge show={isSuggested(d, "frequencyScope")} />
        </legend>
        <div role="radiogroup" aria-label="Frequency scope" className="mt-1.5 flex flex-wrap gap-2">
          {SCOPES.map((s) => (
            <Chip key={s.value} role="radio" selected={d.frequencyScope === s.value} disabled={off} onClick={() => onPatch(() => ({ frequencyScope: s.value }))}>{s.label}</Chip>
          ))}
        </div>
      </fieldset>

      <TextSetting id="pq-objective" label="Primary objective" multiline value={d.objective ?? ""} suggested={isSuggested(d, "objective")} disabled={off} placeholder="What this quarter's content should achieve" onCommit={(v) => onPatch(() => ({ objective: v }))} />

      <div>
        <label htmlFor="pq-content-language" className="type-body-sb-xs text-muted">
          Content language
          <SuggestedBadge show={isSuggested(d, "contentLanguage")} />
        </label>
        <NativeSelect id="pq-content-language" containerClassName="mt-1.5" value={contentLanguageOf(d.contentLanguage)} disabled={off} onChange={(e) => { const contentLanguage = e.target.value as ContentLanguage; onPatch(() => ({ contentLanguage })); }}>
          {CONTENT_LANGUAGE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </NativeSelect>
        <p className="mt-1 type-body-r-xs text-muted">The language the plan&apos;s titles, key messages, captions and Copywriting are written in.</p>
      </div>

      <fieldset className="flex flex-col gap-3">
        <legend className="type-body-sb-xs text-muted">Brand context for this plan</legend>
        {BRAND_FIELDS.map((f) => (
          <TextSetting
            key={f.key}
            id={`pq-brand-${f.key}`}
            label={f.label}
            multiline
            value={d.brandContext[f.key]}
            suggested={isSuggested(d, `brandContext.${f.key}`)}
            disabled={off}
            placeholder={f.placeholder}
            onCommit={(v) => onPatch((cur) => ({ brandContext: { ...cur.brandContext, [f.key]: v } }))}
          />
        ))}
      </fieldset>
    </form>
  );
}
