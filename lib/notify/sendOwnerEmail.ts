import "server-only";
import { prisma } from "@/lib/prisma";
import type { NotifyResult } from "@/lib/notify/sendOwnerWebhook";

/**
 * Direct owner-notification email via Resend -- an alternative to the GHL
 * webhook path (lib/notify/sendOwnerWebhook.ts) that needs no GHL workflow
 * setup. Independent and best-effort, same as the webhook: never throws,
 * never affects the request that triggered it, no-ops if the org hasn't
 * configured a notification email.
 *
 * Recipients: the org's Settings notification email plus, when `videoId` is
 * given, the email of the user who uploaded that video -- deduped
 * case-insensitively, so one person never gets the same email twice.
 * Resolves to whether delivery succeeded,
 * same contract as the webhook (a non-2xx from Resend is a failure).
 */
export async function sendOwnerEmail({
  orgId,
  videoId,
  subject,
  html,
}: {
  orgId: string;
  videoId?: string;
  subject: string;
  html: string;
}): Promise<NotifyResult> {
  try {
    const org = await prisma.org.findUnique({
      where: { id: orgId },
      select: { notificationEmail: true },
    });

    const uploaderId = videoId
      ? (await prisma.video.findUnique({ where: { id: videoId }, select: { uploadedByUserId: true } }))
          ?.uploadedByUserId
      : null;
    const uploader = uploaderId
      ? await prisma.appUser.findUnique({ where: { id: uploaderId }, select: { email: true } })
      : null;

    const to: string[] = [];
    for (const raw of [org?.notificationEmail, uploader?.email]) {
      const email = raw?.trim();
      if (email && !to.some((t) => t.toLowerCase() === email.toLowerCase())) to.push(email);
    }
    if (to.length === 0) return "skipped";

    const result = await deliverViaResend({ to, subject, html });
    if (result.status === "not_configured") {
      // Misconfiguration, not a transient failure -- "skipped" so the comment
      // flush doesn't retry (and re-send the webhook) indefinitely over it.
      // Settings shows a warning for this state and "Send test email"
      // surfaces it, so it isn't silent to the owner.
      console.error(`Owner email notify skipped (org ${orgId}): ${result.detail}`);
      return "skipped";
    }
    if (result.status === "failed") {
      console.error(`Owner email notify failed (org ${orgId}): ${result.detail}`);
      return "failed";
    }
    console.log(`Owner email notify sent (org ${orgId}): ${to.length} recipient(s), Resend id ${result.id}`);
    return "sent";
  } catch (err) {
    console.error(`Owner email notify failed (org ${orgId}):`, err);
    return "failed";
  }
}

export function isResendConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim());
}

export type ResendResult =
  | { status: "sent"; id: string | null }
  | { status: "not_configured"; detail: string }
  | { status: "failed"; detail: string };

/**
 * One send through Resend, reporting exactly what happened -- shared by the
 * comment notifications above and Settings' "Send test email", which shows
 * `detail` to the owner so a bad key / unverified domain is diagnosable
 * without server logs.
 */
export async function deliverViaResend({
  to,
  subject,
  html,
}: {
  to: string[];
  subject: string;
  html: string;
}): Promise<ResendResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) {
    const missing = [!apiKey && "RESEND_API_KEY", !from && "RESEND_FROM_EMAIL"].filter(Boolean).join(" and ");
    return { status: "not_configured", detail: `${missing} not set on the server` };
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, subject, html }),
      signal: AbortSignal.timeout(10000),
    });
    const json = (await res.json().catch(() => null)) as { id?: string; message?: string; name?: string } | null;
    if (!res.ok) {
      const msg = json?.message || json?.name || "no details";
      return { status: "failed", detail: `Resend HTTP ${res.status}: ${msg}` };
    }
    return { status: "sent", id: json?.id ?? null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { status: "failed", detail: `Couldn't reach Resend: ${msg}` };
  }
}
