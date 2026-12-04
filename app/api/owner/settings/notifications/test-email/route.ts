import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOwnerContext, requireRole } from "@/lib/auth/ownerSession";
import { deliverViaResend } from "@/lib/notify/sendOwnerEmail";

export const runtime = "nodejs";

/**
 * Settings -> "Send test email": sends one email to the saved notification
 * address through the exact same Resend path as comment notifications, and
 * returns what Resend said, so a missing key / unverified sending domain /
 * rejected recipient shows up on screen instead of only in server logs.
 */
export async function POST() {
  try {
    const ctx = await requireOwnerContext();
    requireRole(ctx, "ADMIN");

    const org = await prisma.org.findUnique({
      where: { id: ctx.orgId },
      select: { notificationEmail: true },
    });
    const to = org?.notificationEmail?.trim();
    if (!to) {
      return NextResponse.json({ ok: false, error: "Save a notification email first" }, { status: 400 });
    }

    const result = await deliverViaResend({
      to: [to],
      subject: "FilmNotes test notification",
      html: `
        <p>This is a test from FilmNotes Settings.</p>
        <p>If you're reading this, comment notifications can reach this address. If you don't see
        real ones, check your spam folder and add the sender to your contacts.</p>
      `,
    });

    if (result.status === "sent") {
      console.log(`Test notification email sent (org ${ctx.orgId}), Resend id ${result.id}`);
      return NextResponse.json({ ok: true, to });
    }
    console.error(`Test notification email ${result.status} (org ${ctx.orgId}): ${result.detail}`);
    return NextResponse.json({ ok: false, error: result.detail }, { status: 502 });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message ?? "Server error" }, { status: err?.message === "Forbidden" ? 403 : 500 });
  }
}
