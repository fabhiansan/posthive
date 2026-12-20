"use client";

import { useState } from "react";
import { FilterChips } from "@/components/FilterChips";
import { PlatformPreview, type Account, type UploadedImage } from "@/components/PlatformPreview";
import { Card } from "@/components/ui/card";
import { assetUrl } from "@/lib/api";
import { designExportImages, type DesignExport } from "@/lib/designExport";
import { platformLabel } from "@/lib/platforms";
import { EDITOR_PLATFORMS, formatLine, isVideoUrl, type PostForm } from "@/lib/post-editor";
import type { DesignRequestView } from "@/lib/jobTypes";
import { designLine, requestLine } from "@/lib/post-editor";

type Props = {
  form: PostForm;
  accounts: Account[];
  workspaceName: string;
  /** The category's template, for the summary. */
  templateName: string | null;
  request: DesignRequestView | null;
  /** The draft's latest saved Studio design; its images are the preview when no picture was uploaded by hand. */
  designExport: DesignExport | null;
};

const ROW = "grid grid-cols-[5.5rem_1fr] gap-3 py-1.5 type-body-r-xs";

/** Card D: how the post will look on each channel, live, and a short summary of what it is made of. */
export function PreviewCard({ form, accounts, workspaceName, templateName, request, designExport }: Props) {
  const [platform, setPlatform] = useState<string>(EDITOR_PLATFORMS[0]);
  const tabs = EDITOR_PLATFORMS.filter((p) => accounts.some((a) => a.platform === p && form.accountIds.includes(a.id)));
  const active = tabs.includes(platform as never) ? platform : (tabs[0] ?? platform);
  // the ticked account of that platform, else a stand-in named after the workspace so the card still shows how it will look
  const account: Account = accounts.find((a) => a.platform === active && form.accountIds.includes(a.id)) ?? { id: "preview", platform: active, displayName: workspaceName };
  // the uploaded files, pictures and videos: a video is shown playing, as it will be posted
  const uploads = form.mediaUrls;
  const studio = designExportImages(designExport);
  // the latest Studio save is what the person is working on: it wins over files uploaded by hand
  const previews = studio.length > 0 ? studio : uploads;
  const media: UploadedImage[] = previews.map((url, i) => ({ url, previewUrl: assetUrl(url), name: studio.length > 0 ? `Studio ${i + 1}` : `File ${i + 1}`, isVideo: isVideoUrl(url) }));
  // one video on its own goes to Instagram as a Reel (adapters/instagram.ts), so it is previewed as one
  const igMediaType = media.length === 1 && media[0].isVideo ? "reel" : "post";
  const channels = tabs.map(platformLabel).join(" · ");
  const design = designExport
    ? designExport.format === "carousel" ? `${designExport.slides} slides · Studio` : "Single Image/Video · Studio"
    : uploads.length > 0 ? `${uploads.length} ${uploads.length === 1 ? "file" : "files"}` : request ? (request.status === "done" || request.status === "revision_submitted" ? designLine(request) : `Requested · ${requestLine(request)}`) : "—";

  return (
    <Card className="gap-4 border-0 p-5" role="region" aria-labelledby="preview-heading">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="preview-heading" className="type-body-sb-m text-fg">D · Content preview</h2>
        <p className="type-body-r-xs text-muted">Live · reflects latest edits</p>
      </div>

      <FilterChips
        label="Preview channel"
        value={active}
        onChange={setPlatform}
        options={EDITOR_PLATFORMS.map((p) => ({ value: p, label: platformLabel(p) }))}
        itemClassName="rounded-full px-3 py-1"
      />

      <div className="min-w-0 overflow-hidden rounded-xl">
        <PlatformPreview account={account} text={form.text} commentText="" mediaItems={media} igMediaType={igMediaType} title={form.title} />
        {media.length === 0 && (
          <p className="mt-2 rounded-xl border border-dashed border-border px-4 py-6 text-center type-body-r-xs text-muted">
            {designExport ? "This Studio design was saved as a PDF. Open it from Upload design." : "Design preview. Choose a template or upload a design."}
          </p>
        )}
      </div>

      <dl className="divide-y divide-border rounded-xl bg-red-50/40 px-4 py-2">
        <div className={ROW}><dt className="text-muted">Title</dt><dd className="min-w-0 break-words text-fg">{form.title || "—"}</dd></div>
        <div className={ROW}><dt className="text-muted">Format</dt><dd className="text-fg">{formatLine(form.format, uploads.length, media.length === 1 && media[0].isVideo === true) ?? "—"}</dd></div>
        <div className={ROW}><dt className="text-muted">Platform</dt><dd className="text-fg">{channels || "—"}</dd></div>
        <div className={ROW}><dt className="text-muted">Design</dt><dd className="min-w-0 break-words text-fg">{design}</dd></div>
        <div className={ROW}><dt className="text-muted">Template</dt><dd className="text-fg">{templateName ?? "—"}</dd></div>
      </dl>
    </Card>
  );
}
