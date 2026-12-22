// Autosave for a saved design: when a save goes out, one request at a time, what each answer means, and what
// happens when the editor goes away. No React and no network of its own: the request, the timers and the UI are
// passed in, so every rule is tested with fake timers (autosave.test.ts).
//
// Two separate mechanisms, never mixed up:
//  - generation: which *document state* an answer belongs to. Only reset() (Reload latest) changes it, and an
//    answer from an older generation is dropped.
//  - disposed: the editor is gone, so nothing may talk to the UI any more. dispose() sets it. It does NOT touch
//    the generation, so a request already in flight is still answered and its version is still adopted, and
//    anything newer is still saved. Nothing dirty is dropped just because the editor unmounted.

export interface Snapshot<D> {
  doc: D;
  name: string;
}

/** What the server has confirmed. */
export interface Saved<D> extends Snapshot<D> {
  version: number;
  /** Only read from the `initial` of createAutosave: when the server last stored this design (epoch ms). */
  savedAt?: number;
}

export type SaveState = "saved" | "dirty" | "saving" | "retrying" | "failed" | "rejected" | "conflict" | "deleted" | "archived" | "forbidden" | "session";

/** Why a dirty snapshot could not be saved after the editor was gone. */
export type AbandonReason = "conflict" | "rejected" | "forbidden" | "deleted" | "archived" | "session" | "network";

export interface AutosaveInfo {
  state: SaveState;
  /** The editor holds something the server has not confirmed. */
  dirty: boolean;
  /** For failed and rejected: what went wrong, in words for the person. */
  message?: string;
  /** Epoch ms of the last save the server confirmed (or the design's stored time when opened). Absent until known. */
  savedAt?: number;
}

/**
 * What saveNow() found out about the exact snapshot it was given:
 *  - saved: the server holds it, at `version`.
 *  - failed: the server does NOT hold it (refused, never sent, or looked up and absent). `state` is the controller's state now
 *    (e.g. "rejected", "conflict", "forbidden", "failed") and `message` is safe words for the person. No retry is left running for it.
 *  - unknown: the request may or may not have landed and the server could not be asked. The normal retry/conflict machinery stays
 *    active, so a later save converges; do not treat it as either result.
 */
export type SaveNowOutcome =
  | { status: "saved"; version: number }
  | { status: "failed"; state: SaveState; message: string }
  | { status: "unknown"; state: SaveState; message: string };

export interface AutosaveDeps<D, M = unknown> {
  /**
   * Sends one save on top of `version`. Resolves with the new version; throws what apiFetch throws (an Error with `status` and `data`).
   * `meta` is what saveNow() was given for this snapshot; normal (auto, flush, retry) saves pass undefined.
   */
  save(version: number, snapshot: Snapshot<D>, meta?: M): Promise<{ version: number }>;
  /** The design as the server has it now. Asked after a 409. */
  fetchLatest(): Promise<Saved<D>>;
  /** Called when the state changes, never after dispose(). */
  onState?(info: AutosaveInfo): void;
  /** Called once, after dispose(), when the newest dirty snapshot could not be saved: it would otherwise be lost silently. */
  onAbandon?(reason: AbandonReason, snapshot: Snapshot<D>, message: string): void;
  /**
   * Default true. Set false for a session where edits must wait for an explicit commit (Save as Draft / Publish):
   * update() still reports state but never schedules a save, and dispose() drops unsaved edits instead of draining them.
   */
  auto?: boolean;
}

