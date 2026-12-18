"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "./api";
import type { ApiOverview, PlatformFilter } from "./analytics-overview";

export interface OverviewState {
  data: ApiOverview | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/**
 * The Overview of one month and platform. `month` null asks for the month we are in (the server knows the WIB calendar). Changing the
 * month or the platform asks again; an answer that arrives after a newer question was asked is dropped. While a new answer is on its
 * way the last one stays (the page dims it), so it does not flash empty on every click; if the new question fails, it goes.
 */
export function useAnalyticsOverview(month: string | null, platform: PlatformFilter): OverviewState {
  const [data, setData] = useState<ApiOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const request = useRef(0);

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    const query = new URLSearchParams({ platform });
    if (month) query.set("month", month);
    apiFetch<ApiOverview>(`/analytics/overview?${query}`)
      .then((answer) => {
        if (request.current !== id) return;
        setData(answer);
        setError(null);
      })
      .catch((e) => {
        if (request.current !== id) return;
        // The last answer was for another month or platform: under the new filter it would pass for this one's numbers, so only the error stays.
        setData(null);
        setError(message(e));
      })
      .finally(() => {
        if (request.current === id) setLoading(false);
      });
    return () => {
      request.current += 1;
    };
  }, [month, platform, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, loading, error, reload };
}
