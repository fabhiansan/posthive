"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  confirmPlan, createPlan, generatePlan, getContext, getPlan, listPlans, patchSettings, planOf, planQuarterErrorMessage, requestRevision, sendChat,
  settingsOf, type PlanContext, type PlanDetail, type PlanSummary, type RevisionView, type SettingsPatch,
} from "@/lib/planQuarter";

type Draft = PlanDetail["draftSettings"];

const summaryOf = (p: PlanDetail): PlanSummary => ({
  id: p.id,
  quarter: p.quarter ?? p.draftSettings.quarter,
  status: p.status,
  objective: p.confirmedSettings?.objective ?? p.draftSettings.objective,
  itemCount: p.items.length,
  draftCreatedCount: p.items.filter((i) => i.lifecycleStatus === "draft_created").length,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

/**
 * The state of /assistant: the workspace context, the person's plans and the plan on screen. It resumes the newest plan, or starts
 * one (once) when there is none. Settings changes are queued, and each is built from the plan as it is when its turn comes, so two
 * quick clicks never overwrite each other.
 */
export function usePlanQuarter() {
  const [context, setContext] = useState<PlanContext | null>(null);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [plan, setPlanState] = useState<PlanDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const planRef = useRef<PlanDetail | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const boot = useRef<Promise<{ context: PlanContext; plans: PlanSummary[]; plan: PlanDetail | null }> | null>(null);

  const commit = useCallback((plan: PlanDetail) => {
    const next = planOf(plan);
    planRef.current = next;
    setPlanState(next);
    // the plan that was just worked on moves to the top, like the server's order (updatedAt, then createdAt, newest first)
    setPlans((list) => [summaryOf(next), ...list.filter((p) => p.id !== next.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt)));
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    // One start-up, even when React runs the effect twice: a second one must not create a second plan
    boot.current ??= (async () => {
      const [ctx, list] = await Promise.all([getContext(), listPlans()]);
      if (!ctx.canView) return { context: ctx, plans: [], plan: null };
      const newest = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      // A person who may only view has nothing to create: no plan yet is an empty page
      const first = newest ? await getPlan(newest.id) : ctx.canManage ? await createPlan() : null;
      return { context: ctx, plans: first && !newest ? [summaryOf(first)] : list, plan: first };
    })();
    const run = boot.current;
    let live = true;
    run
      .then((r) => {
        if (!live) return;
        planRef.current = r.plan;
        setContext(r.context);
        setPlans(r.plans);
        setPlanState(r.plan);
      })
      .catch((e) => {
        boot.current = null;
        if (live) setLoadError(planQuarterErrorMessage(e, "Couldn't load the AI Assistant. Try again."));
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => load(), [load]);

  const retryLoad = useCallback(() => {
    boot.current = null;
    load();
  }, [load]);

  /** Applies a change of the draft settings after the ones before it; never throws (the error is `settingsError`). */
  const patchDraft = useCallback(
    (build: (draft: Draft) => SettingsPatch): Promise<void> => {
      setSaving((n) => n + 1);
      setSettingsError(null);
      const run = queue.current.then(async () => {
        const current = planRef.current;
        if (!current) return;
        try {
          commit(await patchSettings(current.id, build(current.draftSettings)));
        } catch (e) {
          setSettingsError(planQuarterErrorMessage(e, "Couldn't save that change. Try again."));
        } finally {
          setSaving((n) => n - 1);
        }
      });
      queue.current = run;
      return run;
    },
    [commit],
  );

  const refetch = useCallback(async () => {
    const current = planRef.current;
    if (!current) return null;
    const fresh = await getPlan(current.id);
    commit(fresh);
    return fresh;
  }, [commit]);

  const switchPlan = useCallback(async (id: string) => {
    await queue.current;
    commit(await getPlan(id));
  }, [commit]);

  const startNewPlan = useCallback(async () => {
    await queue.current;
    commit(await createPlan());
  }, [commit]);

  /** One chat message: a collecting plan asks the guided chat, an active one asks for a revision. */
  const send = useCallback(
    async (text: string): Promise<RevisionView | null> => {
      await queue.current;
      const current = planRef.current;
      if (!current) throw new Error("No plan");
      try {
        if (current.status === "active") {
          const res = await requestRevision(current.id, text);
          commit(res.plan);
          return res.revision;
        }
        commit(await sendChat(current.id, text));
        return null;
      } catch (e) {
        // The plan moved on (a proposal is already waiting): show what the server has
        if ((e as { status?: number })?.status === 409) await refetch().catch(() => null);
        throw e;
      }
    },
    [commit, refetch],
  );

  /** Confirms what the card shows. A refusal or an AI failure is thrown after the plan is re-read (it may now be `confirmed`). */
  const confirm = useCallback(async () => {
    await queue.current;
    const current = planRef.current;
    if (!current) throw new Error("No plan");
    try {
      commit(await confirmPlan(current.id, settingsOf(current.draftSettings)));
    } catch (e) {
      await refetch().catch(() => null);
      throw e;
    }
  }, [commit, refetch]);

  const retryGeneration = useCallback(async () => {
    const current = planRef.current;
    if (!current) throw new Error("No plan");
    try {
      commit(await generatePlan(current.id));
    } catch (e) {
      await refetch().catch(() => null);
      throw e;
    }
  }, [commit, refetch]);

  return { context, plans, plan, loading, loadError, retryLoad, saving: saving > 0, settingsError, commit, patchDraft, refetch, switchPlan, startNewPlan, send, confirm, retryGeneration };
}
