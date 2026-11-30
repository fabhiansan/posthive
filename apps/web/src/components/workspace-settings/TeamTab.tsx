"use client";

import { useState } from "react";
import { PlusIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DesignStat } from "@/components/dashboard/designer/DesignStat";
import { useToast } from "@/components/Toast";
import { WorkspaceDangerZone } from "@/components/workspace-settings/WorkspaceDangerZone";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/cn";
import { initialsOf } from "@/lib/dashboard-format";
import {
  APPROVAL_HELP,
  ROLE_NOTES,
  cancelInvite,
  groupsCell,
  inviteMember,
  invitedLine,
  removeMember,
  resendInvite,
  roleLabel,
  setApprovalRequired,
  teamCounts,
  updateMember,
  type AccountGroup,
  type RoleChoice,
  type TeamData,
  type TeamInvite,
  type TeamMember,
} from "@/lib/workspace-settings";

type Props = {
  workspaceId: string;
  team: TeamData;
  groups: AccountGroup[];
  isAdmin: boolean;
  isOwner: boolean;
  approvalRequired: boolean;
  /** Ask the workspace again after the switch changed (the rest of the app reads it from there). */
  onApprovalChanged: () => void;
  reload: () => void;
};

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
const ROLE_CHOICES: { id: RoleChoice; label: string }[] = [
  { id: "member", label: "Marketing" },
  { id: "designer", label: "Designer" },
  { id: "admin", label: "Admin" },
];

/** Which groups: everyone, or a list. Shared by the invite and the manage dialogs. */
function GroupPicker({ groups, all, ids, onAll, onIds, disabled }: { groups: AccountGroup[]; all: boolean; ids: string[]; onAll: (v: boolean) => void; onIds: (v: string[]) => void; disabled?: boolean }) {
  return (
    <fieldset className="space-y-2" disabled={disabled}>
      <legend className="mb-1 type-body-sb-s text-fg">Account groups they can post to</legend>
      <label className="flex items-center gap-3 rounded-xl border border-neutral-200 bg-surface px-4 py-2.5">
        <Checkbox checked={all} onCheckedChange={(v) => onAll(v === true)} aria-label="All groups" />
        <span className="type-body-sb-xs text-fg">All groups</span>
      </label>
      {!all &&
        (groups.length === 0 ? (
          <p className="type-body-r-xs text-neutral-500">There are no account groups yet. Make one in the Account groups tab; until then this person can post to no account.</p>
        ) : (
          groups.map((g) => (
            <label key={g.id} className={cn("flex items-center gap-3 rounded-xl border px-4 py-2.5", ids.includes(g.id) ? "border-brand-500 bg-surface" : "border-neutral-200 bg-surface")}>
              <Checkbox checked={ids.includes(g.id)} onCheckedChange={(v) => onIds(v === true ? [...ids, g.id] : ids.filter((x) => x !== g.id))} aria-label={g.name} />
              <span className="min-w-0 truncate type-body-m-xs text-fg">{g.name}</span>
            </label>
          ))
        ))}
    </fieldset>
  );
}

