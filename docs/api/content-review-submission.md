# Content review and submission — API contract

How a Marketing post becomes a review request, and how an admin approves or sends it
back. Written from the API source (`apps/api/src/routes/jobs.ts`), not from memory.
Where an endpoint does not exist, that is stated instead of invented.

The Admin "My Tasks" page (`/tasks` for an owner or an admin, `docs/design/My Task · Admin (Approve - Reject).png`)
is built on these endpoints plus §5.5 and §5.6 below; the page itself is not described here.

Base URL: `NEXT_PUBLIC_API_URL` (`http://localhost:3001` in development). All routes
require a logged-in session (the web app sends its auth cookies); roles below are the
caller's role in the **workspace that owns the post**.

---

## 1. Workspace configuration and roles

| Requirement | Where | Default |
|---|---|---|
| `Workspace.approvalRequired` | `/team` in the web app, or `PATCH /workspaces/:id` | off |
| Marketing needs a content role (`owner`, `admin`, `member`) | `WorkspaceMember.role` | — |
| Approving/sending back needs `owner` or `admin` | `isManageRole` | — |
| With approval on, `owner` and `admin` do NOT create or edit posts: Marketing does | `isContentEditorRole(role, approvalRequired)` | — |

`POST /jobs/:id/submit` answers `400 "Approval is not enabled for this workspace"`
when `approvalRequired` is off. The web app hides the action for the same reason
(`canSubmitOwn` in `apps/web/src/lib/permissions.ts`).

With approval on, the approvers only review. `POST /jobs`, `PATCH /jobs/:id`, `/jobs/:id/submit`, the design request, the Studio export and the same actions of the public API and MCP answer 403 `FORBIDDEN` for them. They keep approve, reject, delete and retry. Deleting tells the author and the sender (`post_deleted`, with the optional `reason`, max 500); a designer with the request still open gets `task_cancelled`. With approval off the owner and the admin write as before.

With approval off, Marketing schedules directly (`POST /jobs/:id/schedule`, a
manage-only action) and never submits.

> Known bug, not fixed here: `PATCH /workspaces/:id` rejects `{ approvalRequired: false }`
> with `400 "Nothing to update"` (`apps/api/src/routes/workspaces.ts:120`), so the flag
> can be turned on through the API but only off through the database.

---

## 2. Content and submission states

`PostJob.status` and `PostJob.approvalStatus` together:

| Marketing sees | `status` | `approvalStatus` | Marketing can edit | Can submit |
|---|---|---|---|---|
| Draft | `draft` | `null` | yes | yes |
| In Review | `draft` | `pending` | **no** (403 `IN_REVIEW`) | no (409) |
| Changes Requested | `draft` | `rejected` | yes | yes, after an edit clears `rejected` |
| Approved | `pending` | `approved` | **no** (403 `FORBIDDEN`) | no (409) |
| Scheduled / published | `pending` / `published` | any | no | no |

Each `ContentSubmission` row has its own `status`: `pending`, `approved`,
`changes_requested`, `superseded`. A submission is immutable once decided; a new send
adds `number + 1` and only marks a still-`pending` row `superseded`.

Editing a draft that is `pending` or `rejected` clears the review fields
(`shouldResetReview` in `apps/api/src/lib/jobEditRules.ts`), which is what makes a
sent-back post submittable again.

---

## 3. Marketing: submit a post

`POST /jobs/:id/submit` — implemented.

**Auth:** session + content role (`owner`, `admin`, `member`) on the post's workspace.

**Body**

```json
{ "instanceVersion": 7,
  "artifacts": [
    { "platform": "linkedin", "format": "pdf", "slides": 3, "width": 1080, "height": 1350,
      "files": ["/uploads/ab12.pdf"] },
    { "platform": "instagram", "format": "png", "slides": 3, "width": 1080, "height": 1350,
      "files": ["/uploads/cd34.png", "/uploads/ef56.png", "/uploads/gh78.png"] }
  ] }
```

The body is optional **only** for a post with no Canvas design. A post whose content has
`canvasInstanceId` must send both fields:

