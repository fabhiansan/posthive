"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// This page is now a tab of Workspace Settings; the old address keeps working for links and bookmarks.
export default function GroupsRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/settings?tab=groups");
  }, [router]);
  return null;
}
