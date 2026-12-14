"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { figRestore } from "@/lib/figRestore";
import { figNavKind, releaseFigSession } from "@/lib/figWorkflow";

type Props = {
  /** A live import session is open (fresh upload or restored Review). */
  active: boolean;
  /** The design this workflow makes or updates (null before a fresh import converts). */
  designId: string | null;
  /** The saved template of that design, when this page knows it (read from the loaded object, never the URL). */
  templateId?: string | null;
  /** The id of the live server session, released when the person leaves. */
  importId: string | null;
  /** The wizard clears its own fig state once the session has been released. */
  onReleased: () => void;
};

type Pending = { kind: "link"; href: string } | { kind: "back" };

const TITLE = "Leave Figma Import?";
const DESCRIPTION = "Leaving this workflow will end your current Figma import session. You will no longer be able to return to the previous Review state, and you may need to import your Figma file again.";
const RELEASE_ERROR = "Couldn't end the Figma import session. Check your connection and try Leave Workflow again.";
/**
 * Which import workflow a history entry belongs to: Back onto one of its own entries is not a way out.
 * The value is the live import session id, so an entry an earlier import left behind never counts as this one.
 */
const MARKER = "__figWorkflow";

/**
 * Keeps a person in the Figma import workflow until they confirm they want to leave. Every same-origin
 * link that unmounts the workflow, browser Back out of it and a tab unload are covered; moving on to this
 * workflow's Review/Studio/Template Information/publish step is not. Back is told apart by a marker in
 * `history.state`: an entry marked with this import is another step of it, any other entry is outside.
 */
export function FigWorkflowGuard({ active, designId, templateId = null, importId, onReleased }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [failed, setFailed] = useState(false);

  // Latest props for the listeners, which are installed once per `active` change.
  const latest = useRef({ designId, templateId, importId, onReleased });
  latest.current = { designId, templateId, importId, onReleased };
  const bypass = useRef(false); // a leave is in progress: do not fight its own history pops
  const confirming = useRef(false); // a second click while releasing must not navigate twice
  const released = useRef<Promise<void> | null>(null); // one release per session, shared by duplicate confirms
  const here = useRef(""); // this workflow page's URL, still right when `location` already points elsewhere
  const own = useRef<Record<string, unknown>>({}); // the workflow entry's own state, to restore over an outside one
  const marked = useRef<string | null>(null); // the URL + workflow id whose entry already carries the marker

  const release = () => {
    if (!released.current) {
      const id = latest.current.importId;
      released.current = id ? releaseFigSession(id) : Promise.resolve();
    }
    return released.current;
  };

  useEffect(() => {
    if (!active || bypass.current) return;
    const href = window.location.href;
    here.current = href;
    const id = latest.current.importId ?? latest.current.designId; // the import session, or the design before it has one
    const identity = `${href}\n${id ?? ""}`;
    if (marked.current !== identity) {
      marked.current = identity;
      history.replaceState({ ...history.state, [MARKER]: id }, "", href);
    }
    own.current = (history.state as Record<string, unknown> | null) ?? {}; // kept for a restore over an outside entry
  });

  useEffect(() => {
    if (!active) return;

    const onClick = (event: MouseEvent) => {
      if (bypass.current || event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target as Element | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      if (anchor.target && anchor.target !== "_self") return;
      if (anchor.hasAttribute("download")) return;
      const raw = anchor.getAttribute("href") ?? "";
      if (!raw || raw.startsWith("#")) return; // hash-only: an in-page jump, never a navigation out
      let url: URL;
      try { url = new URL(raw, window.location.href); } catch { return; }
      if (url.origin !== window.location.origin) return; // another origin is not ours to hold

      const kind = figNavKind(raw, { designId: latest.current.designId, templateId: latest.current.templateId });
      if (kind === "internal") return;
      event.preventDefault();
      event.stopPropagation();
      setPending({ kind: "link", href: url.pathname + url.search + url.hash });
      setOpen(true);
    };

    const onPop = () => {
      if (bypass.current) return;
      const id = latest.current.importId ?? latest.current.designId;
      if ((history.state as Record<string, unknown> | null)?.[MARKER] === id) return; // another step of this import
      // Back onto the workflow's own entry, not the outside one it was heading to: this page's state,
      // which is the one that belongs to this URL.
      history.pushState({ ...own.current, [MARKER]: id ?? null }, "", here.current);
      setPending({ kind: "back" });
      setOpen(true);
    };

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = ""; // a generic browser prompt; no custom text
    };

    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPop);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [active]);

  async function confirm() {
    if (!pending || confirming.current) return;
    const action = pending;
    confirming.current = true;
    bypass.current = true;
    setFailed(false);
    try {
      await release();
    } catch (e) {
      confirming.current = false;
      bypass.current = false; // let the person try again from the still-open dialog
      released.current = null; // a failed release must not be cached
      setFailed(true);
      throw e; // the dialog stays open
    }
    latest.current.onReleased();
    if (latest.current.designId) figRestore.remove(latest.current.designId);
    setOpen(false);
    setPending(null);
    if (action.kind === "link") router.push(action.href);
    else history.go(-1); // the restored entry sits right above the one Back was heading to
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => { if (!next) { setOpen(false); setPending(null); setFailed(false); } }}
      tone="default"
      title={TITLE}
      description={DESCRIPTION}
      cancelLabel="Stay"
      confirmLabel="Leave Workflow"
      pendingLabel="Leaving…"
      onConfirm={confirm}
    >
      {failed && <p role="alert" className="type-body-r-s text-red-600">{RELEASE_ERROR}</p>}
    </ConfirmDialog>
  );
}
