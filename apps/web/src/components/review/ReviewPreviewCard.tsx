"use client";

import { useState } from "react";
import { PlatformIcon } from "@/components/PlatformIcon";
import { PlatformPreview, PLATFORM_LIMIT, countGraphemes, type Account, type UploadedImage } from "@/components/PlatformPreview";
import { SpatialReviewViewer } from "@/components/review/SpatialReviewViewer";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { assetUrl } from "@/lib/api";
import { cn } from "@/lib/cn";
import { previewMeta, slideCaption, type ReviewCommentItem, type ReviewPage, type ReviewSlide } from "@/lib/review";

export type PreviewTab = "design" | "platform";

/** What the platform preview draws: the image and video targets (a PDF page has no picture), by the server's targets, never a live draft. */
export const platformMedia = (slides: readonly ReviewSlide[]): UploadedImage[] =>
  slides.filter((s) => s.kind !== "pdf_page").map((s) => ({ url: s.mediaUrl, previewUrl: assetUrl(s.mediaUrl), name: `media-${s.position}`, isVideo: s.kind === "video" }));

/** The preview container: Design preview (the spatial review surface) and the preserved Platform preview, one selected slide for both. */
export function ReviewPreviewCard({
  page, slides, selectedId, onSelect, tab, onTab, comments, selectedCommentId, onSelectComment, placing, onTogglePlacing, onPlace, placementDisabled, onImageError,
}: {
  page: ReviewPage;
  slides: ReviewSlide[];
  selectedId: string | null;
  onSelect: (targetId: string) => void;
  tab: PreviewTab;
  onTab: (tab: PreviewTab) => void;
  comments: readonly ReviewCommentItem[];
  selectedCommentId: string | null;
  onSelectComment: (commentId: string) => void;
  placing: boolean;
  onTogglePlacing: () => void;
  onPlace: (targetId: string, anchorX: number, anchorY: number) => void;
  placementDisabled: boolean;
  onImageError?: () => void;
}) {
  const selected = slides.find((s) => s.targetId === selectedId) ?? null;
  const meta = previewMeta(page);
  const caption = selected ? slideCaption(selected, slides.length) : "";

  const accounts: Account[] = page.channels.map((c) => ({ id: c.accountId, platform: c.platform, displayName: c.displayName, avatarUrl: null }));
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? "");
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const per = account ? page.content.perAccount?.[account.id] : undefined;
  const text = per?.text || page.content.text || "";
  const limit = account ? PLATFORM_LIMIT[account.platform] : undefined;
  const length = countGraphemes(text);

  return (
    <Card className="gap-4 px-5">
      <Tabs value={tab} onValueChange={(v) => onTab(v as PreviewTab)}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <TabsList variant="line" className="w-auto border-0">
            <TabsTrigger value="design" className="group-data-[variant=line]/tabs-list:px-0 group-data-[variant=line]/tabs-list:mr-4">Design preview</TabsTrigger>
            <TabsTrigger value="platform" className="group-data-[variant=line]/tabs-list:px-0">Platform preview</TabsTrigger>
          </TabsList>
          {tab === "design" && meta && <p className="type-body-r-xs text-muted">{meta}</p>}
        </div>

        <TabsContent value="design" className="flex flex-col gap-4">
          {selected ? (
            <>
              <div className="flex flex-wrap items-center gap-2 gap-x-3">
                {selected.kind === "image" ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      aria-pressed={placing}
                      disabled={placementDisabled}
                      onClick={onTogglePlacing}
                      className="focus-visible:ring-neutral-950 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                    >
                      {placing ? "Cancel pin placement" : "Add Design Comment"}
                    </Button>
                    <p role={placing ? "status" : undefined} aria-live={placing ? "polite" : undefined} className="type-body-r-xs text-muted">
                      {placing ? "Click the image, or use arrow keys and Enter to place a pin. Esc cancels." : "Add a pinned comment at a point on the design image."}
                    </p>
                  </>
                ) : (
                  <p className="type-body-r-xs text-muted">Pins can be added to image designs only.</p>
                )}
              </div>
              <div className="flex h-[26rem] items-center justify-center lg:h-[34rem]">
                <SpatialReviewViewer
                  slides={slides}
                  selectedId={selected.targetId}
                  onSelect={onSelect}
                  comments={comments}
                  selectedCommentId={selectedCommentId}
                  onSelectComment={onSelectComment}
                  placing={placing && selected.kind === "image"}
                  onPlace={onPlace}
                  onImageError={onImageError}
                />
              </div>
              {caption && <p className="type-body-r-xs text-muted">{caption}</p>}
            </>
          ) : (
            <div className="flex h-[26rem] items-center justify-center lg:h-[34rem]">
              <p className="type-body-r-s text-muted">No slide media was sent with this submission.</p>
            </div>
          )}
        </TabsContent>

        <TabsContent value="platform" className="space-y-3">
          {account ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {accounts.map((a) => (
                  <button key={a.id} type="button" onClick={() => setAccountId(a.id)} aria-pressed={a.id === account.id} className={cn("chip type-body-m-xs", a.id === account.id && "chip-active")}>
                    <PlatformIcon platform={a.platform} size={12} /> {a.displayName}
                  </button>
                ))}
              </div>
              {limit !== undefined && (
                <p className={cn("type-body-r-xs", length > limit ? "text-red-600" : "text-muted")}>
                  {length.toLocaleString()} / {limit.toLocaleString()} characters{length > limit && " — over the platform limit"}
                </p>
              )}
              <PlatformPreview
                account={account}
                text={text}
                commentText={per?.commentText || page.commentText || ""}
                mediaItems={platformMedia(slides)}
                igMediaType={page.content.mediaType}
                youtubeType={page.content.youtubeType}
                title={page.content.title}
              />
            </>
          ) : (
            <p className="type-body-r-s text-muted">This post has no target accounts.</p>
          )}
        </TabsContent>
      </Tabs>
    </Card>
  );
}