function InviteDialog({ workspaceId, groups, onClose, onSent }: { workspaceId: string; groups: AccountGroup[]; onClose: () => void; onSent: () => void }) {
  const { success, error: toastError } = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<RoleChoice>("member");
  const [all, setAll] = useState(true);
  const [ids, setIds] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    try {
      await inviteMember(workspaceId, { email: email.trim(), role, allGroups: role === "admin" || all, groupIds: role === "admin" || all ? [] : ids });
      success(`Invite sent to ${email.trim()}.`);
      onSent();
      onClose();
    } catch (err) {
      toastError(errorText(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={send} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Invite member</DialogTitle>
            <DialogDescription>They get an e-mail with a link that works for 7 days.</DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1.5 rounded-xl border border-neutral-300 bg-surface px-4 py-2.5 type-body-r-xs text-neutral-500">
            Email *
            <Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="rani@braga.geo" className="h-auto border-0 bg-transparent p-0 type-body-m-s text-fg shadow-none focus-visible:ring-0" />
          </label>
          <label className="flex flex-col gap-1.5 rounded-xl border border-neutral-300 bg-surface px-4 py-2.5 type-body-r-xs text-neutral-500">
            Role *
            <NativeSelect value={role} onChange={(e) => setRole(e.target.value as RoleChoice)} className="border-0 bg-transparent type-body-m-s text-fg shadow-none">
              {ROLE_CHOICES.map((r) => (
                <NativeSelectOption key={r.id} value={r.id}>
                  {r.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          {role === "admin" ? <p className="type-body-r-xs text-neutral-500">An admin can post to every account group.</p> : <GroupPicker groups={groups} all={all} ids={ids} onAll={setAll} onIds={setIds} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={sending}>
              Cancel
            </Button>
            <Button type="submit" disabled={sending || !email.trim()}>
              {sending ? "Sending…" : "Send invite"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ManageDialog({ workspaceId, member, groups, isOwner, onClose, onSaved }: { workspaceId: string; member: TeamMember; groups: AccountGroup[]; isOwner: boolean; onClose: () => void; onSaved: () => void }) {
  const { success, error: toastError } = useToast();
  const [role, setRole] = useState<RoleChoice>(member.role as RoleChoice);
  const [all, setAll] = useState(member.allGroups);
  const [ids, setIds] = useState<string[]>(member.groupIds);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const locked = member.role === "owner" || member.isCurrentUser;
  const adminLike = role === "admin" || member.role === "owner";

  async function save() {
    setSaving(true);
    try {
      await updateMember(workspaceId, member.id, {
        ...(isOwner && role !== member.role ? { role } : {}),
        ...(!adminLike ? { allGroups: all, groupIds: all ? [] : ids } : {}),
      });
      success("Member saved.");
      onSaved();
      onClose();
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{member.name}</DialogTitle>
            <DialogDescription>{member.email}</DialogDescription>
          </DialogHeader>
          {member.role === "owner" ? (
            <p className="type-body-r-s text-neutral-500">The owner can post to every account group and cannot be changed or removed.</p>
          ) : (
            <>
              <label className="flex flex-col gap-1.5 rounded-xl border border-neutral-300 bg-surface px-4 py-2.5 type-body-r-xs text-neutral-500">
                Role
                <NativeSelect value={role} disabled={!isOwner} onChange={(e) => setRole(e.target.value as RoleChoice)} className="border-0 bg-transparent type-body-m-s text-fg shadow-none">
                  {ROLE_CHOICES.map((r) => (
                    <NativeSelectOption key={r.id} value={r.id}>
                      {r.label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                {!isOwner && <span>Only the owner can change roles.</span>}
              </label>
              {adminLike ? <p className="type-body-r-xs text-neutral-500">An admin can post to every account group.</p> : <GroupPicker groups={groups} all={all} ids={ids} onAll={setAll} onIds={setIds} />}
            </>
          )}
          <DialogFooter className="sm:justify-between">
            {!locked ? (
              <Button variant="destructive-outline" onClick={() => setRemoving(true)} disabled={saving}>
                Remove from workspace
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="ghost" onClick={onClose} disabled={saving}>
                Close
              </Button>
              {member.role !== "owner" && (
                <Button onClick={save} disabled={saving}>
                  {saving ? "Saving…" : "Save"}
                </Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title="Remove this member?"
        description={`${member.name} loses access to this workspace immediately.`}
        confirmLabel="Remove"
        pendingLabel="Removing…"
        tone="danger"
        onConfirm={async () => {
          try {
            await removeMember(workspaceId, member.id);
            success("Member removed.");
            onSaved();
            onClose();
          } catch (e) {
            toastError(errorText(e));
            throw e;
          }
        }}
      />
    </>
  );
}

function Person({ name, email, avatarUrl, you }: { name: string; email: string; avatarUrl: string | null; you?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar className="size-10">
        {avatarUrl && <AvatarImage src={avatarUrl} alt="" />}
        <AvatarFallback className="bg-brand-500 type-body-sb-xs text-accent-fg">{initialsOf(name || email)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <p className="truncate type-body-sb-s text-fg">
          {name}
          {you && " (you)"}
        </p>
        <p className="truncate type-body-r-xs text-neutral-500">{email}</p>
      </div>
    </div>
  );
}

/** People, their role and the account groups they may post to; the invites that are still open; what each role does. */
export function TeamTab({ workspaceId, team, groups, isAdmin, isOwner, approvalRequired, onApprovalChanged, reload }: Props) {
  const { success, error: toastError } = useToast();
  const [inviting, setInviting] = useState(false);
  const [managing, setManaging] = useState<TeamMember | null>(null);
  const [cancelling, setCancelling] = useState<TeamInvite | null>(null);
  const [busyInvite, setBusyInvite] = useState<string | null>(null);
  const [approval, setApproval] = useState(approvalRequired);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const counts = teamCounts(team);
  const noSeat = team.seats !== null && team.seats.available === 0;

  async function resend(i: TeamInvite) {
    setBusyInvite(i.id);
    try {
      await resendInvite(workspaceId, i.id);
      success(`Invite sent again to ${i.email}.`);
      reload();
    } catch (e) {
      toastError(errorText(e));
    } finally {
      setBusyInvite(null);
    }
  }

  async function changeApproval(next: boolean) {
    setApproval(next);
    setApprovalBusy(true);
    try {
      await setApprovalRequired(workspaceId, next);
      onApprovalChanged();
      success(next ? "Design review is on." : "Design review is off.");
    } catch (e) {
      setApproval(!next);
      toastError(errorText(e));
    } finally {
      setApprovalBusy(false);
    }
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <DesignStat value={counts.members} label="Members" />
        <DesignStat value={counts.admins} label="Admin" />
        <DesignStat value={counts.invites} label="Pending invite" />
        {/* with no seat limit (billing off) the card shows the Marketing people instead of a seat count that means nothing */}
        {counts.seats === null ? (
          <DesignStat value={team.members.filter((m) => m.role === "member").length} label="Marketing" />
        ) : (
          <DesignStat value={counts.seats} label={counts.seats === 1 ? "Seat available" : "Seats available"} tone={noSeat ? "bad" : undefined} />
        )}
      </div>

      <section aria-labelledby="members-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="members-heading" className="type-head-sb-5 text-brand-800">
            Team members · {team.members.length}
          </h2>
          {isAdmin && (
            <Button onClick={() => setInviting(true)} disabled={noSeat} title={noSeat ? "Your plan has no free seat. Upgrade it to invite more people." : undefined}>
              <PlusIcon /> Invite member
            </Button>
          )}
        </div>
        <Card className="p-2 sm:p-3">
          <div className="overflow-x-auto">
            <Table aria-label="Team members" className="min-w-190 type-body-r-xs">
              <TableHeader className="[&_tr]:border-0">
                <TableRow className="hover:bg-transparent">
                  {["Member", "Role", "Team", "Account groups", "Status", ""].map((h, i) => (
                    <TableHead key={i} className="h-9 type-body-r-xs text-neutral-500">
                      {h}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {team.members.map((m) => (
                  <TableRow key={m.id} className="border-0 align-middle hover:bg-transparent">
                    <TableCell className="py-3">
                      <Person name={m.name} email={m.email} avatarUrl={m.avatarUrl} you={m.isCurrentUser} />
                    </TableCell>
                    <TableCell className="py-3">{roleLabel(m.role)}</TableCell>
                    <TableCell className="py-3">{m.team}</TableCell>
                    <TableCell className="max-w-56 py-3 whitespace-normal">{groupsCell(m, groups)}</TableCell>
                    <TableCell className="py-3">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-green-600/10 px-2.5 py-0.5 type-body-sb-xxs text-green-700">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-green-600" />
                        Active
                      </span>
                    </TableCell>
                    <TableCell className="py-3 text-right">
                      {isAdmin && (
                        <Button variant="secondary" className="border-neutral-500 text-neutral-600" onClick={() => setManaging(m)} aria-label={`Manage ${m.name}`}>
                          Manage
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
                {team.invites.map((i) => (
                  <TableRow key={i.id} className="border-0 align-middle hover:bg-transparent">
                    <TableCell className="py-3">
                      <Person name={i.email} email={invitedLine(i.createdAt)} avatarUrl={null} />
                    </TableCell>
                    <TableCell className="py-3">{roleLabel(i.role)}</TableCell>
                    <TableCell className="py-3">{i.team}</TableCell>
                    <TableCell className="max-w-56 py-3 whitespace-normal">{groupsCell(i, groups)}</TableCell>
                    <TableCell className="py-3">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-100 px-2.5 py-0.5 type-body-sb-xxs text-brand-800">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-brand-600" />
                        Invited
                      </span>
                    </TableCell>
                    <TableCell className="py-3 text-right">
                      {isAdmin && (
                        <div className="flex justify-end gap-2">
                          <Button variant="secondary" className="border-neutral-500 text-neutral-600" disabled={busyInvite === i.id} onClick={() => resend(i)} aria-label={`Resend invite to ${i.email}`}>
                            {busyInvite === i.id ? "Sending…" : "Resend"}
                          </Button>
                          <Button variant="ghost" className="text-red-600 hover:text-red-600" onClick={() => setCancelling(i)} aria-label={`Cancel invite to ${i.email}`}>
                            Cancel
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Card>
      </section>

      <div className="grid gap-3 md:grid-cols-3">
        {ROLE_NOTES.map((r) => (
          <Card key={r.role} className="gap-1 p-5">
            <h3 className="type-body-sb-m text-fg">{r.role}</h3>
            <p className="type-body-r-xs text-neutral-500">{r.text}</p>
          </Card>
        ))}
      </div>

      {isAdmin && (
        <Card className="flex-row items-center justify-between gap-4 p-5">
          <div className="min-w-0">
            <h3 className="type-body-sb-m text-fg">Design review</h3>
            <p className="mt-0.5 max-w-3xl type-body-r-xs text-neutral-500">{APPROVAL_HELP}</p>
          </div>
          <Switch checked={approval} disabled={approvalBusy} onCheckedChange={changeApproval} aria-label="Require approval for Marketing's posts" />
        </Card>
      )}

      <WorkspaceDangerZone />

      {inviting && <InviteDialog workspaceId={workspaceId} groups={groups} onClose={() => setInviting(false)} onSent={reload} />}
      {managing && <ManageDialog workspaceId={workspaceId} member={managing} groups={groups} isOwner={isOwner} onClose={() => setManaging(null)} onSaved={reload} />}
      <ConfirmDialog
        open={cancelling !== null}
        onOpenChange={(open) => !open && setCancelling(null)}
        title="Cancel this invite?"
        description={cancelling ? `The link sent to ${cancelling.email} stops working.` : undefined}
        confirmLabel="Cancel invite"
        pendingLabel="Cancelling…"
        tone="danger"
        onConfirm={async () => {
          if (!cancelling) return;
          try {
            await cancelInvite(workspaceId, cancelling.id);
            success("Invite cancelled.");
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