export interface Autosave<D, M = unknown> {
  /** The editor's current document and name. Call it on every change; it is cheap. */
  update(doc: D, name: string): void;
  /**
   * Makes (doc, name) the current snapshot and sends exactly it NOW (no debounce, in the same tick when nothing is in flight; else
   * right after the request in flight is answered), with `meta` as the save callback's 3rd argument. It never rejects. See
   * SaveNowOutcome. A request whose outcome is indeterminate (no status, 408, 429, 5xx) is reconciled with fetchLatest().
   */
  saveNow(doc: D, name: string, meta?: M): Promise<SaveNowOutcome>;
  /** Saves now. Resolves true when everything is saved, false when it could not be (conflict, error, retrying). */
  flush(): Promise<boolean>;
  /** Tries again after "failed", "rejected" or "session". */
  retry(): void;
  /** Reload latest: the editor takes this version, and its own unsaved changes are discarded. */
  reset(next: Saved<D>): void;
  /** The editor is gone. The pending save pipeline finishes on its own. */
  dispose(): void;
  readonly info: AutosaveInfo;
  /** After a conflict: the server's version, ready for reset(). */
  readonly conflict: Saved<D> | null;
  /** The version the server last confirmed: what a publish names. Only meaningful once flush() has resolved true. */
  readonly version: number;
}

export const DEBOUNCE_MS = 1500;
/** A save goes out at least this often while the person keeps editing, so dragging or typing cannot starve it. */
export const MAX_WAIT_MS = 10_000;
export const RETRY_DELAYS_MS = [2000, 5000, 15_000] as const;

/** Two JSON values are the same: key order does not matter (Postgres jsonb reorders keys) and a key set to undefined is absent. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((k) => left[k] !== undefined);
  return keys.length === Object.keys(right).filter((k) => right[k] !== undefined).length && keys.every((k) => Object.hasOwn(right, k) && sameJson(left[k], right[k]));
}

type Halt = "conflict" | "deleted" | "archived" | "forbidden" | "session";
type Verdict = { kind: "conflict" | "deleted" | "archived" | "forbidden" | "session" | "rejected" | "transient"; message: string };

const HALT_MESSAGE: Record<Halt, string> = {
  conflict: "This design was changed somewhere else.",
  deleted: "This design was deleted.",
  archived: "This design was archived.",
  forbidden: "Designs are managed by the design team.",
  session: "Your session ended, so this could not be saved.",
};

/** A 409 that says the stored design was written by a newer version of the app (the paint rollout gate). */
export const PAINT_CLIENT_STALE_CODE = "PAINT_CLIENT_STALE";
export const PAINT_CLIENT_STALE_MESSAGE = "This design was changed by a newer version. Reload before saving.";
/** A 409 that says paint writes are closed (Stage 1, or an old tab the server refuses). */
export const PAINT_WRITE_DISABLED_CODE = "PAINT_WRITE_DISABLED";
export const PAINT_WRITE_DISABLED_MESSAGE = "Paint editing is temporarily read-only while the new version rolls out.";

/** A 409 conflict code's own words; anything unmapped keeps the generic conflict copy. */
const CONFLICT_MESSAGE: Record<string, string> = {
  [PAINT_CLIENT_STALE_CODE]: PAINT_CLIENT_STALE_MESSAGE,
  [PAINT_WRITE_DISABLED_CODE]: PAINT_WRITE_DISABLED_MESSAGE,
};

/** What an error from the save request means. No status at all is a network failure. */
function judge(err: unknown): Verdict {
  const status = (err as { status?: number } | null)?.status;
  const sent = (err as { data?: { error?: string } } | null)?.data?.error;
  const code = (err as { data?: { code?: string } } | null)?.data?.code;
  if (status === undefined) return { kind: "transient", message: "Couldn't reach the server." };
  if (status === 409)
    return { kind: "conflict", message: (code !== undefined && CONFLICT_MESSAGE[code]) || HALT_MESSAGE.conflict };
  // A 404 is "gone" unless the server says it is archived: the design is still there, but frozen (phase 6).
  if (status === 404) return code === "DESIGN_ARCHIVED" ? { kind: "archived", message: HALT_MESSAGE.archived } : { kind: "deleted", message: HALT_MESSAGE.deleted };
  if (status === 403) return { kind: "forbidden", message: HALT_MESSAGE.forbidden };
  if (status === 401) return { kind: "session", message: HALT_MESSAGE.session };
  // The global error handler words a 413 as {error: "FastifyError"}, so the message is written here.
  if (status === 413) return { kind: "rejected", message: "This design is too large to save." };
  if (status === 408 || status === 429 || status >= 500) return { kind: "transient", message: "The server could not save right now." };
  return { kind: "rejected", message: sent ?? (err instanceof Error ? err.message : "This design could not be saved.") };
}

