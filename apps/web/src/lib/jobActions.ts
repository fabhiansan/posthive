// What a person can do to a post from the Content List, as plain calls to the API. Moved here from the old
// Posts page as they were (same routes, same bodies); the page owns the toasts and the reloading.
import { apiFetch } from "./api";
import type { DesignRequestView, Job } from "./jobTypes";
import type { SubmissionArtifact } from "./submissions";

/** The whole post, as the editor page and the review dialog take it. */
export const fetchJob = (id: string) => apiFetch<Job>(`/jobs/${id}`);

/** Approve = schedule: the creator's requested time if it is still ahead, else five minutes from now. */
export function approveJob(job: Job): Promise<Job> {
  const requested = job.scheduledFor ? new Date(job.scheduledFor) : null;
  const when = requested && requested > new Date() ? requested.toISOString() : new Date(Date.now() + 5 * 60_000).toISOString();
  return apiFetch<Job>(`/jobs/${job.id}/schedule`, { method: "POST", body: JSON.stringify({ scheduledFor: when }) });
}

/** Schedules a no-approval Canvas post with the design files the page drew (the server keeps them as the post's publish snapshot). */
export const scheduleCanvasPost = (id: string, body: { scheduledFor: string; instanceVersion: number; artifacts: SubmissionArtifact[] }) =>
  apiFetch<Job>(`/jobs/${encodeURIComponent(id)}/schedule`, { method: "POST", body: JSON.stringify(body) });

export const rejectJob = (job: Job, note: string) => apiFetch<Job>(`/jobs/${job.id}/reject`, { method: "POST", body: JSON.stringify({ note }) });

export const submitForReview = (id: string) => apiFetch<Job>(`/jobs/${id}/submit`, { method: "POST" });

export interface BulkSubmitResult {
  submitted: string[];
  skipped: { id: string; title: string; reason: string; missing?: string[] }[];
}

export const submitMany = (ids: string[]) => apiFetch<BulkSubmitResult>("/jobs/submit-bulk", { method: "POST", body: JSON.stringify({ ids }) });

export const retryFailed = (id: string) => apiFetch(`/jobs/${id}/retry-failed`, { method: "POST" });

/** What the person found on the platform for a send whose outcome the server could not confirm (status `post_unknown`). */
export type ReconcileBody = { action: "published"; externalId: string } | { action: "not_published"; confirmDuplicateRisk: true };

export const reconcileTarget = (jobId: string, targetId: string, body: ReconcileBody) =>
  apiFetch<{ status: string; target: { id: string; status: string } }>(`/jobs/${encodeURIComponent(jobId)}/targets/${encodeURIComponent(targetId)}/reconcile`, { method: "POST", body: JSON.stringify(body) });

/** `reason`: an approver tells Marketing why (optional, at most 500 characters); the server sends it with the notification. */
export const deleteJob = (id: string, reason?: string) =>
  apiFetch(`/jobs/${id}`, { method: "DELETE", ...(reason ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }) } : {}) });

/** One request for many; if it fails the posts are deleted one by one, so a partial success still counts. */
export async function deleteMany(ids: string[], reason?: string): Promise<number> {
  try {
    const res = await apiFetch<{ deleted: number }>("/jobs/bulk", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, ...(reason ? { reason } : {}) }) });
    return res.deleted;
  } catch {
    let deleted = 0;
    for (const id of ids) {
      try {
        await deleteJob(id, reason);
        deleted++;
      } catch { /* the next one may still go */ }
    }
    return deleted;
  }
}

/** A designer of the workspace, for the "Designer (PIC)" select. */
export interface Designer {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export const listDesigners = () => apiFetch<{ designers: Designer[] }>("/design-requests/designers").then((d) => d.designers);

export interface DesignRequestInput {
  assigneeId: string;
  /** An ISO instant, or null for no deadline (optional). */
  deadline: string | null;
  brief: string;
  referenceUrl: string;
  /** false saves the brief; true sends it to the designer and locks it. */
  send: boolean;
}

export const saveDesignRequest = (jobId: string, body: DesignRequestInput) =>
  apiFetch<{ request: DesignRequestView }>(`/jobs/${jobId}/design-request`, { method: "PUT", body: JSON.stringify(body) }).then((r) => r.request);

export const cancelDesignRequest = (jobId: string) =>
  apiFetch<{ request: DesignRequestView }>(`/jobs/${jobId}/design-request/cancel`, { method: "POST" }).then((r) => r.request);

/** The most an approver can write when deleting a post: the same limit the server holds. */
export const DELETE_REASON_MAX = 500;
