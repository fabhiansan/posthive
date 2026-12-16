"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLinkIcon, PaletteIcon } from "lucide-react";
import { Spinner } from "@/components/Spinner";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { createInstance, getInstance } from "@/lib/canvas";
import { hasCanvasSource, hasFigmaSource, isFigmaLink, type DesignTemplate } from "@/lib/templates";

type Props = {
  template: DesignTemplate;
  /** The Canvas design this post already opened from this template, if any. */
  canvasInstanceId: string | null;
  canvasTemplateId: string | null;
  /**
   * Saves the form and returns the post's id, creating the draft in Add mode. It runs BEFORE the Studio opens, so every
   * field is on the server when the person comes back; nothing is carried over in memory.
   */
  save: () => Promise<string>;
  /** Saves the design on the post. Never an edit of the content: it does not send the post back out of review. */
  onOpened: (ids: { canvasInstanceId: string; canvasTemplateId: string }, postId: string) => Promise<void>;
  /** Told while the design is being made and saved on the post, so the page does not save the same post at the same time. */
  onBusy?: (busy: boolean) => void;
  /** What the button says: "Open Studio Editor" for a first opening, "Continue in Studio" once the post has its design. */
  label?: string;
  disabled?: boolean;
};

/**
 * "Open Studio Editor": saves the draft, then opens the template in Canvas in this tab. The design is saved on the post:
 * pressing it again opens the same design, not another one. A template that has no Canvas design but a Figma link opens
 * that link; one with neither says so.
 */
export function StudioButton({ template, canvasInstanceId, canvasTemplateId, save, onOpened, onBusy, label = "Open Studio Editor", disabled }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // The design the post kept: used only when it was made from THIS template (a category change never reopens another's)
  const kept = canvasTemplateId === template.id ? canvasInstanceId : null;
  // undefined = not asked yet; null = it is not there any more (archived, or somebody else's)
  const [alive, setAlive] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!kept) return setAlive(null);
    let live = true;
    setAlive(undefined);
    getInstance(kept).then(() => live && setAlive(kept)).catch(() => live && setAlive(null));
    return () => {
      live = false;
    };
  }, [kept]);

  if (!hasCanvasSource(template.canvasRevision)) {
    if (hasFigmaSource(template.linkUrl) && template.linkUrl) {
      return (
        <Button asChild variant="secondary">
          <a href={template.linkUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLinkIcon />
            {isFigmaLink(template.linkUrl) ? "Open in Figma" : "Open link"}
          </a>
        </Button>
      );
    }
    return <p className="type-body-r-xs text-muted">This template has no design file yet. The design team adds one in Templates.</p>;
  }

  async function run(work: () => Promise<string>) {
    setBusy(true);
    onBusy?.(true);
    try {
      const to = await work();
      // A post started in Add Content (?new=1, read after the save made the draft) comes back to Add Content; any other
      // post comes back to its edit page, the Studio's own default. Only ?new=1 is carried back: the Studio accepts nothing else.
      const startedNew = new URLSearchParams(window.location.search).get("new") === "1";
      router.push(startedNew ? `${to}&returnTo=${encodeURIComponent(`${window.location.pathname}?new=1`)}` : to);
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : "The design could not be opened. Try again.");
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  // The design the post kept: saved first, so anything typed on this page survives the move to the Studio.
  const reopen = () =>
    run(async () => {
      const jobId = await save();
      return `/canvas/${alive}?post=${encodeURIComponent(jobId)}`;
    });

  const start = () =>
    run(async () => {
      const jobId = await save();
      const { instance } = await createInstance(template.id);
      await onOpened({ canvasInstanceId: instance.id, canvasTemplateId: template.id }, jobId);
      return `/canvas/${instance.id}?post=${encodeURIComponent(jobId)}`;
    });

  return (
    <Button disabled={disabled || busy || alive === undefined} aria-busy={busy} onClick={() => void (alive ? reopen() : start())}>
      {busy ? <Spinner size="sm" label="Opening" /> : <PaletteIcon />}
      {label}
    </Button>
  );
}
