"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Account } from "@/components/PlatformPreview";
import { useToast } from "@/components/Toast";
import { useWorkspace } from "@/context/WorkspaceContext";
import { apiFetch } from "@/lib/api";
import { normalizeCategory } from "@/lib/contentTypes";
import { clearDesignExport, designExportOf, discardDesignFile, designPreviewsOf, DESIGN_EXPORT_CHANNEL } from "@/lib/designExport";
import { fetchJob, submitForReview } from "@/lib/jobActions";
import { buildBasicInfoSnapshot, publishBasicInfo } from "@/lib/basicInfoContext";
import { shownPath } from "./DesignPathCard";
import type { DesignRequestView, Job } from "@/lib/jobTypes";
import {
  EMPTY_FORM,
  FIELD_DOM_ID,
  actionProblems,
  actionsFor,
  changedFields,
  contentChanged,
  createBody,
  editBlock,
  editorMissing,
  firstField,
  formFromJob,
  parseContent,
  readSupportingAssets,
  type SupportingAsset,
  PATH_PROBLEM,
  pathOf,
  workflowOf,
  type PathAWorkflow,
  saveBlock,
  templateFormatProblems,
  templatePostFormat,
  scheduleBlock,
  scheduledOf,
  submitBlock,
  type ActionProblem,
  type EditorField,
  type PostForm,
  SENT_FOR_APPROVAL,
} from "@/lib/post-editor";
import { useUnsavedChanges } from "@/lib/session";
import { missingMessage } from "@/lib/submitReadiness";
import type { DesignTemplate } from "@/lib/templates";
import { trackEvent } from "@/lib/track";
import { usePermissions } from "@/lib/usePermissions";
import { useTemplates } from "@/lib/useTemplates";

const messageOf = (e: unknown) => (e instanceof Error && e.message ? e.message : "Something went wrong. Try again.");

type Busy = "draft" | "primary" | null;

/**
 * Everything the Edit Content page keeps: the post (when it exists), the form and the form as it was loaded, the accounts and
 * templates, and what each button does. `jobId` null is Add: the post is created the first time something needs it (Save as
 * Draft, Submit, Studio, Save brief) and the page then moves to /jobs/<id>/edit.
 *
 * A save sends only the keys that changed (lib/post-editor `changedFields`), so what the page does not show is never touched.
 */
