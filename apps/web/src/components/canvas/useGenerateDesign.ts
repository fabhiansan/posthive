"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DESIGN_DIRECTION_MAX, readCopywriting, sameCopywriting, type PostCopywriting } from "@/lib/copywriting";
import { copyReadiness, type DesignShape, type PostFormat, type Readiness } from "@/lib/copyMapping";
import { apiFetch } from "@/lib/api";
import { buildCopyApply, generateProblem, getAiUsage, isAbortError, isAiUsage, isStaleError, quotaUsage, REGENERATE_INSTRUCTION_MAX, requestGenerateDesign, responseProblem, type AiUsage, type CopyApply, type CopyMode, type GenerateDesignResponse } from "@/lib/generateDesign";
import { fetchJob } from "@/lib/jobActions";
import { parseContent, readSupportingAssets, supportingAssetProblem, supportingPhotos, type SupportingAsset, type SupportingAssetType } from "@/lib/post-editor";

/** What the editor gives Generate Design. The deck is compared by identity: any edit, undo or reload makes a new one. */
export interface GenerateHost {
  instanceId: string;
  postId: string | null;
  /** What the design is made of (format, slides, template pages). Memoized by the editor: a new object means the design changed. */
  design: DesignShape;
  /** The slide on the stage, 1-based. */
  activeSlide: number;
  /** The deck right now (read after an await, where a value captured in a render is old). */
  currentDeck(): unknown;
  /** Saves pending changes without changing anything; answers the version the server holds, or why not. */
  prepare(): Promise<{ ok: true; version: number; deck: unknown } | { ok: false; message: string }>;
  /** The text a layer shows now on a slide (1-based), or undefined when it is not there. */
  textOf(slide: number, nodeId: string): string | undefined;
  /** The asset an image layer shows now on a slide (1-based), or undefined when it is not there. A candidate with a photo needs it to be kept. */
  imageOf?(slide: number, nodeId: string): string | undefined;
  /** The Basic Content Information as context only (never the source of the copy). */
  basicInfo(): Record<string, unknown> | undefined;
  /** Applies the chosen variant through a save with `copyApply`; nothing is changed unless the server accepts it. `stale`: the variants are out of date. */
  applyCopy(input: { deck: unknown; apply: CopyApply; variant: number }): Promise<{ ok: true } | { ok: false; message: string; stale?: boolean }>;
}

/** The post as it is SAVED: the Copywriting (never the unsaved form) and the persisted format. */
export interface PostSnapshot {
  copywriting: PostCopywriting;
  format: PostFormat | null;
  /** The PNG/JPG files in the post's Supporting assets, in order: the photos the Studio can use. A legacy PDF is left out (not part of the variants' staleness). */
  supportingAssets: SupportingAsset[];
  /** The stored Copywriting is not the strict shape: nothing is generated from it. */
  damaged: boolean;
}
const samePost = (a: PostSnapshot, b: PostSnapshot) => a.format === b.format && a.damaged === b.damaged && sameCopywriting(a.copywriting, b.copywriting);

const DAMAGED = "The post's saved Copywriting could not be read. Open Edit Content, fix it and save.";
const LOAD_FAILED = "The post could not be loaded. Try again.";

/**
 * Where a running Generate is, tied to the work being done: 0 reading the post (save, read the saved Copywriting, check), 1 the AI writes
 * (the request is in flight), 2 the answer's text is checked against each field's limit, 3 the variants are checked and placed. `fields` is the
 * number of mapped text fields (every slide) and `variants` the number asked for.
 */
export interface GenerateProgress {
  stage: 0 | 1 | 2 | 3;
  fields: number;
  variants: number;
}
/** The text fields the AI writes: those of every active slide with at least one layer to fill. */
export const mappedFieldCount = (r: Readiness | null): number => r?.slides.reduce((n, s) => n + s.fields.filter((f) => f.layers.length > 0).length, 0) ?? 0;

