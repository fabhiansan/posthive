"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { FormField } from "@/components/FormField";
import { PasswordInput } from "@/components/PasswordInput";
import { Input } from "@/components/ui/input";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  email: string;
  /** The workspaces this person owns: they are deleted with the account. */
  owned: string[];
  /** An account with a password confirms with it; one without (a social sign-in) types its email. */
  hasPassword: boolean;
  /** Deletes the account. It shows its own error and throws, so this dialog stays open. */
  onDelete: (proof: string) => Promise<void>;
};

/** Delete the account for good: asks for the password, or for the email when there is no password. */
export function DeleteAccountDialog({ open, onOpenChange, email, owned, hasPassword, onDelete }: Props) {
  const [proof, setProof] = useState("");

  const ready = hasPassword ? proof !== "" : proof === email;

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setProof("");
        onOpenChange(next);
      }}
      title="Delete your account?"
      description={
        owned.length > 0
          ? `Deleting your account happens immediately and can't be undone. Your profile and sign-in are removed, and so are the workspaces you own, for all members, with everything in them: ${owned.join(", ")}. Cancel a paid plan in Billing first: there are no refunds after deletion.`
          : "Deleting your account happens immediately and can't be undone. Your profile and sign-in are removed."
      }
      confirmLabel="Delete forever"
      pendingLabel="Deleting…"
      confirmDisabled={!ready}
      onConfirm={() => onDelete(proof)}
    >
      <div className="type-body-r-xs text-neutral-600">
        <p className="type-body-m-xs text-fg">In workspaces owned by someone else</p>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>Your posts, the social accounts you connected and your templates go to the workspace owner if there is one, so the team keeps publishing; otherwise they are deleted.</li>
          <li>Your design submissions and review decisions stay, shown as &quot;Former team member&quot;.</li>
          <li>Personal notes and review comments you wrote are deleted where they can be tied to your account; older design-request history without an account id may keep a name or note.</li>
          <li>Workspace designs, documents and image files stay with the workspace.</li>
        </ul>
        <p className="mt-2">Your personal Canvas drafts that were never submitted, feedback, unused uploads, pending invites, password reset requests and sign-in requests in progress are removed.</p>
      </div>
      <FormField label={hasPassword ? "Your password" : `Type ${email} to confirm`}>
        {(c) =>
          hasPassword ? (
            <PasswordInput {...c} autoComplete="current-password" value={proof} onChange={(e) => setProof(e.target.value)} autoFocus />
          ) : (
            <Input {...c} type="email" autoComplete="off" value={proof} onChange={(e) => setProof(e.target.value)} placeholder={email} autoFocus />
          )
        }
      </FormField>
    </ConfirmDialog>
  );
}
