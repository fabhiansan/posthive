"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { DESIGN_DIRECTION_MAX, readCopywriting, sameCopywriting, type PostCopywriting } from "@/lib/copywriting";
import { copyReadiness, type DesignShape, type PostFormat, type Readiness } from "@/lib/copyMapping";
import { buildCopyApply, generateProblem, isStaleError, requestGenerateDesign, responseProblem, type CopyApply, type CopyMode, type GenerateDesignResponse } from "@/lib/generateDesign";
import { fetchJob } from "@/lib/jobActions";
import { parseContent } from "@/lib/post-editor";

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
  /** The Basic Content Information as context only (never the source of the copy). */
  basicInfo(): Record<string, unknown> | undefined;
  /** Applies the chosen variant through a save with `copyApply`; nothing is changed unless the server accepts it. `stale`: the variants are out of date. */
  applyCopy(input: { deck: unknown; apply: CopyApply; variant: number }): Promise<{ ok: true } | { ok: false; message: string; stale?: boolean }>;
}

/** The post as it is SAVED: the Copywriting (never the unsaved form) and the persisted format. */
export interface PostSnapshot {
  copywriting: PostCopywriting;
  format: PostFormat | null;
  /** The stored Copywriting is not the strict shape: nothing is generated from it. */
  damaged: boolean;
}
const samePost = (a: PostSnapshot, b: PostSnapshot) => a.format === b.format && a.damaged === b.damaged && sameCopywriting(a.copywriting, b.copywriting);

const DAMAGED = "The post's saved Copywriting could not be read. Open Edit Content, fix it and save.";
const LOAD_FAILED = "The post could not be loaded. Try again.";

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
  busy: "generating" | "keeping" | null;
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
  return { copywriting, damaged, format: content.format === "single" || content.format === "carousel" ? content.format : null };
}

export function useGenerateDesign(host: GenerateHost): GenerateDesignState {
  const [mode, setMode] = useState<CopyMode>("as_written");
  const [variants, setVariantsRaw] = useState(3);
  const [direction, setDirectionRaw] = useState("");
  const [busy, setBusy] = useState<"generating" | "keeping" | null>(null);
  const [result, setResult] = useState<GenerateDesignResponse | null>(null);
  const [snapshot, setSnapshot] = useState<PostSnapshot | null>(null);
  const [capturedDeck, setCapturedDeck] = useState<unknown>(null);
  const [picked, setPicked] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [post, setPost] = useState<PostSnapshot | null>(null);
  const [postError, setPostError] = useState<string | null>(null);
  const lock = useRef(false);
  const seq = useRef(0);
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

  // The panel shows the saved Copywriting against the design: read it when the design opens and whenever the person comes back to this tab.
  useEffect(() => {
    setPost(null);
    setPostError(null);
    if (!host.postId) return;
    void refresh();
    const again = () => void refresh();
    window.addEventListener("focus", again);
    return () => {
      seq.current++;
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
  };

  const generate = async () => {
    const h = hostRef.current;
    if (lock.current) return;
    if (!h.postId) return setError("Open this design from a post to generate its text.");
    lock.current = true;
    setBusy("generating");
    setError(null);
    setNotice(null);
    try {
      const ready = await h.prepare();
      if (!ready.ok) return setError(ready.message);
      // The latest SAVED post, read now (a save from another tab is picked up; an unsaved change never is) and checked like the server will.
      const fresh = await refresh();
      if (!fresh) return setError(LOAD_FAILED);
      if (fresh.damaged) return setError(DAMAGED);
      const check = copyReadiness({ postFormat: fresh.format, copywriting: fresh.copywriting, design: hostRef.current.design });
      if (check.problems.length > 0) return setError(check.problems[0]); // the panel lists them all
      const note = direction.trim();
      const info = h.basicInfo();
      const res = await requestGenerateDesign({
        instanceId: h.instanceId,
        postId: h.postId,
        instanceVersion: ready.version,
        copyMode: mode,
        variants,
        ...(note ? { direction: note } : {}),
        ...(info ? { basicInfo: info } : {}),
      });
      const bad = responseProblem(res, variants);
      if (bad) return setError(bad);
      // What the AI worked from must be what the page checked, and the design must not have moved meanwhile.
      if (res.format !== fresh.format || !sameCopywriting(res.copywriting, fresh.copywriting)) return setError("The Copywriting was saved again while the variants were being made. Generate again.");
      if (h.currentDeck() !== ready.deck) return setError("The design changed while the text was being generated. Generate again.");
      setResult(res);
      setSnapshot(fresh);
      setCapturedDeck(ready.deck);
      setPicked(0);
    } catch (err) {
      if (isStaleError(err)) discard();
      setError(generateProblem(err, "Text could not be generated. Try again."));
    } finally {
      lock.current = false;
      setBusy(null);
    }
  };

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
      const apply = buildCopyApply(result, picked, h.textOf);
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
    busy,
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
