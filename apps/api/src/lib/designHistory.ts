import { safeLink } from "./contentList.js";

/** The Admin's note that Marketing forwarded with a revision: copied from the post when the revision is sent, so it survives the next review. */
export type AdminNote = {
  note: string;
  by: string | null;
  at: string;
  /** Who wrote it, by id: kept only for writers (keepIds), so account deletion can find it. Never sent to a client. */
  byUserId?: string | null;
};

export interface DesignEvent {
  kind: "submitted" | "revision" | "review_submitted" | "approved" | "returned";
  at: string;
  by: string | null;
  /** See AdminNote.byUserId. */
  byUserId?: string | null;
  figmaUrl: string | null;
  note: string | null;
  admin?: AdminNote | null;
}

function adminNote(value: unknown, keepIds: boolean): AdminNote | null {
  const a = value as Partial<AdminNote> | null;
  if (!a || typeof a !== "object" || typeof a.note !== "string" || !a.note || typeof a.at !== "string") return null;
  return { note: a.note, by: typeof a.by === "string" ? a.by : null, at: a.at, ...(keepIds && typeof a.byUserId === "string" ? { byUserId: a.byUserId } : {}) };
}

/**
 * Only delivered versions and explicit revision instructions belong in shared history, never draft saves.
 * `keepIds`: for code that writes the history back, so an entry's author id is not lost on the next save.
 */
export function designHistory(value: unknown, keepIds = false): DesignEvent[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((e): DesignEvent[] => {
    if (!e || typeof e !== "object" || !["submitted", "revision", "review_submitted", "approved", "returned"].includes(e.kind) || typeof e.at !== "string" || !Number.isFinite(Date.parse(e.at))) return [];
    return [{ kind: e.kind, at: e.at, by: typeof e.by === "string" ? e.by : null, ...(keepIds && typeof e.byUserId === "string" ? { byUserId: e.byUserId } : {}), figmaUrl: safeLink(e.figmaUrl), note: typeof e.note === "string" ? e.note : null, ...(e.kind === "revision" ? { admin: adminNote(e.admin, keepIds) } : {}) }];
  });
}
