// The live "A. Basic Content Information" of a post being edited, handed to the Studio (Marketing's Canvas editor) while it is open in
// another tab. The Edit Content page PUBLISHES its unsaved form; the Studio asks and listens. Nothing is stored: when no Edit Content tab
// answers (it was closed), the Studio uses the saved post instead. Safe where BroadcastChannel does not exist (it then never answers).
import type { Account } from "@/components/PlatformPreview";
import type { MarketingAiContext } from "./aiGenerate";
import { cleanMarketing } from "./aiGenerate";
import { formFromJob, type PostForm } from "./post-editor";
import type { Job } from "./jobTypes";

const CHANNEL = "ph:basic-info";

/** What the Studio reads: raw field values (nothing trimmed or cut here), the channels already named by platform. */
export interface BasicInfoSnapshot {
  postId: string;
  title: string;
  caption: string;
  /** The post has no CTA field yet; carried so the AI request shape is ready for one. */
  cta?: string;
  pillar: string;
  category: string;
  format: "single" | "carousel" | "";
  platforms: string[];
  designCopy: string;
  assetNotes: string;
}

/** The form as it is right now: the selected accounts become their unique platforms. */
export function buildBasicInfoSnapshot({ postId, form, accounts }: { postId: string; form: PostForm; accounts: readonly Pick<Account, "id" | "platform">[] }): BasicInfoSnapshot {
  const platforms = [...new Set(form.accountIds.map((id) => accounts.find((a) => a.id === id)?.platform).filter((p): p is string => Boolean(p)))];
  return {
    postId,
    title: form.title,
    caption: form.text,
    pillar: form.pillar ?? "",
    category: form.category ?? "",
    format: form.format,
    platforms,
    designCopy: form.designCopy,
    assetNotes: form.assetNotes,
  };
}

/** The same snapshot from a saved post (the fallback when no live form answers). */
export function snapshotFromJob(postId: string, job: Pick<Job, "scheduledFor" | "content" | "targets">): BasicInfoSnapshot {
  const accounts = job.targets.flatMap((t) => (t.account?.platform ? [{ id: t.accountId, platform: t.account.platform }] : []));
  return buildBasicInfoSnapshot({ postId, form: formFromJob(job), accounts });
}

/** The server's Marketing context for one design: empty values left out, everything bounded. */
export function marketingFromSnapshot(instanceId: string, postId: string | null, s: BasicInfoSnapshot | null): MarketingAiContext {
  const base: MarketingAiContext = { instanceId, ...(postId ? { postId } : {}) };
  // A snapshot of another post (or any snapshot when no post is open) never speaks for this one.
  if (!s || !postId || s.postId !== postId) return cleanMarketing(base)!;
  return cleanMarketing({
    ...base,
    title: s.title, caption: s.caption, cta: s.cta, pillar: s.pillar, category: s.category,
    format: s.format || undefined, platforms: s.platforms, designCopy: s.designCopy, assetNotes: s.assetNotes,
  })!;
}

type Message = { type: "snapshot"; snapshot: BasicInfoSnapshot } | { type: "request"; postId: string } | { type: "closed"; postId: string };

const open = (): BroadcastChannel | null => (typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL));

/**
 * Edit Content side: answers a Studio's request with the latest snapshot and pushes every change. `latest` reads the current form (it may
 * return null while the page is still loading). When the page goes away (stop, or the tab hides for good) it says "closed" once, so a
 * Studio drops the unsaved values the person may have discarded. Returns the function to push a new snapshot and one to stop.
 */
export function publishBasicInfo(postId: string, latest: () => BasicInfoSnapshot | null): { push(s: BasicInfoSnapshot): void; stop(): void } {
  const ch = open();
  if (!ch) return { push() {}, stop() {} };
  let closedSent = false;
  const say = (m: Message) => ch.postMessage(m);
  const closed = () => {
    if (closedSent) return;
    closedSent = true;
    say({ type: "closed", postId });
  };
  ch.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data;
    if (m?.type !== "request" || m.postId !== postId) return;
    const s = latest();
    if (s) {
      closedSent = false; // answering means the form is live again (a page restored from the back/forward cache)
      say({ type: "snapshot", snapshot: s });
    }
  };
  if (typeof window !== "undefined") window.addEventListener("pagehide", closed);
  return {
    push: (s) => {
      closedSent = false;
      say({ type: "snapshot", snapshot: s });
    },
    stop: () => {
      if (typeof window !== "undefined") window.removeEventListener("pagehide", closed);
      closed();
      ch.close();
    },
  };
}

/**
 * Studio side: asks once for the live form of this post and listens to its changes until the returned function is called. Others' posts
 * are ignored. `onClosed` runs when that post's Edit Content page went away.
 */
export function subscribeBasicInfo(postId: string, onSnapshot: (s: BasicInfoSnapshot) => void, onClosed?: () => void): () => void {
  const ch = open();
  if (!ch) return () => {};
  ch.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data;
    if (m?.type === "snapshot" && m.snapshot?.postId === postId) onSnapshot(m.snapshot);
    else if (m?.type === "closed" && m.postId === postId) onClosed?.();
  };
  ch.postMessage({ type: "request", postId } satisfies Message);
  return () => ch.close();
}
