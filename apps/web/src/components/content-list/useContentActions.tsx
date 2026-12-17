"use client";

import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ContentDrawer } from "@/components/content-list/ContentDrawer";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/Toast";
import { apiFetch } from "@/lib/api";
import { filterOf } from "@/lib/content-list";
import { DELETE_REASON_MAX, approveJob, deleteJob, deleteMany, fetchJob, rejectJob, retryFailed, submitForReview, submitMany } from "@/lib/jobActions";
import type { Job } from "@/lib/jobTypes";
import { MISSING_LABEL, type MissingField } from "@/lib/submitReadiness";
import type { DesignTemplate } from "@/lib/templates";
import { usePermissions } from "@/lib/usePermissions";
import { SENT_FOR_APPROVAL } from "@/lib/post-editor";

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The review dialog opens only after a click: loaded then, so a page that only lists posts, the dashboard above all,
// does not carry it
const ReviewDialog = lazy(() => import("@/components/ReviewDialog").then((m) => ({ default: m.ReviewDialog })));

/** What the actions need to know of a row: which post it is and where it stands. The list and the dashboard each have their own row. */
export interface ActionRow {
  id: string;
  status: string;
  approvalStatus: string | null;
}

/**
 * Everything a list of posts does with a row, for the Content List and for the dashboard's table: open a post in the
 * drawer, tick rows, send them for review, delete them, edit (the editor page), review, retry. `rows` are the rows on screen; `reload` asks
 * for them again after a change. `layer` is the drawer and the dialogs: render it once, anywhere in the page.
 *
 * `keepGone`: the Content List keeps a tick when its row is on another page (the person turns pages and ticks on). A list
 * that shows only its first rows, like the dashboard's, passes false: a row that is no longer listed is no longer ticked,
 * or the bar would count, and Delete would reach, a post nobody can see.
 */
