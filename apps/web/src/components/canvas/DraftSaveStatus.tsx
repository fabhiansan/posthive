import type { AutosaveInfo } from "@/lib/autosave";
import { formatTime } from "@/lib/datetime";

/** The footer's one line about the draft: what the server last confirmed, or what is going wrong. Text only. */
export function statusText({ state, dirty, message, savedAt }: AutosaveInfo): string {
  if (state === "saving") return "Saving…";
  if (state === "retrying") return "Couldn't save, trying again…";
  if (state === "saved" || state === "dirty") {
    if (savedAt === undefined) return dirty ? "Unsaved changes" : "Not saved yet";
    const last = `last saved as Draft ${formatTime(new Date(savedAt))}`;
    return dirty ? `Unsaved changes · ${last}` : `Last saved as Draft ${formatTime(new Date(savedAt))}`;
  }
  return message ?? "Not saved";
}

export function DraftSaveStatus({ info }: { info: AutosaveInfo }) {
  return <p className="type-body-r-xs text-muted">{statusText(info)}</p>;
}