- `instanceVersion` — the Canvas instance version the files were drawn from.
- `artifacts` — one package per review platform that is a target of the post
  (`linkedin`, `instagram`). Single Image: one file per platform. Carousel: LinkedIn is
  exactly one multi-page PDF; Instagram is one image per slide, in slide order.

Files must already be uploaded through `POST /upload?keep=1` and be the caller's own.
The server re-reads each file and checks size, PDF page count against the deck's slide
count, and image dimensions before accepting.

**Prerequisites:** workspace approval on; post is a plain draft; not already in review;
not sent back without an edit; no design request awaiting a designer; all review fields
present (`missingForReview`: title, date, caption, content type, format, a platform, and
media — a Canvas design counts as media).

**Success `200`:** the updated post plus `submission` (the new immutable snapshot).

**Errors**

| Status | `code` / body | Cause |
|---|---|---|
| 400 | `ARTIFACTS_INVALID` | body failed schema |
| 400 | "Approval is not enabled for this workspace" | flag off |
| 403 | `FORBIDDEN` / `IN_REVIEW` | wrong role, or the admin locked the post |
| 409 | `IN_DESIGN` | a sent design request is still open |
| 409 | `STALE_INSTANCE` / `STALE_DESIGN` | design changed since the files were drawn |
| 409 | "Already awaiting review" | double submit from a stale tab |
| 409 | `NEEDS_CHANGES` | sent back; edit first |
| 409 | "Only drafts can be submitted for review" | already approved/scheduled |
| 422 | `INCOMPLETE` + `missing[]` | required fields absent |
| 422 | `ARTIFACTS_REQUIRED` | Canvas post without packages |

**Side effects:** claims the uploaded files, writes the `ContentSubmission` snapshot and
its `mediaUrls`, sets `approvalStatus: "pending"`, notifies the workspace's admins
(`review_submitted`). Nothing is scheduled or published.

---

## 4. Canvas hand-off

A Canvas post's packages are drawn in the browser (the API has no renderer). The flow
never leaves Content Detail:

1. Content Detail saves the post and mounts `CanvasSubmitter` in the background — the
   button reads `Working…` and stays disabled. No route changes; the Canvas Studio is
   not opened for submission.
