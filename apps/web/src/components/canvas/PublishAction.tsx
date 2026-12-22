"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { UploadIcon } from "lucide-react";
import type { CanvasDocument, EditableField, HiddenEditable } from "posthive-canvas";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useToast } from "@/components/Toast";
import { SavingModal } from "@/components/templates/upload/SavingModal";
import { Button } from "@/components/ui/button";
import { canvasProblem, publishDesign, uploadDesignPreview, type CanvasDeck, type DesignSummary, type RevisionInfo } from "@/lib/canvas";
import { refusalCode } from "@/lib/template-upload";

interface PublishActionProps {
  designId: string;
  /** The template this design is made for (null: not attached). */
  template: DesignSummary["template"];
  /** The latest published revision (null: none yet). */
  revision: RevisionInfo | null;
  /** The version the server last confirmed, and whether the editor holds changes it has not confirmed. */
  version: number;
  dirty: boolean;
  deck: CanvasDeck;
  /** The engine's rule for what Marketing may change and what blocks a publish (editableLayers). */
  analyse(doc: CanvasDocument): { fields: EditableField[]; hidden: HiddenEditable[] };
  /** Saves now; true when everything is saved. */
  flush(): Promise<boolean>;
  /** The version the server last confirmed, read when the publish is sent. */
  currentVersion(): number | null;
  /** Draws every slide's preview (PNG, in order) from the editor's own scene; called only when a new revision is made. */
  exportPreviews?: () => Promise<Blob[]>;
  onPublished(revision: RevisionInfo): void;
  /** After "Stay in Studio" (the dialog closed without publishing): where Back goes from now on (the template's page, or the library). */
  onBackTemplate(href: string): void;
  /** The trigger's text (the dialog keeps its own wording). */
  label?: string;
  variant?: React.ComponentProps<typeof Button>["variant"];
  /** false: no upload icon on the trigger. */
  icon?: boolean;
  /** true: no "Revision n" readout beside the trigger. */
  hideRevision?: boolean;
  className?: string;
  /** true: the trigger is off (the editor is holding still while a change is saved). */
  disabled?: boolean;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const hiddenLine = (h: HiddenEditable) => (h.group === null ? `“${h.name}” is editable but hidden` : `“${h.name}” is editable but hidden because its group “${h.group}” is hidden`);

/**
 * The designer's Publish for a saved design: it freezes the saved design as a new revision, together with the layers
 * Marketing may change. It does not make anything visible to Marketing: that is the template's own Publish, on its page.
 */
export function PublishAction({ designId, template, revision, version, dirty, deck, analyse, flush, currentVersion, exportPreviews, onPublished, onBackTemplate, label = "Publish", variant = "secondary", icon = true, hideRevision = false, className, disabled = false }: PublishActionProps) {
  const toast = useToast();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const published = useRef(false); // a successful publish navigates away, so closing after it is not "Stay in Studio"
  const busy = useRef(false); // a publish is running: a second confirm starts nothing
  const analysed = deck.slides.map((doc, i) => ({ ...analyse(doc), i }));
  const fields = analysed.flatMap((a) => a.fields);
  const hidden = analysed.flatMap((a) => a.hidden.map((h) => ({ ...h, name: `Slide ${a.i + 1}: ${h.name}` })));
  const texts = fields.filter((f) => f.kind === "text").length;
  const images = fields.length - texts;
  const unpublished = revision === null || revision.designVersion !== version || dirty;

  async function publish() {
    if (busy.current) throw new Error("busy"); // a second confirm while one runs: ConfirmDialog keeps the dialog open
    busy.current = true;
    setPublishing(true);
    try {
      if (!(await flush())) {
        toast.error("Your latest changes could not be saved yet, so nothing was published. Try again when saving works.");
        throw new Error("not saved");
      }
      const saved = currentVersion();
      if (saved === null) {
        toast.error("Your latest changes could not be saved yet, so nothing was published. Try again when saving works.");
        throw new Error("not saved");
      }
      // The revision at this version already exists: nothing to draw or send (the server stays the authority).
      const noop = revision !== null && revision.designVersion === saved;
      let next: RevisionInfo | null = null;
      if (!noop) {
        try {
          // Studio draws the previews from its own scene; the server freezes the revision with exactly these URLs.
          const blobs = await exportPreviews?.();
          if (!blobs || blobs.length === 0) throw new Error("The design preview could not be generated. Try again.");
          const urls: string[] = [];
          for (const blob of blobs) urls.push(await uploadDesignPreview(designId, blob));
          ({ revision: next } = await publishDesign(designId, saved, urls));
        } catch (err) {
          // NO_CHANGES: this version is already published (Back from the wizard, then Next Step again); carry on.
          if (refusalCode(err) !== "NO_CHANGES") {
            toast.error(canvasProblem(err, "The revision could not be published. Try again."));
            throw err;
          }
        }
      }
      published.current = true; // leaving, so closing the dialog is not "Stay in Studio"
      setOpen(false);
      if (!template) {
        // Make Template names the template and links it (the wizard sees the revision is current and does not publish it again).
        router.push(`/templates/upload?design=${encodeURIComponent(designId)}`);
        return;
      }
      if (next) {
        toast.success(`Revision ${next.number} published.`);
        onPublished(next);
      }
      router.push(`/templates/${template.id}`);
    } finally {
      busy.current = false;
      setPublishing(false);
    }
  }

  return (
    <>
      {!hideRevision && (
        <span className="hidden type-body-r-xs text-muted xl:inline" aria-live="polite">
          {revision ? `Revision ${revision.number}` : "No revision yet"}
          {revision && unpublished ? " · Unpublished changes" : ""}
        </span>
      )}
      <Button
        variant={variant}
        size="sm"
        className={className}
        disabled={disabled}
        onClick={() => {
          published.current = false;
          setOpen(true);
        }}
      >
        {icon && <UploadIcon />} <span className={icon ? "max-sm:sr-only" : undefined}>{label}</span>
      </Button>

      <ConfirmDialog
        open={open && !publishing}
        onOpenChange={(next) => {
          setOpen(next);
          // Cancelling does not publish: it stays here, and Back goes to the template's page (or the library) from now on.
          if (!next && !published.current) onBackTemplate(template ? `/templates/${template.id}` : "/templates");
        }}
        cancelLabel="Stay in Studio"
        tone="default"
        icon={<UploadIcon />}
        title="Publish a revision"
        description={`Revision ${(revision?.number ?? 0) + 1} freezes this design as it is saved now, with the layers Marketing may change.`}
        confirmLabel={`Publish revision ${(revision?.number ?? 0) + 1}`}
        pendingLabel="Publishing…"
        confirmDisabled={hidden.length > 0}
        onConfirm={publish}
      >
        <div className="flex flex-col gap-2 type-body-r-s text-fg">
          {hidden.length > 0 ? (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-600">
              <p className="type-body-sb-s">Show these layers, or set them to Protected, first:</p>
              <ul className="mt-1 list-disc pl-5">
                {hidden.slice(0, 5).map((h) => (
                  <li key={h.nodeId}>{hiddenLine(h)}</li>
                ))}
              </ul>
              {hidden.length > 5 && <p className="mt-1">and {hidden.length - 5} more</p>}
            </div>
          ) : fields.length > 0 ? (
            <p>
              Marketing can change {[texts > 0 && plural(texts, "text field", "text fields"), images > 0 && plural(images, "image", "images")].filter(Boolean).join(" and ")}. Everything else is protected.
            </p>
          ) : (
            <p>No layer is editable, so Marketing could only look at this revision. Set a text or image layer to editable in Marketing access if that is not what you want.</p>
          )}
          <p className="text-muted">
            {template
              ? `Attached to the “${template.category}” template (${template.published ? "published" : "draft"}).`
              : "This design is not attached to a template yet. Confirming opens Make Template, where you name the template and its first revision is published before you land on it."}{" "}
            Publishing a revision does not make it visible to Marketing: publish the template for that.
          </p>
        </div>
      </ConfirmDialog>
      {/* After the confirm dialog so it stacks above it while that closes (same z-index, later in the body wins). */}
      <SavingModal open={publishing} />
    </>
  );
}
