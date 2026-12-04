import { NextRequest, NextResponse } from "next/server";
import { requireValidShareToken } from "@/lib/share-auth";
import { unlockCookieName } from "@/lib/share/sharePassword";
import { prisma } from "@/lib/prisma";
import { resolveShareVideos } from "@/lib/share/resolveShareVideos";
import { resolveVideoPermissions } from "@/lib/share/resolveVideoPermissions";
import { sanitizeAnnotationInput, parseAnnotationJson } from "@/lib/annotations/types";
import { parseClientId, isUniqueViolation } from "@/lib/comments/clientId";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const { token, videoId, body, timecodeMs, parentId, annotation, clientId: rawClientId } = await req.json();
    const t = String(token || "");

    const unlockProof = req.cookies.get(unlockCookieName(t))?.value ?? null;
    const res = await requireValidShareToken(t, unlockProof);
    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: res.status });
    }

    const share = res.share;

    const orgId = String(share.orgId || "").trim();
    if (!orgId) {
      return NextResponse.json({ error: "Invalid share link (missing orgId)" }, { status: 400 });
    }

    const vid = String(videoId || "").trim();
    if (!vid) {
      return NextResponse.json({ error: "videoId is required" }, { status: 400 });
    }

    const { allowedVideoIds: allowed } = await resolveShareVideos(share);
    if (!allowed.includes(vid)) {
      return NextResponse.json({ error: "Video not allowed for this link" }, { status: 403 });
    }

    const perms = resolveVideoPermissions(
      Boolean(share.allowComments),
      Boolean(share.allowDownload),
      share.videoPermissionsJson,
      vid
    );
    if (!perms.allowComments) {
      return NextResponse.json({ error: "Comments disabled for this link" }, { status: 403 });
    }

    const trimmed = String(body || "").trim();
    if (!trimmed) {
      return NextResponse.json({ error: "Comment body required" }, { status: 400 });
    }

    // A retry of a comment that already landed (queued offline, or its
    // first response was lost) -- hand back the saved row, never a duplicate.
    const clientId = parseClientId(rawClientId);
    const findExisting = async () => {
      if (!clientId) return null;
      const existing = await prisma.comment.findUnique({ where: { clientId } });
      return existing && existing.orgId === orgId && existing.token === share.token && existing.videoId === vid
        ? existing
        : null;
    };
    const existing = await findExisting();
    if (existing) {
      return NextResponse.json({
        ok: true,
        comment: { ...existing, annotation: parseAnnotationJson(existing.annotationJson) },
      });
    }

    // ✅ Reply validation (ONLY if parentId provided)
    let parent: { id: string; token: string; videoId: string; orgId: string } | null = null;

    if (parentId) {
      parent = await prisma.comment.findUnique({
        where: { id: String(parentId) },
        select: { id: true, token: true, videoId: true, orgId: true },
      });

      if (!parent) {
        return NextResponse.json({ error: "Parent comment not found" }, { status: 404 });
      }

      // Prevent cross-linking across org/token/video
      if (parent.orgId !== orgId || parent.token !== share.token || parent.videoId !== vid) {
        return NextResponse.json({ error: "Invalid parent for this link" }, { status: 403 });
      }
    }

    // Annotations only make sense on the top-level comment that owns the timecode.
    const sanitizedAnnotation = !parent ? sanitizeAnnotationInput(annotation) : null;

    const comment = await prisma.comment.create({
      data: {
        clientId,
        orgId,                 // ✅ REQUIRED now
        token: share.token,    // share token
        videoId: vid,
        timecodeMs: Number(timecodeMs || 0),
        body: trimmed,
        author: null,
        role: "CLIENT",
        parentId: parent ? parent.id : null,
        annotationJson: sanitizedAnnotation ? JSON.stringify(sanitizedAnnotation) : null,
      },
    }).catch(async (err) => {
      // Two copies of the same retry racing each other: the loser returns the winner's row.
      const winner = isUniqueViolation(err) ? await findExisting() : null;
      if (!winner) throw err;
      return winner;
    });

    // Owner notification for this comment is handled by the batched flush
    // path (lib/notify/flushCommentNotifications.ts), triggered by the
    // client's debounce/browse-away hook -- not sent per-comment here.

    return NextResponse.json({
      ok: true,
      comment: { ...comment, annotation: parseAnnotationJson(comment.annotationJson) },
    });
  } catch (err: any) {
    console.error("Create comment error:", err);
    return NextResponse.json(
      { error: "Server error", detail: err?.message || String(err) },
      { status: 500 }
    );
  }
}