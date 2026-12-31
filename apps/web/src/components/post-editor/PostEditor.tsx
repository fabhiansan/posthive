"use client";

import Link from "next/link";
import { FileTextIcon, InfoIcon, LockIcon } from "lucide-react";
import { EmptyState } from "@/components/EmptyState";
import { InlineAlert } from "@/components/InlineAlert";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { TrialUrgentBanner } from "@/components/TrialUrgentBanner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/context/WorkspaceContext";
import { apiFetch } from "@/lib/api";
import { canManageAccounts } from "@/lib/permissions";
import { designExportImages, designPreviewsOf } from "@/lib/designExport";
import { crumbLabel, scheduledOf, studioReadiness } from "@/lib/post-editor";
import { isPastQuarter } from "@/lib/quarter";
import { ActionBar } from "./ActionBar";
import { BasicInfoCard } from "./BasicInfoCard";
import { CanvasSubmitter } from "@/components/canvas/CanvasSubmitter";
import { CopywritingCard } from "./CopywritingCard";
import { SupportingAssetsCard } from "./SupportingAssetsCard";
import { DesignPathCard } from "./DesignPathCard";
import { EditorMarksProvider } from "./editorMarks";
import { DesignRequestForm } from "./DesignRequestForm";
import { PathAWorkflowPicker } from "./PathAWorkflowPicker";
import { PreviewCard } from "./PreviewCard";
import { StatusStrip } from "./StatusStrip";
import { TemplatePicker } from "./TemplatePicker";
import { UploadDesignCard } from "./UploadDesignCard";
import { usePostEditor } from "./usePostEditor";
import { WorkflowCard } from "./WorkflowCard";
import { GeneralNoteCard } from "@/components/revision/AdminCommentCard";
import { useRevision } from "@/components/revision/useRevision";

/**
 * The Edit Content page (docs/design/Edit Content · Path A, Path B), for a post that exists (`jobId`) and for a new one
 * (no `jobId`, the /compose address). One form: the basics, how the design is made (a template, or a designer), the
 * finished design, and on the right how it will look and where it stands.
 */