export interface GenerateDesignState {
  linked: boolean;
  /** The slide on the stage, 1-based. */
  activeSlide: number;
  /** The saved post: null while it loads (or when it could not be loaded, see `postError`). */
  post: PostSnapshot | null;
  postError: string | null;
  /** Reads the saved post again. */
  reload(): void;
  /** What the saved Copywriting looks like on this design, with the problems that stop a Generate (null: not known yet). */
  readiness: Readiness | null;
  mode: CopyMode;
  setMode(m: CopyMode): void;
  variants: number;
  setVariants(n: number): void;
  direction: string;
  setDirection(d: string): void;
  /** Regenerate's one-time instruction: sent with the next request only, then cleared. It never replaces the direction, mode or variant count. */
  regenerateInstruction: string;
  setRegenerateInstruction(s: string): void;
  busy: "generating" | "keeping" | null;
  /** The stage of a running Generate; null otherwise. */
  progress: GenerateProgress | null;
  /** Stops a running Generate: the request is aborted, nothing is kept or changed, and the panel returns to its setup. Not charged. */
  cancel(): void;
  /** This month's AI requests of the workspace as the server counts them; null while unknown or when the server could not say (nothing is shown then). */
  usage: AiUsage | null;
  /** Another AI action of the Studio (Fix a field) tells this state what the server counted: the usage it answered, or null to read it again. */
  noteUsage(next: AiUsage | null): void;
  /** Files are being uploaded to the post (Photos). */
  photosBusy: boolean;
  /** Why files were not added (each a sentence); empty when all went well. */
  photoProblems: string[];
  /** Validates PNG/JPG files, uploads them one after the other, then adds them to the post's Supporting assets in ONE request. */
  uploadPhotos(files: File[]): Promise<void>;
  result: GenerateDesignResponse | null;
  picked: number;
  /** Choosing a variant only changes what the panel shows; the design is never touched before Keep. */
  setPicked(i: number): void;
  /** The design or the saved Copywriting changed after the variants were made: they no longer fit. */
  stale: boolean;
  error: string | null;
  notice: string | null;
  generate(): Promise<void>;
  keep(): Promise<void>;
}

async function loadPost(postId: string): Promise<PostSnapshot> {
  const content = parseContent((await fetchJob(postId)).content);
  const { copywriting, damaged } = readCopywriting(content.copywriting);
  return { copywriting, damaged, format: content.format === "single" || content.format === "carousel" ? content.format : null, supportingAssets: supportingPhotos(readSupportingAssets(content.supportingAssets)) };
}

