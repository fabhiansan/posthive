"use client";

// The connect dialogs of the Platform tab: the platforms that connect with a password, a token or an instance instead of a plain
// OAuth trip. Moved as they were from the old Accounts page.
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useToast } from "@/components/Toast";
import { apiFetch } from "@/lib/api";

import { PasswordInput } from "@/components/PasswordInput";
import { PlatformIcon } from "@/components/PlatformIcon";

import { useCapabilities } from "@/lib/capabilities";
import { LINKEDIN_AUTH_URL, LINKEDIN_PAGES_AUTH_URL, MASTODON_AUTH_URL, PIXELFED_AUTH_URL, type ConnectDialog } from "@/lib/platform-connect";

// ── Bluesky connect dialog ────────────────────────────────────────────────────
export function BlueskyDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [handle, setHandle] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setConnecting(true); setError(null);
    try {
      await apiFetch("/accounts/bluesky", {
        method: "POST",
        body: JSON.stringify({ handle: handle.replace(/^@/, ""), appPassword }),
      });
      onConnected();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md p-6 shadow-2xl">

        {/* Header */}
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center">
              <PlatformIcon platform="bluesky" size={18} />
            </div>
            <div>
              <p className="type-body-sb-s text-fg">Connect Bluesky</p>
              <p className="type-body-r-xs text-muted">App password · no OAuth needed</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-neutral-100 hover:text-fg">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <input
            placeholder="Handle — e.g. you.bsky.social"
            value={handle} onChange={(e) => setHandle(e.target.value)}
            required autoFocus
            className="field" />
          <div>
            <PasswordInput
              autoComplete="off"
              aria-label="App password"
              placeholder="App password"
              value={appPassword} onChange={(e) => setAppPassword(e.target.value)}
              required />
            <p className="type-body-r-xs mt-1.5 text-muted">
              bsky.app → Settings → App Passwords → Add App Password
            </p>
          </div>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 type-body-r-xs text-red-600">
              {error}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose}
              className="btn-secondary flex-1">
              Cancel
            </button>
            <button type="submit" disabled={connecting}
              className="btn-primary flex-1">
              {connecting ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Telegram connect dialog ───────────────────────────────────────────────────
export function TelegramDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setConnecting(true); setError(null);
    try {
      await apiFetch("/auth/telegram", {
        method: "POST",
        body: JSON.stringify({ botToken: botToken.trim(), chatId: chatId.trim() }),
      });
      onConnected();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md p-6 shadow-2xl">

        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center">
              <PlatformIcon platform="telegram" size={18} />
            </div>
            <div>
              <p className="type-body-sb-s text-fg">Connect Telegram Channel</p>
              <p className="type-body-r-xs text-muted">Bot token · no OAuth needed</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-neutral-100 hover:text-fg">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <input
              placeholder="Bot token — e.g. 123456789:ABC-DEF..."
              value={botToken} onChange={(e) => setBotToken(e.target.value)}
              required autoFocus
              className="field" />
            <p className="type-body-r-xs mt-1.5 text-muted">
              Create a bot via @BotFather on Telegram, then add it as admin to your channel
            </p>
          </div>
          <div>
            <input
              placeholder="Channel — e.g. @mychannel or -100123456789"
              value={chatId} onChange={(e) => setChatId(e.target.value)}
              required
              className="field" />
            <p className="type-body-r-xs mt-1.5 text-muted">
              Use the channel username (@mychannel) or numeric chat ID
            </p>
          </div>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 type-body-r-xs text-red-600">
              {error}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose}
              className="btn-secondary flex-1">
              Cancel
            </button>
            <button type="submit" disabled={connecting}
              className="btn-primary flex-1">
              {connecting ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Lemmy connect dialog ──────────────────────────────────────────────────────
export function LemmyDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [instanceUrl, setInstanceUrl] = useState("https://lemmy.world");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [community, setCommunity] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setConnecting(true); setError(null);
    try {
      await apiFetch("/auth/lemmy", {
        method: "POST",
        body: JSON.stringify({ instanceUrl: instanceUrl.trim(), username: username.trim(), password: password.trim(), community: community.trim() }),
      });
      onConnected();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md p-6 shadow-2xl">

        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center">
              <PlatformIcon platform="lemmy" size={18} />
            </div>
            <div>
              <p className="type-body-sb-s text-fg">Connect Lemmy</p>
              <p className="type-body-r-xs text-muted">Username + password · any instance</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-neutral-100 hover:text-fg">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="mb-1.5 block type-body-m-xs text-muted">Instance URL</label>
            <input
              placeholder="https://lemmy.world"
              value={instanceUrl} onChange={(e) => setInstanceUrl(e.target.value)}
              required autoFocus
              className="field" />
            <p className="type-body-r-xs mt-1.5 text-neutral-500">Any Lemmy instance - lemmy.world, lemmy.ml, beehaw.org, etc.</p>
          </div>
          <div>
            <label className="mb-1.5 block type-body-m-xs text-muted">Username</label>
            <input
              placeholder="your_username"
              value={username} onChange={(e) => setUsername(e.target.value)}
              required
              className="field" />
          </div>
          <div>
            <label htmlFor="lemmy-password" className="mb-1.5 block type-body-m-xs text-muted">Password</label>
            <PasswordInput
              id="lemmy-password"
              autoComplete="off"
              placeholder="your password"
              value={password} onChange={(e) => setPassword(e.target.value)}
              required />
          </div>
          <div>
            <label className="mb-1.5 block type-body-m-xs text-muted">Community to post to</label>
            <input
              placeholder="selfhosted@lemmy.world"
              value={community} onChange={(e) => setCommunity(e.target.value)}
              required
              className="field" />
            <p className="type-body-r-xs mt-1.5 text-muted">Format: communityname@instance.url</p>
          </div>

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 type-body-r-xs text-red-600">
              {error}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose}
              className="btn-secondary flex-1">
              Cancel
            </button>
            <button type="submit" disabled={connecting}
              className="btn-primary flex-1">
              {connecting ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── Pixelfed connect dialog ───────────────────────────────────────────────────
export function PixelfedDialog({ onClose }: { onClose: () => void }) {
  const [instance, setInstance] = useState("pixelfed.social");

  function connect() {
    const url = `${PIXELFED_AUTH_URL}?instance=${encodeURIComponent(instance.trim())}`;
    window.location.href = url;
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="card w-full max-w-sm p-6">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center">
              <PlatformIcon platform="pixelfed" size={18} />
            </div>
            <div>
              <p className="type-body-sb-s text-fg">Connect Pixelfed</p>
              <p className="type-body-r-xs text-muted">Any instance supported</p>
            </div>
          </div>
          <button onClick={onClose} className="type-body-r-l text-muted">✕</button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block type-body-m-xs text-muted">Your Pixelfed instance</label>
            <input
              value={instance}
              onChange={e => setInstance(e.target.value)}
              onKeyDown={e => e.key === "Enter" && instance.trim() && connect()}
              placeholder="pixelfed.social"
              autoFocus
              className="field"
            />
            <p className="type-body-r-xs mt-1.5 text-neutral-500">
              e.g. pixelfed.social · gram.social · pixelfed.au
            </p>
          </div>
          <button onClick={connect} disabled={!instance.trim()}
            className="btn-primary w-full">
            Connect
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Mastodon connect dialog ───────────────────────────────────────────────────
export function MastodonDialog({ onClose }: { onClose: () => void }) {
  const [instance, setInstance] = useState("mastodon.social");

  function connect() {
    const url = `${MASTODON_AUTH_URL}?instance=${encodeURIComponent(instance.trim())}`;
    window.location.href = url;
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md p-6 shadow-2xl">

        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center">
              <PlatformIcon platform="mastodon" size={18} />
            </div>
            <div>
              <p className="type-body-sb-s text-fg">Connect Mastodon</p>
              <p className="type-body-r-xs text-muted">Any instance supported</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-neutral-100 hover:text-fg">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block type-body-m-xs text-muted">Your Mastodon instance</label>
            <input
              value={instance}
              onChange={e => setInstance(e.target.value)}
              onKeyDown={e => e.key === "Enter" && instance.trim() && connect()}
              placeholder="mastodon.social"
              autoFocus
              className="field"
            />
            <p className="type-body-r-xs mt-1.5 text-neutral-500">
              e.g. mastodon.social · fosstodon.org · hachyderm.io
            </p>
          </div>

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose}
              className="btn-secondary flex-1">
              Cancel
            </button>
            <button onClick={connect} disabled={!instance.trim()}
              className="btn-primary flex-1">
              Continue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function NostrDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [nsec, setNsec] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generated, setGenerated] = useState<{ nsecBech32: string; npubBech32: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleGenerate() {
    setGenerating(true); setError(null);
    try {
      const data = await apiFetch("/accounts/nostr/generate", { method: "POST" }) as { nsecBech32: string; npubBech32: string };
      setGenerated(data);
      setNsec(data.nsecBech32);
    } catch (err) { setError(String(err)); }
    finally { setGenerating(false); }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setConnecting(true); setError(null);
    try {
      await apiFetch("/accounts/nostr", { method: "POST", body: JSON.stringify({ nsec: nsec.trim() }) });
      onConnected();
      onClose();
    } catch (err) { setError(String(err)); }
    finally { setConnecting(false); }
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md p-6 shadow-2xl">

        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center">
              <PlatformIcon platform="nostr" size={18} />
            </div>
            <div>
              <p className="type-body-sb-s text-fg">Connect Nostr</p>
              <p className="type-body-r-xs text-muted">Keypair · no OAuth, no approval</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-muted transition-colors hover:bg-neutral-100 hover:text-fg">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="mb-1.5 block type-body-m-xs text-muted">Private key (nsec)</label>
            <input
              placeholder="nsec1… or 64-char hex"
              value={nsec} onChange={(e) => setNsec(e.target.value)}
              required autoFocus
              className="field font-mono" />
            <p className="type-body-r-xs mt-1.5 text-neutral-500">
              Stored encrypted. Never shared or logged.
            </p>
          </div>

          {generated && (
            <div className="rounded-xl p-3 space-y-1 border border-green-200 bg-green-50">
              <p className="type-body-sb-xs text-green-700">Keypair generated — save your nsec!</p>
              <p className="type-mono-r-xs break-all text-muted">npub: {generated.npubBech32}</p>
              <p className="type-body-r-xs mt-1 text-muted">Copy your nsec above and store it somewhere safe before connecting.</p>
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 type-body-r-xs text-red-600">
              {error}
            </p>
          )}

          <button type="button" onClick={handleGenerate} disabled={generating}
            className="btn-secondary w-full type-body-sb-xs text-muted">
            {generating ? "Generating…" : "Generate a new keypair for me"}
          </button>

          <div className="flex gap-2 pt-1">
            <button type="button" onClick={onClose}
              className="btn-secondary flex-1">
              Cancel
            </button>
            <button type="submit" disabled={connecting || !nsec.trim()}
              className="btn-primary flex-1">
              {connecting ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** The dialog named by `open` (none when null); `onConnected` runs after an account was connected here, so the list can be asked again. */
export function ConnectDialogs({ open, onClose, onConnected }: { open: ConnectDialog | null; onClose: () => void; onConnected: (platform: string) => void }) {
  if (open === "linkedin") return <LinkedInConnectDialog onClose={onClose} />;
  if (open === "bluesky") return <BlueskyDialog onClose={onClose} onConnected={() => onConnected("bluesky")} />;
  if (open === "telegram") return <TelegramDialog onClose={onClose} onConnected={() => onConnected("telegram")} />;
  if (open === "lemmy") return <LemmyDialog onClose={onClose} onConnected={() => onConnected("lemmy")} />;
  if (open === "nostr") return <NostrDialog onClose={onClose} onConnected={() => onConnected("nostr")} />;
  if (open === "mastodon") return <MastodonDialog onClose={onClose} />;
  if (open === "pixelfed") return <PixelfedDialog onClose={onClose} />;
  return null;
}

// ── Discord: pick the channel after the bot was added ───────────────────────────
export function DiscordChannelDialog({
  guildId,
  guildName,
  channels,
  onClose,
  onConnected,
}: {
  guildId: string;
  guildName: string;
  channels: { id: string; name: string }[];
  onClose: () => void;
  onConnected: () => void;
}) {
  const { success, error: toastError } = useToast();
  const [channelId, setChannelId] = useState("");
  const [connecting, setConnecting] = useState(false);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    const channel = channels.find((c) => c.id === channelId);
    if (!channel) return;
    setConnecting(true);
    try {
      await apiFetch("/auth/discord/connect", {
        method: "POST",
        body: JSON.stringify({ guildId, guildName, channelId: channel.id, channelName: channel.name }),
      });
      success(`Discord #${channel.name} connected!`);
      onConnected();
      onClose();
    } catch (err) {
      toastError(String(err));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" onMouseDown={(e) => e.stopPropagation()}>
      <div className="card w-full max-w-sm p-6">
        <div className="mb-4 flex items-center gap-2">
          <PlatformIcon platform="discord" size={20} />
          <h2 className="type-body-sb-m text-fg">Pick a channel</h2>
        </div>
        <p className="mb-4 type-body-r-s text-muted">
          Bot added to <span className="text-fg">{guildName}</span>. Choose which channel to post to.
        </p>
        <form onSubmit={connect} className="space-y-4">
          <select value={channelId} onChange={(e) => setChannelId(e.target.value)} required className="field">
            <option value="">Select a channel…</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                #{c.name}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <button type="submit" disabled={!channelId || connecting} className="w-full rounded-xl bg-[#5865F2] py-2.5 type-body-sb-s text-white disabled:opacity-50">
              {connecting ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// Module-level sets persist across re-mounts: they stop a toast or a dialog from showing twice when the person navigates away and back.
const handledDiscordGuilds = new Set<string>();
const shownConnectedToasts = new Set<string>();

const FRIENDLY_ERRORS: Record<string, string> = {
  instagram_personal_account: "Instagram personal accounts are not supported. Go to Instagram → Settings → Account → Switch to Professional Account (Creator or Business), then try again.",
  token_exchange_failed: "Connection failed. Please try again.",
  "User is not an Instagram Business Account": "Instagram requires a Creator or Professional account. Go to Instagram → Settings → Account → Switch to Professional Account, then try again.",
  "Invalid OAuth access token": "Connection expired or was revoked. Please try connecting again.",
  linkedin_not_configured: "LinkedIn is not set up on this server yet. Ask the person who runs Lilt to add the LinkedIn app.",
  linkedin_pages_not_configured: "LinkedIn Pages are not set up on this server yet. Ask the person who runs Lilt to add the LinkedIn Pages app.",
  no_linkedin_pages: "You do not have an approved role on any LinkedIn Company Page. Ask a Page Super admin to give you the ADMINISTRATOR role, then try again.",
  linkedin_pages_failed: "LinkedIn did not give us your Pages. Please try again in a moment.",
  linkedin_pages_scope_unauthorized: "LinkedIn did not allow the Company Page permissions. Reconnect the LinkedIn Page app and accept every permission it asks for. If it still fails, ask the person who runs Lilt to check the app's Community Management API product and scopes.",
  linkedin_pages_product_access: "The LinkedIn Page app does not have the Community Management API product enabled. Ask the person who runs Lilt to add that product in the LinkedIn developer portal, then try again.",
  linkedin_pages_admin_role: "You need the ADMINISTRATOR role on a LinkedIn Company Page to connect it. Ask a Page Super admin to give you the ADMINISTRATOR role, then try again.",
  linkedin_pages_tier_restricted: "LinkedIn's Community Management API Development Tier does not include this request. Ask the person who runs Lilt to request higher API access in the LinkedIn developer portal, then try again later.",
  linkedin_pages_rate_limited: "LinkedIn is limiting how many requests this app can make right now. Wait a little while (Development Tier limits reset at midnight UTC), then try again.",
  linkedin_pages_reconnect: "Your LinkedIn Page connection has expired or is missing permissions. Try connecting the Company Page again.",
};

/** The words for an OAuth error the API sent back in `?error=`. */
export function oauthErrorText(raw: string): string {
  return (
    FRIENDLY_ERRORS[raw] ??
    (raw.toLowerCase().includes("business") || raw.toLowerCase().includes("professional") || raw.toLowerCase().includes("creator") ? `Instagram requires a Creator or Professional account. ${raw}` : raw)
  );
}

/**
 * What the API's OAuth callbacks send back in the address: `?connected=<platform>`, `?error=<text>`, and for Discord the guild to pick a
 * channel in. Shows the toast once, tells the page to ask for its accounts again, and cleans the address. For Discord it returns the
 * guild and its channels, so the page can show the channel dialog.
 */
export function useOAuthReturn({ onConnected, cleanPath = "/settings?tab=platform" }: { onConnected: () => void; cleanPath?: string }) {
  const { success, error: toastError } = useToast();
  const searchParams = useSearchParams();
  const [discord, setDiscord] = useState<null | { guildId: string; guildName: string; channels: { id: string; name: string }[] }>(null);

  const connected = searchParams.get("connected");
  const error = searchParams.get("error");
  const guildId = searchParams.get("discord_guild_id");
  const guildName = searchParams.get("discord_guild_name") ?? "";

  useEffect(() => {
    if (connected && !shownConnectedToasts.has(connected)) {
      shownConnectedToasts.add(connected);
      success(`${connected.charAt(0).toUpperCase() + connected.slice(1)} connected successfully!`);
      window.dispatchEvent(new CustomEvent("ph:account-connected"));
      onConnected();
      window.history.replaceState({}, "", cleanPath);
    }
    if (error) {
      toastError(oauthErrorText(decodeURIComponent(error)));
      window.history.replaceState({}, "", cleanPath);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!guildId) return;
    window.history.replaceState({}, "", cleanPath); // always clear the address bar at once
    if (handledDiscordGuilds.has(guildId)) return;
    handledDiscordGuilds.add(guildId);
    apiFetch<{ channels: { id: string; name: string }[] }>(`/auth/discord/channels?guild_id=${guildId}`)
      .then((data) => setDiscord({ guildId, guildName, channels: data.channels }))
      .catch(() => toastError("Failed to load Discord channels"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { discord, closeDiscord: () => setDiscord(null) };
}

// ── Threads: connect with an access token ────────────────────────────────────────
/** For when the Meta sign-in cannot be used: paste a token from the Meta developer dashboard (POST /auth/threads/manual). */
export function ThreadsTokenDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const { success, error: toastError } = useToast();
  const [token, setToken] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setConnecting(true);
    setError(null);
    try {
      await apiFetch("/auth/threads/manual", { method: "POST", body: JSON.stringify({ accessToken: token.trim() }) });
      success("Threads account connected!");
      onConnected();
      onClose();
    } catch (err) {
      setError(String(err));
      toastError(String(err));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card w-full max-w-sm p-6">
        <div className="mb-3 flex items-center gap-2">
          <PlatformIcon platform="threads" size={20} />
          <h2 className="type-body-sb-m text-fg">Connect Threads with a token</h2>
        </div>
        <p className="mb-4 type-body-r-s text-muted">Get a token from the Meta developer dashboard → Use cases → Customize → User Token Generator.</p>
        <form onSubmit={connect} className="space-y-3">
          <PasswordInput autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Paste Threads access token" required />
          {error && <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 type-body-r-xs text-red-600">{error}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="btn-secondary flex-1">Cancel</button>
            <button type="submit" disabled={connecting || !token.trim()} className="btn-primary flex-1">{connecting ? "Connecting…" : "Connect via token"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── LinkedIn: a personal profile or a Company Page (two apps, each may be missing on this server) ──
export function LinkedInConnectDialog({ onClose, from }: { onClose: () => void; from?: "onboarding" }) {
  const caps = useCapabilities();
  const qs = from ? `?from=${from}` : "";
  const options = [
    { key: "personal", title: "Personal profile", sub: "Post as yourself", url: `${LINKEDIN_AUTH_URL}${qs}`, ready: caps.linkedinPersonal },
    { key: "pages", title: "Company Page", sub: "Post as a Page you manage", url: `${LINKEDIN_PAGES_AUTH_URL}${qs}`, ready: caps.linkedinPages },
  ];
  return (
    <div className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="card w-full max-w-md p-6 shadow-2xl">
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl flex items-center justify-center">
              <PlatformIcon platform="linkedin" size={18} />
            </div>
            <p className="type-body-sb-s text-fg">Connect LinkedIn</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted transition-colors hover:bg-neutral-100 hover:text-fg">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="flex flex-col gap-2.5">
          {options.map((o) =>
            o.ready ? (
              <a key={o.key} href={o.url} className="card flex flex-col rounded-xl p-3.5 transition-all hover:border-neutral-300">
                <span className="type-body-sb-s text-fg">{o.title}</span>
                <span className="type-body-r-xs text-muted">{o.sub}</span>
              </a>
            ) : (
              <div key={o.key} aria-disabled="true" className="card flex flex-col rounded-xl bg-bg p-3.5 opacity-60">
                <span className="type-body-sb-s text-fg">{o.title}</span>
                <span className="type-body-r-xs text-muted">Not set up on this server yet</span>
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