export function PostEditor({ jobId = null, startedNew = false, revision = false }: { jobId?: string | null; startedNew?: boolean; revision?: boolean }) {
  const editor = usePostEditor(jobId, revision && jobId !== null);
  const { activeWorkspace } = useWorkspace();
  // Revision mode only: the Admin's general note and suggested wording, from the same data as the Revision page (nothing while it loads)
  const { load: revisionLoad } = useRevision(editor.revision ? jobId : null);
  const feedback = revisionLoad.kind === "ready" && revisionLoad.data.active ? revisionLoad.data : null;
  const { form, set, job, stored, accounts, request, load, readOnlyReason, perms, pickedPath, setPickedPath, disabledA, disabledB, waitingForDesigner } = editor;
  // the post as the cards read it: a post that is not saved yet has none, and an answer with no approval is not in review
  const post = job ? { status: job.status, approvalStatus: editor.approvalStatus, commentText: job.commentText, updatedAt: job.updatedAt } : null;
  const locked = readOnlyReason !== null;
  const canConnect = canManageAccounts(activeWorkspace?.role, activeWorkspace?.allGroups);
  const savedDesign = designExportImages(editor.designExport);
  // The saved design belongs to ONE design instance. Opening another template gives the post a different instance, so the
  // old design's preview is no longer this post's design; never show it on the card of the template that was opened next.
  const designPreview = editor.designExport && editor.designExport.instanceId === stored.canvasInstanceId ? (savedDesign[0] ?? null) : null;
  // Each template card shows the design saved for that same template (`canvasPreviews`, written by the server beside the
  // export), so picking another template never takes one card's design away. The post's own export is the freshest copy of
  // the current template's design, and covers drafts saved before the per-template map existed.
  const savedPreviews = {
    ...designPreviewsOf(stored.canvasPreviews),
    ...(designPreview && stored.canvasTemplateId ? { [stored.canvasTemplateId]: designPreview } : {}),
  };

  // A post of a quarter that is over is only shown here: the page says so instead of inviting an edit
  const viewing = !editor.isNew && job !== null && isPastQuarter(job.scheduledFor);
  // Started in Add Content (this page with no id, or ?new=1 after the draft was saved): it stays Add Content until it is sent
  const adding = editor.isNew || ((jobId === null || startedNew) && job?.status === "draft" && !editor.approvalStatus && !viewing);
  const crumbs = [{ label: "Content List", href: "/jobs" }, { label: adding ? "New content" : `${viewing ? "View" : "Edit"} content · ${crumbLabel(stored)}` }];
  const title = adding ? "Add Content" : viewing ? "View Content" : "Edit Content";
  const subtitle = viewing ? "The details of this post. Its quarter is over, so it can be read but no longer changed." : editor.approvalFlow ? "Fill in the details, choose a design path, then submit to Admin for approval." : "Fill in the details, choose a design path, then schedule it to publish.";


  return (
    <EditorMarksProvider value={editor.marked}>
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <TrialUrgentBanner />
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader crumbs={crumbs} title={title} subtitle={subtitle} />

        {load === "loading" && <Skeleton aria-busy="true" aria-label="Loading the post" className="h-96 rounded-2xl" />}

        {(load === "missing" || load === "error") && (
          <Card className="border-0">
            <EmptyState
              icon={<FileTextIcon />}
              title={load === "missing" ? "Post not found" : "We couldn't load the post"}
              description={load === "missing" ? "It was deleted, or it is a draft you can't see." : (editor.loadError ?? "Try again in a moment.")}
              action={<Button asChild variant="secondary" className="w-fit"><Link href="/jobs">Back to Content List</Link></Button>}
            />
          </Card>
        )}

        {load === "ready" && (
          <>
            <StatusStrip post={post} stored={stored} request={request} approvalFlow={editor.approvalFlow} channels={accounts.filter((a) => form.accountIds.includes(a.id)).map((a) => a.platform)} />

            {readOnlyReason && (
              <InlineAlert tone="info" role="status" icon={<LockIcon />} title="This post can't be changed" className="border-0">
                {readOnlyReason}
              </InlineAlert>
            )}

            {editor.dateOnly && (
              <InlineAlert tone="info" role="status" icon={<InfoIcon />} title="Only the publishing date can change" className="border-0">
                This post is scheduled with its design saved. You can move its date, but the server refuses any other change.
              </InlineAlert>
            )}

            <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_26rem]">
              <div className="flex min-w-0 flex-col gap-4">
                {feedback && <GeneralNoteCard note={feedback.generalNote} />}

                <BasicInfoCard form={form} set={set} stored={stored} post={post} accounts={accounts} canConnect={canConnect} locked={locked} approvalFlow={editor.approvalFlow} suggestions={feedback?.suggestions} />

                <CopywritingCard copywriting={form.copywriting} format={form.format} locked={locked} onChange={(copywriting) => set({ copywriting })} />

                {!editor.revision && <SupportingAssetsCard assets={form.supportingAssets} onChange={(supportingAssets) => set({ supportingAssets })} onBusy={editor.setUploading} locked={locked} onRemove={(a) => editor.removeSupportingAsset(a.url)} />}

                {!editor.revision && <DesignPathCard
                  picked={pickedPath}
                  onPick={setPickedPath}
                  initial={editor.initialPath}
                  disabledA={disabledA}
                  disabledB={disabledB}
                  locked={locked}
                  approvalFlow={editor.approvalFlow}
                  pathA={
                    <PathAWorkflowPicker
                      picked={editor.workflow}
                      onPick={editor.pickWorkflow}
                      disabledTemplate={editor.disabledTemplate}
                      disabledDirect={editor.disabledDirect}
                      locked={locked}
                      template={
                    <TemplatePicker
                      templates={editor.templates ?? []}
                      loading={editor.templatesLoading}
                      format={form.format}
                      formatExplicit={editor.formatExplicit}
                      picked={editor.template}
                      studioBlock={editor.studioBlock}
                      onPick={editor.pickTemplate}
                      canvasInstanceId={stored.canvasInstanceId ?? null}
                      canvasTemplateId={stored.canvasTemplateId ?? null}
                      savedPreviews={savedPreviews}
                      savedExport={editor.designExport && editor.designExport.instanceId === stored.canvasInstanceId ? editor.designExport : null}
                      readiness={studioReadiness(form)}
                      save={editor.persist}
                      onBusy={editor.setOpening}
                      onOpened={async (ids, id) => {
                        // saved at once, apart from the form: the design belongs to the post, and it is not an edit of its content
                        await apiFetch(`/jobs/${id}`, { method: "PATCH", body: JSON.stringify(ids) });
                        editor.noteCanvas(ids);
                      }}
                      disabled={locked || editor.uploading}
                    />
                      }
                    />
                  }
                  pathB={
                    <DesignRequestForm
                      request={request}
                      publishAt={scheduledOf(form)?.toISOString() ?? null}
                      ensurePost={editor.ensureSaved}
                      onChange={editor.setRequest}
                      onDirtyChange={editor.setBriefDirty}
                      disabled={locked || disabledB !== null}
                      adminNote={editor.approvalStatus === "rejected" ? (job?.reviewNote ?? null) : null}
                    />
                  }
                />}

                {editor.showUpload && (
                <UploadDesignCard
                  format={form.format}
                  mediaUrls={form.mediaUrls}
                  canvasDesigns={form.canvasDesigns}
                  videoPosters={form.videoPosters}
                  platforms={accounts.filter((a) => form.accountIds.includes(a.id)).map((a) => a.platform)}
                  designFigmaUrl={form.designFigmaUrl}
                  designExport={editor.designExport}
                  onMedia={editor.setMedia}
                  onFigma={(designFigmaUrl) => set({ designFigmaUrl })}
                  onDetachExport={editor.detachDesignExport}
                  onBusy={editor.setUploading}
                  disabled={locked}
                />
                )}
              </div>

              <div className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-6">
                <PreviewCard form={form} accounts={accounts} workspaceName={activeWorkspace?.name ?? "Your workspace"} templateName={editor.template?.category ?? null} request={request} designExport={editor.designExport} />
                <WorkflowCard post={post} approvalFlow={editor.approvalFlow} />
              </div>
            </div>

            <ActionBar editor={editor} />
            {/* The submission is drawn here, in the background: the person stays on this page (no Studio route). */}
            {editor.canvasSend && (
              <CanvasSubmitter
                instanceId={editor.canvasSend.instanceId}
                postId={editor.canvasSend.postId}
                action={editor.canvasSend.action}
                scheduledFor={editor.canvasSend.scheduledFor}
                onDone={editor.finishCanvasSend}
              />
            )}
          </>
        )}
      </div>
    </div>
    </EditorMarksProvider>
  );
}
