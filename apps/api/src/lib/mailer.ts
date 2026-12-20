import { Resend } from "resend";
import { RESET_LINK_TTL_MIN } from "./auth/passwordPolicy.js";
import { CODE_TTL_MIN } from "./auth/emailCode.js";
import { platformName } from "./publishError.js";

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM = process.env.EMAIL_FROM ?? "Lilt <noreply@posthive.co>";
const APP_URL = (process.env.WEB_URL ?? "https://marketing.playmates.dev").replace(/\/+$/, "");

// The logo is served by the web app itself (apps/web/public): a fixed address on another domain answered 404, so mail showed no logo
const LOGO = `${APP_URL}/lilt-icon.png`;
/** The footer link to the app, on the address it really runs on. */
const SITE_LINK = `<a href="${APP_URL}" style="color:#555;">${APP_URL.replace(/^https?:\/\//, "")}</a>`;

function emailShell(topbarColor: string, body: string, footerText: string): string {
  return `
<div style="font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;max-width:500px;margin:0 auto;background:#0a0a0a;border-radius:10px;overflow:hidden;border:1px solid #1e1e1e;">
  <div style="height:3px;background:${topbarColor};"></div>
  <div style="padding:20px 28px 18px;border-bottom:1px solid #242424;">
    <img src="${LOGO}" alt="Lilt" style="height:28px;width:auto;display:block;">
  </div>
  <div style="padding:28px 28px 24px;">
    ${body}
  </div>
  <div style="padding:16px 28px;border-top:1px solid #242424;">
    <p style="font-size:11px;color:#444;line-height:1.65;margin:0;">${footerText}</p>
  </div>
</div>
  `.trim();
}

function eyebrow(text: string, color = "#FFD43B"): string {
  return `<p style="font-size:10.5px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${color};margin:0 0 8px;">${text}</p>`;
}

function heading(text: string): string {
  return `<h1 style="font-size:20px;font-weight:700;color:#ededed;line-height:1.3;letter-spacing:-0.02em;margin:0 0 12px;">${text}</h1>`;
}

function bodyText(text: string, extra = ""): string {
  return `<p style="font-size:13.5px;line-height:1.7;color:#7a7a7a;margin:0 0 14px;${extra}">${text}</p>`;
}

function ctaButton(href: string, label: string, bg = "#ffffff", fg = "#0a0a0a"): string {
  return `<a href="${href}" style="display:inline-block;background:${bg};color:${fg};font-size:13px;font-weight:700;padding:11px 22px;border-radius:7px;text-decoration:none;letter-spacing:-0.01em;margin-top:10px;">${label}</a>`;
}

function divider(): string {
  return `<div style="height:1px;background:#242424;margin:22px 0;"></div>`;
}

function infoBox(content: string): string {
  return `<div style="background:#141414;border:1px solid #242424;border-radius:7px;padding:14px 18px;margin-bottom:18px;">${content}</div>`;
}

/** `code` is the 6-digit code to type on the sign-up screen; the link verifies in one click. */
export async function sendVerificationEmail(to: string, verifyUrl: string, code?: string): Promise<void> {
  const codeBlock = code
    ? infoBox(`<p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 6px;">Your code</p><p style="font-size:30px;font-weight:700;letter-spacing:0.28em;color:#ededed;margin:0 0 6px;">${code}</p><p style="font-size:12px;color:#7a7a7a;margin:0;">Expires in ${CODE_TTL_MIN} minutes.</p>`)
    : infoBox(`<p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 5px;">Link expires in</p><p style="font-size:14px;font-weight:600;color:#ededed;margin:0;">24 hours</p>`);
  const body = `
    ${eyebrow("One step left")}
    ${heading("Verify your email address.")}
    ${bodyText(code
      ? "Thanks for signing up for Lilt. Enter this code on the sign-up screen to activate your account and unlock your 14-day free trial."
      : "Thanks for signing up for Lilt. Confirm your email to activate your account and unlock your 14-day free trial.")}
    ${codeBlock}
    ${bodyText(code ? "Or verify in one click. This link works for 24 hours." : "", "margin-bottom:6px;")}
    ${ctaButton(verifyUrl, "Verify email address")}
    ${divider()}
    ${bodyText(`If the button does not work, copy this URL into your browser:<br><span style="color:#555;font-size:12px;word-break:break-all;">${verifyUrl}</span>`, "font-size:12.5px;")}
  `;
  const html = emailShell(
    "linear-gradient(90deg,#FFD43B,#E6B800)",
    body,
    `If you did not create a Lilt account, ignore this email.<br>${SITE_LINK}`,
  );

  if (!resend) {
    console.log(`[mailer] Email verification for ${to}:${code ? `\ncode: ${code}` : ""}\nlink: ${verifyUrl}`);
    return;
  }
  await resend.emails.send({ from: FROM, to, subject: code ? `${code} is your Lilt verification code` : "Verify your Lilt email", html });
}

