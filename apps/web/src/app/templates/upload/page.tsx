"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { InfoIcon, LockIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { InlineAlert } from "@/components/InlineAlert";
import { ImportStepper } from "@/components/import/ImportStepper";
import { Spinner } from "@/components/Spinner";
import { MarketingPreviewCard, TemplateMetaStrip } from "@/components/templates/upload/DetailsAside";
import { FigSourceStep } from "@/components/templates/upload/FigSourceStep";
import { FigWorkflowGuard } from "@/components/templates/upload/FigWorkflowGuard";
import { PickList, type PickItem } from "@/components/templates/upload/PickList";
import { RecentTemplates } from "@/components/templates/upload/RecentTemplates";
import { SavingModal } from "@/components/templates/upload/SavingModal";
import { TemplateInfoStep, type Info } from "@/components/templates/upload/TemplateInfoStep";
import { UploadFooter } from "@/components/templates/upload/UploadFooter";
import { UploadPreviewCard } from "@/components/templates/upload/UploadPreviewCard";
import { UploadReviewStep } from "@/components/templates/upload/UploadReviewStep";
import { UploadStartStep } from "@/components/templates/upload/UploadStartStep";
import { UploadSummaryCard } from "@/components/templates/upload/UploadSummaryCard";
import { useFigImport } from "@/components/templates/upload/useFigImport";
import { useFigPreview } from "@/components/templates/upload/useFigPreview";
import { TemplateCover } from "@/components/templates/TemplateCover";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { TrialUrgentBanner } from "@/components/TrialUrgentBanner";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { apiFetch } from "@/lib/api";
import { attachDesign, canvasProblem, createDesignForTemplate, getDesign, isCanvasDeck, type RevisionInfo } from "@/lib/canvas";
import { useCapabilities } from "@/lib/capabilities";
import { figmaLinkError } from "@/lib/figmaLink";
import { figRestore, samePicked } from "@/lib/figRestore";
import { figStudioHref } from "@/lib/figWorkflow";
import { formatText, platformsText } from "@/lib/template-library";
import { needsRevision } from "@/lib/template-publish";
import {
  HEADINGS,
  SAFE_ID,
  STEPPER,
  canSave,
  coverProblem,
  firstMismatch,
  isOverCap,
  mb,
  refusalCode,
  sizeLabel,
  slideCountOf,
  stepsOf,
  type Entry,
  type StepId,
} from "@/lib/template-upload";
import type { DesignTemplate, TemplateFormat } from "@/lib/templates";
import { useTemplates } from "@/lib/useTemplates";
import { usePermissions } from "@/lib/usePermissions";
import { useToast } from "@/components/Toast";

const EMPTY_INFO: Info = { type: { pillar: null, category: null }, format: "", slides: "", platforms: [], cover: null, caption: "", link: "" };

/** The design the template will be made from, once it is loaded. */
interface Linked { id: string; name: string; format: "single" | "carousel" | null; deckSlides: number | null; template: { id: string } | null; latestRevision: RevisionInfo | null }

const PRIMARY: Record<Entry, string> = { fig: "Continue with upload", choose: "Choose a template", blank: "Start blank" };
const DESCRIPTION: Record<Entry, string> = {
  fig: "Frames of a Figma file become the slides of this template.",
  choose: "Pick a template from your library to open it.",
  blank: "An empty canvas you design in Studio.",
};

/**
 * Upload Template (designer only). Entry: three ways to start. A .fig goes upload (the file is sent when chosen) → review (a
 * real render of the chosen frames) → Import & Open Studio. A blank start, and a Canvas design (`?design=<id>`, from "Make
 * template"), meet at the template information step, which saves the template, publishes its first revision and goes on to Template Information. The page keeps the
 * state and the calls; the rules live in lib/template-upload.ts.
 */
export default function UploadTemplatePage() {
  return (
    <Suspense fallback={null}> {/* useSearchParams needs the boundary */}
      <Wizard />
    </Suspense>
  );
}

