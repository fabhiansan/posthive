"use client";

import { useState } from "react";
import { InlineAlert } from "@/components/InlineAlert";
import { UploadDesignCard } from "@/components/post-editor/UploadDesignCard";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Job } from "@/lib/jobTypes";
import { designLinkProblem, parseContent } from "@/lib/post-editor";
import { replaceDirectUpload } from "@/lib/revision";

/**
 * Path A Direct Upload: Marketing uploads the replacement design. The same card as the editor's (it uploads and validates the files);
 * Save puts them on the post and keeps it Revision Required. The old files are not offered: this is a replacement, never an append.
 */
export function ReplaceDesignDialog({ job, onClose, onSaved }: { job: Job; onClose: () => void; onSaved: () => void }) {
  const { success } = useToast();
  const stored = parseContent(job.content);
  const [media, setMedia] = useState<{ mediaUrls: string[]; videoPosters: Record<string, string> }>({ mediaUrls: [], videoPosters: {} });
  const [figma, setFigma] = useState(stored.designFigmaUrl ?? "");
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const format = stored.format === "single" || stored.format === "carousel" ? stored.format : "";
  const platforms = job.targets.flatMap((t) => (t.account ? [t.account.platform] : []));
  const ready = media.mediaUrls.length > 0 && !uploading && !designLinkProblem(figma);

  async function save() {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    try {
      await replaceDirectUpload(job.id, { ...media, designFigmaUrl: figma.trim() });
      success("Design replaced. The post is still Revision Required.");
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Could not save the design. Try again."); // the files stay: it can be saved again
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && !uploading && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Upload design</DialogTitle>
          <DialogDescription>Upload the new design. It replaces the rejected one; the post stays Revision Required until you submit it.</DialogDescription>
        </DialogHeader>
        <UploadDesignCard
          format={format}
          mediaUrls={media.mediaUrls}
          canvasDesigns={[]}
          videoPosters={media.videoPosters}
          platforms={platforms}
          designFigmaUrl={figma}
          designExport={null}
          onMedia={({ mediaUrls, videoPosters }) => { setMedia({ mediaUrls, videoPosters }); setError(null); }}
          onFigma={setFigma}
          onDetachExport={async () => undefined}
          onBusy={setUploading}
          disabled={saving}
        />
        {error && <InlineAlert tone="danger" role="alert" title="Couldn't save the design">{error}</InlineAlert>}
        <DialogFooter>
          <Button variant="secondary" disabled={saving || uploading} onClick={onClose}>Cancel</Button>
          <Button disabled={!ready || saving} onClick={save}>{saving ? "Saving…" : "Save design"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
