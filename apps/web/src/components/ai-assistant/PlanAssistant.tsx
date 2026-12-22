"use client";

import { useState } from "react";
import { BotIcon, PlusIcon } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { planQuarterErrorMessage, quarterText, type PlanStatus, type PlanSummary } from "@/lib/planQuarter";
import { ChatPanel } from "./ChatPanel";
import { ConfirmCard } from "./ConfirmCard";
import { PlanView } from "./PlanView";
import { RevisionCard } from "./RevisionCard";
import { SetupControls } from "./SetupControls";
import { usePlanQuarter } from "./usePlanQuarter";

const STATUS: Record<PlanStatus, { label: string; variant: "info" | "warning" | "success" }> = {
  collecting: { label: "Collecting details", variant: "info" },
  confirmed: { label: "Confirmed", variant: "warning" },
  active: { label: "Active", variant: "success" },
};

const VIEW_ONLY = "View only — Plan the Quarter with AI is managed by Marketing in Team Mode.";

const planOption = (p: PlanSummary) => `${p.quarter ? quarterText(p.quarter) : "New plan"} · ${STATUS[p.status].label}${p.itemCount ? ` · ${p.itemCount} items` : ""}`;

/** Plan the Quarter with AI: the existing plan view inside /assistant. */
export function PlanAssistant() {
  const q = usePlanQuarter();
  const [notice, setNotice] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const { context, plan } = q;
  const canManage = !!context?.canManage;
  const brandContext = plan
    ? plan.status === "collecting"
      ? plan.draftSettings.brandContext
      : plan.brandContext ?? plan.confirmedSettings?.brandContext ?? plan.draftSettings.brandContext
    : null;
  const hasBrandContext = brandContext ? Object.values(brandContext).some((value) => value.trim() !== "") : false;

  async function changePlan(run: () => Promise<void>) {
    setSwitching(true);
    setPlanError(null);
    setNotice(null);
    try {
      await run();
    } catch (e) {
      setPlanError(planQuarterErrorMessage(e, "Couldn't open that plan. Try again."));
    } finally {
      setSwitching(false);
    }
  }

  let body: React.ReactNode;
  if (q.loading) {
    body = (
      <div role="status" aria-label="Loading" className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
        <Skeleton className="h-[32rem] rounded-2xl" />
        <Skeleton className="h-[32rem] rounded-2xl" />
      </div>
    );
  } else if (q.loadError) {
    body = (
      <InlineAlert tone="danger" title="The AI Assistant didn't load">
        {q.loadError}
        <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={q.retryLoad}>Try again</Button>
      </InlineAlert>
    );
  } else if (!context?.canView) {
    body = <EmptyState icon={<BotIcon />} title="No access" description="You don't have access to Plan the Quarter with AI in this workspace." />;
  } else if (!plan) {
    body = <EmptyState icon={<BotIcon />} title="No plan yet" description="Plan the Quarter with AI is managed by Marketing in Team Mode. Plans will show here once Marketing starts one." />;
  } else {
    body = (
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
        <ChatPanel
          key={`chat-${plan.id}`}
          plan={plan}
          canManage={canManage}
          hasBrandContext={hasBrandContext}
          onSend={(text) => {
            setNotice(null);
            return q.send(text);
          }}
          basics={plan.status === "collecting" && context ? (
            <SetupControls plan={plan} context={context} canManage={canManage} saving={q.saving} error={q.settingsError} onPatch={(build) => void q.patchDraft(build)} />
          ) : undefined}
        >
          {plan.status === "active" && plan.pendingRevision && context && (
            <RevisionCard
              key={plan.pendingRevision.id}
              planId={plan.id}
              revision={plan.pendingRevision}
              items={plan.items}
              context={context}
              canManage={canManage}
              onPlan={q.commit}
              onDone={setNotice}
            />
          )}
          {notice && <InlineAlert tone="success">{notice}</InlineAlert>}
        </ChatPanel>

        {context && (plan.status === "active" ? (
          <PlanView key={`plan-${plan.id}`} plan={plan} context={context} canManage={canManage} onPlan={q.commit} />
        ) : (
          <ConfirmCard plan={plan} context={context} canManage={canManage} onConfirm={q.confirm} onRetry={q.retryGeneration} />
        ))}
      </div>
    );
  }

  return (
    <>
      {context && !q.loading && !q.loadError && context.canView && (
        <div className="flex flex-wrap items-center gap-2">
          {plan && (
            <>
              <Badge variant={STATUS[plan.status].variant}>{STATUS[plan.status].label}</Badge>
              <Badge variant="plain">{quarterText(plan.quarter ?? plan.draftSettings.quarter)}</Badge>
            </>
          )}
          {q.plans.length > 1 && plan && (
            <NativeSelect
              aria-label="Plan"
              containerClassName="w-auto min-w-64"
              value={plan.id}
              disabled={switching}
              onChange={(e) => void changePlan(() => q.switchPlan(e.target.value))}
            >
              {q.plans.map((p) => <option key={p.id} value={p.id}>{planOption(p)}</option>)}
            </NativeSelect>
          )}
          {canManage && plan && (
            <Button type="button" variant="secondary" size="sm" disabled={switching} onClick={() => void changePlan(q.startNewPlan)}>
              <PlusIcon />
              New plan
            </Button>
          )}
        </div>
      )}

      {context?.canView && !canManage && !q.loading && <InlineAlert tone="info" role="status">{VIEW_ONLY}</InlineAlert>}
      {planError && <InlineAlert tone="danger">{planError}</InlineAlert>}

      {body}
    </>
  );
}
