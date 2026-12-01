"use client";

import { useState } from "react";
import { ArrowRightIcon, PlusIcon } from "lucide-react";
import { AccountAvatar } from "@/components/AccountAvatar";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DesignStat } from "@/components/dashboard/designer/DesignStat";
import { EmptyState } from "@/components/EmptyState";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { cn } from "@/lib/cn";
import { PLATFORM_META, needsReconnectNow, type ConnectedAccount } from "@/lib/platform-connect";
import { MIRRORING_HELP, accountHandle, createGroup, deleteGroup, groupPill, groupSubtitle, pausedLine, updateGroup, type AccountGroup, type GroupStats } from "@/lib/workspace-settings";
import { Layers3Icon } from "lucide-react";

type Props = {
  accounts: ConnectedAccount[];
  groups: AccountGroup[];
  stats: GroupStats;
  canManage: boolean;
  reload: () => void;
};

const NAME_MAX = 80;
const label = (a: ConnectedAccount) => PLATFORM_META[a.platform]?.label ?? a.platform;
const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

/** The source or a mirror of a group, as a small card. */
function AccountChip({ account, role, blocked }: { account: ConnectedAccount | undefined; role: "Source" | "Mirror"; blocked: boolean }) {
  if (!account) return <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 type-body-r-xs text-red-600">An account that was removed</div>;
  return (
    <div className={cn("flex min-w-56 items-center gap-3 rounded-xl border px-4 py-3", blocked ? "border-red-300 bg-red-50" : role === "Source" ? "border-brand-500 bg-surface" : "border-neutral-200 bg-surface")}>
      <AccountAvatar platform={account.platform} avatarUrl={account.avatarUrl} name={account.displayName} size="default" />
      <div className="min-w-0">
        <p className={cn("truncate type-body-sb-xs", blocked ? "text-red-600" : "text-fg")}>
          {label(account)} · {role}
        </p>
        <p className={cn("truncate type-body-r-xs", blocked ? "text-red-600" : "text-neutral-500")}>{blocked ? "Needs reconnect" : accountHandle(account)}</p>
      </div>
    </div>
  );
}

