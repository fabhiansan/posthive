"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { CheckIcon, CircleCheckIcon, LayoutTemplateIcon, LockIcon, PencilIcon, ImageIcon, TriangleAlertIcon } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { PlatformIcon } from "@/components/PlatformIcon";
import { PublishTemplateDialog } from "@/components/templates/PublishTemplateDialog";
import { DetailCard } from "@/components/templates/TemplateDetailCards";
import { TemplateCover } from "@/components/templates/TemplateCover";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { UploadFooter } from "@/components/templates/upload/UploadFooter";
import { FigWorkflowGuard } from "@/components/templates/upload/FigWorkflowGuard";
import { useToast } from "@/components/Toast";
import { TrialUrgentBanner } from "@/components/TrialUrgentBanner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/context/WorkspaceContext";
import { apiFetch } from "@/lib/api";
import { canvasProblem, getDesign, type Design } from "@/lib/canvas";
import { shortName } from "@/lib/dashboard-format";
import { figRestore } from "@/lib/figRestore";
import { completeFigWorkflow, FIG_END_FAILED } from "@/lib/figWorkflow";
import { platformLabel } from "@/lib/platforms";
import { formatText, publishBlockedReason, sourceLabel } from "@/lib/template-library";
import { needsRevision, permissionCounts, releaseType, revisionToPublish } from "@/lib/template-publish";
import { usePermissions } from "@/lib/usePermissions";
import { useTemplates } from "@/lib/useTemplates";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="type-body-r-s text-neutral-500">{label}</dt>
      <dd className="min-w-0 break-words text-right type-body-m-s text-fg">{children}</dd>
    </div>
  );
}

function Stat({ icon, value, label }: { icon: ReactNode; value: number; label: string }) {
  return (
    <div className="flex h-26 flex-col gap-1 rounded-xl bg-neutral-50 p-3 [&_svg]:size-5 [&_svg]:text-neutral-800">
      <span aria-hidden="true">{icon}</span>
      <p className="font-sans text-3xl font-normal text-fg">{value}</p>
      <p className="type-body-m-xs text-fg">{label}</p>
    </div>
  );
}

/**
 * Publish Template (designer only; docs/canvas/figma-import/references 6-8): the last look before a draft reaches Marketing.
 * It publishes the linked design's revision when the design has saved changes, then the template itself, with the same calls
 * the template page and the upload wizard make. Nothing here is invented: the counts are the design's own layers.
 */
