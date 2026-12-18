"use client";

import { AnalyticsOverview } from "@/components/analytics/AnalyticsOverview";

// Analytics (docs/design/analytics): the Overview tab for now. The numbers come from /analytics/overview, which reads what the sync stored.
export default function AnalyticsPage() {
  return <AnalyticsOverview />;
}