export async function sendPasswordResetEmail(to: string, resetUrl: string): Promise<void> {
  const body = `
    ${eyebrow("Security")}
    ${heading("Reset your password.")}
    ${bodyText(`We received a request to reset the password on your Lilt account. Use the button below. This link is valid for <strong style="color:#ededed;">${RESET_LINK_TTL_MIN} minutes</strong>.`)}
    ${ctaButton(resetUrl, "Set new password")}
    ${divider()}
    ${bodyText("Did not request this? Your account is safe. Someone may have typed your email by mistake. No action is needed.", "font-size:12.5px;")}
  `;
  const html = emailShell(
    "linear-gradient(90deg,#FFD43B,#E6B800)",
    body,
    `This link expires after ${RESET_LINK_TTL_MIN} minutes and can only be used once.<br>${SITE_LINK}`,
  );

  if (!resend) {
    console.log(`[mailer] Password reset link for ${to}:\n${resetUrl}`);
    return;
  }
  await resend.emails.send({ from: FROM, to, subject: "Reset your Lilt password", html });
}

export async function sendAccountExpiryEmail(
  to: string,
  platform: string,
  displayName: string,
  daysLeft: number,
): Promise<void> {
  const platformLabel = platform.charAt(0).toUpperCase() + platform.slice(1);
  const reconnectUrl = `${APP_URL}/accounts`;
  const plural = daysLeft === 1 ? "" : "s";

  const body = `
    <div style="display:inline-flex;align-items:center;gap:6px;background:#141414;border:1px solid #242424;border-radius:20px;padding:4px 12px 4px 8px;font-size:12px;font-weight:600;color:#ededed;margin-bottom:14px;">
      <div style="width:7px;height:7px;border-radius:50%;background:#1c93e3;"></div>
      ${platformLabel}
    </div>
    ${eyebrow("Action required", "#f59e0b")}
    ${heading(`Your ${platformLabel} connection expires soon.`)}
    <div style="display:flex;align-items:baseline;gap:7px;margin-bottom:18px;">
      <span style="font-size:48px;font-weight:800;color:#f59e0b;letter-spacing:-0.04em;line-height:1;">${daysLeft}</span>
      <span style="font-size:14px;color:#7a7a7a;">day${plural} left</span>
    </div>
    ${bodyText(`Your <strong style="color:#ededed;">${platformLabel}</strong> account <strong style="color:#ededed;">${displayName}</strong> is connected to Lilt, but its access token expires in ${daysLeft} day${plural}. ${platformLabel} does not support automatic renewal. Reconnect now to keep your scheduled posts working.`)}
    ${ctaButton(reconnectUrl, `Reconnect ${platformLabel}`, "#f59e0b", "#0a0a0a")}
    ${divider()}
    ${bodyText(`Go to <strong style="color:#ededed;">Accounts</strong> in Lilt, disconnect ${platformLabel}, then reconnect to generate a fresh token.`, "font-size:12.5px;")}
  `;
  const html = emailShell(
    "#f59e0b",
    body,
    `Posts scheduled past the expiry date will fail if the account is not reconnected.<br>${SITE_LINK}`,
  );

  if (!resend) {
    console.log(`[mailer] Account expiry warning for ${to}: ${platformLabel} (${displayName}) expires in ${daysLeft}d`);
    return;
  }
  await resend.emails.send({
    from: FROM,
    to,
    subject: `Action needed: reconnect your ${platformLabel} account before it expires`,
    html,
  });
}

