import "server-only";
import { prisma } from "@/lib/prisma";
import { getGhlAccessToken } from "@/lib/ghl/client";
import { sendGhlMessage, type GhlChannel } from "@/lib/ghl/sendMessage";

export type ClientReplyNotify = "OFF" | "EMAIL" | "SMS" | "BOTH";
export const CLIENT_REPLY_NOTIFY_VALUES: ClientReplyNotify[] = ["OFF", "EMAIL", "SMS", "BOTH"];

export function parseClientReplyNotify(raw: unknown): ClientReplyNotify | null {
  return CLIENT_REPLY_NOTIFY_VALUES.includes(raw as ClientReplyNotify) ? (raw as ClientReplyNotify) : null;
}

const CHANNELS: Record<Exclude<ClientReplyNotify, "OFF">, GhlChannel[]> = {
  EMAIL: ["Email"],
  SMS: ["SMS"],
  BOTH: ["SMS", "Email"],
};

const MAX_REPLIES_IN_MESSAGE = 10;
const QUOTE_CHARS = 280;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function clip(s: string, n = QUOTE_CHARS): string {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

function formatTimecode(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

type Node = {
  id: string;
  parentId: string | null;
  role: "OWNER" | "CLIENT";
  token: string;
  body: string;
  timecodeMs: number;
  createdAt: Date;
};

/**
 * Sends each client one batched message ("Studio replied to 3 of your
 * comments on X") covering the agency's replies to them on this video since
 * the last send, via GHL to the share link's contact. Mirror image of
 * lib/notify/flushCommentNotifications.ts; triggered from the owner's
 * review screen (15-minute debounce / page-leave, see
 * components/review/useFlushCommentNotifications.ts) with the daily cron as
 * fallback.
 *
 * A reply's recipient is the client who wrote the nearest CLIENT comment
 * above it in the thread. Progress is tracked per share link
 * (ShareLink.repliesNotifiedThroughAt), so each client only ever gets
 * replies newer than their last message.
 */
export async function flushPendingReplyNotifications(
  videoId: string,
  origin = "https://filmnotes.app"
): Promise<{ sent: number; skipped: number }> {
  const video = await prisma.video.findUnique({
    where: { id: videoId },
    select: { orgId: true, title: true, org: { select: { clientReplyNotify: true, brandStudioName: true, name: true } } },
  });
  if (!video) return { sent: 0, skipped: 0 };

  const all: Node[] = await prisma.comment.findMany({
    where: { videoId },
    select: { id: true, parentId: true, role: true, token: true, body: true, timecodeMs: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const byId = new Map(all.map((c) => [c.id, c]));

  // Owner replies grouped by the client they answer.
  const byToken = new Map<string, Array<{ reply: Node; clientComment: Node; rootTimecodeMs: number }>>();
  for (const reply of all) {
    if (reply.role !== "OWNER" || !reply.parentId) continue;
    let clientComment: Node | undefined;
    let root: Node | undefined = reply;
    for (let cur = byId.get(reply.parentId), hops = 0; cur && hops < 50; cur = cur.parentId ? byId.get(cur.parentId) : undefined, hops++) {
      if (!clientComment && cur.role === "CLIENT") clientComment = cur;
      root = cur;
    }
    if (!clientComment) continue; // a reply in an owner-only thread
    const list = byToken.get(clientComment.token) ?? [];
    list.push({ reply, clientComment, rootTimecodeMs: root?.timecodeMs ?? clientComment.timecodeMs });
    byToken.set(clientComment.token, list);
  }
  if (byToken.size === 0) return { sent: 0, skipped: 0 };

  const shares = await prisma.shareLink.findMany({
    where: { token: { in: [...byToken.keys()] }, orgId: video.orgId },
    select: {
      id: true,
      token: true,
      contactId: true,
      contactName: true,
      createdAt: true,
      revokedAt: true,
      expiresAt: true,
      repliesNotifiedThroughAt: true,
      notifyReplies: true,
    },
  });

  const setting = (parseClientReplyNotify(video.org.clientReplyNotify) ?? "EMAIL") as ClientReplyNotify;
  const who = video.org.brandStudioName?.trim() || video.org.name?.trim() || "Your video team";
  const title = video.title || "your video";
  const now = new Date();

  let sent = 0;
  let skipped = 0;
  let accessToken: string | null = null;
  const failures: string[] = [];

  for (const share of shares) {
    const since = share.repliesNotifiedThroughAt ?? share.createdAt;
    const pending = (byToken.get(share.token) ?? []).filter((r) => r.reply.createdAt > since);
    if (pending.length === 0) continue;

    const through = pending[pending.length - 1].reply.createdAt;
    const markDone = () =>
      prisma.shareLink.update({ where: { id: share.id }, data: { repliesNotifiedThroughAt: through } });

    // Nobody to tell (link shared by hand, no GHL contact), the link no
    // longer works, or the agency turned this off (for everyone, or for
    // this link in Manage shares): count these replies as
    // handled, so they don't all go out later if that changes.
    const dead = Boolean(share.revokedAt) || Boolean(share.expiresAt && share.expiresAt <= now);
    if (setting === "OFF" || !share.notifyReplies || !share.contactId || dead) {
      await markDone();
      skipped++;
      continue;
    }

    const link = `${origin}/r/${share.token}/videos/${videoId}`;
    const n = pending.length;
    const firstName = share.contactName?.trim().split(/\s+/)[0];
    const greeting = firstName ? `Hi ${firstName}! ` : "Hi! ";
    // Several replies in one thread still count once in "N of your comments".
    const threads = new Set(pending.map((p) => p.clientComment.id)).size;
    const whatThreads = threads === 1 ? "your comment" : `${threads} of your comments`;

    const shown = pending.slice(0, MAX_REPLIES_IN_MESSAGE);
    const textLines = shown.map(
      (p) => `• At ${formatTimecode(p.rootTimecodeMs)} — you: "${clip(p.clientComment.body, 120)}"\n  ${who}: "${clip(p.reply.body)}"`
    );
    const more = n > shown.length ? `\n…and ${n - shown.length} more.` : "";

    const message = `${greeting}${who} replied to ${whatThreads} on ${title}. See the replies: ${link}`;
    const emailText = `${greeting}${who} replied to ${whatThreads} on ${title}:\n\n${textLines.join("\n\n")}${more}\n\nSee the replies: ${link}`;
    const html = `
      <p>${escapeHtml(greeting)}${escapeHtml(who)} replied to ${escapeHtml(whatThreads)} on <strong>${escapeHtml(title)}</strong>:</p>
      ${shown
        .map(
          (p) => `
        <div style="margin:16px 0;padding:12px 14px;border-left:3px solid #d0d0d0;">
          <div style="font-size:12px;color:#666;">At ${formatTimecode(p.rootTimecodeMs)} · you wrote:</div>
          <div style="margin-top:4px;color:#444;">${escapeHtml(clip(p.clientComment.body))}</div>
          <div style="margin-top:10px;font-size:12px;color:#666;">${escapeHtml(who)} replied:</div>
          <div style="margin-top:4px;">${escapeHtml(clip(p.reply.body, 1000)).replace(/\n/g, "<br/>")}</div>
        </div>`
        )
        .join("")}
      ${more ? `<p>${escapeHtml(more.trim())}</p>` : ""}
      <p><a href="${link}">See the replies and respond</a></p>
    `;

    try {
      accessToken ??= await getGhlAccessToken(video.orgId);
      const channels = CHANNELS[setting];
      // SMS gets the short line; email gets the full rundown. Sent per
      // channel so each carries the right body.
      const results = await Promise.all(
        channels.map((ch) =>
          sendGhlMessage({
            accessToken: accessToken!,
            orgId: video.orgId,
            contactId: share.contactId!,
            channels: [ch],
            message: ch === "SMS" ? message : emailText,
            subject: `${who} replied to your comments on ${title}`,
            html: ch === "Email" ? html : undefined,
          })
        )
      );
      const ok = results.some((r) => r.sent.length > 0);
      if (!ok) {
        const errs = results.flatMap((r) => r.results.map((x) => x.error)).filter(Boolean);
        throw new Error(errs.join("; ") || "no channel delivered");
      }
      // At least one channel landed: mark done even if the other failed --
      // a retry would re-send the one that worked.
      await markDone();
      sent++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Reply notification failed (share ${share.id}, video ${videoId}): ${msg}`);
      failures.push(share.id);
    }
  }

  if (failures.length) {
    // Leaves those shares' markers alone so the next flush retries them.
    throw new Error(`Reply notification failed for ${failures.length} share(s)`);
  }
  return { sent, skipped };
}
