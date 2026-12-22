"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "./api";
import type { ApiOverview, PlatformFilter } from "./analytics-overview";

export interface AnalyticsState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}
export type OverviewState = AnalyticsState<ApiOverview>;

const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/**
 * One analytics answer (`/analytics/<tab>`) for a month and a platform. `month` null asks for the month we are in (the server knows the
 * WIB calendar). Changing the month or the platform asks again; an answer that arrives after a newer question was asked is dropped. While
 * a new answer is on its way the last one stays (the page dims it), so it does not flash empty on every click; if the new question
 * fails, it goes.
 */
export function useAnalytics<T>(tab: "overview" | "posts" | "pillars" | "mirroring" | "audience", month: string | null, platform: PlatformFilter): AnalyticsState<T> {
  // the tab each answer belongs to: an answer of another tab is never handed to this one (the two have different shapes)
  const [answer, setAnswer] = useState<{ tab: string; data: T } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const request = useRef(0);

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    const query = new URLSearchParams({ platform });
    if (month) query.set("month", month);
    apiFetch<T>(`/analytics/${tab}?${query}`)
      .then((body) => {
        if (request.current !== id) return;
        setAnswer({ tab, data: body });
        setError(null);
      })
      .catch((e) => {
        if (request.current !== id) return;
        // The last answer was for another month or platform: under the new filter it would pass for this one's numbers, so only the error stays.
        setAnswer(null);
        setError(message(e));
      })
      .finally(() => {
        if (request.current === id) setLoading(false);
      });
    return () => {
      request.current += 1;
    };
  }, [tab, month, platform, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  // between asking for another tab and its answer there is nothing to show but the loading state
  return { data: answer && answer.tab === tab ? answer.data : null, loading, error, reload };
}

export const useAnalyticsOverview = (month: string | null, platform: PlatformFilter): OverviewState => useAnalytics<ApiOverview>("overview", month, platform);