export async function sendWelcomeEmail(to: string, name: string): Promise<void> {
  const body = `
    ${eyebrow("You are in")}
    ${heading(`Welcome, ${name}. Your 14-day trial starts now.`)}
    ${bodyText("Schedule posts to multiple platforms from one place. Connect your first social account to get started.")}
    ${bodyText("<strong style=\"color:#ededed;\">LinkedIn and Instagram</strong> are ready to connect. Your trial includes everything, no credit card required.")}
    ${ctaButton(`${APP_URL}/accounts`, "Connect your first account")}
    ${divider()}
    ${bodyText("Questions? Reply to this email. We read every one.", "font-size:12.5px;")}
  `;
  const html = emailShell(
    "linear-gradient(90deg,#FFD43B,#E6B800)",
    body,
    `You received this because you created a Lilt account.<br>${SITE_LINK}`,
  );

  if (!resend) {
    console.log(`[mailer] Welcome email for ${to}`);
    return;
  }
  await resend.emails.send({ from: FROM, to, subject: "Welcome to Lilt", html });
}

export async function sendCleanupSummaryEmail(
  to: string,
  stats: { sessions: number; events: number; postJobs: number; oauthStates: number; emailVerifications: number },
): Promise<void> {
  const now = new Date().toUTCString();
  const rows = [
    ["Sessions deleted", stats.sessions],
    ["Events deleted", stats.events],
    ["PostJobs deleted", stats.postJobs],
    ["OAuth states cleared", stats.oauthStates],
    ["Email verifications cleared", stats.emailVerifications],
  ] as [string, number][];

  const tableRows = rows
    .map(
      ([label, count]) =>
        `<tr style="border-bottom:1px solid #242424;">
          <td style="padding:9px 0;color:#7a7a7a;font-size:13px;">${label}</td>
          <td style="padding:9px 0;text-align:right;font-variant-numeric:tabular-nums;font-weight:600;font-size:13px;color:${count === 0 ? "#555" : "#ededed"};">${count.toLocaleString()}</td>
        </tr>`,
    )
    .join("");

  const body = `
    <div style="display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;padding:3px 10px;border-radius:20px;background:rgba(34,197,94,0.1);color:#22c55e;border:1px solid rgba(34,197,94,0.2);margin-bottom:18px;">
      <div style="width:6px;height:6px;border-radius:50%;background:#22c55e;"></div>
      Completed
    </div>
    ${eyebrow("Daily cleanup", "#22c55e")}
    ${heading("DB cleanup ran successfully.")}
    ${bodyText(now, "margin-bottom:18px;")}
    ${infoBox(`<table style="width:100%;border-collapse:collapse;">${tableRows.replace(/border-bottom:1px solid #242424;/g, "border-bottom:1px solid #242424;")}</table>`)}
    ${bodyText("PostJobs will appear once the app is older than 90 days. Next cleanup runs at 03:00 UTC tomorrow.", "font-size:12.5px;")}
  `;
  const html = emailShell(
    "#22c55e",
    body,
    `Internal notification sent to ${to} only.<br>${SITE_LINK}`,
  );

  if (!resend) {
    console.log(`[mailer] Cleanup summary: ${JSON.stringify(stats)}`);
    return;
  }
  await resend.emails.send({ from: FROM, to, subject: "Lilt DB cleanup ran", html });
}

export async function sendDay3NudgeEmail(to: string, name: string): Promise<void> {
  const body = `
    ${eyebrow("Still here")}
    ${heading(`${name}, your accounts are not connected yet.`)}
    ${bodyText("You signed up 3 days ago but have not connected a social account. It takes under 2 minutes — connect one now and schedule your first post.")}
    ${bodyText("Lilt schedules posts to <strong style=\"color:#ededed;\">LinkedIn and Instagram</strong> from one place.")}
    ${ctaButton(`${APP_URL}/accounts`, "Connect an account")}
    ${divider()}
    ${bodyText("Hit a snag? Reply to this email and I will help you get set up.", "font-size:12.5px;")}
  `;
  const html = emailShell(
    "linear-gradient(90deg,#FFD43B,#E6B800)",
    body,
    `You received this because you signed up for Lilt.<br>${SITE_LINK}`,
  );
  if (!resend) { console.log(`[mailer] Day-3 nudge for ${to}`); return; }
  await resend.emails.send({ from: FROM, to, subject: "You have not connected an account yet", html });
}

export async function sendTrialExpiryEmail(to: string, name: string): Promise<void> {
  const body = `
    ${eyebrow("Trial ending", "#f59e0b")}
    ${heading(`${name}, your trial ends in 2 days.`)}
    ${bodyText("After your trial, scheduled posts will stop publishing. Upgrade now to keep everything running without interruption.")}
    ${infoBox(`
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #2a2a2a;">
            <p style="font-size:11px;font-weight:700;color:#7a7a7a;text-transform:uppercase;letter-spacing:0.06em;margin:0 0 2px;">Creator</p>
            <p style="font-size:13px;color:#ededed;margin:0;">₹550/mo · 5 accounts · 60 posts</p>
          </td>
        </tr>
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #2a2a2a;">
            <p style="font-size:11px;font-weight:700;color:#7a7a7a;text-transform:uppercase;letter-spacing:0.06em;margin:0 0 2px;">Pro</p>
            <p style="font-size:13px;color:#ededed;margin:0;">₹1,700/mo · 15 accounts · unlimited posts · API access</p>
          </td>
        </tr>
        <tr>
          <td style="padding:8px 0;">
            <p style="font-size:11px;font-weight:700;color:#7a7a7a;text-transform:uppercase;letter-spacing:0.06em;margin:0 0 2px;">Team</p>
            <p style="font-size:13px;color:#ededed;margin:0;">₹2,600/mo · 30 accounts · 5 seats · everything in Pro</p>
          </td>
        </tr>
      </table>
    `)}
    ${ctaButton(`${APP_URL}/billing`, "Upgrade now", "#f59e0b", "#0a0a0a")}
    ${divider()}
    ${bodyText("Questions about which plan is right for you? Reply here.", "font-size:12.5px;")}
  `;
  const html = emailShell(
    "#f59e0b",
    body,
    `You received this because your Lilt trial is ending.<br>${SITE_LINK}`,
  );
  if (!resend) { console.log(`[mailer] Trial expiry nudge for ${to}`); return; }
  await resend.emails.send({ from: FROM, to, subject: "Your Lilt trial ends in 2 days", html });
}

export async function sendDay7NudgeEmail(to: string, name: string): Promise<void> {
  const body = `
    ${eyebrow("Quick check-in")}
    ${heading(`${name}, you have not scheduled a post yet.`)}
    ${bodyText("You connected an account — great start. The next step is scheduling your first post. It takes under a minute.")}
    ${bodyText("Open the compose view, write something, pick your account and pick a time. Your post will go out automatically.")}
    ${ctaButton(`${APP_URL}/compose`, "Schedule your first post")}
    ${divider()}
    ${bodyText("Need help? Reply here and I will walk you through it.", "font-size:12.5px;")}
  `;
  const html = emailShell(
    "linear-gradient(90deg,#FFD43B,#E6B800)",
    body,
    `You received this because you signed up for Lilt.<br>${SITE_LINK}`,
  );
  if (!resend) { console.log(`[mailer] Day-7 nudge for ${to}`); return; }
  await resend.emails.send({ from: FROM, to, subject: "You have not scheduled a post yet", html });
}

export async function sendDay14WinbackEmail(to: string, name: string): Promise<void> {
  const body = `
    ${eyebrow("Your trial has ended", "#ef4444")}
    ${heading(`${name}, your Lilt trial expired.`)}
    ${bodyText("Your 14-day trial is over. Scheduled posts are paused until you upgrade. Pick a plan and everything resumes — no setup needed.")}
    ${infoBox(`
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #2a2a2a;">
            <p style="font-size:11px;font-weight:700;color:#7a7a7a;text-transform:uppercase;letter-spacing:0.06em;margin:0 0 2px;">Creator</p>
            <p style="font-size:13px;color:#ededed;margin:0;">₹550/mo · 5 accounts · 60 posts</p>
          </td>
        </tr>
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #2a2a2a;">
            <p style="font-size:11px;font-weight:700;color:#7a7a7a;text-transform:uppercase;letter-spacing:0.06em;margin:0 0 2px;">Pro</p>
            <p style="font-size:13px;color:#ededed;margin:0;">₹1,700/mo · 15 accounts · unlimited posts · API access</p>
          </td>
        </tr>
        <tr>
          <td style="padding:8px 0;">
            <p style="font-size:11px;font-weight:700;color:#7a7a7a;text-transform:uppercase;letter-spacing:0.06em;margin:0 0 2px;">Team</p>
            <p style="font-size:13px;color:#ededed;margin:0;">₹2,600/mo · 30 accounts · 5 seats · everything in Pro</p>
          </td>
        </tr>
      </table>
    `)}
    ${ctaButton(`${APP_URL}/billing`, "Upgrade and resume", "#ef4444", "#ffffff")}
    ${divider()}
    ${bodyText("Not ready to upgrade? Reply here and let me know what stopped you.", "font-size:12.5px;")}
  `;
  const html = emailShell(
    "#ef4444",
    body,
    `You received this because your Lilt trial expired.<br>${SITE_LINK}`,
  );
  if (!resend) { console.log(`[mailer] Day-14 winback for ${to}`); return; }
  await resend.emails.send({ from: FROM, to, subject: "Your Lilt trial has ended", html });
}


export async function sendWorkspaceInviteEmail(
  to: string,
  inviterName: string,
  workspaceName: string,
  role: string,
  acceptUrl: string,
): Promise<void> {
  const initial = inviterName.charAt(0).toUpperCase();
  const body = `
    <div style="width:34px;height:34px;border-radius:50%;background:linear-gradient(135deg,#FFD43B,#FFD43B);display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:#181401;margin-bottom:14px;">${initial}</div>
    ${eyebrow("Team invite")}
    ${heading(`${inviterName} invited you to join <span style="color:#FFD43B;">${workspaceName}</span> on Lilt.`)}
    ${bodyText(`You have been added as <strong style="color:#ededed;">${role}</strong> to the <strong style="color:#ededed;">${workspaceName}</strong> workspace. Accept to collaborate on scheduled posts and manage connected social accounts together.`)}
    ${infoBox(`
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:0;">
            <p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 5px;">Workspace</p>
            <p style="font-size:14px;font-weight:600;color:#ededed;margin:0;">${workspaceName}</p>
          </td>
          <td style="padding:0;text-align:right;">
            <p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 5px;">Your role</p>
            <p style="font-size:14px;font-weight:600;color:#ededed;margin:0;">${role}</p>
          </td>
        </tr>
      </table>
    `)}
    ${ctaButton(acceptUrl, "Accept invite", "#FFD43B", "#181401")}
    ${divider()}
    ${bodyText(`This invite expires in <strong style="color:#ededed;">7 days</strong>. If you do not have a Lilt account yet, you will be prompted to create one first.`, "font-size:12.5px;")}
  `;
  const html = emailShell(
    "linear-gradient(90deg,#FFD43B,#E6B800)",
    body,
    `If you were not expecting this invite, ignore this email.<br>${SITE_LINK}`,
  );

  if (!resend) {
    console.log(`[mailer] Workspace invite for ${to} to join "${workspaceName}":\n${acceptUrl}`);
    return;
  }
  await resend.emails.send({
    from: FROM,
    to,
    subject: `${inviterName} invited you to ${workspaceName} on Lilt`,
    html,
  });
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** One line per platform: "LinkedIn: <why>". The reason is text a platform or an adapter wrote, so it goes into the page escaped. */
export function failureReasonsHtml(failures: { platform: string; reason: string }[]): string {
  return failures
    .map((f) => `<strong style="color:#ededed;">${escapeHtml(platformName(f.platform))}:</strong> ${escapeHtml(f.reason)}`)
    .join("<br><br>");
}

/** `failures` says why each platform failed, in the plain sentence the drawer shows (lib/publishError.ts). */
export async function sendPostFailedEmail(
  to: string,
  platforms: string[],
  scheduledFor: Date,
  postJobId: string,
  failures: { platform: string; reason: string }[] = [],
): Promise<void> {
  const platformList = platforms.map(p => platformName(p)).join(", ");
  const reasons = failureReasonsHtml(failures);
  const scheduledStr = scheduledFor.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", hourCycle: "h23", timeZone: "Asia/Jakarta" }) + " WIB";
  const jobsUrl = `${APP_URL}/jobs`;

  const body = `
    ${eyebrow("Post failed", "#ef4444")}
    ${heading("A scheduled post failed to publish.")}
    ${bodyText(`One or more platforms failed when your post was scheduled for <strong style="color:#ededed;">${scheduledStr}</strong>.`)}
    ${infoBox(`
      <table style="width:100%;border-collapse:collapse;">
        <tr>
          <td style="padding:0;">
            <p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 5px;">Platforms</p>
            <p style="font-size:14px;font-weight:600;color:#ededed;margin:0;">${platformList}</p>
          </td>
          <td style="padding:0;text-align:right;">
            <p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 5px;">Scheduled for</p>
            <p style="font-size:14px;font-weight:600;color:#ededed;margin:0;">${scheduledStr}</p>
          </td>
        </tr>
      </table>
    `)}
    ${bodyText(reasons || "Common causes: expired account token, revoked platform permissions, or a platform API error. Reconnect your account and reschedule.")}
    ${ctaButton(jobsUrl, "View posts", "#ef4444", "#ffffff")}
    ${divider()}
    ${bodyText(`Post ID: <span style="color:#555;font-size:11px;font-family:monospace;">${postJobId}</span>`, "font-size:11.5px;")}
  `;

  const html = emailShell(
    "linear-gradient(90deg,#ef4444,#f87171)",
    body,
    `You received this because a scheduled post failed. <a href="${APP_URL}/accounts" style="color:#555;">Check connected accounts</a>.`,
  );

  if (!resend) {
    console.log(`[mailer] Post failed email for ${to}: job ${postJobId} on ${platformList}`);
    return;
  }
  await resend.emails.send({
    from: FROM,
    to,
    subject: `Post failed to publish on ${platformList} — Lilt`,
    html,
  });
}

/**
 * Marketing hears that the designer marked a design done. The title, the designer's name and the note are text people
 * typed, so they reach the page escaped; the link goes to the post's editor, where the Figma link is.
 */
export async function sendDesignDoneEmail(to: string, a: { postTitle: string; designerName: string; postId: string; note: string | null }): Promise<void> {
  const title = escapeHtml(a.postTitle);
  const designer = escapeHtml(a.designerName);
  const editUrl = `${APP_URL}/jobs/${encodeURIComponent(a.postId)}/edit`;
  const body = `
    ${eyebrow("Design done", "#22c55e")}
    ${heading(`${designer} sent the design for “${title}”.`)}
    ${bodyText("The Figma link is on the post. Open it to export the design, then send the post for review.")}
    ${a.note ? infoBox(`<p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 5px;">Note from ${designer}</p><p style="font-size:14px;color:#ededed;margin:0;">${escapeHtml(a.note)}</p>`) : ""}
    ${ctaButton(editUrl, "Open the post", "#22c55e", "#0a0a0a")}
  `;
  const html = emailShell("linear-gradient(90deg,#22c55e,#4ade80)", body, `You received this because you asked a designer for this design. <a href="${APP_URL}/jobs" style="color:#555;">Open the Content List</a>.`);

  if (!resend) {
    console.log(`[mailer] Design done email for ${to}: post ${a.postId} by ${a.designerName}`);
    return;
  }
  await resend.emails.send({ from: FROM, to, subject: `${a.designerName} sent the design for “${a.postTitle}” — Lilt`, html });
}

/** Marketing hears that the designer answered a revision request. The post stays in Revision Required: this is not "Design done". */
export async function sendDesignResubmittedEmail(to: string, a: { postTitle: string; designerName: string; postId: string; note: string | null }): Promise<void> {
  const title = escapeHtml(a.postTitle);
  const designer = escapeHtml(a.designerName);
  const editUrl = `${APP_URL}/jobs/${encodeURIComponent(a.postId)}/edit`;
  const body = `
    ${eyebrow("Design update received", "#22c55e")}
    ${heading(`${designer} resubmitted the design for “${title}”.`)}
    ${bodyText("The post is still in Revision Required. Open it to review the updated Figma link, then send the post for review again.")}
    ${a.note ? infoBox(`<p style="font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;color:#7a7a7a;margin:0 0 5px;">Note from ${designer}</p><p style="font-size:14px;color:#ededed;margin:0;">${escapeHtml(a.note)}</p>`) : ""}
    ${ctaButton(editUrl, "Open the post", "#22c55e", "#0a0a0a")}
  `;
  const html = emailShell("linear-gradient(90deg,#22c55e,#4ade80)", body, `You received this because you asked a designer to revise this design. <a href="${APP_URL}/jobs" style="color:#555;">Open the Content List</a>.`);

  if (!resend) {
    console.log(`[mailer] Design resubmitted email for ${to}: post ${a.postId} by ${a.designerName}`);
    return;
  }
  await resend.emails.send({ from: FROM, to, subject: `${a.designerName} resubmitted the design for “${a.postTitle}” — Lilt`, html });
}

/** One post in the e-mail to the approvers. Every field is already plain text or an id; the template escapes it. */
export interface ReviewEmailPost {
  id: string;
  title: string;
  /** "Thu, 7 Mar 2030, 08:00 WIB", or null for a post with no date yet. */
  when: string | null;
  channels: string[];
  format: "single" | "carousel" | null;
  excerpt: string;
}

/**
 * The approvers hear that Marketing sent posts for approval. One post links to that post in the Content List (the drawer
 * has the Review button); several are one list and link to the review queue. Names, titles and captions are typed by people,
 * so they reach the page escaped. Throws when Resend refuses the mail: it answers `{ error }`, it does not throw by itself.
 */
export async function sendReviewSubmittedEmail(to: string, a: { senderName: string; posts: ReviewEmailPost[] }): Promise<void> {
  const sender = escapeHtml(a.senderName);
  const one = a.posts.length === 1;
  const row = (p: ReviewEmailPost) => {
    const meta = [p.channels.map((c) => platformName(c)).join(", "), p.format, p.when].filter(Boolean).map((m) => escapeHtml(String(m))).join(" · ");
    return infoBox(`
      <p style="font-size:14px;font-weight:600;color:#ededed;margin:0 0 4px;">${escapeHtml(p.title)}</p>
      ${meta ? `<p style="font-size:11.5px;color:#7a7a7a;margin:0 0 8px;">${meta}</p>` : ""}
      ${p.excerpt ? `<p style="font-size:13px;line-height:1.6;color:#b5b5b5;margin:0;">${escapeHtml(p.excerpt)}</p>` : ""}
    `);
  };
  const href = one ? `${APP_URL}/review?job=${encodeURIComponent(a.posts[0].id)}` : `${APP_URL}/tasks`;
  const body = `
    ${eyebrow("Waiting for approval")}
    ${heading(one ? `${sender} sent a post for approval.` : `${sender} sent ${a.posts.length} posts for approval.`)}
    ${a.posts.slice(0, 10).map(row).join("")}
    ${a.posts.length > 10 ? bodyText(`and ${a.posts.length - 10} more.`) : ""}
    ${ctaButton(href, one ? "Review the post" : "Open the review queue")}
  `;
  const html = emailShell("linear-gradient(90deg,#FFD43B,#fde68a)", body, `You received this because you approve posts in this workspace. <a href="${APP_URL}/tasks" style="color:#555;">Open My Task</a>.`);
  const subject = one ? `${a.senderName} sent “${a.posts[0].title}” for approval — Lilt` : `${a.senderName} sent ${a.posts.length} posts for approval — Lilt`;

  if (!resend) {
    console.log(`[mailer] Review e-mail for ${to}: ${a.posts.length} post(s) from ${a.senderName}`);
    return;
  }
  const { error } = await resend.emails.send({ from: FROM, to, subject, html });
  if (error) throw new Error(`Resend refused the review e-mail: ${error.message}`);
}
