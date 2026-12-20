// The Admin's "Previous rejection" card on a resubmission: what the earlier rejected submissions of the post actually said.
// Everything is read from those submissions (never the pending one) and nothing here writes.
import { shortName } from "./dashboard-format";
import { fetchJob } from "./jobActions";
import type { ContentSubmissionView } from "./submissions";
import {
  SUGGESTION_LABEL, isGeneratedLegacyRollup, isStructuredRejection, rejectedMoment, revisionCategories, revisionComments, revisionSuggestions,
} from "./revision";
import { fetchSubmissionReview, reviewMoment, type ReviewCategory, type ReviewPage } from "./review";

/** One earlier rejection, ready to draw. `detailed` is false when only the list row was available (the detail call failed). */
export interface PreviousRejectionRecord {
  id: string;
  number: number;
  submitter: string | null;
  /** When Marketing sent it (a different moment from `rejectedAt`). */
  submittedAt: string | null;
  /** `ContentSubmission.reviewedAt`: when the Admin sent it back. */
  rejectedAt: string | null;
  detailed: boolean;
  categories: ReviewCategory[];
  /** The structured general note, or the older rejection's own note (never a note the server generated from the comments). */
  note: string | null;
  suggestions: { key: "title" | "text"; label: string; original: string; proposed: string }[];
  /** Design comments grouped by slide, in slide order. */
  slides: { targetId: string; label: string; comments: { id: string; body: string; authorName: string }[] }[];
}

type Row = Pick<ContentSubmissionView, "id" | "number" | "status" | "note" | "submittedAt" | "reviewedAt">;

/** The rejected submissions BEFORE the pending one, oldest first (ties on number broken by the rejection time). */
export function priorRejections(submissions: readonly Row[] | undefined, currentNumber: number): Row[] {
  return (Array.isArray(submissions) ? submissions : [])
    .filter((s) => s.status === "changes_requested" && s.number < currentNumber)
    .sort((a, b) => a.number - b.number || (a.reviewedAt ?? "").localeCompare(b.reviewedAt ?? ""));
}

export function previousRejectionRecord(row: Row, review: ReviewPage | null): PreviousRejectionRecord {
  const categories = revisionCategories(review);
  const comments = revisionComments(review);
  const suggested = revisionSuggestions(review);
  const content = review?.content ?? {};
  const note = review
    ? (isStructuredRejection(review) ? review.submission.generalNote : isGeneratedLegacyRollup(review) ? "" : review.submission.note ?? row.note ?? "")?.trim() ?? ""
    : (row.note ?? "").trim();
  const slides: PreviousRejectionRecord["slides"] = [];
  for (const c of comments) {
    let group = slides.find((s) => s.targetId === c.targetId);
    if (!group) slides.push((group = { targetId: c.targetId, label: c.slide, comments: [] }));
    group.comments.push({ id: c.id, body: c.body, authorName: c.authorName });
  }
  return {
    id: row.id,
    number: row.number,
    submitter: review?.submission.submitter?.name ? shortName(review.submission.submitter.name) : null,
    submittedAt: row.submittedAt ?? review?.submission.submittedAt ?? null,
    rejectedAt: row.reviewedAt,
    detailed: review !== null,
    categories,
    note: note || null,
    suggestions: (["title", "text"] as const).filter((k) => suggested[k] !== undefined).map((k) => ({
      key: k, label: SUGGESTION_LABEL[k], original: (content[k] ?? "").trim(), proposed: suggested[k]!,
    })),
    slides,
  };
}

/** "Rejected Thu, 05 Mar 2026, 09:14 · Sent Wed, 04 Mar 2026 · 10:12": the rejection moment is `reviewedAt`, the send moment is separate. */
export function recordTimes(r: Pick<PreviousRejectionRecord, "rejectedAt" | "submittedAt">): string {
  return [r.rejectedAt ? `Rejected ${rejectedMoment(r.rejectedAt)}` : "", r.submittedAt ? `Sent ${reviewMoment(r.submittedAt)}` : ""].filter(Boolean).join(" · ");
}

/** The post's earlier rejected submissions with their own detail. A detail call that fails leaves that record with its note only. */
export async function loadPreviousRejections(jobId: string, currentNumber: number): Promise<PreviousRejectionRecord[]> {
  const job = await fetchJob(jobId);
  const rows = priorRejections(job.submissions, currentNumber);
  const reviews = await Promise.allSettled(rows.map((r) => fetchSubmissionReview(jobId, r.id)));
  return rows.map((row, i) => previousRejectionRecord(row, reviews[i].status === "fulfilled" ? reviews[i].value : null));
}
