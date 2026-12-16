"use client";

import { useState } from "react";
import Link from "next/link";
import { PlusIcon } from "lucide-react";
import { AccountAvatar } from "@/components/AccountAvatar";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ConnectDialogs, DiscordChannelDialog, ThreadsTokenDialog, useOAuthReturn } from "@/components/accounts/ConnectDialogs";
import { LinkedInPagesDialog, useLinkedInPick } from "@/components/accounts/LinkedInPagesDialog";
import { DesignStat } from "@/components/dashboard/designer/DesignStat";
import { InlineAlert } from "@/components/InlineAlert";
import { PlatformIcon } from "@/components/PlatformIcon";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { apiFetch } from "@/lib/api";
import { cn } from "@/lib/cn";
import { CONNECT, PLATFORM_META, VISIBLE_PLATFORMS, canRefreshProfile, connectBlockedReason, connectTarget, reconnectUrlOf, type ConnectDialog, type ConnectedAccount, type PlanStatus } from "@/lib/platform-connect";
import { NOT_CONNECTED_LINE, accountHandle, groupLine, platformCounts, platformState, reconnectBanner, type AccountGroup } from "@/lib/workspace-settings";

type Props = {
  accounts: ConnectedAccount[];
  /** Posts published per account this month (GET /accounts/stats). */
  stats: Record<string, number>;
  groups: AccountGroup[];
  plan: PlanStatus | null;
  canManage: boolean;
  reload: () => void;
};

const PILL = {
  connected: "bg-green-600/10 text-green-700",
  reconnect: "bg-red-500/10 text-red-600",
  not_connected: "bg-neutral-100 text-neutral-500",
} as const;
const PILL_TEXT = { connected: "Connected", reconnect: "Needs reconnect", not_connected: "Not connected" } as const;

function StatusPill({ state }: { state: keyof typeof PILL }) {
  return (
    <span className={cn("inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 type-body-sb-xxs whitespace-nowrap", PILL[state])}>
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", state === "connected" ? "bg-green-600" : state === "reconnect" ? "bg-red-500" : "bg-neutral-400")} />
      {PILL_TEXT[state]}
    </span>
  );
}

/** One row of the design: the logo and name, the state, what it does in the groups, and the button. */
function Row({ icon, title, subtitle, state, head, tail, action, alert }: { icon: React.ReactNode; title: string; subtitle: string; state: keyof typeof PILL; head: string; tail: string; action: React.ReactNode; alert?: boolean }) {
  return (
    <li className={cn("grid items-center gap-x-4 gap-y-3 rounded-2xl border bg-surface px-5 py-4 sm:grid-cols-[minmax(0,1.1fr)_9.5rem_minmax(0,1.3fr)_auto]", alert ? "border-red-300" : "border-transparent")}>
      <div className="flex min-w-0 items-center gap-3">
        {icon}
        <div className="min-w-0">
          <p className="truncate type-body-sb-m text-fg">{title}</p>
          <p className="truncate type-body-r-xs text-neutral-500">{subtitle}</p>
        </div>
      </div>
      <div>
        <StatusPill state={state} />
      </div>
      <div className="min-w-0">
        <p className="truncate type-body-m-xs text-fg">{head}</p>
        <p className="truncate type-body-r-xs text-neutral-500">{tail}</p>
      </div>
      <div className="sm:justify-self-end">{action}</div>
    </li>
  );
}

