"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { ReviewPage } from "@/components/review/ReviewPage";
import { Skeleton } from "@/components/ui/skeleton";

// /review?job=<postJobId>: the Admin's full-page review (owner and admin only; the API and RoleGuard both refuse the rest)
function ReviewRoute() {
  return <ReviewPage jobId={useSearchParams().get("job")} />;
}

export default function Page() {
  return (
    <Suspense fallback={<div className="flex-1 p-6"><Skeleton className="h-96 w-full rounded-2xl" /></div>}>
      <ReviewRoute />
    </Suspense>
  );
}
