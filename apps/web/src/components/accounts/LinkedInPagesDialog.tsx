"use client";

// LinkedIn Company Pages: when the person manages more than one Page, the API's callback comes back with `?linkedin_pick=<id>`
// and this dialog asks which Pages to connect. The pick lives on the server for 10 minutes and holds the token; the page only
// ever sees the Pages' names and logos (GET /auth/linkedin/org/pages).
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AccountAvatar } from "@/components/AccountAvatar";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiFetch } from "@/lib/api";

export interface LinkedInPageChoice {
  id: string;
  name: string;
  logoUrl: string | null;
}

/** Picks already opened in this tab: a re-render or a second mount (Strict Mode) never asks twice. */
const openedPicks = new Set<string>();

/** Reads `?linkedin_pick=` once, cleans the address, and loads the Pages to choose from. */
export function useLinkedInPick(cleanPath: string) {
  const searchParams = useSearchParams();
  const { error: toastError } = useToast();
  const pick = searchParams.get("linkedin_pick");
  const [state, setState] = useState<null | { pick: string; pages: LinkedInPageChoice[] }>(null);

  useEffect(() => {
    if (!pick) return;
    window.history.replaceState({}, "", cleanPath);
    if (openedPicks.has(pick)) return;
    openedPicks.add(pick);
    apiFetch<{ pages: LinkedInPageChoice[] }>(`/auth/linkedin/org/pages?pick=${encodeURIComponent(pick)}`)
      .then((data) => setState({ pick, pages: data.pages }))
      .catch((e) => toastError(e instanceof Error ? e.message : "Couldn't load your LinkedIn Pages."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick]);

  return { linkedinPick: state, closeLinkedInPick: () => setState(null) };
}

export function LinkedInPagesDialog({ pick, pages, onClose, onConnected }: { pick: string; pages: LinkedInPageChoice[]; onClose: () => void; onConnected: () => void }) {
  const { success } = useToast();
  const [chosen, setChosen] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: string, on: boolean) => setChosen((c) => (on ? [...c, id] : c.filter((x) => x !== id)));

  async function connect() {
    setSaving(true);
    setError(null);
    try {
      const { connected } = await apiFetch<{ connected: number }>("/auth/linkedin/org/pages", { method: "POST", body: JSON.stringify({ pick, pageIds: chosen }) });
      success(`${connected} LinkedIn ${connected === 1 ? "Page" : "Pages"} connected.`);
      window.dispatchEvent(new CustomEvent("ph:account-connected"));
      onConnected();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't connect the LinkedIn Pages.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Choose LinkedIn Pages</DialogTitle>
          <DialogDescription>You manage more than one Page. Posts go out as the Pages you connect.</DialogDescription>
        </DialogHeader>
        <ul aria-label="LinkedIn Pages" className="flex max-h-80 flex-col gap-2 overflow-y-auto">
          {pages.map((p) => {
            const id = `li-page-${p.id}`;
            return (
              <li key={p.id}>
                <label htmlFor={id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 hover:bg-neutral-50">
                  <Checkbox id={id} checked={chosen.includes(p.id)} disabled={saving} onCheckedChange={(v) => toggle(p.id, v === true)} />
                  <AccountAvatar platform="linkedin" avatarUrl={p.logoUrl} name={p.name} />
                  <span className="min-w-0 flex-1 truncate type-body-sb-s text-fg">{p.name}</span>
                </label>
              </li>
            );
          })}
        </ul>
        {error && <p role="alert" className="type-body-r-xs text-red-600">{error}</p>}
        <DialogFooter>
          <Button variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button disabled={saving || chosen.length === 0} onClick={() => void connect()}>
            {saving ? "Connecting…" : chosen.length > 0 ? `Connect selected (${chosen.length})` : "Connect selected"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