export function usePostEditor(jobId: string | null, revision = false) {
  const router = useRouter();
  const { success, error: toastError } = useToast();
  const perms = usePermissions();
  const { activeWorkspace } = useWorkspace();
  const templatesState = useTemplates();

  const [job, setJob] = useState<Job | null>(null);
  const [load, setLoad] = useState<"loading" | "ready" | "missing" | "error">(jobId ? "loading" : "ready");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [initial, setInitial] = useState<PostForm>(EMPTY_FORM);
  const [form, setForm] = useState<PostForm>(EMPTY_FORM);
  const [briefDirty, setBriefDirty] = useState(false);
  const [pickedPath, setPickedPath] = useState<"A" | "B" | null>(null);
  /** The Path A workflow picked in this session (never stored). Null: the one the post already holds stands, if any. */
  const [pickedWorkflow, setPickedWorkflow] = useState<PathAWorkflow | null>(null);
  /** The template Marketing picked (or the page was opened with). undefined: nothing picked in this session, so the one the post already holds stands. A category never picks one. */
  const [pickedTemplateId, setPickedTemplateId] = useState<string | null | undefined>(undefined);
  /** Who set the Content Format: the person ("user": also what a saved post holds), a template picked while it was empty ("template"), or nobody (null). A template silently replaces only what it set itself. */
  const [formatSource, setFormatSource] = useState<"user" | "template" | null>(null);
  /** Direct Upload was saved on the post in this session (the reload may not carry it), so it is not sent again. */
  const [directSaved, setDirectSaved] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  /** The Studio is being opened: it saves on the post by itself, so no other save runs meanwhile (two writes of one post's JSON would lose one). */
  const [opening, setOpening] = useState(false);
  /** Add mode: the draft that was created for Studio or a brief, before the page moves to its edit URL. */
  const [createdId, setCreatedId] = useState<string | null>(null);
  /** A Canvas post whose media is being drawn in the background for submission: the page never leaves this route. */
  const [canvasSend, setCanvasSend] = useState<{ instanceId: string; postId: string; action: "submit" | "schedule"; scheduledFor?: string } | null>(null);
  const postId = jobId ?? createdId;
  const creating = useRef<Promise<string> | null>(null);

  const adopt = useCallback((j: Job) => {
    const f = formFromJob(j);
    setJob(j);
    setInitial(f);
    setForm(f);
    setFormatSource(f.format ? "user" : null);
  }, []);

  useEffect(() => {
    if (!jobId) return;
    let live = true;
    setLoad("loading");
    fetchJob(jobId)
      .then((j) => {
        if (!live) return;
        adopt(j);
        setLoad("ready");
      })
      .catch((e: unknown) => {
        if (!live) return;
        setLoad((e as { status?: number })?.status === 404 ? "missing" : "error");
        setLoadError(messageOf(e));
      });
    return () => {
      live = false;
    };
  }, [jobId, adopt]);

  useEffect(() => {
    apiFetch<Account[]>("/accounts").then(setAccounts).catch(() => {});
  }, []);

  /**
   * The Studio saved an export in its own tab: take ONLY that key from the server. The form (and every unsaved field)
   * stays exactly as the person left it. The BroadcastChannel message arrives at once; a focus/visibility change is
   * the fallback, and covers a browser without BroadcastChannel.
   *
   * Only the newest answer is applied: focus and visibility can both fire, and an older answer arriving last must not
   * put an older design back on the page.
   */
  const exportRequests = useRef(0);
  const refreshDesignExport = useCallback(async () => {
    if (!postId) return;
    const ask = ++exportRequests.current;
    try {
      const fresh = await fetchJob(postId);
      if (ask !== exportRequests.current) return;
      setJob((j) => {
        if (!j) return j;
        const content = parseContent(j.content);
        const freshContent = parseContent(fresh.content);
        const next = freshContent.canvasExport;
        if (next === undefined) delete content.canvasExport;
        else content.canvasExport = next;
        const previews = freshContent.canvasPreviews;
        if (previews === undefined) delete content.canvasPreviews;
        else content.canvasPreviews = previews;
        return { ...j, content: JSON.stringify(content) };
      });
    } catch {
      // the next save or reload reads it; a failed refresh must not disturb the form
    }
  }, [postId]);

  useEffect(() => {
    if (!postId) return;
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(DESIGN_EXPORT_CHANNEL) : null;
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { jobId?: string } | null)?.jobId === postId) void refreshDesignExport();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refreshDesignExport();
    };
    channel?.addEventListener("message", onMessage);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      channel?.removeEventListener("message", onMessage);
      channel?.close();
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [postId, refreshDesignExport]);

  // The unsaved Basic Information goes to the Studio tab (AI Generate reads it). Nothing before the post and the accounts have loaded:
  // an empty form must never pass for the person's words. When this page is closed the Studio uses the saved post.
  const info = useMemo(
    () => (postId && load === "ready" && (accounts.length > 0 || form.accountIds.length === 0) ? buildBasicInfoSnapshot({ postId, form, accounts }) : null),
    [postId, load, form, accounts],
  );
  const infoRef = useRef(info);
  infoRef.current = info;
  const publisher = useRef<ReturnType<typeof publishBasicInfo> | null>(null);
  useEffect(() => {
    if (!postId) return;
    const p = publishBasicInfo(postId, () => infoRef.current);
    publisher.current = p;
    return () => {
      p.stop();
      publisher.current = null;
    };
  }, [postId]);
  useEffect(() => {
    if (info) publisher.current?.push(info);
  }, [info]);

  // Opened from the Template Library (/compose?template=<id>): the template's pillar and category are filled in, and only
  // those. The parameter is taken out of the address, and any other one (?design=) stays.
  const templates = templatesState.data?.templates;
  const [prefilled, setPrefilled] = useState(false);
  useEffect(() => {
    if (jobId || prefilled || !templates) return;
    setPrefilled(true);
    const params = new URLSearchParams(window.location.search);
    const requested = params.get("template");
    if (!requested) return;
    const tpl = templates.find((t) => t.id === requested);
    if (tpl) {
      const format = templatePostFormat(tpl.format);
      const fill = { pillar: tpl.pillar, category: tpl.category as string, ...(format ? { format } : {}) };
      setInitial((f) => ({ ...f, ...fill }));
      setForm((f) => ({ ...f, ...fill }));
      setPickedTemplateId(tpl.id);
      if (format) setFormatSource("template");
    }
    params.delete("template");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
  }, [jobId, prefilled, templates]);

  // the loaded form as the async actions see it NOW (a closure would hold the one from when they started)
  const initialRef = useRef(initial);
  initialRef.current = initial;

  /**
   * The server answered the post's whole stored Supporting assets (a file added by someone else, a legacy PDF, the order): they become
   * the loaded list, and the form shows them plus the files uploaded here and not stored yet. Every other field stays as it is.
   */
  function adoptAssets(server: SupportingAsset[]) {
    const was = new Set(initialRef.current.supportingAssets.map((a) => a.url));
    const now = new Set(server.map((a) => a.url));
    initialRef.current = { ...initialRef.current, supportingAssets: server };
    setInitial((i) => ({ ...i, supportingAssets: server }));
    setForm((f) => ({ ...f, supportingAssets: [...server, ...f.supportingAssets.filter((a) => !was.has(a.url) && !now.has(a.url))] }));
    setJob((j) => (j ? { ...j, content: JSON.stringify({ ...parseContent(j.content), supportingAssets: server }) } : j));
  }

  /** A change by the person: choosing a Content Format makes it theirs, so a template picked later asks before it replaces it. */
  const set = useCallback((patch: Partial<PostForm>) => {
    if ("format" in patch) setFormatSource(patch.format ? "user" : null);
    if ("category" in patch) setPickedTemplateId(null); // a category never keeps (or picks) a template
    setForm((f) => ({ ...f, ...patch }));
  }, []);

  const changes = useMemo(() => changedFields(initial, form), [initial, form]);
  const dirty = Object.keys(changes).length > 0 || briefDirty;
  useUnsavedChanges("post-editor", dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // ── What the page may do ──────────────────────────────────────────────────
  const stored = useMemo(() => parseContent(job?.content ?? "{}"), [job]);
  const designExport = useMemo(() => designExportOf(stored.canvasExport), [stored]);
  const request: DesignRequestView | null = job?.designRequest ?? null;
  const isNew = postId === null;
  const status = job?.status ?? "draft";
  // The workspace's policy decides, not the post: a saved post may still carry old review fields from before review was
  // turned off (the server clears them when it schedules). Only while the flag has not loaded does the post's own state stand in.
  const approvalFlow = activeWorkspace ? Boolean(activeWorkspace.approvalRequired) : (job?.approvalStatus ?? null) !== null;
  // Without review only one old state stays real: a plain (Path B) draft that was sent back. The server refuses to schedule it
  // until its content is edited, so it must not look like a clean draft. A Canvas post is scheduled from a fresh snapshot instead.
  const hasCanvas = Boolean(stored.canvasInstanceId) || job?.requiresApprovedSubmission === true;
  const approvalStatus = approvalFlow ? job?.approvalStatus ?? null : job?.approvalStatus === "rejected" && !hasCanvas ? "rejected" : null;
  const readOnlyReason = job ? editBlock({ ...job, approvalStatus }, perms) : perms.canEditContent ? null : "Your role can't edit content.";
  /** What the main button says when the post is locked: the workflow state, not a reason to hide every control (Step 5). */
  const lockedActionLabel = readOnlyReason
    ? approvalStatus === "pending" ? "In Review" : approvalStatus === "approved" || (status === "pending" && approvalFlow) ? "Approved" : status === "pending" ? "Scheduled" : "Read-only"
    : null;
  const missing = useMemo(() => editorMissing(stored, form, accounts), [stored, form, accounts]);
  const actions = actionsFor({
    isNew,
    status,
    approvalStatus,
    canReview: perms.canReview,
    canSubmitOwn: perms.canSubmitOwn || (approvalFlow && perms.canEditContent && !perms.canReview),
  });
  // The template is the one picked (or the post already holds), never one a category implies; it stands only while the category is its own.
  const templateId = pickedTemplateId !== undefined ? pickedTemplateId : stored.canvasTemplateId ?? null;
  const chosen = templateId && templates ? templates.find((t) => t.id === templateId) ?? null : null;
  const template = chosen && normalizeCategory(chosen.category) === normalizeCategory(form.category) ? chosen : null;

  /**
   * Picks exactly this template: it fills the pillar and the category, and sets the Content Format when the template fixes one. The caller has
   * already asked when that would replace a format the person chose (TemplatePicker); a format a template set itself is replaced without asking.
   */
  function pickTemplate(t: DesignTemplate) {
    const format = templatePostFormat(t.format);
    setPickedTemplateId(t.id);
    setForm((f) => ({ ...f, pillar: t.pillar, category: t.category, ...(format ? { format } : {}) }));
    if (format && !(form.format === format && formatSource === "user")) setFormatSource("template");
  }

  /** Where the Design Path card opens: from what the post holds (a request, a Studio design, a saved Direct Upload); never from a category or a template. */
  const initialPath = pathOf(request, Boolean(stored.canvasInstanceId) || Boolean(stored.canvasTemplateId), job?.designSource === "direct_upload" || directSaved || initial.mediaUrls.length > 0);

  // What the design request may do right now: only a plain draft can have one, and a post in review has nothing left to design
  const disabledB = status !== "draft" ? "Only a draft can be sent to a designer." : approvalStatus === "pending" ? "This post is in review. It can be designed again if the admin sends it back." : null;
  const disabledA = request?.status === "sent" ? "The design is with the designer. Cancel the request to use a template." : null;
  // Path B: the finished design comes from the designer, so nothing goes out (and Upload design stays hidden) until it is Done
  const waitingForDesigner = shownPath(pickedPath, initialPath, disabledA, disabledB) === "B" && request?.status !== "done" && request?.status !== "revision_submitted";

  // Path A has two workflows. The one shown is the one picked in this session, else the one the post already holds (a Studio design, a saved Direct Upload or files it was loaded with).
  const hasStudio = Boolean(stored.canvasInstanceId) || Boolean(stored.canvasTemplateId);
  const workflow: PathAWorkflow | null =
    pickedWorkflow ?? workflowOf({ hasStudio, hasDirectUpload: job?.designSource === "direct_upload" || directSaved, hasMedia: initial.mediaUrls.length > 0 });
  // The two never share a post: files take the template off, a Studio design takes Direct Upload off (each says why)
  const disabledTemplate = !hasStudio && form.mediaUrls.length > 0 ? "This post has an uploaded design. Remove the uploaded files to design it from a template." : null;
  const disabledDirect = hasStudio ? "This post is designed in the Studio. Its saved design is shown in Upload design." : null;
  // Upload design (card C) is hidden until a way to make the design is chosen: a Path A workflow, or Path B once the designer is done. Files the post already holds are never hidden.
  const shownNow = shownPath(pickedPath, initialPath, disabledA, disabledB);
  const showUpload = !revision && !waitingForDesigner && (shownNow === "B" || (shownNow === "A" && workflow !== null) || form.mediaUrls.length > 0);
  /** Picks how Path A is made. Direct Upload drops a template picked in this session (never saved), so the Studio cannot open beside it. */
  function pickWorkflow(next: PathAWorkflow) {
    setPickedWorkflow(next);
    if (next === "direct" && !hasStudio) setPickedTemplateId(null);
  }

  const link = saveBlock(form, initial);
  // A template and a Content Format that do not fit are never saved or sent together (Path B has no template, so it is not asked there)
  // (a post stored with a pair that did not fit keeps saving unrelated edits, but is never sent until it fits: templateFormatProblems)
  const storedTemplate = !isNew && stored.canvasTemplateId && templates ? templates.find((t) => t.id === stored.canvasTemplateId) ?? null : null;
  const skipFormat = revision || shownPath(pickedPath, initialPath, disabledA, disabledB) === "B";
  const formatProblems = templateFormatProblems({ template, storedTemplate, format: form.format, baselineFormat: initial.format });
  const formatBlock = skipFormat ? null : formatProblems.save;
  const sendFormatBlock = skipFormat ? null : formatProblems.send;

  /** Explicit marker for the server: Path A PICKED by the person (never inferred), no request or Template/Canvas link, some media, and not sent before. */
  const directUpload = (): { designSource?: "direct_upload" } =>
    pickedPath === "A" && !disabledA && workflow === "direct" &&
    request === null &&
    !stored.canvasInstanceId && !stored.canvasTemplateId && form.canvasDesigns.length === 0 && job?.requiresApprovedSubmission !== true &&
    form.mediaUrls.length > 0 &&
    job?.designSource !== "direct_upload" && !directSaved
      ? { designSource: "direct_upload" }
      : {};
  /**
   * What Send for Approval would find: no Design Path at all, or Path A and Path B data together. Null when it is fine. Worked out live, so
   * the reason goes as soon as the page holds a valid path. A path that was PICKED is never "missing": what it still lacks (a file, the
   * designer's request) has its own sentence.
   */
  const pathA = Boolean(stored.canvasInstanceId) || Boolean(stored.canvasTemplateId) || form.canvasDesigns.length > 0 || job?.requiresApprovedSubmission === true ||
    job?.designSource === "direct_upload" || directSaved || Boolean(directUpload().designSource);
  // A template picked next to uploaded design files never opens the Studio: it would put a template link on a Direct Upload (the two never share a post)
  const directBlock =
    template && !stored.canvasInstanceId && !stored.canvasTemplateId && form.mediaUrls.length > 0 && (Boolean(directUpload().designSource) || job?.designSource === "direct_upload" || directSaved)
      ? "This post has an uploaded design. Remove the uploaded files to design it from a template."
      : null;
  const studioBlock = sendFormatBlock ?? directBlock;
  // Path A picked but neither workflow chosen (and nothing on the post says which) is its own problem, not a missing path
  const pathState: "missing" | "conflict" | "workflow" | null =
    pathA && request !== null ? "conflict"
    : pathA || request !== null ? null
    : pickedPath === null ? "missing"
    : shownPath(pickedPath, initialPath, disabledA, disabledB) === "A" && workflow === null ? "workflow"
    : null;
  // only Send for Approval needs a path: Save as Draft and scheduling without review do not ask
  const pathBlock = actions.primary?.kind === "submit" && pathState ? PATH_PROBLEM[pathState] : null;
  const primaryBlock =
    link ??
    // a request already sent says "Waiting for the design from …" in submitBlock / scheduleBlock
    (waitingForDesigner && request?.status !== "sent" && (actions.primary?.kind === "submit" || actions.primary?.kind === "schedule")
      ? "Send the design request to a designer, or pick Path A to add the design yourself."
      : null) ??
    (actions.primary?.kind === "submit"
      ? submitBlock({ approvalStatus, contentChanged: contentChanged(initial, form), hasCanvas: Boolean(stored.canvasInstanceId), request }) ?? missingMessage(missing)
      : actions.primary?.kind === "schedule"
        ? scheduleBlock(form, request, undefined, approvalFlow ? undefined : { approvalStatus, contentChanged: contentChanged(initial, form), hasCanvas }) ?? (stored.canvasInstanceId ? missingMessage(missing, "schedule") : null) // a Canvas post is drawn and uploaded first: say what is missing before that, not after
        : null);
  // Every reason the main button and Save as Draft cannot go on, with the field it belongs to. Worked out live, so a mark goes as its field is
  // filled. They are shown only once a button was pressed (`attempted`), so a new form does not open full of errors.
  const primaryKind = actions.primary?.kind ?? "save";
  const primaryFormatBlock = primaryKind === "save" ? formatBlock : sendFormatBlock;
  const primaryProblems = useMemo(() => {
    const all = actionProblems({ form, initial, missing: primaryKind === "submit" || primaryKind === "schedule" ? missing : [], kind: primaryKind, blocks: [primaryBlock, pathBlock, primaryFormatBlock] });
    if (showUpload) return all;
    // Upload design is hidden until a way to make the design is chosen: a missing file is then the Design Path's to say, so the mark and the scroll land on a card that is there
    const seen = new Set<string>();
    return all
      .map((p) => (p.field === "media" ? { field: "designPath" as const, text: pathBlock ?? "Choose how this design is made in the Design Path section, then upload it." } : p))
      .filter((p) => !seen.has(p.text) && seen.add(p.text));
  }, [form, initial, missing, primaryKind, primaryBlock, pathBlock, primaryFormatBlock, showUpload]);
  const draftProblems = useMemo(() => actionProblems({ form, initial, missing: [], kind: "draft", blocks: [formatBlock] }), [form, initial, formatBlock]);
  /** Which button was pressed last: its reasons mark the fields, and the pop-up lists them while it is `open`. */
  const [pressed, setPressed] = useState<"primary" | "draft" | null>(null);
  const [open, setOpen] = useState(false);
  const problems = pressed === "draft" ? draftProblems : pressed === "primary" ? primaryProblems : [];
  const marked = useMemo(() => new Set<EditorField>(problems.flatMap((p) => (p.field ? [p.field] : []))), [problems]);

  /** A scheduled Canvas post without review holds its design snapshot: the server accepts only a new date from here on. */
  const dateOnly = !approvalFlow && status === "pending" && Boolean(stored.canvasInstanceId) && readOnlyReason === null;

  // ── Actions ───────────────────────────────────────────────────────────────

  /**
   * The post's id, creating the draft in Add mode. The page then holds the post like an edit does, and its address becomes
   * /jobs/<id>/edit without a navigation (the form, the open path and the Studio tab stay as they are). In an edit it saves
   * nothing: an edit sends its changes with Save.
   */
  async function ensurePost(): Promise<string> {
    if (postId) return postId;
    // Two actions at once (Studio, then Save as Draft) must make ONE draft: the second waits for the first
    creating.current ??= create().finally(() => { creating.current = null; });
    return creating.current;
  }

  async function create(): Promise<string> {
    const sent = form;
    const marker = directUpload();
    const created = await apiFetch<{ id: string }>("/jobs", { method: "POST", body: JSON.stringify({ ...createBody(sent, true), ...marker }) });
    if (marker.designSource) setDirectSaved(true);
    const saved = await fetchJob(created.id);
    setJob(saved);
    setCreatedId(created.id);
    // the designs as the SERVER stored them (it measured each picture): the warning about a channel needs that size
    const designs = formFromJob(saved).canvasDesigns;
    setInitial({ ...sent, canvasDesigns: designs });
    setForm((f) => ({ ...f, canvasDesigns: designs }));
    // ?new=1: the page stays "Add Content" until the post is sent, also after a trip to the Studio or a reload
    window.history.replaceState(null, "", `/jobs/${created.id}/edit?new=1`);
    return created.id;
  }

  /** A save: creates the draft in Add mode, else sends the changed keys (nothing at all when none changed). */
  const persist = () => persistWith({});

  /** `extra`: top-level keys that are not content (the revision mode's `preserveRejection`), sent only when something changed. */
  async function persistWith(extra: Record<string, unknown>): Promise<string> {
    if (!postId) return ensurePost();
    const marker = directUpload();
    // The Supporting assets never go in the PATCH (it would replace the whole list and drop a file added meanwhile): new ones are appended.
    const { supportingAssets: _assets, ...changed } = changedFields(initial, form);
    const body: Record<string, unknown> = { ...changed, ...marker };
    const known = new Set(initialRef.current.supportingAssets.map((a) => a.url));
    const added = form.supportingAssets.filter((a) => !known.has(a.url));
    if (added.length > 0) {
      const res = await apiFetch<{ supportingAssets: unknown }>(`/jobs/${postId}/supporting-assets`, { method: "POST", body: JSON.stringify({ assets: added }) });
      adoptAssets(readSupportingAssets(res.supportingAssets)); // before the PATCH: if it fails, a retry does not append again
    }
    if (Object.keys(body).length > 0) {
      const saved = await apiFetch<{ content: string }>(`/jobs/${postId}`, { method: "PATCH", body: JSON.stringify({ ...body, ...extra }) });
      if (marker.designSource) setDirectSaved(true);
      // adopt the designs the server stored (their measured sizes); every other field stays as the person has it
      const designs = saved?.content ? formFromJob({ content: saved.content, scheduledFor: null, targets: [] }).canvasDesigns : form.canvasDesigns;
      setInitial({ ...form, supportingAssets: initialRef.current.supportingAssets, canvasDesigns: designs });
      setForm((f) => ({ ...f, canvasDesigns: designs }));
    }
    return postId;
  }

  async function reloadJob(id: string) {
    adopt(await fetchJob(id));
  }

  async function run(kind: Exclude<Busy, null>, work: () => Promise<void>) {
    setBusy(kind);
    try {
      await work();
    } catch (e) {
      toastError(messageOf(e));
    } finally {
      setBusy(null);
    }
  }

  /** Presses a button: with something wrong it marks the fields, opens the pop-up that lists every reason, and runs nothing. */
  function press(which: "primary" | "draft", list: ActionProblem[], go: () => void): void {
    if (list.length === 0) {
      setPressed(null);
      go();
      return;
    }
    setPressed(which);
    setOpen(true);
  }

  function closeProblems() {
    setOpen(false);
  }

  /** Once the pop-up is gone (however it was closed): to the first field still wrong. Nothing moves when no reason belongs to a field. */
  function goToProblem() {
    const field = firstField(problems);
    const target = field ? document.getElementById(FIELD_DOM_ID[field]) : null;
    target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    target?.focus?.({ preventScroll: true });
  }

  const saveDraft = () =>
    run("draft", async () => {
      const id = await persist();
      success("Draft saved.");
      await reloadJob(id);
    });

  const savePrimary = () =>
    run("primary", async () => {
      const id = await persist();
      success("Post updated.");
      await reloadJob(id);
    });

  /** Revision mode: save the text/data changes and keep the Admin's rejection, then back to the Revision page. Nothing is submitted. */
  const saveRevision = () =>
    run("primary", async () => {
      const id = await persistWith({ preserveRejection: true });
      router.push(`/jobs/${id}/revision`);
    });

  // the Design Path was checked with the other reasons before this runs (press); persist() writes the picked path before /submit
  const submit = () =>
    run("primary", async () => {
      const id = await persist();
      // A Canvas design is drawn and sent here, from this page, without opening the Studio. The Studio stays the editor.
      if (stored.canvasInstanceId) {
        setCanvasSend({ instanceId: stored.canvasInstanceId, postId: id, action: "submit" });
        return;
      }
      await submitForReview(id);
      success(SENT_FOR_APPROVAL);
      router.push("/jobs");
    });

  function scheduled() {
    success("Post scheduled.");
    void trackEvent("post_scheduled", { platforms: accounts.filter((a) => form.accountIds.includes(a.id)).map((a) => a.platform) });
    window.dispatchEvent(new CustomEvent("ph:post-scheduled"));
    router.push("/jobs");
  }

  /** The background send finished: back to the Content List, like any other submit, or a message saying why it could not be sent. */
  async function finishCanvasSend(outcome: { ok: true } | { ok: false; message: string }) {
    const action = canvasSend?.action;
    setCanvasSend(null);
    if (!outcome.ok) {
      toastError(outcome.message);
      return;
    }
    if (action === "schedule") {
      scheduled();
      return;
    }
    success(SENT_FOR_APPROVAL);
    router.push("/jobs");
  }

  const schedule = () =>
    run("primary", async () => {
      let id = postId;
      if (id) {
        id = await persist();
        // No review step: a Canvas design is still drawn here, and the server keeps those files as what gets published
        if (!approvalFlow && stored.canvasInstanceId) {
          setCanvasSend({ instanceId: stored.canvasInstanceId, postId: id, action: "schedule", scheduledFor: scheduledOf(form)!.toISOString() });
          return;
        }
        await apiFetch(`/jobs/${id}/schedule`, { method: "POST", body: JSON.stringify({ scheduledFor: scheduledOf(form)!.toISOString() }) });
      } else {
        await apiFetch("/jobs", { method: "POST", body: JSON.stringify({ ...createBody(form, false), ...directUpload() }) });
      }
      scheduled();
    });

  /** The post's id with its unsaved changes saved: a request is checked against the SAVED publishing date, so that is the one the person sees. */
  async function ensureSaved(): Promise<string> {
    const id = await ensurePost();
    if (id === postId) return persist();
    return id;
  }

  /**
   * Design files added on Path A are a Direct Upload: a template picked before is dropped (never persisted, so nothing stored changes), or the
   * save would carry a Direct Upload marker beside a template the Studio could still open. The files, the format and who set it stay as they are.
   */
  const formRef = useRef(form);
  formRef.current = form;
  function setMedia(change: Pick<PostForm, "mediaUrls" | "canvasDesigns" | "videoPosters">) {
    const added = change.mediaUrls.some((u) => !formRef.current.mediaUrls.includes(u));
    // Files added with no Studio design are a Direct Upload: the choice moves there, so the picker shows what the save will do
    if (added && shownPath(pickedPath, initialPath, disabledA, disabledB) === "A" && request === null && !stored.canvasInstanceId && !stored.canvasTemplateId) {
      setPickedTemplateId(null);
      setPickedWorkflow("direct");
    }
    set(change);
  }

  /** The Studio saved a design on the post: kept in the page's copy, so the form's unsaved edits are not reset. */
  function noteCanvas(ids: { canvasInstanceId: string; canvasTemplateId: string }) {
    setJob((j) => (j ? { ...j, content: JSON.stringify({ ...parseContent(j.content), ...ids }) } : j));
  }

  /**
   * Takes one Supporting Asset off the post at once. The form drops it first; with a post, only the stored list (minus it) is saved
   * through the same PATCH a Save uses, so every other unsaved edit stays unsaved. A file that is not stored on any post (Add mode,
   * or uploaded in this session) is deleted through the owner-checked /upload route instead. A failed save puts it back.
   */
  async function removeSupportingAsset(url: string) {
    const index = form.supportingAssets.findIndex((a) => a.url === url);
    if (index < 0) return;
    const asset = form.supportingAssets[index];
    setForm((f) => ({ ...f, supportingAssets: f.supportingAssets.filter((a) => a.url !== url) }));
    try {
      // a draft being created right now already carries the file: wait for it, then the post exists
      const waited = !postId && creating.current ? await creating.current : null;
      const id = postId ?? waited;
      if (!id || (!waited && !initialRef.current.supportingAssets.some((a) => a.url === url))) {
        void discardDesignFile(url); // best-effort: the file is on no post, an orphan beats a failed removal
        return;
      }
      // the server removes it from the list it holds and answers that whole list, so a file added meanwhile is never lost
      const res = await apiFetch<{ supportingAssets: unknown }>(`/jobs/${id}/supporting-assets`, { method: "DELETE", body: JSON.stringify({ url }) });
      adoptAssets(readSupportingAssets(res.supportingAssets));
    } catch (e) {
      setForm((f) => {
        if (f.supportingAssets.some((a) => a.url === url)) return f;
        const list = [...f.supportingAssets];
        list.splice(Math.min(index, list.length), 0, asset);
        return { ...f, supportingAssets: list };
      });
      toastError(messageOf(e));
    }
  }

  /**
   * Removes every attached Canvas preview from this draft in one call: the server deletes `content.canvasExport`,
   * drops that design from `content.canvasPreviews` and releases its files only. The Canvas design, its slides, the
   * manual uploads and an approved design stay untouched.
   */
  const detachDesignExport = async () => {
    if (!postId) return;
    try {
      await clearDesignExport(postId, designExport?.exportVersion ?? 0);
      setJob((j) => {
        if (!j) return j;
        const content = parseContent(j.content);
        delete content.canvasExport;
        const previews = designPreviewsOf(content.canvasPreviews);
        if (stored.canvasTemplateId) delete previews[stored.canvasTemplateId];
        content.canvasPreviews = previews;
        return { ...j, content: JSON.stringify(content) };
      });
      success("Preview detached.");
    } catch (e) {
      toastError(messageOf(e));
    }
  };

  return {
    // state
    revision, job, stored, load, loadError, accounts, templates, templatesLoading: templatesState.loading, form, initial, set, dirty, uploading, setUploading, opening, setOpening,
    pickedPath, setPickedPath, initialPath, workflow, showUpload, pickWorkflow, disabledTemplate, disabledDirect, pickTemplate, setMedia, formatBlock, studioBlock, formatExplicit: formatSource === "user", disabledA, disabledB, waitingForDesigner,
    briefDirty, setBriefDirty, busy, request, setRequest: (r: DesignRequestView | null) => setJob((j) => (j ? { ...j, designRequest: r } : j)),
    designExport,
    // what the page may do
    isNew, postId, status, approvalStatus, readOnlyReason, lockedActionLabel, approvalFlow, dateOnly, missing, actions, template, perms,
    // why a button cannot go on: the lines of the box (only after a press), the marked fields, and the guarded buttons
    problems, marked, problemsOpen: open, closeProblems, goToProblem, pressPrimary: () => press("primary", primaryProblems, () => void (actions.primary?.kind === "submit" ? submit() : actions.primary?.kind === "schedule" ? schedule() : savePrimary())), pressDraft: () => press("draft", draftProblems, () => void saveDraft()), pressRevision: () => press("draft", draftProblems, () => void saveRevision()),
    // actions
    ensurePost, ensureSaved, persist, saveDraft, savePrimary, submit, schedule, noteCanvas, detachDesignExport, removeSupportingAsset,
    canvasSend, finishCanvasSend,
  };
}

export type PostEditor = ReturnType<typeof usePostEditor>;
