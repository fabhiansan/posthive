# Lilt — CLAUDE.md

Social media scheduling SaaS. Schedule posts to Bluesky, Threads, Instagram, LinkedIn, Mastodon, YouTube, Facebook Pages, Pinterest, Telegram, Nostr, X (Twitter), Discord, Tumblr, and Lemmy from a single UI. Self-hostable, open-source (AGPL-3.0).

---

## Monorepo Structure

```
social-scheduler/
├── apps/
│   ├── api/          Fastify v4 backend (Node.js, TypeScript, ESM)
│   ├── web/          Next.js 16 frontend (App Router, TypeScript)
│   ├── mcp/          MCP stdio server (Claude Code / Cursor / local agents)
│   ├── canvas/       Lilt Canvas engine (Konva, document model, undo history; consumed as source by web)
│   └── cli/          Command-line client (login / logout, stored credentials)
├── .claude/
│   └── TASKS.md      Feature backlog and completed work
└── CLAUDE.md         This file
```

---

## Running the Project

```bash
# Both apps in parallel
pnpm dev

# Individual
pnpm dev:api      # API on http://localhost:3001
pnpm dev:web      # Web on http://localhost:3000

# Database
cd apps/api
pnpm db:studio    # Prisma Studio at http://localhost:5555
pnpm db:migrate   # Run pending migrations
pnpm db:seed-dev <password>   # Local dev only: workspace with admin@/marketing@/designer@gmail.com
```

---

## API — `apps/api`

**Stack:** Fastify v4 · Prisma 5 · Postgres · BullMQ · Redis (Upstash) · TypeScript ESM

**Entry:** `src/index.ts` — registers CORS, routes, starts worker