export function useGenerateDesign(host: GenerateHost): GenerateDesignState {
  const [mode, setMode] = useState<CopyMode>("as_written");
  const [variants, setVariantsRaw] = useState(3);
  const [direction, setDirectionRaw] = useState("");
  const [regenerateInstruction, setRegenerateInstructionRaw] = useState("");
  const [busy, setBusy] = useState<"generating" | "keeping" | null>(null);
  const [result, setResult] = useState<GenerateDesignResponse | null>(null);
  const [snapshot, setSnapshot] = useState<PostSnapshot | null>(null);
  const [capturedDeck, setCapturedDeck] = useState<unknown>(null);
  const [picked, setPicked] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [post, setPost] = useState<PostSnapshot | null>(null);
  const [postError, setPostError] = useState<string | null>(null);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [photosBusy, setPhotosBusy] = useState(false);
  const [photoProblems, setPhotoProblems] = useState<string[]>([]);
  const [progress, setProgress] = useState<GenerateProgress | null>(null);
  const lock = useRef(false);
  /** The running Generate (null when none, or after Cancel): a late answer of any other one is ignored. */
  const run = useRef<{ token: number; controller: AbortController } | null>(null);
  const runSeq = useRef(0);
  const photoLock = useRef(false);
  const seq = useRef(0);
  const usageSeq = useRef(0);
  const hostRef = useRef(host);
  hostRef.current = host;

  /** Reads the saved post now. A late answer for an older call (or another post) is ignored; null when it could not be read. */
  const refresh = async (): Promise<PostSnapshot | null> => {
    const id = hostRef.current.postId;
    const mine = ++seq.current;
    if (!id) return null;
    try {
      const next = await loadPost(id);
      if (mine === seq.current) {
        setPost(next);
        setPostError(null);
      }
      return next;
    } catch (err) {
      if (mine === seq.current) setPostError(generateProblem(err, LOAD_FAILED));
      return null;
    }
  };

  /** Reads the workspace's usage now. A late answer for an older call is ignored; when the server cannot say, no number is invented. */
  const refreshUsage = async () => {
    const mine = ++usageSeq.current;
    try {
      const next = await getAiUsage();
      if (mine === usageSeq.current) setUsage(next);
    } catch {
      // keeps the last count the server gave (null when it never did): the server enforces the limit either way
    }
  };

  // The panel shows the saved Copywriting against the design: read it when the design opens and whenever the person comes back to this tab.
  useEffect(() => {
    setPost(null);
    setPostError(null);
    setPhotoProblems([]);
    setUsage(null);
    if (!host.postId) return;
    void refresh();
    void refreshUsage();
    const again = () => {
      void refresh();
      void refreshUsage();
    };
    window.addEventListener("focus", again);
    return () => {
      seq.current++;
      usageSeq.current++;
      window.removeEventListener("focus", again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh reads the latest host through a ref
  }, [host.postId]);

  const readiness = useMemo<Readiness | null>(() => {
    if (!post) return null;
    if (post.damaged) return { problems: [DAMAGED], slides: [] };
    return copyReadiness({ postFormat: post.format, copywriting: post.copywriting, design: host.design });
  }, [post, host.design]);

  const discard = () => {
    setResult(null);
    setSnapshot(null);
    setRegenerateInstructionRaw(""); // its box goes with the candidates
  };

  const generate = async () => {
    const h = hostRef.current;
    if (lock.current) return;
    if (!h.postId) return setError("Open this design from a post to generate its text.");
    const token = ++runSeq.current;
    const controller = new AbortController();
    run.current = { token, controller };
    /** False once Cancel (or another Generate) took over: everything this run still holds is then dropped, never shown. */
    const live = () => run.current?.token === token;
    lock.current = true;
    setBusy("generating");
    setError(null);
    setNotice(null);
    const fields = mappedFieldCount(readiness);
    setProgress({ stage: 0, fields, variants });
    try {
      const ready = await h.prepare();
      if (!live()) return;
      if (!ready.ok) return setError(ready.message);
      // The latest SAVED post, read now (a save from another tab is picked up; an unsaved change never is) and checked like the server will.
      const fresh = await refresh();
      if (!live()) return;
      if (!fresh) return setError(LOAD_FAILED);
      if (fresh.damaged) return setError(DAMAGED);
      const check = copyReadiness({ postFormat: fresh.format, copywriting: fresh.copywriting, design: hostRef.current.design });
      if (check.problems.length > 0) return setError(check.problems[0]); // the panel lists them all
      const note = direction.trim();
      const info = h.basicInfo();
      const instruction = regenerateInstruction.trim();
      setProgress({ stage: 1, fields: mappedFieldCount(check), variants });
      setRegenerateInstructionRaw(""); // one-time: cleared as the request is submitted (a failed or cancelled one is not repeated)
      const res = await requestGenerateDesign(
        {
          instanceId: h.instanceId,
          postId: h.postId,
          instanceVersion: ready.version,
          copyMode: mode,
          variants,
          ...(note ? { direction: note } : {}),
          ...(instruction ? { regenerateInstruction: instruction } : {}),
          ...(info ? { basicInfo: info } : {}),
        },
        controller.signal,
      );
      if (!live()) return; // cancelled while the AI worked: the answer is dropped (the server does not count it)
      setProgress({ stage: 2, fields: mappedFieldCount(check), variants });
      const bad = responseProblem(res, variants);
      if (bad) return setError(bad);
      // What the AI worked from must be what the page checked, and the design must not have moved meanwhile.
      if (res.format !== fresh.format || !sameCopywriting(res.copywriting, fresh.copywriting)) return setError("The Copywriting was saved again while the variants were being made. Generate again.");
      if (h.currentDeck() !== ready.deck) return setError("The design changed while the text was being generated. Generate again.");
      setProgress({ stage: 3, fields: mappedFieldCount(check), variants });
      // One response is one request: the server's count after it (or, without it, read it again).
      if (isAiUsage(res.usage)) {
        usageSeq.current++;
        setUsage(res.usage);
      } else void refreshUsage();
      setResult(res);
      setSnapshot(fresh);
      setCapturedDeck(ready.deck);
      setPicked(0);
    } catch (err) {
      if (!live() || isAbortError(err)) return; // Cancel already put the panel back and read the usage again
      if (isStaleError(err)) discard();
      // A refusal for the quota carries the count; any other failure is not charged, so what the server holds is read again.
      const full = quotaUsage(err);
      if (full) {
        usageSeq.current++;
        setUsage(full);
      } else void refreshUsage();
      setError(generateProblem(err, "Text could not be generated. Try again."));
    } finally {
      if (live()) {
        run.current = null;
        lock.current = false;
        setBusy(null);
        setProgress(null);
      }
    }
  };

  /** Cancel a running Generate: abort the wait, drop what it would have shown, return to the setup. Keep is not affected. */
  const cancel = () => {
    const current = run.current;
    if (!current) return;
    run.current = null;
    current.controller.abort();
    lock.current = false;
    setBusy(null);
    setProgress(null);
    setError(null);
    setNotice(null);
    discard();
    void refreshUsage(); // a cancelled request is not charged
  };

  // Leaving the editor cancels the wait.
  useEffect(
    () => () => {
      run.current?.controller.abort();
      run.current = null;
    },
    [],
  );

  const keep = async () => {
    const h = hostRef.current;
    if (lock.current || !result || !snapshot || !h.postId) return;
    if (h.currentDeck() !== capturedDeck) return;
    lock.current = true;
    setBusy("keeping");
    setError(null);
    setNotice(null);
    try {
      // The saved post must still be the one the variants were made from (all its Copywriting slides and its format); if not they are thrown away.
      const fresh = await refresh();
      if (!fresh) return setError(LOAD_FAILED);
      if (!samePost(fresh, snapshot)) {
        discard();
        return setNotice("The Copywriting or the post's format was saved again since these variants were made. Generate again.");
      }
      const apply = buildCopyApply(result, picked, h.textOf, h.imageOf);
      if (!apply) return setError("A text layer of this design could not be found. Generate again.");
      const variant = result.variants[picked].index;
      const outcome = await h.applyCopy({ deck: capturedDeck, apply, variant });
      if (!outcome.ok) {
        if (outcome.stale) discard(); // never retried: the variants are out of date and the error stays visible
        return setError(outcome.message);
      }
      discard();
      setNotice(`Variant ${variant} was applied to the design.`);
    } catch (err) {
      if (isStaleError(err)) discard();
      setError(generateProblem(err, "The text could not be applied. Try again."));
    } finally {
      lock.current = false;
      setBusy(null);
    }
  };

  const uploadPhotos = async (files: File[]) => {
    const id = hostRef.current.postId;
    if (!id || !post || photoLock.current || files.length === 0) return;
    const found: string[] = [];
    const ok = files.filter((f) => {
      const problem = supportingAssetProblem(f);
      if (problem) found.push(problem);
      return !problem;
    });
    setPhotoProblems([...found]);
    if (ok.length === 0) return;
    photoLock.current = true;
    setPhotosBusy(true);
    try {
      const added: SupportingAsset[] = [];
      // one after the other: the order the person chose is the order kept
      for (const file of ok) {
        try {
          const body = new FormData();
          body.append("file", file);
          const { url } = await apiFetch<{ url: string }>("/upload?keep=1", { method: "POST", body });
          added.push({ url, name: file.name, size: file.size, type: file.type as SupportingAssetType });
        } catch (e) {
          found.push(`${file.name}: ${e instanceof Error && e.message ? e.message : "the upload failed."} Try again.`);
        }
      }
      if (added.length > 0) {
        try {
          const saved = await apiFetch<{ supportingAssets: unknown }>(`/jobs/${encodeURIComponent(id)}/supporting-assets`, { method: "POST", body: JSON.stringify({ assets: added }) });
          // The server answers the whole stored list (a legacy PDF included); only the photos are shown.
          const photos = supportingPhotos(readSupportingAssets(saved.supportingAssets));
          if (hostRef.current.postId === id) setPost((p) => (p ? { ...p, supportingAssets: photos } : p));
        } catch (e) {
          found.push(`${generateProblem(e, "The photos could not be added to the post.")} The uploaded files were not added. Try again.`);
        }
      }
      if (hostRef.current.postId === id) setPhotoProblems([...found]);
    } finally {
      photoLock.current = false;
      setPhotosBusy(false);
    }
  };

  return {
    linked: Boolean(host.postId),
    activeSlide: host.activeSlide,
    post,
    postError,
    reload: () => void refresh(),
    readiness,
    mode,
    setMode,
    variants,
    setVariants: (n) => setVariantsRaw(Math.min(3, Math.max(1, Math.round(n) || 1))),
    direction,
    setDirection: (d) => setDirectionRaw(d.slice(0, DESIGN_DIRECTION_MAX)),
    regenerateInstruction,
    setRegenerateInstruction: (s) => setRegenerateInstructionRaw(s.slice(0, REGENERATE_INSTRUCTION_MAX)),
    busy,
    progress,
    cancel,
    usage,
    noteUsage: (next) => {
      if (next) {
        usageSeq.current++;
        setUsage(next);
      } else void refreshUsage();
    },
    photosBusy,
    photoProblems,
    uploadPhotos,
    result,
    picked,
    setPicked,
    stale: result !== null && (host.currentDeck() !== capturedDeck || (post !== null && snapshot !== null && !samePost(post, snapshot))),
    error,
    notice,
    generate,
    keep,
  };
}
