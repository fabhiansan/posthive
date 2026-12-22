"use client";

import { useEffect } from "react";
import { BotIcon } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { OnePostChat } from "./OnePostChat";
import { OnePostDraftPanel } from "./OnePostDraftPanel";
import { useOnePost } from "./useOnePost";

/** One post from scratch: chat on the left, the proposed draft (before it is saved) on the right. */
export function OnePostAssistant({ onCreatingChange }: { onCreatingChange?: (creating: boolean) => void }) {
  const p = useOnePost();
  const { creating } = p;

  // Tells the page while Create draft is in flight (it holds the mode switch); cleared on unmount.
  useEffect(() => {
    onCreatingChange?.(creating);
    return () => onCreatingChange?.(false);
  }, [creating, onCreatingChange]);

  if (p.loading) {
    return (
      <div role="status" aria-label="Loading" className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
        <Skeleton className="h-[32rem] rounded-2xl" />
        <Skeleton className="h-[32rem] rounded-2xl" />
      </div>
    );
  }
  if (p.loadError) {
    return (
      <InlineAlert tone="danger" title="One post from scratch didn't load">
        {p.loadError}
        <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={p.retryLoad}>Try again</Button>
      </InlineAlert>
    );
  }
  if (!p.context?.canView) {
    return <EmptyState icon={<BotIcon />} title="No access" description="You don't have access to One post from scratch in this workspace." />;
  }
  const context = p.context;
  const canManage = context.canManage;
  const locked = !canManage || !!p.draft || p.creating;

  return (
    <>
      {!canManage && <InlineAlert tone="info" role="status">View only — One post from scratch is managed by Marketing in Team Mode.</InlineAlert>}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)]">
        <OnePostChat
          messages={p.messages}
          proposalExists={!!p.proposal}
          disabled={locked}
          sending={p.sending}
          onSend={p.send}
        />
        <OnePostDraftPanel
          context={context}
          proposal={p.proposal}
          accountIds={p.accountIds}
          preservedFields={p.preservedFields}
          canManage={canManage}
          draft={p.draft}
          busy={p.creating || p.sending}
          creating={p.creating}
          error={p.draftError}
          onEdit={p.editField}
          onAccounts={p.setAccounts}
          onCreate={() => void p.createDraft()}
        />
      </div>
    </>
  );
}
