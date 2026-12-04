import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOwnerContext } from "@/lib/auth/ownerSession";
import { flushPendingReplyNotifications } from "@/lib/notify/flushReplyNotifications";

export const runtime = "nodejs";

/**
 * Called from the owner's review screen (15 minutes after their last reply,
 * or when they leave the page) to send clients a rundown of the replies.
 * Always 200 -- it's fired with keepalive on page-leave and nobody reads
 * the response; a failure is retried by the next flush or the daily cron.
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireOwnerContext();
    const { videoId } = await req.json().catch(() => ({}));
    const vid = String(videoId || "").trim();
    if (!vid) return NextResponse.json({ ok: true });

    const video = await prisma.video.findUnique({ where: { id: vid }, select: { orgId: true } });
    if (!video || video.orgId !== ctx.orgId) return NextResponse.json({ ok: true });

    const result = await flushPendingReplyNotifications(vid, new URL(req.url).origin);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    console.error("reply notify-flush error:", err);
    return NextResponse.json({ ok: true });
  }
}