export function useContentActions({ rows, reload, keepGone = true }: { rows: readonly ActionRow[]; reload: () => void; keepGone?: boolean }) {
  const router = useRouter();
  const { success, error: toastError } = useToast();
  const { canEditContent, canManagePosts, canReview, canSubmitOwn } = usePermissions();

  const [openId, setOpenId] = useState<string | null>(null);
  // The rows ticked, with their status: the bar offers only what each of them may do (a page turn keeps them)
  const [picked, setPicked] = useState<Map<string, ActionRow>>(new Map());
  const selected = useMemo(() => new Set(picked.keys()), [picked]);
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<DesignTemplate[]>([]);
  const [reviewing, setReviewing] = useState<Job | null>(null);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  // An approver who deletes tells Marketing why (optional)
  const [reason, setReason] = useState("");

  // The design references are for the drawer and the review dialog only: asked the first time one is wanted (a page that
  // only lists posts does not ask), and once. A failed answer leaves the list empty, as it always did.
  const lookups = useRef<Promise<unknown> | null>(null);
  function loadLookups() {
    lookups.current ??= apiFetch<{ templates: DesignTemplate[] }>("/templates").then((d) => setTemplates(d.templates)).catch(() => {});
    return lookups.current;
  }
  useEffect(() => {
    if (openId !== null) void loadLookups();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- loadLookups only reads a ref
  }, [openId]);

  // A tick whose row has left the list is dropped (only for lists that show just their first rows: see `keepGone`)
  const listed = useMemo(() => new Set(rows.map((r) => r.id)), [rows]);
  useEffect(() => {
    if (keepGone) return;
    setPicked((prev) => {
      const stay = [...prev].filter(([id]) => listed.has(id));
      return stay.length === prev.size ? prev : new Map(stay);
    });
  }, [listed, keepGone]);

  const clear = () => setPicked(new Map());
  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Map(prev);
      const row = rows.find((r) => r.id === id);
      if (!next.delete(id) && row) next.set(id, row);
      return next;
    });
  const toggleAll = (ids: string[], on: boolean) =>
    setPicked((prev) => {
      const next = new Map(prev);
      for (const id of ids) {
        const row = rows.find((r) => r.id === id);
        if (!on) next.delete(id);
        else if (row) next.set(id, row);
      }
      return next;
    });

  // Only a plain draft is sent for review: one that is in review, sent back by the reviewer (until an edit changes it),
  // scheduled, out or failed is not, so the bar does not offer to send it.
  // The page's own row wins over the one kept when it was ticked: a post sent from the drawer since is in review now.
  const submittable = [...picked.values()].filter((p) => filterOf(rows.find((r) => r.id === p.id) ?? p) === "draft").map((p) => p.id);

  /** Open the full post in the review dialog (it needs the whole content, not the list's light rows). */
  async function openReview(id: string) {
    try {
      const [job] = await Promise.all([fetchJob(id), loadLookups()]);
      setOpenId(null);
      setReviewing(job);
    } catch (e) {
      toastError(errorText(e));
    }
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const sendForReview = (id: string) =>
    run(async () => {
      await submitForReview(id);
      success(SENT_FOR_APPROVAL);
      setOpenId(null);
      reload();
    });

  const submitSelected = () =>
    run(async () => {
      const res = await submitMany(submittable);
      if (res.submitted.length > 0) success(`Sent ${res.submitted.length} to the admin for approval.`);
      if (res.skipped.length > 0) {
        const first = res.skipped[0];
        const why = first.missing ? `missing ${first.missing.map((m) => MISSING_LABEL[m as MissingField] ?? m).join(", ")}` : first.reason.toLowerCase();
        toastError(`Skipped ${res.skipped.length}: "${first.title}" ${why}${res.skipped.length > 1 ? " and more" : ""}.`);
      }
      clear();
      reload();
    });

  const retry = (id: string) =>
    run(async () => {
      await retryFailed(id);
      success("Retrying failed platforms…");
      reload();
    });

  async function confirmDelete(ids: string[]) {
    const why = canReview ? reason.trim() || undefined : undefined;
    const removed = ids.length === 1 ? (await deleteJob(ids[0], why), 1) : await deleteMany(ids, why);
    // the server skips posts that are not the person's own, are publishing right now, or wait for review
    const skipped = "The rest are not yours, are publishing right now, or are waiting for review.";
    if (removed === 0) toastError(`Nothing was deleted. ${skipped}`);
    else if (removed < ids.length) success(`Deleted ${removed} of ${ids.length} posts. ${skipped}`);
    else success(`Deleted ${removed} post${removed === 1 ? "" : "s"}.`);
    clear();
    setOpenId(null);
    reload();
  }

  const layer = (
    <>
      <ContentDrawer
        id={openId}
        templates={templates}
        canEdit={canEditContent}
        canManage={canManagePosts}
        canReview={canReview}
        canSubmitOwn={canSubmitOwn}
        onClose={() => setOpenId(null)}
        onEdit={(id) => router.push(`/jobs/${id}/edit`)}
        onReview={openReview}
        onSubmit={sendForReview}
        onRetry={retry}
        onDelete={(id) => setDeleting([id])}
        onChanged={(message) => {
          success(message);
          reload();
        }}
      />

      {/* nothing to show while a dialog loads: it opens a moment after the click, and the drawer is still on screen */}
      <Suspense fallback={null}>
        {reviewing && (
          <ReviewDialog
            job={reviewing}
            templates={templates}
            onClose={() => setReviewing(null)}
            onApprove={async () => {
              try {
                await approveJob(reviewing);
                success("Approved: the post is scheduled.");
                window.dispatchEvent(new CustomEvent("ph:post-scheduled"));
              } catch (e) {
                toastError(errorText(e));
                throw e;
              }
              setReviewing(null);
              reload();
            }}
            onReject={async (note) => {
              try {
                await rejectJob(reviewing, note);
                success("Rejected: sent back to the creator with your note.");
              } catch (e) {
                toastError(errorText(e));
                throw e;
              }
              setReviewing(null);
              reload();
            }}
          />
        )}
      </Suspense>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleting(null);
            setReason("");
          }
        }}
        title={deleting && deleting.length > 1 ? `Delete ${deleting.length} posts?` : "Delete this post?"}
        description={canReview ? "This permanently deletes the post and cannot be undone. Marketing is told it was deleted." : "This permanently deletes the post and cannot be undone."}
        confirmLabel="Delete"
        pendingLabel="Deleting…"
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await confirmDelete(deleting);
          } catch (e) {
            toastError(errorText(e));
            throw e;
          }
        }}
      >
        {canReview && (
          <label className="mt-2 flex flex-col gap-1.5 type-body-m-xs text-neutral-950">
            Reason for Marketing (optional)
            <Textarea value={reason} maxLength={DELETE_REASON_MAX} rows={3} onChange={(e) => setReason(e.target.value)} placeholder="Why is it being deleted?" />
          </label>
        )}
      </ConfirmDialog>
    </>
  );

  return {
    openId,
    open: setOpenId,
    /** Opens the review dialog of a post without going through the drawer. */
    review: openReview,
    selected,
    count: picked.size,
    toggle,
    toggleAll,
    clear,
    submittable: submittable.length,
    busy,
    submitSelected,
    askDeleteSelected: () => setDeleting([...picked.keys()]),
    layer,
  };
}
