"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useWorkspace } from "@/context/WorkspaceContext";
import { apiFetch } from "@/lib/api";
import { isOwnerRole } from "@/lib/permissions";

/**
 * The end of the Team tab: leave this workspace (anyone who is not its owner) or delete it (its owner, and never the only one they own).
 * Moved from the old Settings page, whose profile and password now live on My profile.
 */
export function WorkspaceDangerZone() {
  const { activeWorkspace, workspaces } = useWorkspace();
  const { error: toastError } = useToast();
  const [leaving, setLeaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  if (!activeWorkspace) return null;
  const owner = isOwnerRole(activeWorkspace.role);
  const onlyOne = workspaces.filter((w) => isOwnerRole(w.role)).length <= 1;

  return (
    <Card className="gap-0 border-red-200 bg-red-50 p-0">
      <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h3 className="type-body-sb-m text-red-600">{owner ? "Delete workspace" : "Leave workspace"}</h3>
          <p className="mt-0.5 type-body-r-xs text-neutral-500">
            {owner ? (
              <>
                Permanently delete <strong className="text-fg">{activeWorkspace.name}</strong> with its accounts, posts and members.{onlyOne && " You cannot delete the only workspace you own."}
              </>
            ) : (
              <>
                Remove yourself from <strong className="text-fg">{activeWorkspace.name}</strong>. You lose access immediately.
              </>
            )}
          </p>
        </div>
        <Button variant="destructive-outline" className="shrink-0 self-start" disabled={owner && onlyOne} onClick={() => (owner ? setDeleting(true) : setLeaving(true))}>
          {owner ? "Delete workspace" : "Leave workspace"}
        </Button>
      </div>

      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={`Leave ${activeWorkspace.name}?`}
        description="You lose access immediately. An admin can invite you again."
        confirmLabel="Leave"
        pendingLabel="Leaving…"
        tone="danger"
        onConfirm={async () => {
          try {
            await apiFetch(`/workspaces/${activeWorkspace.id}/leave`, { method: "DELETE" });
            window.location.href = "/dashboard";
          } catch (e) {
            toastError(e instanceof Error ? e.message : "Couldn't leave the workspace.");
            throw e;
          }
        }}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={(open) => {
          setDeleting(open);
          if (!open) setTyped("");
        }}
        title="Delete this workspace?"
        description={`All accounts, posts, templates and members of ${activeWorkspace.name} are deleted for good. Type its name to confirm.`}
        confirmLabel="Delete workspace"
        pendingLabel="Deleting…"
        tone="danger"
        confirmDisabled={typed !== activeWorkspace.name}
        onConfirm={async () => {
          try {
            await apiFetch(`/workspaces/${activeWorkspace.id}`, { method: "DELETE" });
            window.location.href = "/dashboard";
          } catch (e) {
            toastError(e instanceof Error ? e.message : "Couldn't delete the workspace.");
            throw e;
          }
        }}
      >
        <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={activeWorkspace.name} aria-label={`Type ${activeWorkspace.name} to confirm`} className="mt-2" />
      </ConfirmDialog>
    </Card>
  );
}