export default function PublishTemplatePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast("top-right");
  const { canManageTemplates: canManage, loading: permissionsLoading } = usePermissions();
  const { activeWorkspace } = useWorkspace();
  const { data, loading, error, reload } = useTemplates();

  const [design, setDesign] = useState<Design | string | null>(null);
  const [tries, setTries] = useState(0);
  const [phase, setPhase] = useState<"confirm" | "publishing" | null>(null);
  const [done, setDone] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);

  const template = data?.templates.find((t) => t.id === id);
  const designId = template?.designId ?? null;
  // A designer reaching this step from the Figma import wizard still has a live session to finish.
  const figImportId = designId ? figRestore.read(designId)?.importId ?? null : null;
  const figGuardActive = figImportId !== null;

  useEffect(() => {
    if (!designId || !canManage) return;
    let live = true;
    getDesign(designId).then(
      (r) => live && setDesign(r.design),
      (e) => live && setDesign(canvasProblem(e, "The design could not be read.")),
    );
    return () => { live = false; };
  }, [designId, canManage, tries]);

  async function publish() {
    if (!template) return;
    setProblem(null);
    setDone(0);
    setPhase("publishing");
    try {
      // The revision (and its previews) is published from Studio; the server refuses a template with no revision (TEMPLATE_INCOMPLETE).
      setDone(2); // the dialog's first two steps (read the design, make the revision) happen in Studio now
      await apiFetch(`/templates/${template.id}/status`, { method: "PATCH", body: JSON.stringify({ published: true }) }); // 3
      setDone(3);
      if (template.designId) {
        // The template is live: the import session is over. A failure only warns; the bundle stays and Template Information retries.
        try { await completeFigWorkflow(template.designId); } catch { toast.error(FIG_END_FAILED); }
      }
      toast.success(`${template.category} published. Marketing can see it now.`);
      router.push(`/templates/${template.id}`);
    } catch (e) {
      setPhase(null);
      setProblem(canvasProblem(e, "The template could not be published. Try again."));
      reload();
    }
  }

  const loaded = typeof design === "object" ? design : null;
  const counts = loaded ? permissionCounts(loaded.document) : null;
  // A design with no revision yet is not "blocked": publishing makes its first revision (step 2 of publish()) before the template goes live.
  const blocked = template && !(loaded && needsRevision(loaded)) ? publishBlockedReason(template) : null;
  const noEditable = counts !== null && counts.text + counts.image === 0;
  const revision = designId ? revisionToPublish(loaded) : null;
  const waitingForDesign = designId !== null && design === null;
  const workspace = activeWorkspace?.name ?? "your workspace";
  const ready = !permissionsLoading && canManage && !!template && !template.published;
  // What publishing does, from the real state (publish() above): no readiness tally, the banner and the button already say it can go.
  const reviewRows = [
    {
      title: "Design source",
      detail: designId
        ? revision === null
          ? "The linked Canvas design is published as a revision."
          : `The linked Canvas design is published as revision ${revision}.`
        : "The Figma link is attached.",
    },
    {
      title: "Preview",
      detail: designId ? "Slide previews are rendered from the design when it is published." : "Uses the uploaded preview image.",
    },
    { title: "Marketing access", detail: "Marketing sees the template right after publishing." },
    { title: "Existing posts", detail: "Posts already using an earlier revision keep their design." },
  ];

  return (
    <div className="theme-dashboard flex h-full min-h-0 flex-1 flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-y-auto">
      <TrialUrgentBanner />
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader
          crumbs={[{ label: "Design workspace" }, { label: "Templates", href: "/templates" }, { label: "Publish Template" }]}
          title="Publish Template"
          subtitle={`Review the master, confirm permissions and release it to ${workspace} Marketing.`}
        />

        {permissionsLoading || (loading && !data) ? (
          <Skeleton aria-busy="true" aria-label="Loading the template" className="h-96 rounded-2xl" />
        ) : !canManage ? (
          <EmptyState
            icon={<LockIcon />}
            title="Only the design team can publish templates"
            description="Ask a designer to publish this template."
            action={<Button asChild variant="secondary" className="w-fit"><Link href="/templates">Back to library</Link></Button>}
          />
        ) : error && !data ? (
          <InlineAlert tone="danger" title="We couldn't load the template">
            {error}{" "}
            <button type="button" onClick={reload} className="cursor-pointer underline underline-offset-2">Try again</button>
          </InlineAlert>
        ) : !template ? (
          <EmptyState
            icon={<LayoutTemplateIcon />}
            title="Template not found"
            description="It was deleted, or it is not a template of this workspace."
            action={<Button asChild variant="secondary" className="w-fit"><Link href="/templates">Back to library</Link></Button>}
          />
        ) : template.published ? (
          <EmptyState
            icon={<CircleCheckIcon />}
            title="This template is already published"
            description="Marketing can see it. Unpublish it from its page if you need to rework it."
            action={<Button asChild variant="secondary" className="w-fit"><Link href={`/templates/${template.id}`}>Back to the template</Link></Button>}
          />
        ) : (
          <>
            {blocked ? (
              <InlineAlert tone="warning" role="status" title="This template is not ready to publish">
                Finish what is listed in the checklist below, then publish it.
              </InlineAlert>
            ) : (
              <InlineAlert tone="success" icon={<CircleCheckIcon className="size-5" />} title="Your template is ready to publish" className="border-transparent bg-green-100 px-5 py-4">
                All required details and element permissions are complete. The Marketing team will receive a protected copy when they use it.
              </InlineAlert>
            )}

            {problem && (
              <InlineAlert tone="danger" title="The template was not published">
                {problem} It is still a draft; you can try again.
              </InlineAlert>
            )}

            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
              <div className="flex min-w-0 flex-col gap-4">
                <DetailCard title="Template summary" headingId="summary-heading">
                  <TemplateCover template={template} className="h-64 w-full" />
                  <div className="flex flex-col items-start gap-2">
                    <p className="type-body-sb-m text-fg">{template.category}</p>
                    <Badge variant="warning">Draft → Published</Badge>
                  </div>
                  <dl>
                    <Row label="Content pillar">{template.pillar ?? "No pillar"}</Row>
                    <Row label="Format">{formatText(template) ?? "No format yet"}</Row>
                    <Row label="Dimensions">{counts ? `${counts.width} × ${counts.height} px` : "Not available"}</Row>
                    <Row label="Platforms">{template.platforms.length > 0 ? template.platforms.map(platformLabel).join(" · ") : "No platform yet"}</Row>
                    <Row label="Owner">{shortName(template.createdBy) || "Unknown"}</Row>
                  </dl>
                </DetailCard>

                <DetailCard title="Publishing destination" headingId="destination-heading" hint={workspace}>
                  <p className="type-body-r-s text-muted">Shared template library · visible to Marketing</p>
                  {template.platforms.length > 0 ? (
                    <ul className="flex flex-wrap gap-2">
                      {template.platforms.map((p) => (
                        <li key={p} className="flex items-center gap-2 rounded-lg bg-neutral-50 px-3 py-2 type-body-m-s text-fg">
                          <PlatformIcon platform={p} size={20} />
                          {platformLabel(p)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="type-body-r-s text-fg">No platform yet</p>
                  )}
                </DetailCard>
              </div>

              <div className="flex min-w-0 flex-col gap-4">
                <DetailCard
                  title="Permission overview"
                  headingId="permissions-heading"
                  hint={counts ? `${plural(counts.layers, "layer", "layers")} · across all ${plural(counts.slides, "slide", "slides")}` : undefined}
                >
                  {counts ? (
                    <>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Stat icon={<PencilIcon />} value={counts.text} label="Editable text" />
                        <Stat icon={<ImageIcon />} value={counts.image} label="Editable image" />
                        <Stat icon={<LockIcon />} value={counts.locked} label="Locked" />
                      </div>
                      <p className="type-body-r-xs text-muted">Editable text: Marketing rewrites it · Editable image: Marketing swaps it · Locked: fixed brand elements</p>
                    </>
                  ) : typeof design === "string" ? (
                    <InlineAlert tone="danger" title="We couldn't read the design">
                      {design}{" "}
                      <button type="button" onClick={() => { setDesign(null); setTries((n) => n + 1); }} className="cursor-pointer underline underline-offset-2">Try again</button>
                    </InlineAlert>
                  ) : waitingForDesign ? (
                    <Skeleton aria-busy="true" aria-label="Reading the design" className="h-24 rounded-xl" />
                  ) : (
                    <p className="rounded-xl bg-neutral-50 p-4 type-body-r-s text-fg">
                      This template is shown from {sourceLabel(template)}. It has no Canvas design, so there are no layer permissions to count.
                    </p>
                  )}
                  {noEditable && (
                    <InlineAlert tone="warning" role="status" icon={<TriangleAlertIcon />}>
                      No layer is editable, so Marketing could only look at this revision. Open the design in Canvas and set a text or image layer to editable in Marketing access, then publish the template.
                    </InlineAlert>
                  )}
                </DetailCard>

                <DetailCard title="Version information" headingId="version-heading">
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-border bg-neutral-50 px-4 py-3">
                      <dt className="type-body-r-xs text-muted">Revision</dt>
                      <dd className="type-body-m-m text-fg">{revision !== null ? `Revision ${revision}` : designId ? "Reading the design…" : "No Canvas revision"}</dd>
                    </div>
                    <div className="rounded-xl border border-border bg-neutral-50 px-4 py-3">
                      <dt className="type-body-r-xs text-muted">Release type</dt>
                      <dd className="type-body-m-m text-fg">{releaseType(revision)}</dd>
                    </div>
                  </dl>
                  {loaded && needsRevision(loaded) && (
                    <p className="type-body-r-xs text-muted">The design has saved changes with no revision yet. Open Canvas Studio and publish revision {revision} before publishing the template.</p>
                  )}
                </DetailCard>

                <DetailCard title="Review checklist" headingId="review-heading" hint="What publishing does">
                  <ul className="flex flex-col gap-3">
                    {reviewRows.map((row) => (
                      <li key={row.title} className="flex items-start gap-3">
                        <span aria-hidden="true" className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-green-600 text-white">
                          <CheckIcon className="size-3" strokeWidth={3} />
                        </span>
                        <div className="min-w-0">
                          <p className="type-body-m-s text-fg">{row.title}</p>
                          <p className="type-body-r-xxs text-muted">{row.detail}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </DetailCard>
              </div>
            </div>

          </>
        )}
      </div>
      </div>

      {/* Outside the scroller, so it never covers content. The reason is visible text, not only a tooltip: a disabled button takes no focus and a tooltip does not show on touch. */}
      {ready && (
        <div className="mx-auto w-full max-w-[110rem] shrink-0 px-4 pb-4 md:px-6 md:pb-6">
          <UploadFooter
            statusId={blocked ? "publish-reason" : undefined}
            warn={blocked !== null}
            status={blocked ?? (counts ? `Ready to publish · ${plural(counts.slides, "slide", "slides")} · ${plural(counts.layers, "layer", "layers")}` : "Ready to publish")}
          >
            <Button asChild variant="secondary">
              <Link href={`/templates/${template.id}`}>Save as Draft</Link>
            </Button>
            <Button
              disabled={blocked !== null || waitingForDesign || phase !== null}
              aria-describedby={blocked ? "publish-reason" : undefined}
              onClick={() => setPhase("confirm")}
            >
              Publish Template
            </Button>
          </UploadFooter>
        </div>
      )}

      <PublishTemplateDialog phase={phase} done={done} onCancel={() => setPhase(null)} onConfirm={() => void publish()} />

      {figGuardActive && designId && (
        <FigWorkflowGuard active designId={designId} templateId={template?.id ?? null} importId={figImportId} onReleased={() => {}} />
      )}
    </div>
  );
}