/** Create or edit a group (docs/design/admin 9.10): a name, the source account, the accounts it is mirrored to, and the switch. */
function GroupDialog({ accounts, initial, onClose, onSaved }: { accounts: ConnectedAccount[]; initial?: AccountGroup; onClose: () => void; onSaved: () => void }) {
  const { success, error: toastError } = useToast();
  const [name, setName] = useState(initial?.name ?? "");
  const [source, setSource] = useState(initial?.sourceAccountId ?? accounts[0]?.id ?? "");
  const [mirrors, setMirrors] = useState<string[]>(initial?.mirrorAccountIds ?? []);
  const [on, setOn] = useState(initial ? initial.state !== "paused" || initial.blockedBy.length > 0 : true);
  const [saving, setSaving] = useState(false);

  const others = accounts.filter((a) => a.id !== source);
  const valid = name.trim().length > 0 && Boolean(source) && mirrors.filter((m) => m !== source).length > 0;

  async function save() {
    setSaving(true);
    try {
      const body = { name: name.trim(), sourceAccountId: source, mirrorAccountIds: mirrors.filter((m) => m !== source), mirroring: on };
      if (initial) await updateGroup(initial.id, body);
      else await createGroup(body);
      success(initial ? "Group saved." : "Group created.");
      onSaved();
      onClose();
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{initial ? "Edit account group" : "Create account group"}</DialogTitle>
          <DialogDescription>Posts approved for the source account are mirrored to the accounts you select.</DialogDescription>
        </DialogHeader>
        <label className="flex flex-col gap-1.5 rounded-xl border border-neutral-300 bg-surface px-4 py-2.5 type-body-r-xs text-neutral-500">
          Group name *
          <Input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="Event highlights" className="h-auto border-0 bg-transparent p-0 type-body-m-s text-fg shadow-none focus-visible:ring-0" />
        </label>
        <label className="flex flex-col gap-1.5 rounded-xl border border-neutral-300 bg-surface px-4 py-2.5 type-body-r-xs text-neutral-500">
          Source account *
          <NativeSelect
            value={source}
            onChange={(e) => {
              setSource(e.target.value);
              setMirrors((m) => m.filter((id) => id !== e.target.value));
            }}
            className="border-0 bg-transparent type-body-m-s text-fg shadow-none"
          >
            {accounts.map((a) => (
              <NativeSelectOption key={a.id} value={a.id}>
                {label(a)} · {accountHandle(a)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <fieldset className="space-y-2">
          <legend className="mb-1 type-body-sb-s text-fg">Mirror to *</legend>
          {others.length === 0 && <p className="type-body-r-xs text-neutral-500">Connect another account in the Platform tab to mirror to it.</p>}
          {others.map((a) => {
            const bad = needsReconnectNow(a);
            const checked = mirrors.includes(a.id);
            return (
              <label key={a.id} className={cn("flex items-center gap-3 rounded-xl border px-4 py-3", checked ? "border-brand-500 bg-surface" : "border-neutral-200 bg-surface", bad && "opacity-70")}>
                <Checkbox
                  checked={checked}
                  disabled={bad}
                  onCheckedChange={(v) => setMirrors((m) => (v === true ? [...m, a.id] : m.filter((id) => id !== a.id)))}
                  aria-label={`Mirror to ${label(a)}`}
                />
                <AccountAvatar platform={a.platform} avatarUrl={a.avatarUrl} name={a.displayName} size="sm" />
                <span className="min-w-0">
                  <span className="block truncate type-body-sb-xs text-fg">{label(a)}</span>
                  <span className="block truncate type-body-r-xs text-neutral-500">{bad ? "Needs reconnect before it can mirror" : accountHandle(a)}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
        <label className={cn("flex items-start gap-3 rounded-xl border px-4 py-3", on ? "border-brand-500 bg-surface" : "border-neutral-200 bg-surface")}>
          <Checkbox checked={on} onCheckedChange={(v) => setOn(v === true)} aria-label="Turn on mirroring now" className="mt-0.5" />
          <span>
            <span className="block type-body-sb-xs text-fg">Turn on mirroring now</span>
            <span className="block type-body-r-xs text-neutral-500">You can pause it anytime from the group card</span>
          </span>
        </label>
        <DialogFooter className="sm:items-center">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!valid || saving}>
            {saving ? "Saving…" : initial ? "Save group" : "Create group"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The account groups: a source account and what it is mirrored to, with the switch to pause it. */
export function GroupsTab({ accounts, groups, stats, canManage, reload }: Props) {
  const { success, error: toastError } = useToast();
  const [editing, setEditing] = useState<AccountGroup | "new" | null>(null);
  const [deleting, setDeleting] = useState<AccountGroup | null>(null);
  const byId = new Map(accounts.map((a) => [a.id, a]));

  async function toggle(g: AccountGroup) {
    try {
      await updateGroup(g.id, { mirroring: g.state === "paused" });
      success(g.state === "paused" ? "Mirroring is on." : "Mirroring is paused.");
      reload();
    } catch (e) {
      toastError(errorText(e));
    }
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <DesignStat value={stats.groups} label="Account groups" />
        <DesignStat value={stats.mirroring} label="Mirroring on" tone={stats.mirroring > 0 ? "good" : undefined} />
        <DesignStat value={stats.inGroups} label="Accounts in groups" />
        <DesignStat value={stats.ungrouped} label="Not in any group" />
      </div>

      <section className="rounded-2xl px-5 py-4">
        <h2 className="type-body-sb-m text-brand-800">How mirroring works</h2>
        <p className="mt-0.5 max-w-4xl type-body-r-s text-neutral-500">{MIRRORING_HELP}</p>
      </section>

      <section aria-labelledby="groups-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="groups-heading" className="type-head-sb-5 text-brand-800">
            Groups · {groups.length}
          </h2>
          {canManage && (
            <Button onClick={() => setEditing("new")} disabled={accounts.length < 2} title={accounts.length < 2 ? "Connect at least two accounts to make a group." : undefined}>
              <PlusIcon /> Create group
            </Button>
          )}
        </div>

        {groups.length === 0 ? (
          <Card>
            <EmptyState size="compact" icon={<Layers3Icon />} title="No account groups yet" description={accounts.length < 2 ? "Connect at least two accounts, then group them to mirror a post." : "Make a group to mirror one account's posts to the others."} />
          </Card>
        ) : (
          <ul className="space-y-4">
            {groups.map((g) => {
              const pill = groupPill(g.state);
              const warn = pausedLine(g, accounts);
              const source = g.sourceAccountId ? byId.get(g.sourceAccountId) : undefined;
              return (
                <li key={g.id}>
                  <Card className="gap-4 p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="truncate type-body-sb-l text-fg">{g.name}</h3>
                        <p className="type-body-r-xs text-neutral-500">{groupSubtitle(g)}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        {pill && (
                          <button
                            type="button"
                            disabled={!canManage}
                            onClick={() => toggle(g)}
                            aria-label={g.state === "paused" ? "Turn mirroring on" : "Pause mirroring"}
                            className={cn("inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 type-body-sb-xxs disabled:cursor-default", g.state === "mirroring" ? "bg-green-600/10 text-green-700" : "bg-neutral-100 text-neutral-500")}
                          >
                            <span aria-hidden="true" className={cn("size-1.5 rounded-full", g.state === "mirroring" ? "bg-green-600" : "bg-neutral-400")} />
                            {pill}
                          </button>
                        )}
                        {canManage && (
                          <>
                            <Button variant="secondary" className="border-neutral-500 text-neutral-600" onClick={() => setEditing(g)}>
                              Edit group
                            </Button>
                            <Button variant="ghost" className="text-red-600 hover:text-red-600" onClick={() => setDeleting(g)}>
                              Delete
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                    {g.sourceAccountId ? (
                      <div className="flex flex-wrap items-center gap-3">
                        <AccountChip account={source} role="Source" blocked={g.blockedBy.includes(g.sourceAccountId)} />
                        <ArrowRightIcon aria-hidden="true" className="size-5 text-brand-800" />
                        {g.mirrorAccountIds.map((id) => (
                          <AccountChip key={id} account={byId.get(id)} role="Mirror" blocked={g.blockedBy.includes(id)} />
                        ))}
                      </div>
                    ) : (
                      <p className="type-body-r-s text-neutral-500">This group has no source account, so it only lists accounts. Edit it to choose a source and start mirroring.</p>
                    )}
                    {warn && <p className="type-body-r-xs text-red-600">{warn}</p>}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {editing && <GroupDialog accounts={accounts} initial={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} onSaved={reload} />}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this group?"
        description={deleting ? `“${deleting.name}” will be removed. The accounts stay connected; their posts are no longer mirrored.` : undefined}
        confirmLabel="Delete"
        pendingLabel="Deleting…"
        tone="danger"
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await deleteGroup(deleting.id);
            success("Group deleted.");
            reload();
          } catch (e) {
            toastError(errorText(e));
            throw e;
          }
        }}
      />
    </>
  );
}
