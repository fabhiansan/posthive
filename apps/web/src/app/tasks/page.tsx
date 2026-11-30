"use client";

import { DesignTasksPage } from "@/components/design-tasks/DesignTasksPage";
import { ReviewTasksPage } from "@/components/review-tasks/ReviewTasksPage";
import { usePermissions } from "@/lib/usePermissions";

// My task is two pages under one link, as the dashboard is: the design team's tasks (the design requests Marketing sent it),
// and the approver's (the posts waiting for an owner or an admin). Each is its own component, so each calls its own hooks.
export default function TasksPage() {
  const { canManageTemplates } = usePermissions(); // true only for the designer role
  return canManageTemplates ? <DesignTasksPage /> : <ReviewTasksPage />;
}