### Routes
| File | Prefix | Purpose |
|------|--------|---------|
| `routes/auth.ts` | `/auth/*` | JWT login/register + Threads, Instagram, LinkedIn, YouTube, Facebook, Pinterest, Mastodon, Twitter, Discord, Tumblr OAuth + Lemmy credential connect |
| `routes/accounts.ts` | `/accounts` | List/disconnect social accounts |
| `routes/accountGroups.ts` | `/account-groups` | Workspace Settings > Account groups. A group is a SOURCE account plus the accounts it is MIRRORED to, with a mirroring on/paused switch (`AccountGroup.sourceAccountId` + `mirroring`). Read by every role; written by owner/admin and by Marketing with access to all groups (`requireAccountsRole`, `mayManageAccounts` in `lib/auth/withAuth.ts`; the same rule connects, reconnects and disconnects an account; Marketing limited to some groups only reads, or it could put any account in its own group). `GET` answers each group's state (`mirroring`, `paused` when it is off or an account of it needs a reconnect, `plain` for an old group with no source) and the cards' numbers (`lib/accountGroups.ts`). Mirroring is applied when a post goes out (`lib/mirroring.ts`, called by the runner): the mirrors of every mirroring group whose source is one of the post's accounts become targets, once, and a failure never stops the post; a repeating post does not copy them (the group decides again each time) |
| `routes/workspaces.ts` | `/workspaces*` | Workspaces, members and invites. `GET …/members` also answers each person's team (derived from the role, no field), the account groups they may post to (`WorkspaceMember.allGroups` + `WorkspaceMemberGroup`; owner and admin are never limited) and the plan's seats; `PATCH …/members/:id` sets the role (owner) and the groups (owner/admin); an invite carries `allGroups` + `groupIds` (checked again on accept); `POST …/invites/:id/resend` sends a fresh link. A person limited to some groups may post only to the accounts of those groups (`lib/accountAccess.ts`, 403 `ACCOUNT_NOT_ALLOWED` on `POST /jobs`, `PATCH /jobs/:id`, the public API and MCP; for a mirroring group only its SOURCE is pickable, the mirrors arrive by mirroring). **Team mode** (`lib/auth/teamMode.ts`): a workspace with at least one Marketing member (role `member`) needs approval, so `approvalRequired` is no longer a switch: it is worked out on every request from the members (`TEAM_SELECT` + `inTeamMode`, read by `getWorkspaceAccess` and `withApiKey`; `GET /workspaces` asks one grouped query for all the person's workspaces) and never stored. The last Marketing person leaving, being removed or deleting the account puts the workspace back; a pending invite and a team of only admins or designers do not count. `PATCH /workspaces/:id` renames only (it ignores `approvalRequired`); the `Workspace.approvalRequired` column is kept for rollback and not read. Solo rules (a workspace with no Marketing) are unchanged and on hold |
| `routes/jobs.ts` | `/jobs` | CRUD + reschedule + delete scheduled posts. **In team mode (`approvalRequired`, see `routes/workspaces.ts`), owner and admin only review: they cannot create, edit, submit, ask a designer or use the Studio on a post (403 `FORBIDDEN`, `isContentEditorRole(role, approvalRequired)` in `lib/auth/withAuth.ts`, `canEditJob` for PATCH and the Studio export, the public API and MCP too); Marketing writes. With no Marketing (approval off) a solo owner still writes. Approvers keep approve and reject only: with approval on, delete and retry are Marketing's too (`isContentEditorRole`; the Content List is read-only for owner/admin). With approval on Marketing never schedules: `POST /jobs` with `draft: false` answers 403 `SUBMIT_REQUIRED` (save a draft, then Send for Approval) and the editor's button is Send for Approval. (`POST /jobs/:id/schedule` still has a branch for Marketing scheduling its own draft with approval off; having Marketing means approval is on, so it is a guard that cannot be reached today.) Sending posts for approval e-mails the owners and admins except the sender, one after another, with a link to `/jobs?open=<id>` (`lib/reviewEmail.ts`; a failure goes to the log and Sentry and never fails the send).** `DELETE /jobs/:id` and `/jobs/bulk` take an optional `reason` (max 500) and, when an owner or admin deletes, tell the author and the sender (`post_deleted`) and the designer of a request still with them (`task_cancelled`), see `deletionRows`. `PATCH /jobs/:id` sends only the keys that changed (`CONTENT_KEYS` in the file): a key left out keeps its stored value, so a page that edits a few fields never wipes the rest of a post's JSON. The content also holds `format` (`single` or `carousel`, required before review: `missingForReview`), `designFigmaUrl` (the link to the customised design, https only) and `canvasInstanceId` + `canvasTemplateId` (the Canvas design the post opened from a template; saving them is not an edit, so it never sends a post back out of review: `sameContent` ignores them). A draft may have no account yet; scheduling needs one |
| `routes/jobsList.ts`, `routes/plans.ts` | `/jobs/list`, `/jobs/calendar`, `/jobs/:id/detail`, `/plans` | The Content List and Plan Quartal. `GET /jobs/:id/detail` also answers `history` (the post's audit trail, newest first, owner/admin/Marketing only: the designer never gets the key; see `PostActivity`). A list is about ONE QUARTER (`?quarter=2026-Q1`, by the post's WIB date; an undated post counts in the quarter we are in; left out: the current quarter when it has posts, else the newest with posts) or ONE PLAN (`?plan=<id>`, `PostJob.planId`); the rows, the status counts and the calendar follow it. `meta=1` also answers `quarters` (the pills, newest first, counted in JS from the visible posts' dates, `QUARTER_LIMIT`) and the `plan` card. `GET /plans` (owner, admin, Marketing) lists every imported plan (`ContentPlan`) with the posts the person sees and how many went out, filtered in JS (`lib/contentPlans.ts`: search, publish status, imported by, year, imported on) with facets counted over all plans. **A post dated in a quarter that is over is read-only** (`lib/quarter.ts`, 409 `PAST_QUARTER`): `canEditJob` (PATCH, design export), design request PUT/cancel/revision, submit and bulk submit, MCP `update_post`; approve, reject, delete and retry are not edits and stay. A post with no date is never locked |
| `routes/reviewTasks.ts` | `/review-tasks` | The approver's My Task (owner and admin only): one page of one tab (pending, approved, rejected, all) with the cards' counts (pending, approved, rejected, approved this week since Monday 00:00 WIB, urgent = pending and live within 24 h or past). Rows are the fields of `lib/reviewTasks.ts` (path A/B, sender, round, designer, attachments from the pending `ContentSubmission`, reviewer, note), never the content JSON. `POST /jobs/review-bulk` (in `routes/jobs.ts`) approves or rejects up to 50 posts through the same `approvePost` / `rejectPost` as the single routes: an approval schedules each post at its OWN date and skips one with no date or a past one (`DATE_PASSED`), a reject takes one required note; it answers `{ done, skipped }`. An owner or an admin also sees another person's draft that was sent back (`isDraftVisibleTo` / `jobVisibilityWhere`), so the Rejected tab has rows and the drawer opens them |
| `routes/myTasks.ts` | `/my-tasks` | Marketing's My Task (member only; the approvers and the design team have their own): the person's OWN posts (the one they wrote, sent for review, or asked a designer for, `mineWhere` in `lib/myTasks.ts`) in four tabs. To do: sent back, a design that came back, failed, and a plain draft going live within 7 days or already past (the epoch and a plan file's archive drafts are not due). Waiting: in review, or with a designer. Done: scheduled or published. The cards carry sent back and design ready |
| `routes/designTasks.ts` | `/design-tasks*` | The design team's My Task (designer role only; every query carries the assignee, so another designer's task is a 404): the list with tabs and counts, one task, `POST …/check-link` (format + Figma's public oEmbed, `lib/figmaCheck.ts`), `PUT …/draft` (the designer's own link and note, private until Done) and `POST …/done` (re-checks the link, locks the request, copies the link to `designFigmaUrl`, notifies and e-mails Marketing) |
| `routes/notifications.ts` | `/notifications*` | The bell for every role: the latest 50 rows of the person in this workspace, an unread count, mark one or all as read. Rows hold facts only (`Notification`: kind, post, actor); `lib/notifications.ts` joins the title and thumbnail at read time, and a failed write never fails the action it reports |
| `routes/designRequests.ts` | `/design-requests/designers`, `/jobs/:id/design-request` | Path B of the Edit Content page: Marketing asks a designer for a post's design. `PUT` saves the brief (`send: false`) or sends it (`send: true`: locked); `POST …/cancel` takes a sent one back (the brief stays). One row per post (`DesignRequest`), a plain draft only (not in review, not scheduled); the designer must be a `designer` member of the workspace; the deadline is required to SEND (`DEADLINE_REQUIRED`; Save brief may omit it) (an ISO instant, WIB date + time in the UI): it is later than now and strictly before the publishing date AND time (`deadlineProblem` in `lib/designRequest.ts`; a post with no date, the epoch, only needs "later than now"); a publishing time moved before a sent request's deadline afterwards only shows a warning on the page. While a request is `sent`, `POST /jobs/:id/submit`, `/jobs/submit-bulk` and `/jobs/:id/schedule` (on a plain draft) answer 409 `IN_DESIGN` / skip it, in the write's own WHERE (`NOT_IN_DESIGN`). `GET /design-requests/designers` is for Marketing and admins and answers name + photo only (no e-mail). A `done` request (the designer answered, `routes/designTasks.ts`) is locked: a PUT answers 409 `REQUEST_DONE` and Marketing cannot cancel it; its Figma link is copied into the post's `designFigmaUrl`. Send and cancel notify the designer (`task_assigned`, `task_cancelled`) |
| `routes/upload.ts` | `/upload` | Image/video upload → local disk or Supabase Storage |
| `routes/billing.ts` | `/billing` | Dodo Payments checkout + webhook |
| `routes/user.ts` | `/user` | Profile info + `/auth/refresh` (rate-limited 20/15 min) |
| `routes/profilePhoto.ts` | `/user/avatar` | Profile photo: POST (JPG/PNG/WebP, 5 MB, ≥400×400, sharp crops it to a 400×400 WebP in `avatars/`) and DELETE; the old file is removed |
| `routes/twoStep.ts` | `/user/two-step/*`, `/auth/login/two-step` | Two-step verification (authenticator app, `lib/totp.ts` is RFC 6238 on node:crypto, no library): start → enable (password AND the first code; shows 8 recovery codes once) → disable / new codes (password AND a code). A login with the right password and two-step on answers `202 { twoStepRequired, challenge }` and opens no session until `/auth/login/two-step` gets a code (5 tries counted in the write, 5 minutes, one live challenge per person; 10 wrong codes in 15 minutes lock the 6-digit code, every guess is written before it is checked and a guess the lock refuses takes its line back so retrying never extends the 15 minutes; a recovery code is never locked, so someone who only has the password cannot shut the owner out). Neither password reset nor Google/LinkedIn sign-in opens a session for a two-step account: the person logs in with email and password and is asked for the code. The anonymous guessing routes are rate-limited by IP only (`lib/ipRateLimit.ts`), because the app-wide limiter keys on a header the client chooses. Fastify trusts `X-Forwarded-For` only from private proxies (`TRUSTED_PROXIES`: Caddy in Docker is 172.x, Railway is 100.64.x), so `req.ip` is the visitor; the API port is also open directly, so never `trustProxy: true` |
| `routes/apiKeys.ts` | `/user/api-keys` | Create / list / revoke API keys (Pro/Team) |
| `routes/publicApi.ts` | `/api/v1` | Public REST API — accounts, posts, upload, templates |
| `routes/mcp.ts` | `/mcp` | MCP Streamable HTTP server (Bearer + key-in-URL) |
| `routes/oauth.ts` | `/oauth`, `/.well-known` | OAuth 2.0 + PKCE server for Claude.ai MCP connector |
| `routes/templates.ts` | `/templates` | Design templates: one per content category (Figma link, optional preview, format, platforms); write = designer only; a new one is a Draft, `PATCH /templates/:id/status` publishes it, and only the designer's `GET /templates` lists drafts (the public API and MCP list published only). A carousel template keeps one image per slide with an optional short name (`slideUrls`/`slideLabels`, two same-length columns read as one `slideImages` list by `lib/templates.ts`; they are claimed, owned and protected like the preview, and `withoutTemplateMedia` checks them) and a `captionGuideline` for Marketing (shown on the detail page and in `DesignReferenceCard`; never copied into a post, not in the public API or MCP: those use `TEMPLATE_SELECT`, which must not grow). `GET /templates/:id/usage` (designer only) counts the posts of the template's category and those in review, for the Unpublish and Delete dialogs; a post has no link to a template, so "of this category" is a text match on the post's JSON, and only the app's own category names count (the same rule as `normalizeCategory`; an import's unknown category is "uncategorized" everywhere). An edit that sends no `slideImages` / `captionGuideline` (an editor from before them, open across a deploy) keeps both: a missing field is "keep", an empty one is "clear". Never copied into posts |
| `routes/canvas.ts`, `routes/canvasReview.ts` | `/canvas/*` | Lilt Canvas. Designer only: designs, immutable published revisions (with a server-derived manifest of what Marketing may change), the link to a template, the review queue and decision. Owner/admin/member: personal design instances of a published template (only the text and image fields its manifest allows), submit for design review (an immutable snapshot composed on the server), read-only submission history, archive instead of delete once submitted. Every route has a per-person rate limit and authenticates through `lib/canvasAuthGate.ts`, which bounds the authentication work failed or revoked credentials can cause (it is not a flood protection; its address-based budgets are per visitor only where `req.ip` is the visitor, see the header of that file). Image assets are private (`GET /canvas/assets/:id/content`) and work only with `STORAGE_PROVIDER=local`: on R2 or Supabase they answer 501 `CANVAS_STORAGE_UNSUPPORTED` and everything else (shapes, text, save, publish, review, export) still works. A PNG or SVG import becomes one raster image layer: an SVG is parsed against an allowlist and rasterized (3072px long edge), so its shapes and text are not editable and SVGs that use `<style>` or `style=""` are rejected. Design review is separate from the PostJob approval flow |

### Content review: submission and admin decisions

API-first: `POST /jobs/:id/submit` (Marketing, approval-enabled workspaces, Canvas packages from the Studio via `?submit=1`), the queue `GET /jobs?status=review`, the detail `GET /jobs/:id` (its `submissions` array, newest first, holds the immutable snapshot and `artifacts`), approve `POST /jobs/:id/schedule` (approves **and** schedules, needs `scheduledFor`; owner or admin only, never the designer) and changes-requested `POST /jobs/:id/reject` (note required). Exact contracts, states, errors and the known gaps are in `docs/api/content-review-submission.md`; the approver's My Task page is `/tasks` for an owner or an admin (`routes/reviewTasks.ts`, `GET /review-tasks`, and `POST /jobs/review-bulk` to approve or reject many at once).

### Platform Adapters — `src/adapters/`
Each adapter implements `PlatformAdapter` from `types.ts`:
- `bluesky.ts` — AT Protocol (app password auth)
- `threads.ts` — Meta Threads API (OAuth 2.0, 60-day tokens)
- `instagram.ts` — Instagram Business API (OAuth 2.0, image/carousel/reel/story publishing)
- `linkedin.ts` — LinkedIn UGC API (OAuth 2.0, text + image posts)
- `mastodon.ts` — Mastodon API (OAuth 2.0, any instance; SSRF protection on instanceUrl)
- `youtube.ts` — YouTube Data API v3 (Google OAuth 2.0, resumable video upload; type = short/video)
- `facebook.ts` — Facebook Graph API v21.0 (OAuth 2.0, page access tokens, text/photo/video/carousel)
- `pinterest.ts` — Pinterest API v5 (OAuth 2.0, Pins with image required; sandbox mode supported)
- `telegram.ts` — Telegram Bot API (bot token + channel username, no OAuth)
- `twitter.ts` — X/Twitter API v2 (OAuth 1.0a HMAC-SHA1, up to 4 images; Pro/Team only)
- `nostr.ts` — Nostr protocol (keypair auth, Kind 1 notes, NIP-92 image tags, no OAuth)
- `discord.ts` — Discord webhook API (OAuth 2.0, webhook auto-created per channel)
- `tumblr.ts` — Tumblr API v2 (OAuth 1.0a HMAC-SHA1, NPF text + image posts; tokens never expire)
- `lemmy.ts` — Lemmy API v3 (username/password → JWT per post; community posts; any instance; no OAuth)

**Register adapters in `src/adapters/index.ts`** — add to the array to enable.

### Key Libraries
- **`lib/encryption.ts`** — AES-256-GCM encrypt/decrypt for credentials. Key from `ENCRYPTION_KEY` env (64-char hex).
- **`lib/storage.ts`** — `StorageAdapter` interface. `LocalDiskStorage` (dev) or `SupabaseStorage` (prod).
- **`lib/queue.ts`** — BullMQ queue setup. `schedulePostJob(id, date)` enqueues a job.
- **`lib/worker.ts`** — BullMQ worker. Processes jobs: refresh token → create post → create comment → update status.
- **`lib/auth/`** — `localAuth.ts` (JWT, bcrypt) or `supabaseAuth.ts`. Switch via `AUTH_PROVIDER` env.
- **`lib/plans.ts`** — plan limits (account count, etc.) per billing tier.
- **`lib/publishError.ts`** — `explainPublishError(platform, err)` turns any platform failure into one or two plain sentences (what happened, what to do); the runner stores that in `PostJobTarget.error` and the drawer, the activity line and the failure e-mail show it. The raw answer stays in the log and Sentry. Adapters throw `PublishError(label, body, status)`. Also `textLimitProblem` (a post over a platform's limit fails with the number, before the platform is called; it counts graphemes like the compose page, so an emoji is one character). Only LinkedIn throws `PublishError`; the other adapters throw `Error("... failed: <text>")` and the status is read from the text.

### Job State Machine (per PostJobTarget)
```
pending → running → post_done → comment_done (= done on PostJob)
                 ↘ post_failed
                              ↘ comment_failed
```

---

## MCP — `apps/mcp`

**Stack:** TypeScript ESM · `@modelcontextprotocol/sdk` stdio transport

Standalone stdio MCP server for local agents (Claude Code, Cursor). Calls the Lilt REST API using env vars. Run with:

```bash
cd apps/mcp
POSTHIVE_API_URL=https://your-api POSTHIVE_API_KEY=ph_xxx node dist/index.js
```

All 10 tools mirror the HTTP MCP server: `list_accounts`, `create_post`, `get_post`, `list_scheduled_posts`, `approve_draft`, `update_post`, `duplicate_post`, `delete_post`, `list_templates`, `create_from_template`.

---

## Web — `apps/web`

**Stack:** Next.js 16 App Router · React 18 · Tailwind CSS · TypeScript

### Pages
| Route | File | Purpose |
|-------|------|---------|
| `/` | `app/page.tsx` | Landing page (public) |
| `/compose` | `app/compose/page.tsx` | Add Content: the same editor as `/jobs/[id]/edit` for a post that does not exist yet (`components/post-editor`). `/compose?template=<id>` fills pillar + category; `?design=` is the Canvas review hand-off |
| `/jobs/[id]/edit` | `app/jobs/[id]/edit/page.tsx` | Edit Content (docs/design/Edit Content · Path A, Path B): A basics, B design path (a template + Open Studio Editor in a new tab, or Assign to Designer), C upload design (PNG/JPG ≤ 10 MB, one file per slide), D preview + review workflow, a sticky Cancel / Save as Draft / Submit bar. On Path B card C is hidden until the designer's request is Done (`shownPath` in `DesignPathCard.tsx`), and every successful submit returns to `/jobs`. Only LinkedIn and Instagram are shown; a save sends only what changed, so what the page does not show (YouTube fields, other channels, per-channel text, a first comment) stays as stored. Not for the design team (`lib/permissions.ts`) |
| `/tasks` | `app/tasks/page.tsx` | My task, one link and three pages by role: the designer's design tasks (`components/design-tasks`; `/tasks/[id]` is the task, with Send design to Marketing) or, for an owner and an admin, the approval queue (`components/review-tasks`: tabs, a table with checkboxes on pending rows only, a pending row opens the review dialog, the bar approves or rejects what is ticked) or, for Marketing, its own to-do list (`components/my-tasks`: To do / Waiting / Done / All, no checkboxes; a post to fix, send or finish opens the editor, any other row opens the drawer) |
| `/jobs` | `app/jobs/page.tsx` | Content List — quarter pills (`PlanBar`, one per quarter with its count), the plan card (`PlanCard`: name, file, imported on / by, contents, Plan history), table, Kanban and calendar views + the post drawer. `?plan=<id>` (from Plan Quartal) shows one plan, `?quarter=` one quarter. A post of a quarter that is over has no Edit Content, Submit or Request design revision in the drawer (`lib/quarter.ts`, the server refuses too) |
| `/jobs/plans` | `app/jobs/plans/page.tsx` | Plan Quartal ("Import Plan Quartal" in the sidebar): every imported plan with four filter dropdowns (`components/plans`, `lib/plan-quartal.ts`); a row opens `/jobs?plan=<id>`. Owner/admin/Marketing; with approval on the approvers have no import and no Plan Quartal. The wizard (`/jobs/import`) asks for a plan name (suggested from the quarter most posts are dated in) |
| `/templates` | `app/templates/page.tsx` | Template Library — Master Template for the design team (drafts + published, upload, delete, export), published-only read mode for Marketing; `/templates/[id]` is the detail page (edit, publish/unpublish, delete) |
| `/settings` | `app/settings/page.tsx` | Workspace Settings (docs/design/admin 9.7-9.10), owner/admin and Marketing: Platform and Account groups for an owner, an admin and Marketing with access to all groups (`canManageAccounts`; limited Marketing reads them), Team for owner/admin only. Three tabs in `?tab=` (`components/workspace-settings`): Platform (the connected social accounts and the platforms still to connect, `lib/platform-connect.ts` + `components/accounts/ConnectDialogs.tsx`), Account groups (source + mirrors, the create/edit dialog, the pause switch) and Team (members with role, team and groups, invites with Resend, a note on whether approval is on (it follows the team, no switch), leave or delete the workspace). `/accounts`, `/groups` and `/team` only forward here (the API's OAuth callbacks still land on `/accounts?connected=…` and the query is carried over). The person's own profile and password are on `/profile`; API keys and the webhook are on `/integrations` |
| `/billing` | `app/billing/page.tsx` | Plan status + upgrade |
| `/docs` | `app/docs/page.tsx` | Documentation (includes full MCP section) |
| `/mcp-connect` | `app/mcp-connect/page.tsx` | OAuth approve page for Claude.ai connector (no sidebar) |
| `/login` | `app/login/page.tsx` | Login. Every login (password, two-step, Google, LinkedIn) lands on the Dashboard: the last page is NOT remembered. A `?returnTo=` only comes from a link opened while signed out (an e-mail link, an invite), which `AuthGuard` adds; logout and an ended session go to a plain `/login` |
| `/register` | `app/register/page.tsx` | Register |
| `/canvas` | `app/canvas/page.tsx` | Lilt Canvas home (standalone layout, no sidebar): the designer's designs, or for Marketing the templates it can customize and its own designs |
| `/canvas/[designId]` | `app/canvas/[designId]/page.tsx` | The editor: the designer's full editor for a template design, Marketing's editor (text and image fields only) for its own design; `?view=history` shows what Marketing submitted. Opened from a template card, the template page or the Canvas home; there is no sidebar link |
| `/canvas/reviews` | `app/canvas/reviews/page.tsx` | The design team's review queue and detail (read-only render of the exact submitted snapshot, changed fields, Approve / Request changes). Designer only: owner and admin see an explanation |

### Key Components
- `components/app-sidebar/AppSidebar.tsx` — the app sidebar (shadcn `Sidebar`, collapses to icons, drawer on mobile): workspace switcher, links per role from `nav-config.ts`, trial banner, feedback and new-workspace dialogs
- `components/AppShell.tsx` — layout guard; `/mcp-connect` and `/onboarding` skip sidebar
- `components/CalendarView.tsx` — FullCalendar month/week/day with drag-to-reschedule
- `components/PlatformIcon.tsx` — favicon-based platform icons (Google S2); Telegram + Nostr use custom SVG
- `components/PlatformPreview.tsx` — per-platform post preview cards; `PLATFORM_COLOR`, `PLATFORM_LIMIT` maps
- `components/TrialBanner.tsx` — bottom-left trial countdown
- `components/DateTimePicker.tsx` — datetime input used in compose
- `components/SiteNav.tsx` — simple top bar for blog, privacy, terms (landing/features/platforms use `LandingNav`)
- `components/BlogPostHeader.tsx` — `BlogPostHeader` (back link, category, date, title, author) + `BlogCategoryBadge`

### API Client
- `lib/api.ts` — `apiFetch()` wrapper that auto-attaches auth cookie and handles 401 refresh

---

## MCP Architecture

### HTTP MCP server (`routes/mcp.ts`)

Two routes, same `serveMcp()` handler:

| Route | Auth | Use case |
|-------|------|---------|
| `POST /mcp` | `Authorization: Bearer ph_xxx` | Claude.ai OAuth connector |
| `POST /mcp/:apiKey` | Key in URL (Fastify-redacted in logs) | Claude Code, Cursor, any HTTP client |

- Uses `StreamableHTTPServerTransport` from `@modelcontextprotocol/sdk`
- `reply.hijack()` must be called **before** `transport.handleRequest()` — order is critical
- Rate limited: 60 req/min on both routes
- Plan gate: `withMcpGate` checks `canUseApi(plan, planStatus)` — Pro/Team only

### OAuth server (`routes/oauth.ts`)

Full OAuth 2.0 Authorization Code + PKCE (RFC 7636) + Dynamic Client Registration (RFC 7591):

1. `GET /.well-known/oauth-authorization-server` — discovery metadata
2. `POST /oauth/register` — dynamic client registration; stores `redirect_uris` per client_id in memory
3. `GET /oauth/authorize` — validates `redirect_uri` against registered client, redirects to `/mcp-connect`
4. `POST /oauth/approve` — user approves in browser; stores code in `codeStore` (in-memory, 5-min TTL)
5. `POST /oauth/token` — PKCE S256 verification (plain removed); issues API key as `access_token`
6. `POST /oauth/revoke` — revokes API key by hash

**Note:** `codeStore` is in-memory — codes are lost on restart and not shared across instances. Move to Redis before horizontal scaling.

### MCP tools (all 10)

| Tool | REST call |
|------|-----------|
| `list_accounts` | `GET /api/v1/accounts` |
| `create_post` | `POST /api/v1/posts` |
| `get_post` | `GET /api/v1/posts/:id` |
| `list_scheduled_posts` | `GET /api/v1/posts` |
| `approve_draft` | `POST /api/v1/posts/:id/approve` |
| `update_post` | `PATCH /api/v1/posts/:id` |
| `duplicate_post` | `POST /api/v1/posts/:id/duplicate` |
| `delete_post` | `DELETE /api/v1/posts/:id` |
| `list_templates` | `GET /api/v1/templates` |
| `create_from_template` | `POST /api/v1/templates/:id/use` |

All MCP-created posts default to `draft: true`.

Templates are design references (docs/content-types.md): `create_from_template` only sets the post's `pillar` + `category` and returns the template's file/link as `designReference` — it never copies media or a caption.

---

## Design System

Tailwind CSS v4, tokens in `apps/web/src/app/globals.css`. **Light theme only** (`.dark` tokens exist but the class is never applied). Fonts: Barlow (headings) + Inter (body) via `next/font` in `app/layout.tsx`.

**No inline `style={{}}`.** Style with utilities from the tokens below. Allowed exceptions only:
- `app/api/og/route.tsx` (Satori requires inline styles)
- Runtime values (progress %, positions, data-driven colors) → set a CSS variable, read it in a class: `style={{ "--w": \`${pct}%\` } as React.CSSProperties}` + `className="w-(--w)"`
- Platform-native colors in `PlatformPreview.tsx` / `PLATFORM_COLOR` → arbitrary classes (`text-[#536471]`), never brand tokens

**Semantic colors** (use these, not hex):
| Utility | Use |
|---------|-----|
| `bg-bg` | Page background (cream) |
| `bg-surface` | Cards, panels, inputs on surface |
| `border-border` | Default borders (also the base border color) |
| `text-fg` | Primary text |
| `text-muted` | Secondary text; `text-neutral-500` for dimmer |
| `bg-accent` / `text-accent-fg` | Brand-yellow fills (buttons, active badges) |

Scales: `brand-*` (yellow), `neutral-*` (olive), `red-*`, `blue-*`, `green-*`. Status: success `text-green-700 bg-green-50 border-green-200`, danger `text-red-600 bg-red-50 border-red-200`, warning `text-brand-800 bg-brand-100 border-brand-400`, info `text-blue-700 bg-blue-50 border-blue-200`.

**Never use `text-accent` for text or icons** — yellow on cream is unreadable. Use `text-brand-800` (active nav: `bg-brand-100 text-brand-800`).

**Typography:** use `type-{display|head|body|mono}-{weight}-{size}` utilities (e.g. `type-body-sb-s` = Inter 600 14px, `type-head-sb-5` = Barlow 600 24px). They set the `font` shorthand, so don't combine them with `text-[size]`, `font-{weight}` or `leading-*`.

**Component classes** (in `globals.css`, override with utilities):
- `btn-primary` (yellow), `btn-secondary` (surface + border), `btn-danger` (red)
- `field` — input / select / textarea
- `card` — `rounded-2xl border border-border bg-surface`
- `chip` + `chip-active` — toggle / segmented option: `cn("chip", selected && "chip-active")`
- `section-label` — small uppercase heading above a field group
- `dropzone` — dashed empty / upload area (`bg-surface`; add `bg-bg` when inside a `card`)
- `page-header` — top bar of a dashboard page (`h-16`, lines up with the sidebar header)
- `article-body` — long-form text (blog, privacy, terms): write plain `<p>`/`<h2>`/`<ul>`/`<table>` inside; block rules hit direct children only, links with a className are left alone
- Existing: `job-card`, `job-action-btn`, `modal-backdrop`, `modal-panel`, `masonry-accounts`

Conditional classes: `cn()` from `apps/web/src/lib/cn.ts`.

---

## Environment Variables — `apps/api/.env`

```env
PORT=3001
DATABASE_URL="file:./dev.db"
AUTH_PROVIDER=local
JWT_ACCESS_SECRET="..."        # 64-char hex
JWT_REFRESH_SECRET="..."       # 64-char hex
WEB_URL="http://localhost:3000"
ENCRYPTION_KEY="..."           # 64-char hex, never change after data written

REDIS_URL="rediss://..."       # Upstash or Railway Redis

THREADS_APP_ID="..."
THREADS_APP_SECRET="..."
THREADS_REDIRECT_URI="https://your-tunnel/auth/threads/callback"

INSTAGRAM_APP_ID="..."
INSTAGRAM_APP_SECRET="..."
INSTAGRAM_REDIRECT_URI="https://your-tunnel/auth/instagram/callback"
PUBLIC_API_URL="https://your-tunnel"   # Must be public HTTPS — Meta fetches images from here

YOUTUBE_CLIENT_ID="....apps.googleusercontent.com"
YOUTUBE_CLIENT_SECRET="..."
YOUTUBE_REDIRECT_URI="https://your-tunnel/auth/youtube/callback"

X_API_KEY="..."
X_API_SECRET="..."
X_CALLBACK_URL="https://your-tunnel/auth/twitter/callback"

DISCORD_CLIENT_ID="..."
DISCORD_CLIENT_SECRET="..."
DISCORD_BOT_TOKEN="..."
DISCORD_REDIRECT_URI="https://your-tunnel/auth/discord/callback"

TUMBLR_CONSUMER_KEY="..."
TUMBLR_CONSUMER_SECRET="..."
TUMBLR_REDIRECT_URI="https://your-tunnel/auth/tumblr/callback"
# Note: Tumblr only allows one registered callback URL — use production URL in prod

DODO_ENV="test_mode"           # or "live_mode"
DODO_API_KEY="..."
DODO_WEBHOOK_SECRET="whsec_..."
DODO_PRODUCT_CREATOR="pdt_..."
DODO_PRODUCT_PRO="pdt_..."
DODO_PRODUCT_TEAM="pdt_..."
```

**Security rules:**
- `.env` is gitignored — never commit real credentials
- Only placeholder values in `.env.example`
- `ENCRYPTION_KEY` must never change after accounts are saved (data becomes unreadable)
- OAuth redirect URIs must be tunnel URL (Meta requires public HTTPS)
- `WEB_URL` should be `localhost:3000` in dev so auth cookies stay stable across tunnel restarts

---

## Database — Prisma + Postgres

Schema at `apps/api/prisma/schema.prisma`. Migrations use Postgres SQL.

| Model | Purpose |
|-------|---------|
| `User` | App user. Has plan/billing fields. |
| `AuthSession` | Server-side login session (local auth). Access JWT carries its id as `sid`; refresh token is opaque, hashed, rotated on use. Absolute 7d, no idle timeout (`lib/auth/sessionPolicy.ts`). |
| `Account` | Connected social account. Credentials AES-256-GCM encrypted. |
| `PostJob` | A scheduled post. Has `content` (JSON string), status, scheduledFor. |
| `ContentPlan` | One imported plan file: name (typed in the wizard, else "Q1 2026 Content Plan" from the posts' dates), file name, `importedAt`, `importedById`. Posts point back with `PostJob.planId` (null for a post made here; SetNull on delete). The migration backfilled old imports by the `importSource` text of their content. |
| `DesignRequest` | Marketing's request to a designer for one post's design (brief, deadline, reference link; `draft`, `sent` or `done`, with the designer's `figmaUrl`, `designerNote` and `doneAt`). One per post, cascades on post delete. Not the Canvas `DesignReviewRequest`. |
| `Notification` | One in-app notification: recipient, workspace, kind (task assigned/cancelled, design done, post submitted/approved/sent back/failed), post, actor, `readAt`. No copy of the title or thumbnail, except a row whose post is gone (`post_deleted`, `task_cancelled` after a delete): it keeps its own `title` and `note` (the reason). |
| `PostActivity` | Audit trail of a post: who (`actorId`), when, what (`action`: created, edited, submitted, approved, scheduled, rejected, deleted, design_saved…), the `fields` that changed and, for an edit, the value before and after (`changes`, each cut to 500 characters). Insert-only with no foreign keys, so it survives the post's deletion (the delete route writes the row); written AFTER the action succeeded and outside its transaction by `lib/postActivity.ts` (`logActivity` never throws, `logActivityFor` writes a bulk in one insert, `editEntry` builds the diff for the web, the public API and MCP alike). Kept 365 days (`purgeOldActivity`, run by `lib/cleanupCron.ts`); deleting a workspace deletes its rows, deleting an account clears the person's id and notes. |
| `PostJobTarget` | One per platform per PostJob. Tracks per-platform status + errors. Cascades on PostJob delete. |
| `Template` | Design template: one per workspace + category (Figma link / preview). Legacy `content` JSON is deprecated. |
| `LegacyTemplateMedia` | Files of old template kits that posts still share — never deleted by post cleanup (`withoutTemplateMedia`). |
| `DesignAsset` | A Canvas image (PNG, or an SVG rasterized to PNG). `storageRef` is private and never sent to the client; delivery is authenticated and `no-store`. Local storage only. |
| `Design` | A Canvas design: `kind` `template` (the designer's working copy, `document`) or `instance` (Marketing's, no document: it pins one `DesignRevision` and stores only `overrides`). `version` is the optimistic lock. A template may link one design (`Template.designId`); it needs a Figma link or a linked design with a revision to be published. An archived instance is frozen by a trigger. |
| `DesignRevision` | A published, immutable revision of a template design (`document` + the server-derived `manifest`). Triggers refuse an update and a direct delete. |
| `DesignSubmission` | What one Marketing person submitted for review: an immutable snapshot composed on the server (insert-only, triggers refuse an update and a direct delete). User ids carry no foreign key. |
| `DesignReviewRequest` | The designer's answer to one submission (pending, approved, changes_requested or superseded); it leaves `pending` exactly once. |

---

## Billing — Dodo Payments

- Plans: Creator (₹550), Pro (₹1,700), Team (₹2,600)
- SDK: `dodopayments` — use `dodo.checkoutSessions.create()` (not `payments.createPaymentLink`)
- Webhook secret: strip `whsec_` prefix before base64 decode
- Test mode: set `DODO_ENV=test_mode`

---

## Adding a New Platform

1. Create `apps/api/src/adapters/<platform>.ts` implementing `PlatformAdapter`
2. Register in `apps/api/src/adapters/index.ts`
3. Add OAuth routes in `apps/api/src/routes/auth.ts`
4. Add the platform to `apps/web/src/lib/platform-connect.ts`: `PLATFORM_META` (label + brand), `PLATFORM_ORDER`, `CONNECT` (an OAuth address, or a dialog in `components/accounts/ConnectDialogs.tsx` for a login/token platform) and `RECONNECT_URLS` if its token expires. The Platform tab of Workspace Settings draws it from those; the old `/accounts` page only forwards
5. Add favicon domain in `apps/web/src/components/PlatformIcon.tsx`
6. Add `PLATFORM_COLOR` entry and `PLATFORM_LIMIT` entry in `apps/web/src/components/PlatformPreview.tsx`
7. Add preview component in `apps/web/src/components/PlatformPreview.tsx`
8. Add to `PLATFORMS_GRID` in `apps/web/src/app/page.tsx` (landing page grid + hero card)
9. Add to `PLATFORMS_NAV` in `apps/web/src/components/LandingNav.tsx`
10. Add platform data object in `apps/web/src/app/platforms/[platform]/page.tsx`
11. Add docs section in `apps/web/src/app/docs/page.tsx`
12. Add to `NO_COMMENT_PLATFORMS` in `jobRunner.ts` if the platform has no comment API (the editor page shows only LinkedIn and Instagram: a new platform needs its own cards there)
13. Add env vars to `apps/api/.env.example` and document in `README.md`

---

## Development Workflow — Mandatory Skills

Run these skills at the right moment. They are not optional.

### Before every commit touching: adapters, worker, cron, auth, routes, billing
```
/ponytail-review
```
Catches bugs, security holes, scale issues before they hit prod.

### Before any prod deploy (Railway push)
```
/shipping-and-launch
```
Pre-launch checklist: migrations safe, env vars set, rollback plan ready.

### When changing: OAuth flows, API keys, credentials, encryption, tokens
```
/security-review
```
Auth bypass, injection, data exposure checks.

### When adding: new DB queries, cron jobs, queue logic, list endpoints
```
/performance-optimization
```
N+1 queries, missing indexes, unbounded fetches, connection pool.

### Workflow order
1. Write code
2. `/ponytail-review` — fix findings
3. Commit
4. `/shipping-and-launch` — check before Railway deploy
5. Push to prod
6. Monitor Railway logs + Sentry for 15 min after deploy
