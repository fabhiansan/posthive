"use client";

import { useState } from "react";
import { LoaderCircleIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { Button } from "@/components/ui/button";
import { CONTENT_LANGUAGE_OPTIONS, contentLanguageOf, missingSettings, planQuarterErrorMessage, platformLabel, accountNames, quarterText, type PlanContext, type PlanDetail } from "@/lib/planQuarter";
import { isSuggested, SuggestedBadge } from "./SetupControls";

const SCOPE_TEXT = { all_platforms: "across all selected platforms", per_platform: "per platform" } as const;
const BRAND_LABELS = [
  ["brandDescription", "Brand"],
  ["targetAudience", "Audience"],
  ["tone", "Tone"],
  ["keyMessages", "Key messages"],
] as const;

function Row({ label, suggested, children }: { label: string; suggested?: boolean; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 border-b border-border py-2.5 last:border-b-0 sm:grid-cols-[8.5rem_1fr] sm:gap-3">
      <dt className="type-body-sb-xs text-muted">
        {label}
        <SuggestedBadge show={!!suggested} />
      </dt>
      <dd className="min-w-0 type-body-r-s break-words text-fg">{children}</dd>
    </div>
  );
}

interface Props {
  plan: PlanDetail;
  context: PlanContext;
  canManage: boolean;
  onConfirm: () => Promise<void>;
  onRetry: () => Promise<void>;
}

/**
 * The one card that gathers what the plan will be made from. While collecting it is the preview with Confirm & Create Plan; the plan
 * is not made before that click. A plan that was confirmed but not generated (the AI failed) offers Retry plan generation.
 */
export function ConfirmCard({ plan, context, canManage, onConfirm, onRetry }: Props) {
  const [busy, setBusy] = useState<"confirm" | "retry" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const confirmed = plan.status === "confirmed";
  const d = plan.draftSettings;
  const s = confirmed && plan.confirmedSettings ? plan.confirmedSettings : d;
  const brand = (confirmed && plan.brandContext) || s.brandContext;
  const missing = missingSettings(s, context.frequency);
  const mark = (field: string) => !confirmed && isSuggested(d, field);

  async function run(kind: "confirm" | "retry") {
    setBusy(kind);
    setError(null);
    try {
      await (kind === "confirm" ? onConfirm() : onRetry());
    } catch (e) {
      setError(planQuarterErrorMessage(e, kind === "confirm" ? "Couldn't create the plan. Try again." : "Couldn't generate the plan. Try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label="Plan settings confirmation" className="card flex flex-col gap-4 p-4 md:p-5">
      <div>
        <h2 className="type-head-sb-3 text-fg">{confirmed ? "Plan settings confirmed" : "Confirm your plan settings"}</h2>
        <p className="mt-1 type-body-r-s text-muted">
          {confirmed
            ? "These settings are locked in. The plan itself still has to be generated."
            : "Review everything the plan will be made from. Values marked Suggested come from the AI and are only used once you confirm."}
        </p>
      </div>

      <dl>
        <Row label="Quarter" suggested={mark("quarter")}>
          {quarterText(s.quarter)}
          {plan.period && <span className="block type-body-r-xs text-muted">{plan.period.start} to {plan.period.end} (WIB)</span>}
        </Row>
        <Row label="Objective" suggested={mark("objective")}>{s.objective?.trim() || <span className="text-muted">Not set yet</span>}</Row>
        <Row label="Content language" suggested={mark("contentLanguage")}>{CONTENT_LANGUAGE_OPTIONS.find((o) => o.value === contentLanguageOf(s.contentLanguage))?.label}</Row>
        <Row label="Brand context" suggested={mark("brandContext")}>
          <ul className="flex flex-col gap-1">
            {BRAND_LABELS.map(([key, label]) => (
              <li key={key}>
                <span className="type-body-sb-xs text-muted">{label}: </span>
                {brand[key].trim() || <span className="text-muted">Not set</span>}
                <SuggestedBadge show={mark(`brandContext.${key}`) && !mark("brandContext")} />
              </li>
            ))}
          </ul>
        </Row>
        <Row label="Platforms" suggested={mark("platforms")}>
          {s.platforms.length ? s.platforms.map((p) => platformLabel(context, p)).join(", ") : <span className="text-muted">None chosen</span>}
        </Row>
        <Row label="Accounts" suggested={mark("accountsByPlatform")}>
          {s.platforms.length === 0 ? (
            <span className="text-muted">Choose a platform first</span>
          ) : (
            <ul className="flex flex-col gap-1">
              {s.platforms.map((p) => {
                const names = accountNames(context, p, s.accountsByPlatform[p] ?? []);
                return (
                  <li key={p}>
                    <span className="type-body-sb-xs text-muted">{platformLabel(context, p)}: </span>
                    {names.length ? names.join(", ") : <span className="text-muted">No account chosen</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </Row>
        <Row label="Frequency" suggested={mark("postsPerWeek") || mark("frequencyScope")}>
          {s.postsPerWeek === null ? <span className="text-muted">Not set yet</span> : `${s.postsPerWeek} post${s.postsPerWeek === 1 ? "" : "s"} per week`}
          {s.frequencyScope && <span className="block type-body-r-xs text-muted">Counted {SCOPE_TEXT[s.frequencyScope]}</span>}
        </Row>
      </dl>

      {error && <InlineAlert tone="danger">{error}</InlineAlert>}

      {confirmed ? (
        <>
          {!error && busy !== "retry" && <InlineAlert tone="warning">The plan wasn&apos;t generated. Your settings are saved, so you can try again.</InlineAlert>}
          <Button type="button" disabled={!canManage || busy !== null} onClick={() => void run("retry")}>
            {busy === "retry" && <LoaderCircleIcon className="animate-spin" aria-hidden />}
            {busy === "retry" ? "Generating plan…" : "Retry plan generation"}
          </Button>
        </>
      ) : (
        <>
          {canManage && missing.length > 0 && <p className="type-body-r-xs text-muted">Still needed: {missing.join(", ")}.</p>}
          <Button type="button" disabled={!canManage || busy !== null || missing.length > 0} onClick={() => void run("confirm")}>
            {busy === "confirm" && <LoaderCircleIcon className="animate-spin" aria-hidden />}
            {busy === "confirm" ? "Creating your plan…" : "Confirm & Create Plan"}
          </Button>
        </>
      )}
      {busy === "confirm" && <p role="status" className="type-body-r-xs text-muted">The AI is generating your proposed plan. This can take a little while.</p>}
    </section>
  );
}