/** One saveNow() request: the snapshot it carries, its meta, and how its answer reaches the caller (exactly once). */
interface Intent<D, M> {
  snapshot: Snapshot<D>;
  meta: M | undefined;
  resolve(outcome: SaveNowOutcome): void;
  done: boolean;
  /** Re-runs the start of this saveNow once the request in flight has ended. */
  start(): void;
}

export function createAutosave<D, M = unknown>(initial: Saved<D>, deps: AutosaveDeps<D, M>): Autosave<D, M> {
  const auto = deps.auto ?? true;
  let saved: Saved<D> = initial;
  let current: Snapshot<D> = { doc: initial.doc, name: initial.name };
  let generation = 0;
  let disposed = false;
  let busy = false; // a request (or the lookup after a 409) is in flight
  let halted: Halt | null = null;
  /** An override of HALT_MESSAGE[halted]: a conflict whose words come from the server's error code. */
  let haltMessage: string | undefined;
  let failure: { kind: "retrying" | "failed" | "rejected"; message: string } | null = null;
  let latest: Saved<D> | null = null;
  // Snapshots whose request got no answer (a network error, a 5xx): the server may have stored any of them. A 409
  // is not a conflict when the server holds one of these (see onFailed). Cleared whenever a version is confirmed.
  // The cap is one more than the retry schedule, so a whole run of retries fits.
  const maybeLanded: Array<Snapshot<D>> = [];
  let retryCount = 0;
  let abandoned = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastEmitted = "";
  let savedAt: number | undefined = initial.savedAt; // set only when the server confirms a save
  const waiters: Array<(ok: boolean) => void> = [];
  // saveNow(): callers waiting for the request in flight to end, the intent that request carries, and "one saveNow at a time".
  const waitingIntents: Array<Intent<D, M>> = [];
  let activeIntent: Intent<D, M> | null = null;
  // A saveNow() whose outcome stayed unknown: its meta rides with that exact snapshot (doc reference + name) on the automatic retries, and nowhere else.
  let carried: { snapshot: Snapshot<D>; meta: M | undefined } | null = null;

  /** The request in flight (if any) has ended, one way or another. Waiting saveNow()s start on a microtask, after the caller has set its state. */
  function idle() {
    busy = false;
    if (waitingIntents.length) queueMicrotask(() => waitingIntents.splice(0).forEach((w) => w.start()));
  }

  /** Delivers a saveNow() answer exactly once. */
  function finish(intent: Intent<D, M> | undefined, outcome: SaveNowOutcome) {
    if (!intent || intent.done) return;
    intent.done = true;
    if (activeIntent === intent) activeIntent = null;
    intent.resolve(outcome);
  }

  const isDirty = () => current.doc !== saved.doc || current.name !== saved.name;
  const stateNow = (): SaveState => halted ?? (busy ? "saving" : (failure?.kind ?? (isDirty() ? "dirty" : "saved")));
  const infoNow = (): AutosaveInfo => ({
    state: stateNow(),
    dirty: isDirty(),
    message: halted ? (haltMessage ?? HALT_MESSAGE[halted]) : failure?.message,
    ...(savedAt !== undefined && { savedAt }),
  });

  function emit() {
    if (disposed) return; // never a state update (or a React render) after the editor is gone
    const info = infoNow();
    const key = `${info.state}|${info.dirty}|${info.message ?? ""}|${info.savedAt ?? ""}`;
    if (key === lastEmitted) return;
    lastEmitted = key;
    deps.onState?.(info);
  }

  function clearTimers() {
    clearTimeout(debounceTimer);
    clearTimeout(maxTimer);
    clearTimeout(retryTimer);
    debounceTimer = maxTimer = retryTimer = undefined;
  }

  /** Everyone waiting in flush() learns whether it all got saved. Called whenever the pipeline goes idle. */
  function settle() {
    const ok = !isDirty() && !halted && !failure;
    waiters.splice(0).forEach((resolve) => resolve(ok));
  }

  /** The newest dirty snapshot could not be saved and nobody is looking any more: say so once, instead of dropping it silently. */
  function abandon(reason: AbandonReason, message: string) {
    if (!disposed || abandoned || !isDirty()) return;
    abandoned = true;
    deps.onAbandon?.(reason, { doc: current.doc, name: current.name }, message);
  }

  function halt(kind: Halt, message = HALT_MESSAGE[kind]) {
    halted = kind;
    haltMessage = message;
    idle();
    clearTimers();
    emit();
    settle();
    abandon(kind, message);
  }

  function schedule() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      pump();
    }, DEBOUNCE_MS);
    maxTimer ??= setTimeout(() => {
      maxTimer = undefined;
      pump();
    }, MAX_WAIT_MS);
  }

  /**
   * A save was confirmed (or found to have landed). Clean: done. Edits made while it was out: they go on the normal
   * schedule, not at once. Sending the next save the moment the last one is answered would, during steady typing, be
   * one request per round trip: about 5 a second, past the route's 120 a minute. Only a flush() (someone is waiting)
   * or a disposed editor (nobody is looking, the page may be on its way out) cannot wait.
   */
  function afterConfirmed() {
    maybeLanded.length = 0;
    if (!isDirty()) {
      emit();
      settle();
    } else if (disposed || (waiters.length > 0 && !waitingIntents.length)) pump(); // a waiting saveNow() sends next, with its meta
    else {
      if (auto) schedule();
      emit();
    }
  }

  /** Sends one save of the newest snapshot, unless one is already out or nothing is waiting. `intent` is a saveNow() riding along. */
  function pump(intent?: Intent<D, M>) {
    if (busy || halted) return;
    clearTimers();
    if (!isDirty()) {
      failure = null;
      emit();
      settle();
      finish(intent, { status: "saved", version: saved.version }); // the server already holds exactly this
      return;
    }
    failure = null;
    busy = true;
    const gen = generation;
    const snapshot: Snapshot<D> = { doc: current.doc, name: current.name };
    const retryOfUnknown = !intent && carried !== null && carried.snapshot.doc === snapshot.doc && carried.snapshot.name === snapshot.name ? carried : null;
    carried = retryOfUnknown; // an edit since (or a new saveNow) ends it
    if (intent) {
      intent.snapshot = snapshot;
      activeIntent = intent;
    }
    emit();
    (intent ? deps.save(saved.version, snapshot, intent.meta) : retryOfUnknown ? deps.save(saved.version, snapshot, retryOfUnknown.meta) : deps.save(saved.version, snapshot)).then(
      (result) => onSaved(gen, snapshot, result.version, intent),
      (err) => void onFailed(gen, snapshot, err, intent),
    );
  }

  function onSaved(gen: number, snapshot: Snapshot<D>, version: number, intent?: Intent<D, M>) {
    if (gen !== generation) return; // answered after reset(): about a document that is no longer tracked (reset() answered the intent)
    idle();
    failure = null;
    retryCount = 0;
    carried = null;
    // What was confirmed is the snapshot that was SENT, not what the editor holds now: edits made while the request
    // was out are still unsaved, and go out next, on top of the version just returned.
    saved = { version, doc: snapshot.doc, name: snapshot.name };
    savedAt = Date.now();
    afterConfirmed();
    finish(intent, { status: "saved", version });
  }

  /** The server's own state is `server` and it holds `landed` (a snapshot we sent): that is the saved baseline now. */
  function confirm(server: Saved<D>, landed: Snapshot<D>) {
    carried = null;
    failure = null;
    retryCount = 0;
    saved = { version: server.version, doc: landed.doc, name: landed.name };
    savedAt = Date.now();
    maybeLanded.length = 0;
  }

  function adopt(server: Saved<D>, landed: Snapshot<D>) {
    idle();
    confirm(server, landed);
    afterConfirmed();
  }

  /** A saveNow() snapshot is known NOT to be stored, and nothing may send it again by itself: a plain failure the next edit starts over from. */
  function notStored(server: Saved<D>, earlier: Snapshot<D> | undefined, message: string) {
    idle();
    clearTimers();
    carried = null;
    if (earlier) confirm(server, earlier);
    failure = { kind: "failed", message };
    emit();
    settle();
    abandon("network", message);
  }

  async function onFailed(gen: number, snapshot: Snapshot<D>, err: unknown, intent?: Intent<D, M>) {
    if (gen !== generation) return;
    const verdict = judge(err);
    const failed = (message = verdict.message) => finish(intent, { status: "failed", state: stateNow(), message });

    if (verdict.kind === "conflict") {
      let server: Saved<D>;
      try {
        server = await deps.fetchLatest();
      } catch {
        if (gen === generation) {
          if (intent?.meta !== undefined) carried = { snapshot, meta: intent.meta };
          transient("Couldn't reach the server."); // cannot tell yet what is stored: try again later
          finish(intent, { status: "unknown", state: stateNow(), message: "Couldn't reach the server to check whether this was saved." });
        }
        return;
      }
      if (gen !== generation) return;
      // The server holds this snapshot, or one an earlier request carried whose answer was lost (a request that got no
      // answer may well have been stored): then nobody else wrote, and this is not a conflict. Take the server's
      // version, with the snapshot it holds as the saved one; anything newer in the editor is still unsaved and goes on.
      const landed = [snapshot, ...maybeLanded].find((s) => sameJson(server.doc, s.doc) && server.name === s.name);
      if (landed) {
        if (landed === snapshot || !intent) {
          adopt(server, landed);
          finish(intent, { status: "saved", version: server.version });
        } else {
          // An earlier snapshot landed, not this one: nothing may keep sending the failed one on its own.
          const message = "This change could not be saved. Try again.";
          notStored(server, landed, message);
          failed(message);
        }
        return;
      }
      latest = server;
      halt("conflict", verdict.message);
      failed();
      return;
    }

    if (verdict.kind === "deleted" || verdict.kind === "archived" || verdict.kind === "forbidden" || verdict.kind === "session") {
      halt(verdict.kind);
      failed();
      return;
    }
    if (verdict.kind === "rejected") {
      // The server refused this content: trying again would be refused again. The next edit tries a new snapshot.
      idle();
      carried = null;
      failure = { kind: "rejected", message: verdict.message };
      emit();
      settle();
      abandon("rejected", verdict.message);
      failed();
      return;
    }

    if (!intent) {
      maybeLanded.push(snapshot);
      if (maybeLanded.length > RETRY_DELAYS_MS.length + 1) maybeLanded.shift();
      transient(verdict.message);
      return;
    }

    // saveNow() and no answer (or a 5xx): the server may have stored it. Ask the server instead of guessing.
    let server: Saved<D>;
    try {
      server = await deps.fetchLatest();
    } catch {
      if (gen !== generation) return;
      maybeLanded.push(snapshot);
      if (maybeLanded.length > RETRY_DELAYS_MS.length + 1) maybeLanded.shift();
      if (intent.meta !== undefined) carried = { snapshot, meta: intent.meta };
      transient(verdict.message); // the normal retries stay on, so a later save or a 409 settles it
      finish(intent, { status: "unknown", state: stateNow(), message: `${verdict.message} We couldn't confirm whether this was saved.` });
      return;
    }
    if (gen !== generation) return;
    if (sameJson(server.doc, snapshot.doc) && server.name === snapshot.name) {
      adopt(server, snapshot);
      finish(intent, { status: "saved", version: server.version });
      return;
    }
    const earlier = maybeLanded.find((s) => sameJson(server.doc, s.doc) && server.name === s.name);
    if (earlier || server.version === saved.version) {
      // Not stored, and nobody else wrote (or only an earlier lost-answer save of ours landed): a plain failure, nothing retries it.
      notStored(server, earlier, verdict.message);
      failed();
      return;
    }
    latest = server;
    halt("conflict", HALT_MESSAGE.conflict);
    failed();
  }

  function transient(message: string) {
    idle();
    if (retryCount < RETRY_DELAYS_MS.length) {
      failure = { kind: "retrying", message };
      const delay = RETRY_DELAYS_MS[retryCount++];
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        pump();
      }, delay);
      emit();
      settle(); // a flush() waiting for this answers false now: the caller decides whether to wait or leave
    } else {
      failure = { kind: "failed", message };
      emit();
      settle();
      abandon("network", message);
    }
  }

  return {
    update(doc, name) {
      if (disposed) return;
      current = { doc, name };
      if (halted) {
        emit();
        return;
      }
      if (!isDirty()) {
        // Back to the saved document (undo, or an edit reverted): nothing to send.
        clearTimeout(debounceTimer);
        clearTimeout(maxTimer);
        debounceTimer = maxTimer = undefined;
        if (!busy) {
          clearTimeout(retryTimer);
          retryTimer = undefined;
          failure = null;
          retryCount = 0;
        }
        emit();
        if (!busy) settle();
        return;
      }
      if (busy || retryTimer !== undefined) {
        emit(); // a request is out (the newest goes next) or a retry is waiting (it sends the newest)
        return;
      }
      if (failure) {
        failure = null; // failed or rejected: a new edit starts over
        retryCount = 0;
      }
      if (auto) schedule();
      emit();
    },

    saveNow(doc, name, meta) {
      return new Promise<SaveNowOutcome>((resolve) => {
        const intent: Intent<D, M> = { snapshot: { doc, name }, meta, resolve, done: false, start };
        function start() {
          if (halted) return finish(intent, { status: "failed", state: stateNow(), message: haltMessage ?? HALT_MESSAGE[halted] });
          if (busy) return void waitingIntents.push(intent); // one request at a time: this one goes out right after
          pump(intent);
        }
        current = { doc, name }; // synchronously: the caller's state, not whatever render comes next
        start();
      });
    },

    flush() {
      if (halted) return Promise.resolve(false);
      if (!isDirty() && !busy) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        waiters.push(resolve);
        if (!busy) pump();
      });
    },

    retry() {
      if (disposed) return;
      if (halted === "session") {
        halted = null;
        haltMessage = undefined;
      } else if (halted) return;
      failure = null;
      retryCount = 0;
      pump();
    },

    reset(next) {
      if (disposed) return;
      generation++; // whatever was in flight is about the old state
      clearTimers();
      const message = "The design was reloaded, so this was not saved.";
      finish(activeIntent ?? undefined, { status: "failed", state: "saved", message });
      waitingIntents.splice(0).forEach((w) => finish(w, { status: "failed", state: "saved", message }));
      busy = false;
      halted = null;
      failure = null;
      latest = null;
      carried = null;
      maybeLanded.length = 0;
      retryCount = 0;
      abandoned = false;
      saved = next;
      current = { doc: next.doc, name: next.name };
      haltMessage = undefined;
      emit();
      settle();
    },

    dispose() {
      if (disposed) return;
      disposed = true; // from here on nothing reaches the UI. The generation is NOT touched.
      if (!auto) { // an explicit-commit session drops unsaved edits on leave: no drain, no "could not save" toast
        clearTimers();
        return;
      }
      clearTimeout(debounceTimer);
      clearTimeout(maxTimer);
      debounceTimer = maxTimer = undefined;
      if (busy) return; // its answer adopts the version and saves anything newer
      if (!isDirty()) {
        clearTimers();
        return;
      }
      if (halted) return abandon(halted, haltMessage ?? HALT_MESSAGE[halted]);
      if (failure && failure.kind !== "retrying") return abandon(failure.kind === "failed" ? "network" : "rejected", failure.message);
      if (retryTimer === undefined) pump(); // dirty and idle: send the newest now (a waiting retry carries on by itself)
    },

    get info() {
      return infoNow();
    },
    get conflict() {
      return latest;
    },
    get version() {
      return saved.version;
    },
  };
}