function Wizard() {
  const router = useRouter();
  const params = useSearchParams();
  const { canManageTemplates: canManage, loading: permissionsLoading } = usePermissions();
  const { paintWrite, deckWrite } = useCapabilities();
  const toast = useToast("top-right");
  const templates = useTemplates();
  const fig = useFigImport();

  const designParam = params.get("design");
  const reviewParam = params.get("step") === "review"; // Studio's Back: reopen Review for that design
  // The picks saved at the last convert, read only in the restore effect: undefined = no bundle, null = pending marker (a convert was in flight or its answer was lost).
  const [savedPicks, setSavedPicks] = useState<readonly string[] | null | undefined>(undefined);
  // The bundle's session id, read once at restore: a live session also makes a restored Review guarded.
  const [restoredImportId, setRestoredImportId] = useState<string | null>(null);
  const [entry, setEntry] = useState<Entry>("fig");
  const [step, setStep] = useState<StepId>("start");
  const [opening, setOpening] = useState(designParam !== null && SAFE_ID.test(designParam)); // a `?design=` is being opened
  const [info, setInfo] = useState<Info>(EMPTY_INFO);
  const [coverError, setCoverError] = useState<string | null>(null);
  const [linked, setLinked] = useState<Linked | null>(null);
  const [chosenTemplate, setChosenTemplate] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [navigating, setNavigating] = useState(false);
  // Everything that already happened on the server survives a failed save: a retry never POSTs the template twice.
  const progress = useRef({ templateId: null as string | null, coverUrl: null as string | null, attached: false });
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);
  const consumed = useRef(false);
  const sent = useRef<File | null>(null);

  // The .fig start is disabled while the import is unavailable; the page then starts on a blank canvas.
  const at: Entry = entry === "fig" && !paintWrite ? "blank" : entry;
  const steps = stepsOf(at);
  const taken = useMemo(() => new Set((templates.data?.templates ?? []).map((t) => t.category)), [templates.data]);
  const deckSlides = linked?.deckSlides ?? null;
  // The generated default cover: the latest revision's first preview. An uploaded cover (info.cover) only overrides it.
  const revisionCover = linked?.latestRevision?.previewUrls?.[0] ?? null;
  const draft = { category: info.type.category, format: linked?.format ?? (deckSlides !== null ? "carousel" : info.format), slides: info.slides, linkError: info.link.trim() ? figmaLinkError(info.link) : null, deckSlides, cover: info.cover };
  const infoOk = canSave(draft);
  const validPick = fig.picked.length > 0 && !isOverCap(fig.picked) && firstMismatch(fig.frames, fig.picked) === null;
  const preview = useFigPreview(fig.opened?.importId ?? null, fig.picked, step === "review" && validPick);
  const importing = fig.phase === "converting" || navigating;
  const busy = working || saving || fig.phase !== "idle" || navigating;
  // A live session must not be abandoned by an in-app link or a Back without a confirm.
  const figImportId = fig.opened?.importId ?? restoredImportId ?? null;
  const figActive = figImportId !== null;

  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    heading.current?.focus();
  }, [step]);

  // The file is sent as soon as it is chosen (once per File): the next step finds the session and the frames ready.
  useEffect(() => {
    if (!fig.file || sent.current === fig.file) return;
    sent.current = fig.file;
    void fig.open();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per chosen file
  }, [fig.file]);

  async function loadDesign(id: string): Promise<Linked | null> {
    setWorking(true);
    setProblem(null);
    try {
      const { design } = await getDesign(id);
      if (design.template && design.template.id !== progress.current.templateId) throw new Error("That design already belongs to a template.");
      const autoFormat: Linked["format"] = design.format === "single" ? "single" : design.format === "carousel" ? "carousel" : null;
      const next = { id: design.id, name: design.name, format: autoFormat, deckSlides: isCanvasDeck(design.document) ? design.document.slides.length : null, template: design.template ? { id: design.template.id } : null, latestRevision: design.latestRevision };
      setLinked(next);
      if (next.deckSlides !== null) setInfo((i) => ({ ...i, format: "carousel", slides: String(next.deckSlides) }));
      else if (autoFormat !== null) setInfo((i) => ({ ...i, format: autoFormat }));
      return next;
    } catch (e) {
      setProblem(canvasProblem(e, "The design could not be opened."));
      return null;
    } finally {
      setWorking(false);
    }
  }

  // `?template=&design=` is a started save (the template exists); `?design=` is a Canvas design on its way to a template: it
  // lands on the details step. A missing or unusable id leaves the entry.
  useEffect(() => {
    if (consumed.current || permissionsLoading || !canManage) return;
    consumed.current = true;
    const template = params.get("template");
    if (!designParam || !SAFE_ID.test(designParam)) return setOpening(false);
    if (template && SAFE_ID.test(template)) return router.replace(`/templates/${template}?design=${designParam}`);
    void loadDesign(designParam).then((ok) => {
      if (ok && reviewParam) {
        // Review again, never the details step: with no usable kept session the fallback card asks for the file, the design stays the target.
        const bundle = figRestore.read(ok.id);
        setEntry("fig");
        setStep("review");
        setSavedPicks(bundle ? bundle.picked : undefined);
        setRestoredImportId(bundle?.importId ?? null);
        if (bundle?.importId) void fig.restore(bundle);
      } else if (ok) {
        // A kept session guards the details step too (Studio's Back, a reload), so leaving it still asks.
        setRestoredImportId(figRestore.read(ok.id)?.importId ?? null);
        setStep("details");
      }
      setOpening(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the role is known
  }, [permissionsLoading, canManage]);

  if (!permissionsLoading && !canManage) {
    return (
      <Shell step="start">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><LockIcon /></EmptyMedia>
            <EmptyTitle>Uploading templates is for the design team</EmptyTitle>
            <EmptyDescription>Designers create and publish the templates Marketing uses. You can open the published ones in the library.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button asChild variant="secondary"><Link href="/templates">Back to library</Link></Button>
          </EmptyContent>
        </Empty>
      </Shell>
    );
  }
  if (permissionsLoading || opening) return <Shell step={opening ? "details" : "start"}><Spinner label={opening ? "Opening your design" : "Loading your workspace"} className="text-brand-800" /></Shell>;

  function chooseEntry(next: Entry) {
    if (next === entry) return;
    if (entry === "fig") fig.discard();
    setProblem(null);
    setEntry(next);
  }

  /** A file chosen again (or none): the old session ends, the new file is sent by the effect above. */
  function pickFile(next: File | null) {
    fig.discard();
    sent.current = null;
    fig.pickFile(next);
  }

  function back() {
    setProblem(null);
    setStep(steps[Math.max(0, steps.indexOf(step) - 1)]);
  }

  function leave() {
    fig.discard();
    router.push("/templates");
  }

  function onCoverFile(file: File | undefined) {
    if (!file) return;
    const bad = coverProblem(file);
    setCoverError(bad);
    if (!bad) { progress.current.coverUrl = null; setInfo((i) => ({ ...i, cover: file })); }
  }

  /**
   * Import the chosen frames in one request, then open the Studio. The modal stays up until the page changes. The server session
   * is kept and the Studio's Back returns to this Review for the same design (`?design=<id>&step=review`, restored from the
   * bundle). A design that already exists (`linked`) is updated, never duplicated; unchanged picks open it without converting.
   */
  async function importAndOpen() {
    setProblem(null);
    const opened = fig.opened;
    if (!opened) return;
    const pageId = fig.pageId;
    const picked = [...fig.picked];
    const studio = (id: string) => {
      const review = `/templates/upload?design=${id}&step=review`;
      return { review, open: `/canvas/${id}?returnTo=${encodeURIComponent(review)}` };
    };
    // The design is read fresh before either path: a design that became a template since is no longer ours to open or update.
    let target: { designId: string; version: number } | undefined;
    if (linked) {
      setWorking(true);
      try {
        const { design: fresh } = await getDesign(linked.id);
        if (fresh.template) return setProblem("That design already belongs to a template, so it cannot be updated from an import.");
        target = { designId: linked.id, version: fresh.version };
      } catch (e) {
        return setProblem(canvasProblem(e, "The design could not be opened."));
      } finally {
        setWorking(false);
      }
      const bundle = figRestore.read(linked.id);
      if (bundle?.picked && bundle.importId === opened.importId && samePicked(bundle.picked, picked)) {
        setNavigating(true);
        fig.handOff();
        return router.push(studio(linked.id).open);
      }
      // Pending marker: if the answer is lost, the restored Review never treats the picks as unchanged.
      figRestore.write({ designId: linked.id, importId: opened.importId, opened, pageId, picked: null, version: target.version });
    }
    const report = await fig.convert(target, true); // Review keeps the session for Studio's Back
    if (!report) return;
    if (target && report.designId !== target.designId) return setProblem("The import answered for a different design. Open the design from the library and try again.");
    figRestore.write({ designId: report.designId, importId: opened.importId, opened, pageId, picked, version: report.version ?? null });
    const next = studio(report.designId);
    setNavigating(true);
    fig.handOff();
    router.replace(next.review); // the browser's Back lands on Review too
    router.push(next.open);
  }

  /**
   * Save order: cover upload, POST /templates, attach the design, then (`review`) publish its first revision and open Template
   * Information; `open` (a blank start, no design yet) ends in a new Canvas design. TEMPLATE_HAS_DESIGN on this template (the
   * attach already happened) counts as done, so a retry resumes where the last try stopped.
   */
  async function save(mode: "review" | "open") {
    setSaving(true);
    setSaveError(null);
    const p = progress.current;
    try {
      if (!p.templateId) {
        // Studio is the only place a revision (and its previews) is published; without one the template would have no preview.
        if (mode === "review" && linked && needsRevision((await getDesign(linked.id)).design)) {
          setSaveError("Open Canvas Studio and publish a revision before saving this template.");
          return;
        }
        if (info.cover && !p.coverUrl) {
          const form = new FormData();
          form.append("file", info.cover);
          p.coverUrl = (await apiFetch<{ url: string }>("/upload", { method: "POST", body: form })).url;
        }
        const res = await apiFetch<{ template: DesignTemplate }>("/templates", {
          method: "POST",
          body: JSON.stringify({
            pillar: info.type.pillar,
            category: info.type.category,
            linkUrl: info.link.trim() || null,
            previewUrl: p.coverUrl,
            format: draft.format || null,
            slides: slideCountOf(draft),
            platforms: info.platforms,
            captionGuideline: info.caption.trim() || null,
          }),
        });
        p.templateId = res.template.id;
        setCreatedId(res.template.id);
      }
      const id = p.templateId;
      if (linked && !p.attached) {
        try {
          await attachDesign(id, linked.id);
        } catch (e) {
          // Already attached counts as done, but only if it is attached to THIS template: never publish into another one.
          if (refusalCode(e) !== "TEMPLATE_HAS_DESIGN") throw e;
          if ((await getDesign(linked.id)).design.template?.id !== id) throw e;
        }
        p.attached = true;
        router.replace(`/templates/upload?template=${id}&design=${linked.id}`);
      }
      if (mode === "open") {
        let designId = linked?.id ?? null;
        if (!linked) {
          try { designId = (await createDesignForTemplate(id)).design.id; } catch (e) { if (refusalCode(e) !== "TEMPLATE_HAS_DESIGN") throw e; }
        }
        return router.push(designId ? `/canvas/${designId}?returnTo=/templates/${id}` : `/templates/${id}`);
      }
      toast.success(`${info.type.category} template created, first revision published.`);
      router.push(`/templates/${id}`);
    } catch (e) {
      setSaveError(canvasProblem(e, "The template could not be saved. Try again."));
    } finally {
      setSaving(false);
    }
  }

  const chosen = at === "choose" ? templates.data?.templates.find((t) => t.id === chosenTemplate) : undefined;
  const shown = fig.frames.find((f) => f.id === fig.picked[0]);
  const entryFormat = chosen ? formatText(chosen) : formatText({ format: (info.format || null) as TemplateFormat | null, slides: slideCountOf(draft) });
  const pageIndex = fig.opened ? fig.opened.pages.findIndex((p) => p.id === fig.pageId) + 1 : 0;
  const pageOf = fig.opened && pageIndex > 0 ? { index: pageIndex, total: fig.opened.pages.length } : null;
  const reading = fig.phase === "uploading";
  const measured = fig.sent.loaded !== null && fig.sent.total !== null && fig.sent.total > 0;
  const stepperOn = step === "upload" || step === "review";
  const primary = "sm:min-w-32";

  const status =
    step === "start" ? "New master · Designer workspace"
    : step === "upload" ? (
      reading ? (measured ? `Uploading ${mb(fig.sent.loaded!)} of ${mb(fig.sent.total!)} (${Math.min(100, Math.floor((fig.sent.loaded! / fig.sent.total!) * 100))}%)…` : "Reading the file…")
      : fig.phase === "loadingFrames" ? "Reading the page…"
      : fig.file && fig.opened ? `1 file uploaded · ${mb(fig.file.size)}${fig.frames.length > 0 ? ` · ${fig.frames.length} ${fig.frames.length === 1 ? "frame" : "frames"} found` : ""}`
      : "Choose a .fig file to continue"
    )
    : step === "review" ? (
      importing ? "Saving the import…"
      : preview.data ? `${fig.picked.length} ${fig.picked.length === 1 ? "frame" : "frames"} selected · ${preview.data.counts.convertedNodes.toLocaleString()} elements detected · ${preview.data.warnings.length} ${preview.data.warnings.length === 1 ? "warning" : "warnings"}`
      : `${fig.picked.length} of ${fig.frames.length} frames selected`
    )
    : saving ? "Saving the template…"
    : saveError ? "The template was not saved."
    : infoOk ? "All required information completed" : "Choose a content category to continue";

  const footer =
    step === "start" ? (
      <UploadFooter status={status}>
        <Button variant="secondary" onClick={() => (fig.file ? setLeaving(true) : leave())}>Cancel</Button>
        <Button
          className={primary}
          disabled={busy || (at === "choose" && !chosenTemplate) || (at === "fig" && !paintWrite)}
          onClick={() => {
            if (at === "fig") setStep("upload");
            else if (at === "blank") setStep("details");
            else if (chosenTemplate) router.push(`/templates/${chosenTemplate}`);
          }}
        >
          {PRIMARY[at]}
        </Button>
      </UploadFooter>
    ) : step === "upload" ? (
      <UploadFooter status={status}>
        <Button variant="secondary" disabled={busy} onClick={back}>Back</Button>
        <Button className={primary} disabled={busy || !fig.opened || fig.frames.length === 0} onClick={() => setStep("review")}>Preview import</Button>
      </UploadFooter>
    ) : step === "review" ? (
      <UploadFooter status={status}>
        <Button variant="secondary" disabled={busy} onClick={back}>Back</Button>
        <Button variant="secondary" disabled={busy} onClick={() => { pickFile(null); setStep("upload"); }}>Replace file</Button>
        <Button className={primary} disabled={busy || !fig.opened || !validPick} onClick={() => void importAndOpen()}>Import &amp; Open Studio</Button>
      </UploadFooter>
    ) : (
      <UploadFooter status={status} dot>
        {linked ? (
          <Button asChild variant="secondary"><Link href={figStudioHref(linked.id)}>Back to editor</Link></Button>
        ) : (
          <Button variant="secondary" disabled={busy || createdId !== null} onClick={back}>Back</Button>
        )}
        <Button className={primary} disabled={busy || !infoOk} onClick={() => void save(linked ? "review" : "open")}>
          {!linked ? "Create and open Studio" : createdId && saveError ? "Try again" : "Review template"}
        </Button>
      </UploadFooter>
    );

  return (
    <Shell step={step} headingRef={heading} footer={footer}>
      {problem && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">{problem}</div>}
      {stepperOn && <ImportStepper label="Upload template progress" steps={STEPPER} current={importing ? "import" : step} finished={false} />}

      {step === "start" && (
        <>
          <InlineAlert tone="warning" role="status" icon={<InfoIcon />} className="border-transparent" title="Create once. Keep every campaign on brand.">
            Define editable content and protect brand elements before sharing a template with Marketing.
          </InlineAlert>
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_25.6rem]">
            <UploadStartStep entry={at} onEntry={chooseEntry} figAvailable={paintWrite}>
              {at === "choose" && (
                <PickList
                  legend="Templates"
                  name="template"
                  state={templates.loading && !templates.data ? "loading" : templates.error && !templates.data ? templates.error : "ready"}
                  items={(templates.data?.templates ?? []).map<PickItem>((t) => ({ id: t.id, title: t.name || t.category, hint: t.published ? "Published" : "Draft" }))}
                  selected={chosenTemplate}
                  onSelect={setChosenTemplate}
                  onRetry={templates.reload}
                  empty="There are no templates yet."
                />
              )}
            </UploadStartStep>
            <UploadSummaryCard
              name={chosen ? chosen.name || chosen.category : info.type.category ?? "Untitled template"}
              description={DESCRIPTION[at]}
              cover={chosen ? <TemplateCover template={chosen} className="aspect-4/5 w-full" /> : undefined}
              emptyNote="The first frame appears here once a file is imported"
              rows={[
                { label: "Content pillar", value: chosen?.pillar ?? info.type.pillar },
                { label: "Format", value: entryFormat },
                { label: "Platforms", value: platformsText(chosen ? chosen.platforms : info.platforms) },
                { label: "Dimensions", value: at === "fig" && shown ? `${sizeLabel(shown)} px` : null },
              ]}
            />
          </div>
          <RecentTemplates templates={templates.data?.templates ?? []} ready={!!templates.data} />
        </>
      )}

      {step === "upload" && (
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_25.6rem]">
          <FigSourceStep
            file={fig.file}
            error={fig.error}
            phase={fig.phase}
            sent={fig.sent}
            opened={fig.opened}
            pageId={fig.pageId}
            onPick={pickFile}
            onRetry={() => void fig.open()}
            onPage={(id) => void fig.choosePage(id)}
          />
          <UploadPreviewCard file={fig.file} frames={fig.frames} page={pageOf} importId={fig.opened?.importId ?? null} />
        </div>
      )}

      {step === "review" && linked && savedPicks !== undefined && (savedPicks === null || !samePicked(savedPicks, fig.picked)) && (
        <InlineAlert tone="warning" role="status" icon={<InfoIcon />}>
          Continuing updates this existing design with the frames selected here, including anything you saved in Studio.
        </InlineAlert>
      )}
      {step === "review" && (fig.opened ? (
        <>
          {fig.error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">{fig.error}</div>}
          <UploadReviewStep
            fileName={fig.file?.name ?? fig.opened.fileName}
            importId={fig.opened.importId}
            preview={preview}
            pick={{
              frames: fig.frames,
              pages: fig.opened.pages,
              pageId: fig.pageId,
              picked: fig.picked,
              multi: deckWrite,
              busy,
              onPage: (id) => void fig.choosePage(id),
              onToggle: fig.toggle,
              onSelectAll: fig.setAll,
              onClear: fig.clear,
              onMove: fig.move,
              onKeepFirst: fig.keepFirst,
            }}
          />
        </>
      ) : (
        <div className="card flex flex-col items-start gap-3 p-5">
          {fig.error && <p role="alert" className="type-body-r-s text-red-600">{fig.error}</p>}
          <p className="type-body-r-s text-fg">{fig.file ? `${fig.file.name} is kept. Open it again to see the preview${fig.picked.length > 0 ? " (your choice is restored)" : ""}.` : "Choose the file again."}</p>
          <Button variant="secondary" size="sm" disabled={busy || !fig.file} onClick={() => void fig.open()}>Try again</Button>
        </div>
      ))}

      {step === "details" && (
        <>
          <TemplateMetaStrip source={linked ? "Studio design" : info.link.trim() ? "Figma link" : "Blank canvas"} platforms={info.platforms} />
          {saveError && (
            <div role="alert" className="flex flex-col items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 type-body-r-s text-red-600">
              {saveError}
              {createdId && <Button asChild variant="secondary" size="sm"><Link href={`/templates/${createdId}`}>Open draft</Link></Button>}
            </div>
          )}
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_26rem]">
            <TemplateInfoStep info={info} onChange={setInfo} taken={taken} deckSlides={deckSlides} coverError={coverError} locked={createdId !== null || saving} onCoverFile={onCoverFile} autoFormat={linked?.format ?? null} />
            <MarketingPreviewCard info={info} deckSlides={deckSlides} revisionCover={revisionCover} />
          </div>
        </>
      )}

      <FigWorkflowGuard
        active={figActive}
        designId={linked?.id ?? null}
        templateId={linked?.template?.id ?? null}
        importId={figImportId}
        onReleased={fig.stop}
      />
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        tone="default"
        title="Leave without saving?"
        description="Nothing has been saved as a template yet. An uploaded file is deleted from the server."
        confirmLabel="Leave"
        cancelLabel="Stay"
        onConfirm={leave}
      />
      <SavingModal open={saving} />
    </Shell>
  );
}

/** The page: header and content scroll together; the footer is outside the scroller, so it never covers content. */
function Shell({ step, headingRef, footer, children }: { step: StepId; headingRef?: React.Ref<HTMLHeadingElement>; footer?: React.ReactNode; children: React.ReactNode }) {
  const { title, subtitle } = HEADINGS[step];
  return (
    <div className="theme-dashboard flex h-full min-h-0 flex-1 flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <TrialUrgentBanner />
        <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
          <TemplatesHeader
            crumbs={[{ label: "Design workspace" }, { label: "Template Library", href: "/templates" }, { label: title }]}
            title={title}
            subtitle={subtitle}
            headingRef={headingRef}
          />
          {children}
        </div>
      </div>
      {footer && <div className="mx-auto w-full max-w-[110rem] shrink-0 px-4 pt-3 pb-4 md:px-6 md:pt-4 md:pb-6">{footer}</div>}
    </div>
  );
}
