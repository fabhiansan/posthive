"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";

/**
 * Marketing sends a delivered design back to the designer. When the Admin rejected the post, their note is shown here and
 * goes with the request (the server reads it from the post): Marketing only adds its own spec.
 */
export function DesignRevisionButton({ postId, onChanged, adminNote }: { postId: string | (() => Promise<string>); onChanged: (result: unknown) => void; adminNote?: string | null }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const forward = Boolean(adminNote);
  const title = forward ? "Forward revision to designer" : "Request design revision";
  return <>
    <Button variant={forward ? "default" : "secondary"} onClick={() => { setError(""); setOpen(true); }}>{title}</Button>
    <ConfirmDialog open={open} onOpenChange={setOpen} tone="default" size="compact" title={`${title}?`} description={forward ? "The Admin's feedback goes with it. Add what the designer should change. Submit to Admin stays off until the revised design is sent back." : "Tell the designer what to change. Submit to Admin stays off until the revised design is sent back."} confirmLabel={forward ? "Send to designer" : "Send revision request"} pendingLabel="Sending…" confirmDisabled={!note.trim()} onConfirm={async () => {
      try {
        const id = typeof postId === "function" ? await postId() : postId;
        const result = await apiFetch(`/jobs/${encodeURIComponent(id)}/design-request/revision`, { method: "POST", body: JSON.stringify({ note: note.trim() }) });
        setNote("");
        onChanged(result);
      } catch (e) { setError(e instanceof Error ? e.message : "Could not request the revision."); throw e; }
    }}>
      {forward && (
        <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 type-body-r-s text-red-600">
          <p className="type-body-sb-xs">Admin feedback · sent with it</p>
          <p className="mt-1 whitespace-pre-wrap break-words">{adminNote}</p>
        </div>
      )}
      <label htmlFor="revision-note" className="mt-3 type-body-sb-xs">{forward ? "Revision spec for the designer" : "Design changes needed"}</label>
      <Textarea id="revision-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={4} />
      {error && <p role="alert" className="type-body-r-s text-red-600">{error}</p>}
    </ConfirmDialog>
  </>;
}
