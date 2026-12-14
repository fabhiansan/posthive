// What leaving the Figma import wizard means for a link, and the one release per live session.
// The guard (FigWorkflowGuard) classifies a click with figNavKind and releases with releaseFigSession;
// both are here so the rules are testable apart from the dialog.

import { cancelFigImport } from "@/lib/canvas";
import { figRestore } from "@/lib/figRestore";
import { refusalCode } from "@/lib/template-upload";

export type FigNavKind = "internal" | "leave";

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The Studio of a design opened from this workflow, with Back restoring its Review step. */
export const figStudioHref = (designId: string) =>
  `/canvas/${encodeURIComponent(designId)}?returnTo=${encodeURIComponent(`/templates/upload?design=${designId}&step=review`)}`;

const origin = () => (typeof window === "undefined" ? "" : window.location.origin);
const hrefOf = (href: string) => new URL(href, typeof window === "undefined" ? undefined : window.location.href);

/**
 * How a same-origin link out of the wizard is treated. The shapes of this workflow are "internal":
 * its Review/upload, the Studio of THIS design, and the page / Publish step of THIS workflow's template
 * (the template id comes from the loaded object, never from the URL). Every other in-app route is a
 * "leave". The hash is never part of a match, and a link to another origin is never ours to intercept.
 */
export function figNavKind(href: string, ctx: { designId: string | null; templateId?: string | null }): FigNavKind {
  const { designId, templateId = null } = ctx;
  let url: URL;
  try { url = hrefOf(href); } catch { return "leave"; }
  if (origin() && url.origin !== origin()) return "leave";

  const path = url.pathname.replace(/\/+$/, "") || "/";
  const keys = [...url.searchParams.keys()];
  const design = url.searchParams.get("design");
  const step = url.searchParams.get("step");

  // /templates/upload?design=<this design>[&step=review] — the wizard's own Review (Studio's Back).
  if (path === "/templates/upload" && design !== null && design === designId && SAFE_ID.test(design)) {
    const exact = step === null ? keys.length === 1 : step === "review" && keys.length === 2;
    if (exact) return "internal";
  }
  // /canvas/<this design>, bare (Back to editor) or with the Review returnTo — the Studio this workflow opened.
  if (designId && SAFE_ID.test(designId) && path === `/canvas/${designId}`) {
    if (url.search === "") return "internal";
    if (keys.length === 1 && url.searchParams.get("returnTo") === `/templates/upload?design=${designId}&step=review`) return "internal";
  }
  // This workflow's own template (Template Information) and its Publish step, no query.
  if (templateId && SAFE_ID.test(templateId) && url.search === "" && (path === `/templates/${templateId}` || path === `/templates/${templateId}/publish`)) return "internal";

  return "leave";
}

// One settled promise per import id, for the lifetime of the page: a double confirm never sends two DELETEs.
const releases = new Map<string, Promise<void>>();

/** Cancels the server's import session once, treating an already-gone session as released. */
export function releaseFigSession(importId: string): Promise<void> {
  let pending = releases.get(importId);
  if (!pending) {
    pending = Promise.resolve()
      .then(() => cancelFigImport(importId))
      .then(() => undefined, (err: unknown) => {
        const status = (err as { status?: number } | null)?.status;
        if (status === 404 || refusalCode(err) === "FIG_NOT_FOUND") return;
        throw err;
      });
    releases.set(importId, pending);
    // A failed cancel must not poison the id: a retry sends a new DELETE.
    void pending.catch(() => { if (releases.get(importId) === pending) releases.delete(importId); });
  }
  return pending;
}

export const FIG_END_FAILED = "The template is published, but the Figma import session could not be ended. It will be retried.";

/** The template is published: end the live import session and forget the bundle. A failure keeps the bundle (retried on the next visit) and rethrows. */
export async function completeFigWorkflow(designId: string): Promise<void> {
  const bundle = figRestore.read(designId);
  if (!bundle) return;
  if (bundle.importId) await releaseFigSession(bundle.importId);
  figRestore.remove(designId);
}
