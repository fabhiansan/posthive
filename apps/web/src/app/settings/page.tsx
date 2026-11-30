"use client";

import { WorkspaceSettingsPage } from "@/components/workspace-settings/WorkspaceSettingsPage";

// Workspace Settings: the social accounts, the account groups and the team, as tabs of one page (/settings?tab=platform|groups|team).
// The person's own profile, password and account live on /profile.
export default function SettingsPage() {
  return <WorkspaceSettingsPage />;
}
