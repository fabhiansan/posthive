"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

// The social accounts moved into Workspace Settings (/settings?tab=platform). This address stays for the links and the OAuth
// callbacks that still land here with ?connected=, ?error= or the Discord guild: the query is carried over unchanged.
function Forward() {
  const router = useRouter();
  const params = useSearchParams();
  useEffect(() => {
    const rest = params.toString();
    router.replace(`/settings?tab=platform${rest ? `&${rest}` : ""}`);
  }, [router, params]);
  return null;
}

export default function AccountsRedirect() {
  return (
    <Suspense fallback={null}>
      <Forward />
    </Suspense>
  );
}