2. The submitter loads the instance with the Studio's own loader (`useOpenedDesign` +
   `instanceSource`: same engine, fonts, decoded images), composes every slide with
   `composeSlides`, and draws it with the Studio's renderer (`SlideRasterizer`, the same
   offscreen stages Export uses). Each review platform's package is packed with
   `packSubmission`, uploaded, and sent with `POST /jobs/:id/submit` carrying
   `instanceVersion` (the saved deck's version) and `artifacts`.
3. On success the page reloads the post and shows `In Review`, staying where it is. On
   any failure it deletes only the files that attempt uploaded, shows the reason, and
   restores Submit for Review; the post stays editable.

Drawing runs once per click: a single `canvasSend` value mounts one submitter, and the
button is disabled while it runs. A second send of a post already waiting is refused by
the server (`409 "Already awaiting review"`). The Studio has no Submit button of its own
and its `?submit=1` hand-off was removed — Content Detail is the single entry point.

A sent-back post with a Canvas design can be sent again after its deck changes: the
submit route accepts `approvalStatus: "rejected"` when the live instance version is newer
than the newest submission's `instanceVersion`. Editing the title or caption is not
required, because the correction lives in the design.

`content.canvasExport` is the disposable **preview** and is never used as submission
media. Attaching or detaching a preview cannot touch a submission.

---

## 5. Admin: review queue and decision

### 5.1 Listing — exists, generic

There is **no** dedicated review endpoint. Use the job list:

`GET /jobs?status=review&limit=50&cursor=…`

- `status=review` → `{ status: "draft", approvalStatus: "pending" }`.
- `status=rejected` → sent back; `status=draft` → drafts only (excludes both).
- `review=pending` is the legacy spelling of `status=review`.
- Response `{ items, nextCursor, hasMore }`. Each item carries `approvalStatus`,
  `reviewNote`, `reviewedByUserId`, `reviewedAt`, `targets`, and `submissions` (newest
  first).

`GET /jobs/counts` returns the per-filter totals (`all`, `draft`, `review`, `rejected`,
`pending`, `done`, `failed`) for a badge.

Visibility follows the caller's role: admins see the workspace's posts.

### 5.2 Detail — exists

`GET /jobs/:id` returns the post with `targets`, `designRequest` and `submissions`
(newest first). The newest submission is what the admin is deciding on:

```json
{ "id": "…", "number": 2, "status": "pending",
  "content": { "title": "…", "text": "…" }, "commentText": "…",
  "targets": [{ "accountId": "…", "platform": "linkedin", "displayName": "…" }],
  "canvasInstanceId": "…", "instanceVersion": 9,
  "artifacts": [{ "platform": "linkedin", "format": "pdf", "slides": 3,
                  "width": 1080, "height": 1350, "files": ["/uploads/ab12.pdf"] }],
  "mediaUrls": ["/uploads/ab12.pdf", "/uploads/cd34.png"],
  "submittedByUserId": "…", "submittedAt": "…",
  "reviewedByUserId": null, "reviewedAt": null, "note": null }
```

Render the artifact list, not `content.mediaUrls`: the snapshot's `artifacts` are the
exact files the admin is approving, in slide order. The web `ReviewDialog` reads them
through `reviewSubmission()` in `apps/web/src/lib/submissions.ts`.

### 5.3 Approve — `POST /jobs/:id/schedule` (semantics: approve **and** schedule)

Implemented, manage roles only.

```json
{ "scheduledFor": "2026-12-01T09:00:00.000Z" }
```

- `scheduledFor` is required (`400` otherwise). Approval and scheduling are one step, so
  an admin must pick a publish time.
- `403` for a member; `404` if not visible; `409 "Only draft jobs can be scheduled"` if
  the post is not a draft; `402` when the plan's scheduling limit is reached; `409` when
  the design request or the target accounts block promotion.
- On success: `status: "pending"`, `scheduledFor` set, `approvalStatus: "approved"`,
  `reviewNote` cleared, the `pending` submission stamped `approved` with reviewer and
  date, the publish job queued, and the submitter notified (`post_approved`).
- All of it in one transaction: a failure leaves the post in review with its snapshot
  still `pending`.

**Gap:** there is no approve-without-scheduling call. If a UI must approve without choosing a
time, a new endpoint is needed — do not fake it by calling this with a made-up date. The
bulk route (§5.6) never invents a date either: a post with no date, or one that has passed,
is skipped.

### 5.4 Changes requested — `POST /jobs/:id/reject`

Implemented, manage roles only.

```json
{ "note": "Slide 2 has the old logo." }
```

- `note` is required, trimmed, 1–2000 characters (`400 "A review note is required"`).
- `403` for a member; `404` if not visible; `409 "Only posts awaiting review can be
  rejected"` unless the post is `status: "draft"` **and** `approvalStatus: "pending"`.
- On success: `approvalStatus: "rejected"`, `reviewNote` set, reviewer and date stamped,
  the `pending` submission stamped `changes_requested` with the same note, and the
  submitter notified (`post_sent_back`).
- The post becomes editable for Marketing again. Its next edit clears `rejected`, and a
  new send creates submission `number + 1`; the earlier snapshot keeps its status, note
  and media forever.

#### 5.4.1 Per-slide comments, revision categories and the revision edit

A body with any of `revisionCategories`, `generalNote`, `textSuggestions` or `comments` is the structured reject (`lib/reviewReject.ts`);
otherwise the `{ note }` request (and review-bulk) is unchanged. Strict body:
`{ submissionId, revisionCategories, generalNote?, textSuggestions?: { title?, text? }, comments?: [{ targetId, body }] }`
(an unknown key, including the old `note` and a comment's `categories`: 400 `INVALID_REQUEST`; no `submissionId`: 400 `SUBMISSION_REQUIRED`).
It is stored on the submission (migration `20261219140000_review_feedback_refinement`): `revisionCategories` (`[]`, `["text_data"]`,
`["design"]` or `["text_data","design"]`, canonical order), `generalNote` (trimmed, 1..2000 code points, else null) and `textSuggestions`
(only the fields that differ from the submitted snapshot; the live post is never edited). All three are written once, with the decision,
and are immutable afterwards (CHECKs + guard trigger); pending, approved and legacy rows read `[]` / null / null.

- Checked in this order: role, post, `NOT_PENDING` / `STALE_SUBMISSION`, `INVALID_TARGET` (unknown, foreign or repeated `targetId`, even with
  a blank body), categories, text, then what each category needs.
- `400 CATEGORY_REQUIRED` "Choose what needs revision: Text / Data, Design, or both." - none, null or `[]`.
- `400 INVALID_CATEGORY` "Choose Text / Data, Design, or both." - unknown, repeated, more than two, or not a list;
  "Design comments require Design to be selected." - a non-blank comment without `design`.
- `400 INVALID_TEXT` (NUL), `400 NOTE_TOO_LONG` (General Note > 2000 code points), `400 COMMENT_TOO_LONG` (> 2000), `400 INVALID_SUGGESTION`
  (title > 200, or a changed suggestion without `text_data`).
- `text_data` needs a changed suggestion or a General Note (`400 TEXT_DATA_REQUIRED` "Change the title or caption, or write a General Note.");
  `design` needs at least one non-blank slide comment (`400 COMMENT_REQUIRED` "Write feedback for at least one slide to send this back."); a
  General Note never replaces it. Both categories need both.
- The legacy note (submission `note`, post `reviewNote`, notification excerpt of 300 characters, never splitting a surrogate pair) is the General
  Note, else the Design rollup (one line per comment in slide order, `Slide 2 [Design]: body`; with one target `[Design] body`), else
  `Text / Data suggestions: Content title, Caption.` (only the changed fields). New comments store `categories: ["design"]`; old rows keep both.
  One `rejected` activity entry (fields `revisionCategories`, `generalNote`, `textSuggestions`, `slideComments`, those present).
- Account deletion erases the reviewer's `note` and `generalNote`; categories, suggestions and comments stay.
- `GET /jobs/:id/review` and `GET /jobs/:id/submissions/:submissionId/review` return `submission.revisionCategories`, `.generalNote`,
  `.textSuggestions`, `.note` and `comments[].categories`.
- `PATCH /jobs/:id` takes an optional `preserveRejection: true`. It keeps the post sent back (status, note, reviewer) when Marketing edits a
  rejected draft in a team-mode workspace, the content really changed, the Canvas link did not, and the latest submission is `changes_requested`;
  the approved / publishing snapshot pointers are still cleared and no submission is created. Otherwise it is ignored (the decision is cleared as before).
- `POST /jobs/:id/submit` on a rejected draft needs proof of a correction: a newer Canvas deck version, or content (Canvas link ignored),
  first comment or target accounts that differ from the `changes_requested` snapshot; otherwise `409 NEEDS_CHANGES`.
- `GET /jobs/list` and `/jobs/calendar` with `filter=rejected` and neither `quarter` nor `plan` span all quarters (`quarter: null`, no plan card).
### 5.5 The approver's list — `GET /review-tasks?tab=pending|approved|rejected|all&page=`

Owner and admin only (`403` otherwise). Ten rows a page. The whole workspace, never a
person's own: `jobVisibilityWhere` lets an owner or an admin see a draft that was sent back
(`approvalStatus: "rejected"`) as well as one in review, so the Rejected tab is not empty and
`GET /jobs/:id` opens them (a designer still gets `404`).

```json
{ "counts": { "pending": 3, "approved": 12, "rejected": 2, "all": 17, "approvedThisWeek": 4, "urgent": 1 },
  "tab": "pending", "total": 3, "page": 1, "pageCount": 1, "pageSize": 10,
  "items": [{ "id": "…", "title": "…", "scheduledFor": "…|null", "channels": ["linkedin"],
              "path": "A|B|null", "review": "pending|approved|rejected", "postStatus": "draft",
              "submittedBy": "Rina Anggraini", "submitCount": 2, "designer": "Rina Sari|null",
              "attachments": [{ "platform": "linkedin", "format": "pdf" }],
              "reviewedBy": "…|null", "reviewedAt": "…|null", "note": "…|null" }] }
```

- Tabs: `pending` = draft + pending; `rejected` = draft + rejected; `approved` = every post with
  `approvalStatus: "approved"` (scheduled, published or failed); `all` = the three.
- Order: soonest go-live first (no date last); `approved` newest approval first.
- `approvedThisWeek`: approved since Monday 00:00 WIB (`reviewedAt`). `urgent`: pending posts that
  go live within 24 hours or whose time has passed. The epoch is "no date" and is never urgent.
- `path`: `B` when a designer was asked, `A` when the post has a Studio design, else `null` (an upload).
- `attachments` come from the newest `pending` submission, so a post sent by a route that makes no
  snapshot (the public API, MCP) has none; `POST /jobs/submit-bulk` does make one per post, in the same
  transaction as the status change, with no artifacts (a Canvas post is skipped, never bulk-sent). `submitCount` 2 or more means "resubmitted".
- Rows carry these fields only; the content JSON never leaves the server.

### 5.6 Many at once — `POST /jobs/review-bulk`

Owner and admin only, 20 requests a minute, 1–50 ids.

```json
{ "ids": ["…", "…"], "action": "approve" }
{ "ids": ["…", "…"], "action": "reject", "note": "Slide 2 has the old logo." }
```

- `reject` needs a note (`400 NOTE_REQUIRED`); one note goes to every post.
- Each post is answered by the same code as `/schedule` and `/reject`, one by one, so a post that
  cannot be answered never stops the others. The answer is `{ "done": ["id"], "skipped": [{ "id", "title",
  "code", "error" }] }`.
- `approve` schedules each post at **its own** `scheduledFor`. A post with no date, the epoch, or a
  date that is not in the future is skipped with `DATE_PASSED`: it is never moved to "now", or a pile
  of posts would go out at the same moment. The approver opens that post and approves it with a time.
- Skipped, not failed: `NOT_PENDING` (already answered, not in review, not in this workspace), and the
  single route's own refusals (`IN_DESIGN`, no account, an incompatible design, `PLAN_LIMIT`).
- Each answered post notifies its sender, as the single routes do.

---

## 6. Integration checklist for a My Tasks UI

1. `GET /review-tasks` for the queue and its cards (§5.5); `GET /jobs?status=review` and `GET /jobs/counts` still work for the Content List. Marketing's own list is `GET /my-tasks?tab=todo|waiting|done|all&page=` (member only, 403 for the others).
2. `GET /jobs/:id` on open; show `submissions[0]` (newest) and its `artifacts` — a PDF
   link for LinkedIn, ordered slide links for Instagram.
3. `POST /jobs/:id/reject` with a required note for "Changes requested".
4. `POST /jobs/:id/schedule` with `scheduledFor` for approval — and remember it also
   schedules publishing; a time picker is part of the action.
5. Re-fetch the post after either call; do not patch `approvalStatus` client-side.
6. Expect `409` on a stale decision and show the message verbatim.

**Not available:** a submission-detail endpoint (`GET /submissions/:id`), an
approve-without-scheduling endpoint, a per-submission decision endpoint, and any
server-side pagination of submissions (they come embedded in the post). All four are
additions, not existing contracts.

---

## 7. Files worth reading before changing this

- `apps/api/src/routes/jobs.ts` — submit, schedule, reject, list, detail.
- `apps/api/src/lib/contentSubmission.ts` — artifact schema and byte validation.
- `apps/api/src/lib/submitReadiness.ts` — required fields (mirrored in web).
- `apps/api/src/lib/jobEditRules.ts` — who may edit which state, and the lock messages.
- `apps/api/src/lib/mediaDelete.ts` — reference counting; `ContentSubmission.mediaUrls`
  is scanned so preview cleanup can never delete submission files.
- `apps/web/src/lib/submissions.ts` — client types, packing, `reviewSubmission()`.
- `apps/web/src/components/canvas/CanvasSubmitter.tsx` — the background draw + upload + submit.
- `apps/web/src/components/canvas/SlideRasterizer.tsx` and `composeSlides.ts` — the one renderer and one composition rule, shared with the Studio.
- `apps/web/src/components/canvas/InstanceEditor.tsx` — the Studio editor (no submit action of its own).
