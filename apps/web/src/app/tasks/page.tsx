"use client";

import { DesignTasksPage } from "@/components/design-tasks/DesignTasksPage";
import { MyTasksPage } from "@/components/my-tasks/MyTasksPage";
import { ReviewTasksPage } from "@/components/review-tasks/ReviewTasksPage";
import { usePermissions } from "@/lib/usePermissions";

// My task is three pages under one link, as the dashboard is: the design team's tasks (the design requests Marketing sent it),
// the approver's (the posts waiting for an owner or an admin) and Marketing's (its own posts and what to do next). Each is its
// own component, so each calls its own hooks.
export default function TasksPage() {
  const { canManageTemplates, canReview } = usePermissions(); // canManageTemplates: only the designer role
  if (canManageTemplates) return <DesignTasksPage />;
  return canReview ? <ReviewTasksPage /> : <MyTasksPage />;
}