/** The social accounts of the workspace: the ones connected, then the platforms that can still be connected. */
export function PlatformTab({ accounts, stats, groups, plan, canManage, reload }: Props) {
  const { success, error: toastError } = useToast();
  const [dialog, setDialog] = useState<ConnectDialog | null>(null);
  const [threadsToken, setThreadsToken] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState<ConnectedAccount | null>(null);
  const [refreshing, setRefreshing] = useState<string | null>(null);

  /** Ask the platform for the account's current name and photo again (Nostr: just the photo). */
  async function refreshProfile(a: ConnectedAccount) {
    setRefreshing(a.id);
    try {
      if (a.platform === "nostr") await apiFetch(`/accounts/nostr/${a.id}/refresh-avatar`, { method: "POST" });
      else await apiFetch(`/accounts/${a.id}/refresh`, { method: "POST" });
      success("Profile refreshed.");
      reload();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Couldn't refresh the profile.");
    } finally {
      setRefreshing(null);
    }
  }
  const { discord, closeDiscord } = useOAuthReturn({ onConnected: reload });
  const { linkedinPick, closeLinkedInPick } = useLinkedInPick("/settings?tab=platform");

  const counts = platformCounts(accounts, VISIBLE_PLATFORMS, groups.length);
  const banner = reconnectBanner(accounts);
  const connectedPlatforms = new Set(accounts.map((a) => a.platform));
  const available = VISIBLE_PLATFORMS.filter((p) => !connectedPlatforms.has(p));

  /** Connect a platform: its dialog, or the trip through its OAuth. A platform that cannot be connected says why. */
  function connect(platform: string) {
    const method = CONNECT[platform as keyof typeof CONNECT];
    if (!method || method.kind === "unavailable") return;
    if (method.kind === "dialog") return setDialog(method.dialog);
    setLeaving(platform);
    window.location.href = method.url;
  }

  const blocked = (platform: string) => connectBlockedReason({ canManage, planStatus: plan, accountCount: accounts.length, platform });

  function ConnectButton({ platform, reconnectUrl }: { platform: string; reconnectUrl?: string }) {
    const why = reconnectUrl ? (canManage ? null : "Only admins and Marketing with access to all groups can connect accounts.") : blocked(platform);
    return (
      <Button
        variant={reconnectUrl ? "default" : "secondary"}
        className={reconnectUrl ? undefined : "border-neutral-500 text-neutral-600"}
        disabled={Boolean(why) || leaving === platform}
        title={why ?? undefined}
        onClick={() => (reconnectUrl ? ((window.location.href = reconnectUrl), void 0) : connect(platform))}
      >
        {leaving === platform ? "Connecting…" : reconnectUrl ? "Reconnect" : "Connect"}
      </Button>
    );
  }

  async function confirmDisconnect() {
    if (!disconnect) return;
    try {
      await apiFetch(`/accounts/${disconnect.id}`, { method: "DELETE" });
      success(`${PLATFORM_META[disconnect.platform]?.label ?? disconnect.platform} disconnected.`);
      reload();
    } catch (e) {
      toastError(e instanceof Error ? e.message : "Couldn't disconnect the account.");
      throw e;
    }
  }

  // "Connect account" in the heading: the first platform that is not connected yet and can be, or LinkedIn for one more profile or Page
  const firstFree = connectTarget(VISIBLE_PLATFORMS, connectedPlatforms);

  return (
    <>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <DesignStat value={counts.connected} label="Connected" />
        <DesignStat value={counts.reconnect} label="Needs reconnect" tone={counts.reconnect > 0 ? "bad" : undefined} />
        <DesignStat value={counts.notConnected} label="Not connected" />
        <DesignStat value={counts.groups} label="Account groups" />
      </div>

      {banner && (
        <InlineAlert tone="danger" title={banner.title}>
          {banner.body}
        </InlineAlert>
      )}

      <section aria-labelledby="connected-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="connected-heading" className="type-head-sb-5 text-brand-800">
            Connected accounts · {accounts.length}
          </h2>
          {canManage && firstFree && (
            <Button onClick={() => connect(firstFree)} disabled={Boolean(blocked(firstFree))} title={blocked(firstFree) ?? undefined}>
              <PlusIcon /> Connect account
            </Button>
          )}
        </div>
        {accounts.length === 0 ? (
          <Card className="px-5 py-8 text-center type-body-r-s text-neutral-500">No account is connected yet. Pick a platform below to connect your first one.</Card>
        ) : (
          <ul className="space-y-3">
            {accounts.map((a) => {
              const state = platformState(a);
              const line = groupLine(a.id, groups);
              const meta = PLATFORM_META[a.platform];
              const reconnectUrl = reconnectUrlOf(a);
              return (
                <Row
                  key={a.id}
                  alert={state === "reconnect"}
                  icon={<AccountAvatar platform={a.platform} avatarUrl={a.avatarUrl} name={a.displayName} />}
                  title={meta?.label ?? a.platform}
                  subtitle={accountHandle(a)}
                  state={state}
                  head={state === "reconnect" ? "Access has expired" : line.head}
                  tail={state === "reconnect" ? "Scheduled posts to it are paused" : stats[a.id] ? `${line.tail} · ${stats[a.id]} post${stats[a.id] === 1 ? "" : "s"} this month` : line.tail}
                  action={
                    state === "reconnect" && reconnectUrl ? (
                      <ConnectButton platform={a.platform} reconnectUrl={reconnectUrl} />
                    ) : (
                      <div className="flex gap-2">
                        {canRefreshProfile(a) && (
                          <Button variant="ghost" disabled={refreshing === a.id} onClick={() => refreshProfile(a)} aria-label={`Refresh the profile of ${a.displayName}`}>
                            {refreshing === a.id ? "…" : "Refresh"}
                          </Button>
                        )}
                        <Button variant="secondary" className="border-neutral-500 text-neutral-600" disabled={!canManage} title={canManage ? undefined : "Only admins and Marketing with access to all groups can manage accounts."} onClick={() => setDisconnect(a)}>
                          Manage
                        </Button>
                      </div>
                    )
                  }
                />
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="available-heading" className="space-y-3">
        <h2 id="available-heading" className="type-head-sb-5 text-brand-800">
          Available platforms · {available.length}
        </h2>
        <ul className="space-y-3">
          {available.map((p) => {
            const meta = PLATFORM_META[p];
            const method = CONNECT[p];
            return (
              <Row
                key={p}
                icon={
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-bg">
                    <PlatformIcon platform={p} size={22} />
                  </span>
                }
                title={meta?.label ?? p}
                subtitle={NOT_CONNECTED_LINE}
                state="not_connected"
                head={method.kind === "oauth" ? "Connect with your account" : method.kind === "dialog" ? "Connect with a login or token" : "Not available yet"}
                tail={method.kind === "unavailable" ? method.reason : canManage ? "Takes a minute" : "Needs access to all groups"}
                action={
                  <div className="flex items-center gap-2">
                    {p === "threads" && canManage && (
                      <Button variant="ghost" onClick={() => setThreadsToken(true)}>
                        Use a token
                      </Button>
                    )}
                    <ConnectButton platform={p} />
                  </div>
                }
              />
            );
          })}
        </ul>
      </section>

      <p className="type-body-r-xs text-neutral-500">
        Looking for API keys or the webhook?{" "}
        <Link href="/integrations" className="text-brand-800 underline underline-offset-2">
          Open Integrations
        </Link>
      </p>

      <ConnectDialogs
        open={dialog}
        onClose={() => setDialog(null)}
        onConnected={() => {
          setDialog(null);
          reload();
        }}
      />
      {threadsToken && <ThreadsTokenDialog onClose={() => setThreadsToken(false)} onConnected={reload} />}
      {discord && <DiscordChannelDialog {...discord} onClose={closeDiscord} onConnected={reload} />}
      {linkedinPick && <LinkedInPagesDialog {...linkedinPick} onClose={closeLinkedInPick} onConnected={reload} />}
      <ConfirmDialog
        open={disconnect !== null}
        onOpenChange={(open) => !open && setDisconnect(null)}
        title="Disconnect account?"
        description={disconnect ? `${disconnect.displayName} will be removed. Already-scheduled posts won't be affected.` : undefined}
        confirmLabel="Disconnect"
        pendingLabel="Disconnecting…"
        tone="danger"
        onConfirm={confirmDisconnect}
      />
    </>
  );
}
