"use client";

import { Suspense, useCallback, useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { RefreshCwIcon } from "lucide-react";
import { InlineAlert } from "@/components/InlineAlert";
import { GroupsTab } from "@/components/workspace-settings/GroupsTab";
import { PlatformTab } from "@/components/workspace-settings/PlatformTab";
import { TeamTab } from "@/components/workspace-settings/TeamTab";
import { TemplatesHeader } from "@/components/templates/TemplatesHeader";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace, type Workspace } from "@/context/WorkspaceContext";
import { apiFetch } from "@/lib/api";
import { type ConnectedAccount, type PlanStatus } from "@/lib/platform-connect";
import { canManageAccounts, isAdminRole, isOwnerRole } from "@/lib/permissions";
import { fetchGroups, fetchTeam, tabFromQuery, tabSubtitle, tabsFor, type GroupList, type SettingsTab, type TeamData } from "@/lib/workspace-settings";
import { useAsync } from "@/lib/useDesignTasks";

const EMPTY_GROUPS: GroupList = { groups: [], stats: { groups: 0, mirroring: 0, inGroups: 0, ungrouped: 0 } };

/** Accounts, the plan (when billing is on), the groups and the team: everything the three tabs share, asked together. */
function useSettingsData(workspaceId: string, isAdmin: boolean) {
  return useAsync(workspaceId, async () => {
    const billing = process.env.NEXT_PUBLIC_ENABLE_BILLING === "true";
    const [accounts, stats, plan, groups, team] = await Promise.all([
      apiFetch<ConnectedAccount[]>("/accounts"),
      apiFetch<Record<string, number>>("/accounts/stats").catch(() => ({}) as Record<string, number>),
      billing ? apiFetch<PlanStatus>("/billing/status").catch(() => null) : Promise.resolve(null),
      fetchGroups().catch(() => EMPTY_GROUPS),
      // only an owner or an admin may read the members
      isAdmin ? fetchTeam(workspaceId) : Promise.resolve<TeamData>({ members: [], invites: [], seats: null }),
    ]);
    return { accounts, stats, plan, groups, team };
  });
}

function Skeletons() {
  return (
    <div aria-busy="true" aria-label="Loading the settings" className="space-y-3">
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-72 w-full rounded-2xl" />
    </div>
  );
}

/** Waits for the workspace (nothing is asked before its id is known), then shows the settings of it. */
function Settings() {
  const { activeWorkspace } = useWorkspace();
  if (!activeWorkspace) {
    return (
      <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
        <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
          <Skeletons />
        </div>
      </div>
    );
  }
  return <SettingsOf workspace={activeWorkspace} />;
}

function SettingsOf({ workspace: activeWorkspace }: { workspace: Workspace }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { refresh } = useWorkspace();
  const isAdmin = isAdminRole(activeWorkspace.role);
  const isOwner = isOwnerRole(activeWorkspace.role);
  // connect and disconnect accounts, change the groups: the admins, and Marketing with access to all groups
  const canManage = canManageAccounts(activeWorkspace.role, activeWorkspace.allGroups);
  const tab = tabFromQuery(params.get("tab"), isAdmin);
  const { data, loading, error, reload } = useSettingsData(activeWorkspace.id, isAdmin);

  // The tab lives in the address, so a link, a reload and the OAuth return all land on the same one
  const pick = (next: SettingsTab) => {
    const q = new URLSearchParams(params.toString());
    q.set("tab", next);
    router.replace(`${pathname}?${q.toString()}`, { scroll: false });
  };

  const wsId = activeWorkspace.id;
  // Who is in the team decides whether approval is on, so the rest of the app is asked again after a change here
  const reloadTeam = useCallback(() => {
    reload();
    refresh();
  }, [reload, refresh]);
  const body = useMemo(() => {
    if (!data) return null;
    if (tab === "groups") return <GroupsTab accounts={data.accounts} groups={data.groups.groups} stats={data.groups.stats} canManage={canManage} reload={reload} />;
    if (tab === "team") {
      return <TeamTab workspaceId={wsId} team={data.team} groups={data.groups.groups} isAdmin={isAdmin} isOwner={isOwner} approvalRequired={activeWorkspace.approvalRequired ?? false} reload={reloadTeam} />;
    }
    return <PlatformTab accounts={data.accounts} stats={data.stats} groups={data.groups.groups} plan={data.plan} canManage={canManage} reload={reload} />;
  }, [data, tab, wsId, isAdmin, isOwner, canManage, activeWorkspace.approvalRequired, reload, reloadTeam]);

  return (
    // The shell clips its content, so the page scrolls inside this box
    <div className="theme-dashboard flex-1 overflow-y-auto bg-background">
      <div className="mx-auto flex max-w-[110rem] flex-col gap-4 p-4 pt-16 md:p-6 md:pt-6">
        <TemplatesHeader crumbs={[{ label: "Setting & Integration" }, { label: "Workspace settings" }]} title="Workspace Settings" subtitle={tabSubtitle(tab)} />

        <Tabs value={tab} onValueChange={(v) => pick(v as SettingsTab)} className="min-w-0 max-w-full">
          <TabsList aria-label="Workspace settings" className="max-w-full flex-wrap justify-start">
            {tabsFor(isAdmin).map((t) => (
              <TabsTrigger key={t.id} value={t.id} className="group-data-[variant=default]/tabs-list:px-5 group-data-[variant=default]/tabs-list:py-2">
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        {error && (
          <InlineAlert tone="danger" title={data ? "Couldn't refresh the settings" : "Couldn't load the settings"}>
            {error}{" "}
            <Button variant="link" size="sm" className="inline-flex h-auto p-0" onClick={reload}>
              <RefreshCwIcon /> Try again
            </Button>
            {data && " Showing what was loaded before."}
          </InlineAlert>
        )}
        {!data && loading && <Skeletons />}
        {body}
      </div>
    </div>
  );
}

export function WorkspaceSettingsPage() {
  // useSearchParams needs a Suspense boundary under Next 16
  return (
    <Suspense fallback={null}>
      <Settings />
    </Suspense>
  );
}
