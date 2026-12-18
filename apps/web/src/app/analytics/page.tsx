"use client";

import { Suspense } from "react";
import { AnalyticsPage } from "@/components/analytics/AnalyticsPage";

// Analytics (docs/design/analytics): the Overview and Posts tabs. The numbers come from /analytics/overview and /analytics/posts, which
// read what the sync stored. The tab, platform and month are in the address (useSearchParams needs a Suspense boundary).
export default function Page() {
  return (
    <Suspense fallback={null}>
      <AnalyticsPage />
    </Suspense>
  );
}
