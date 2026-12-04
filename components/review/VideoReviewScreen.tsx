"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import ShareModal from "@/components/share-modal";
import TopBar from "@/components/review/TopBar";
import VideoStage from "@/components/VideoStage";
import PlaybackControls from "@/components/review/PlaybackControls";
import CommentComposerModal from "@/components/review/CommentComposerModal";
import CommentsPanel from "@/components/review/CommentsPanel";
import ApprovalStatusBar, { type ApprovalStatus, type ViewInfo } from "@/components/review/ApprovalStatusBar";
import RequestChangesModal from "@/components/review/RequestChangesModal";
import ChangeNoteBar from "@/components/review/ChangeNoteBar";
import DrawingOverlay from "@/components/review/DrawingOverlay";
import { useRouter } from "next/navigation";
import { useVideoPlayer } from "@/components/review/hooks/useVideoPlayer";
import { useFlushCommentNotifications } from "@/components/review/useFlushCommentNotifications";

import VideoCompareScreen from "@/components/review/VideoCompareScreen";
import { getStackIdsForVideo, getNextIdInStack } from "@/lib/share/stackView";
import type { Annotation } from "@/lib/annotations/types";
import { isEmptyAnnotation } from "@/lib/annotations/types";
import { hasRole, type OrgRole } from "@/lib/auth/roles";
import { Undo2, Eraser, Check, Cast } from "lucide-react";
import type { ThreadedComment } from "@/components/review/CommentThread";
import {
  loadDraft,
  loadOutbox,
  newClientId,
  reviewScope,
  saveDraft,
  saveOutbox,
  sendOutboxEntry,
  type OutboxEntry,
  type SendResult,
} from "@/lib/review/commentOutbox";

export type { ThreadedComment };

// Unsent comments use a stable id derived from their clientId, so the
// optimistic row can be found again after a refresh or a delayed retry.
function pendingId(clientId: string) {
  return `pending_${clientId}`;
}

function insertComment(list: ThreadedComment[], c: ThreadedComment): ThreadedComment[] {
  if (!c.parentId) return [...list, c];
  let found = false;
  const walk = (items: ThreadedComment[]): ThreadedComment[] =>
    items.map((item) => {
      if (item.id === c.parentId) {
        found = true;
        return { ...item, replies: [...(item.replies || []), c] };
      }
      return { ...item, replies: walk(item.replies || []) };
    });
  const next = walk(list);
  return found ? next : [...list, c];
}

function containsId(list: ThreadedComment[], id: string): boolean {
  return list.some((c) => c.id === id || containsId(c.replies || [], id));
}

function mapComment(
  list: ThreadedComment[],
  id: string,
  fn: (c: ThreadedComment) => ThreadedComment
): ThreadedComment[] {
  return list.map((c) => (c.id === id ? fn(c) : { ...c, replies: mapComment(c.replies || [], id, fn) }));
}

function removeComment(list: ThreadedComment[], id: string): ThreadedComment[] {
  return list.filter((c) => c.id !== id).map((c) => ({ ...c, replies: removeComment(c.replies || [], id) }));
}

type Props = {
  videoId: string;
  mode?: "owner" | "token" | "client";
  token?: string;
  shareId?: string;

  view?: "VIEW_ONLY" | "REVIEW_DOWNLOAD";
  backHref?: string;

  /** The signed-in owner's org role -- gates posting/resolving/deleting comments (mode === "owner" only). */
  ownerRole?: OrgRole;

  permissions?: {
    allowComments?: boolean;
    allowDownload?: boolean;
  };

  // stack + metadata
  stacks?: Record<string, string[]>;
  videoMetaById?: Record<
    string,
    { name: string; description?: string; createdAt?: string; thumbnailUrl?: string | null }
  >;

  projectTitle?: string;

  // approval workflow (per-video)
  initialApprovalStatus?: ApprovalStatus;
  initialApprovalUpdatedAt?: string | null;

  // change notes between versions
  initialChangeNote?: string | null;

  // view receipts (owner-only, read-only)
  viewInfo?: ViewInfo | null;
};

export default function VideoReviewScreen(props: Props) {
  const {
    videoId,
    mode = "owner",
    token,
    shareId,
    permissions,
    view = "REVIEW_DOWNLOAD",
    backHref,
    ownerRole,
    stacks: stacksProp,
    videoMetaById: videoMetaByIdProp,
    projectTitle,
    initialApprovalStatus,
    initialApprovalUpdatedAt,
    initialChangeNote,
    viewInfo,
  } = props;

  const router = useRouter();

  const isToken = mode === "token";
  const isOwner = mode === "owner";

  // CONTRIBUTOR+ can post/resolve/delete comments -- matches the same bar
  // enforced server-side (comments/create-owner, toggle-resolved, delete).
  const canManageComments = isOwner && !!ownerRole && hasRole(ownerRole, "CONTRIBUTOR");

  const canAddComment =
    mode === "owner" ? canManageComments : view !== "VIEW_ONLY" && Boolean(permissions?.allowComments);

  // Download is a client-side action (their copy of the delivered footage);
  // the owner already has the original, so no download button for them.
  const canDownload =
    !isOwner && view !== "VIEW_ONLY" && Boolean(permissions?.allowDownload);

  const stacks = stacksProp ?? {};
  const videoMetaById = videoMetaByIdProp ?? {};

  // Share token (if any) used to authenticate client-side API calls -- same
  // value for both the download and the signed-playback-token endpoints.
  const shareAuthToken = mode === "token" ? token : mode === "client" ? shareId : null;

  const downloadHref = useMemo(() => {
    const base = `/api/owner/videos/${videoId}/download`;
    return shareAuthToken ? `${base}?token=${encodeURIComponent(shareAuthToken)}` : base;
  }, [videoId, shareAuthToken]);

  const playbackTokenUrl = useMemo(() => {
    const base = `/api/videos/${videoId}/playback-token`;
    return shareAuthToken ? `${base}?token=${encodeURIComponent(shareAuthToken)}` : base;
  }, [videoId, shareAuthToken]);

  const currentLabel = videoMetaById[videoId]?.name ?? `Video ${videoId}`;

  const player = useVideoPlayer({ playbackTokenUrl, title: currentLabel });

  // View receipts: record that the client opened this video (once per mount).
  useEffect(() => {
    if (isOwner || !shareAuthToken) return;

    fetch("/api/views/record", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: shareAuthToken, videoId }),
      keepalive: true,
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId, shareAuthToken, isOwner]);

  // Versions in the stack (for dropdown + compare)
  const versions = useMemo(() => getStackIdsForVideo(videoId, stacks), [videoId, stacks]);

  // Next version in stack (for the version-switch dropdown/route prefetch;
  // no longer preloaded as a hidden <video> since that would need its own
  // signed playback token).
  const nextId = useMemo(() => getNextIdInStack(videoId, stacks), [videoId, stacks]);

  const nextRoute = useMemo(() => {
    if (!nextId) return null;

    if (mode === "token" && token) return `/r/${token}/videos/${nextId}`;

    if (mode === "owner" && backHref) {
      return `${backHref}/videos/${nextId}`;
    }

    if (mode === "client" && shareId) return `/share/${shareId}/videos/${nextId}`;

    return null;
  }, [mode, token, shareId, backHref, nextId]);

  useEffect(() => {
    if (nextRoute) router.prefetch(nextRoute);
  }, [nextRoute, router]);

  const [isShareOpen, setIsShareOpen] = useState(false);

  const [comments, setComments] = useState<ThreadedComment[]>([]);
  const [commentsVersion, setCommentsVersion] = useState(0);

  useFlushCommentNotifications({
    enabled: mode === "token",
    url: "/api/comments/notify-flush",
    payload: token ? { token, videoId } : null,
    videoId,
    commentsVersion,
  });

  // The agency's replies -> one rundown message per client.
  const [ownerRepliesVersion, setOwnerRepliesVersion] = useState(0);
  useFlushCommentNotifications({
    // Only once this session has posted a reply -- no point flushing on
    // every page-leave of an owner who's just watching.
    enabled: mode === "owner" && ownerRepliesVersion > 0,
    url: "/api/owner/replies/notify-flush",
    payload: { videoId },
    videoId,
    commentsVersion: ownerRepliesVersion,
  });
  const [isLoadingComments, setIsLoadingComments] = useState(false);
  const [commentError, setCommentError] = useState<string | null>(null);

  const [commentBody, setCommentBody] = useState("");
  const [isPosting, setIsPosting] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [stampMs, setStampMs] = useState<number>(0);

  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState("");
  const [isReplying, setIsReplying] = useState(false);

  const [commentsOpen, setCommentsOpen] = useState(true);

  // Drawing / annotation (scoped to the comment currently being composed)
  const [draftAnnotation, setDraftAnnotation] = useState<Annotation | null>(null);
  const [isDrawingActive, setIsDrawingActive] = useState(false);
  const [viewingAnnotation, setViewingAnnotation] = useState<Annotation | null>(null);

  // A saved read-only annotation only makes sense while paused on that frame.
  useEffect(() => {
    if (player.isPlaying) setViewingAnnotation(null);
  }, [player.isPlaying]);

  // ---- Offline-safe comments (see lib/review/commentOutbox.ts) ----
  // Posted comments wait in a per-video outbox in localStorage until the
  // server confirms them, and the comment/reply being written is saved as
  // a draft, so neither a dropped connection nor a refresh loses anything.
  const scope = useMemo(() => reviewScope(mode, token, videoId), [mode, token, videoId]);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  const [outbox, setOutbox] = useState<OutboxEntry[]>([]);
  const outboxRef = useRef<OutboxEntry[]>([]);
  const flushingRef = useRef(false);
  const [isOnline, setIsOnline] = useState(true);

  // localStorage is the source of truth, so a send that finishes after the
  // reviewer has switched videos still updates the right scope's outbox.
  function updateOutbox(forScope: string, fn: (entries: OutboxEntry[]) => OutboxEntry[]) {
    const next = fn(loadOutbox(forScope));
    saveOutbox(forScope, next);
    if (forScope === scopeRef.current) {
      outboxRef.current = next;
      setOutbox(next);
    }
  }

  function entryToComment(e: OutboxEntry, sendState: ThreadedComment["sendState"]): ThreadedComment {
    return {
      id: pendingId(e.clientId),
      timecodeMs: e.timecodeMs,
      body: e.body,
      author: e.role === "OWNER" ? "Owner" : null,
      createdAt: e.queuedAt,
      parentId: e.parentId,
      replies: [],
      role: e.role,
      annotation: e.annotation,
      sendState,
    };
  }

  /** One attempt at one outbox entry; updates the thread and outbox to match. */
  async function deliver(entry: OutboxEntry, forScope: string): Promise<SendResult> {
    const result = await sendOutboxEntry(entry);
    if (result.kind === "retry") {
      if (forScope === scopeRef.current) {
        setComments((prev) => mapComment(prev, pendingId(entry.clientId), (c) => ({ ...c, sendState: "queued" })));
      }
      return result;
    }

    updateOutbox(forScope, (entries) => entries.filter((e) => e.clientId !== entry.clientId));
    if (forScope !== scopeRef.current || result.kind !== "sent") return result;

    const real = {
      ...(result.comment as unknown as ThreadedComment),
      replies: [],
      sendState: undefined,
    };
    // A retry of a comment that already landed returns the saved row, which
    // the comment list may already show -- drop the placeholder instead of
    // showing it twice.
    setComments((prev) =>
      containsId(prev, real.id)
        ? removeComment(prev, pendingId(entry.clientId))
        : mapComment(prev, pendingId(entry.clientId), (c) => ({ ...real, replies: c.replies ?? [] }))
    );
    if (mode === "token") setCommentsVersion((v) => v + 1);
    if (mode === "owner" && entry.parentId) setOwnerRepliesVersion((v) => v + 1);
    return result;
  }

  /** Sends queued comments in order, stopping at the first that still can't get through. */
  async function flushOutbox() {
    const forScope = scopeRef.current;
    if (flushingRef.current || outboxRef.current.length === 0) return;
    flushingRef.current = true;
    try {
      for (const entry of [...outboxRef.current]) {
        if (scopeRef.current !== forScope) break;
        if (!outboxRef.current.some((e) => e.clientId === entry.clientId)) continue;

        setComments((prev) => mapComment(prev, pendingId(entry.clientId), (c) => ({ ...c, sendState: "sending" })));
        const result = await deliver(entry, forScope);
        if (result.kind === "retry") break;
        if (result.kind === "rejected" && scopeRef.current === forScope) {
          setComments((prev) =>
            mapComment(prev, pendingId(entry.clientId), (c) => ({ ...c, sendState: "failed", sendError: result.error }))
          );
        }
      }
    } finally {
      flushingRef.current = false;
    }
  }
  const flushRef = useRef(flushOutbox);
  flushRef.current = flushOutbox;

  // Load this video's outbox, then try sending it right away.
  useEffect(() => {
    const entries = loadOutbox(scope);
    outboxRef.current = entries;
    setOutbox(entries);
    if (entries.length) void flushRef.current();
  }, [scope]);

  // Retry when the connection comes back, when the tab is looked at again,
  // and on a timer while anything is waiting (navigator.onLine can claim
  // "online" on a network that isn't actually reaching us).
  useEffect(() => {
    setIsOnline(navigator.onLine);
    const onOnline = () => {
      setIsOnline(true);
      void flushRef.current();
    };
    const onOffline = () => setIsOnline(false);
    const onVisible = () => {
      if (document.visibilityState === "visible") void flushRef.current();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const hasQueued = outbox.length > 0;
  useEffect(() => {
    if (!hasQueued) return;
    const timer = window.setInterval(() => void flushRef.current(), 15_000);
    return () => window.clearInterval(timer);
  }, [hasQueued]);

  const queuedLabel = `${outbox.length} comment${outbox.length === 1 ? "" : "s"}`;
  const connectionNotice = !isOnline
    ? hasQueued
      ? `You're offline. ${queuedLabel} will post automatically when you reconnect.`
      : "You're offline. Comments you post will be saved and sent automatically when you reconnect."
    : hasQueued
      ? `${queuedLabel} waiting to send, retrying automatically.`
      : null;

  // Saved draft: restore this video's draft on open, then keep it in sync.
  const skipNextDraftSaveRef = useRef(true);
  useEffect(() => {
    const draft = loadDraft(scope);
    const hasTop = Boolean(draft && (draft.body.trim() || !isEmptyAnnotation(draft.annotation)));
    setCommentBody(draft?.body ?? "");
    setStampMs(draft?.stampMs ?? 0);
    setDraftAnnotation(draft?.annotation ?? null);
    setComposerOpen(Boolean(canAddComment && draft?.composerOpen && hasTop));
    setReplyToId(draft?.replyBody?.trim() ? draft.replyToId : null);
    setReplyBody(draft?.replyBody ?? "");
    // The save effect below runs right after this in the same commit, still
    // seeing the previous video's (or empty) state -- skip that one pass so
    // it can't overwrite the draft just restored.
    skipNextDraftSaveRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);

  useEffect(() => {
    if (skipNextDraftSaveRef.current) {
      skipNextDraftSaveRef.current = false;
      return;
    }
    const hasTop = commentBody.trim().length > 0 || !isEmptyAnnotation(draftAnnotation);
    const hasReply = Boolean(replyToId && replyBody.trim());
    saveDraft(
      scope,
      hasTop || hasReply
        ? { body: commentBody, stampMs, annotation: draftAnnotation, composerOpen, replyToId, replyBody }
        : null
    );
  }, [scope, commentBody, stampMs, draftAnnotation, composerOpen, replyToId, replyBody]);

  function handleDiscardFailed(commentId: string) {
    setComments((prev) => removeComment(prev, commentId));
  }

  // Approval workflow (per-video; resets when the videoId changes)
  const [approvalStatus, setApprovalStatus] = useState<ApprovalStatus>(
    initialApprovalStatus ?? "PENDING"
  );
  const [approvalUpdatedAt, setApprovalUpdatedAt] = useState<string | null>(
    initialApprovalUpdatedAt ?? null
  );
  const [isSubmittingApproval, setIsSubmittingApproval] = useState(false);
  const [requestChangesOpen, setRequestChangesOpen] = useState(false);
  const [requestChangesNote, setRequestChangesNote] = useState("");
  const [requestChangesError, setRequestChangesError] = useState<string | null>(null);

  useEffect(() => {
    setApprovalStatus(initialApprovalStatus ?? "PENDING");
    setApprovalUpdatedAt(initialApprovalUpdatedAt ?? null);
  }, [videoId, initialApprovalStatus, initialApprovalUpdatedAt]);

  // Change note (per-video; only meaningful for non-first versions in a stack)
  const isFirstVersion = versions.length <= 1 || versions[0] === videoId;
  const [changeNote, setChangeNote] = useState(initialChangeNote ?? "");
  const [isSavingChangeNote, setIsSavingChangeNote] = useState(false);

  useEffect(() => {
    setChangeNote(initialChangeNote ?? "");
  }, [videoId, initialChangeNote]);

  async function saveChangeNote(next: string) {
    if (!isOwner) return;
    const prev = changeNote;
    setChangeNote(next);
    setIsSavingChangeNote(true);
    try {
      const res = await fetch(`/api/owner/videos/${videoId}/change-note`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: next }),
      });
      if (!res.ok) throw new Error("Failed to save note");
    } catch {
      setChangeNote(prev);
    } finally {
      setIsSavingChangeNote(false);
    }
  }

  // Below lg (see the layout grid below for why), comments render as a
  // full-screen overlay, so default to closed there (otherwise the video is
  // hidden behind comments on load).
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (window.matchMedia("(max-width: 1023px)").matches) {
      setCommentsOpen(false);
    }
  }, []);

  // Compare mode state
  const [isComparing, setIsComparing] = useState(false);
  const [leftVersionId, setLeftVersionId] = useState<string | null>(null);
  const [rightVersionId, setRightVersionId] = useState<string | null>(null);

  const canCompare = versions.length >= 2;

  const handleAddComment = () => {
    if (!canAddComment) return;
    player.pause();
    setStampMs(player.getCurrentTimeMs());
    setDraftAnnotation(null);
    setIsDrawingActive(false);
    setComposerOpen(true);
  };

  function handleViewAnnotation(c: ThreadedComment) {
    if (!c.annotation) return;
    player.pause();
    player.seekToMs(c.timecodeMs);
    setViewingAnnotation(c.annotation);
  }

  // Escape while actively drawing returns to the text composer rather than
  // closing everything (CommentComposerModal isn't mounted during drawing,
  // so it can't handle this itself).
  useEffect(() => {
    if (!isDrawingActive) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setIsDrawingActive(false);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isDrawingActive]);

  useEffect(() => {
    if (isToken) setIsShareOpen(false);
  }, [isToken]);

  // Load comments (still fine to load; we just hide panel during compare)
  useEffect(() => {
    let cancelled = false;

    (async () => {
      if (mode === "token" && !token) {
        setIsLoadingComments(false);
        return;
      }

      try {
        setIsLoadingComments(true);
        setCommentError(null);

        const url = mode === "token" ? "/api/comments/list" : "/api/comments/list-owner";
        const body = mode === "token" ? { token, videoId } : { videoId };

        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "Failed to load comments");

        if (!cancelled) {
          // Comments still waiting in the outbox aren't on the server yet --
          // keep showing them, in their thread, alongside the loaded ones.
          const loaded: ThreadedComment[] = data.comments || [];
          setComments(
            outboxRef.current.reduce(
              (list, e) => insertComment(list, entryToComment(e, "queued")),
              loaded
            )
          );
        }
      } catch (err: any) {
        if (!cancelled) setCommentError(err?.message || "Failed to load comments");
      } finally {
        if (!cancelled) setIsLoadingComments(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [mode, token, videoId]);

  function enterComparisonView() {
    if (!canCompare) return;

    // Pause single-view player, close composer, hide comments
    player.pause();
    setComposerOpen(false);
    setCommentsOpen(false);

    // Default picks: current on left, some other on right
    setLeftVersionId(videoId);
    setRightVersionId(versions.find((v) => v !== videoId) ?? versions[0] ?? videoId);

    setIsComparing(true);
  }

  function exitComparisonView() {
    setIsComparing(false);
  }

  function toggleCompare() {
    if (isComparing) exitComparisonView();
    else enterComparisonView();
  }

  async function handlePostComment(opts?: { parentId?: string; timecodeMs?: number }) {
    if (!canAddComment) return;

    const isReply = Boolean(opts?.parentId);
    const trimmed = (isReply ? replyBody : commentBody).trim();
    if (!trimmed) {
      setCommentError("Type a comment first.");
      return;
    }
    if (mode === "token" && !token) {
      setCommentError("Missing token. Refresh and try again.");
      return;
    }

    const timecodeMs = Number(opts?.timecodeMs ?? stampMs ?? 0);
    const annotation = !isReply && !isEmptyAnnotation(draftAnnotation) ? draftAnnotation : null;
    const forScope = scope;

    // Saved to the outbox *before* the first attempt, so the comment
    // survives a dropped connection, a timeout, or the tab closing mid-send.
    const entry: OutboxEntry = {
      clientId: newClientId(),
      url: mode === "token" ? "/api/comments/create" : "/api/comments/create-owner",
      payload: {
        ...(mode === "token" ? { token } : {}),
        videoId,
        body: trimmed,
        timecodeMs,
        parentId: opts?.parentId ?? null,
        annotation: annotation ?? undefined,
      },
      parentId: opts?.parentId ?? null,
      timecodeMs,
      body: trimmed,
      annotation,
      role: mode === "owner" ? "OWNER" : "CLIENT",
      queuedAt: new Date().toISOString(),
    };

    function clearComposer() {
      if (isReply) {
        setReplyBody("");
        setReplyToId(null);
      } else {
        setCommentBody("");
        setDraftAnnotation(null);
        setIsDrawingActive(false);
        setComposerOpen(false);
      }
    }

    setCommentError(null);
    updateOutbox(forScope, (entries) => [...entries, entry]);

    // Earlier comments still queued (or a retry already running): this one
    // goes behind them, in order.
    if (flushingRef.current || outboxRef.current.length > 1) {
      setComments((prev) => insertComment(prev, entryToComment(entry, "queued")));
      clearComposer();
      void flushOutbox();
      return;
    }

    setComments((prev) => insertComment(prev, entryToComment(entry, "sending")));
    flushingRef.current = true;
    if (isReply) setIsReplying(true);
    else setIsPosting(true);

    try {
      const result = await deliver(entry, forScope);
      if (result.kind === "rejected") {
        // Refused outright (link revoked, comments turned off...): undo,
        // and leave the text in the box with the reason, as before.
        setComments((prev) => removeComment(prev, pendingId(entry.clientId)));
        setCommentError(result.error);
        return;
      }
      // Sent, or safely queued to send on reconnect -- either way it's saved.
      clearComposer();
    } finally {
      flushingRef.current = false;
      setIsPosting(false);
      setIsReplying(false);
    }
  }


  async function submitApproval(nextStatus: "APPROVED" | "CHANGES_REQUESTED", note?: string) {
    if (isToken && !token) return;
    if (mode === "client" && !shareId) return;
    if (!shareAuthToken) return;

    setIsSubmittingApproval(true);
    setRequestChangesError(null);

    try {
      const res = await fetch("/api/approvals/set", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: shareAuthToken,
          videoId,
          status: nextStatus,
          note,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to update approval status");

      setApprovalStatus(data.video?.approvalStatus ?? nextStatus);
      setApprovalUpdatedAt(data.video?.approvalUpdatedAt ?? new Date().toISOString());

      if (data.comment) {
        setComments((prev) => [...prev, data.comment as ThreadedComment]);
      }

      if (nextStatus === "CHANGES_REQUESTED") {
        setRequestChangesOpen(false);
        setRequestChangesNote("");
      }
    } catch (e: any) {
      if (nextStatus === "CHANGES_REQUESTED") {
        setRequestChangesError(e?.message || "Failed to send request");
      } else {
        setCommentError(e?.message || "Failed to update approval status");
      }
    } finally {
      setIsSubmittingApproval(false);
    }
  }

  function findCommentInTree(
    list: ThreadedComment[],
    commentId: string
  ): { node: ThreadedComment; parentId: string | null } | null {
    for (const c of list) {
      if (c.id === commentId) return { node: c, parentId: c.parentId };
      const found = findCommentInTree(c.replies || [], commentId);
      if (found) return found;
    }
    return null;
  }

  function removeCommentFromTree(list: ThreadedComment[], commentId: string): ThreadedComment[] {
    return list
      .filter((c) => c.id !== commentId)
      .map((c) => ({ ...c, replies: removeCommentFromTree(c.replies || [], commentId) }));
  }

  function insertCommentIntoTree(
    list: ThreadedComment[],
    node: ThreadedComment,
    parentId: string | null
  ): ThreadedComment[] {
    if (!parentId) return [...list, node];
    return list.map((c) => {
      if (c.id === parentId) return { ...c, replies: [...(c.replies || []), node] };
      return { ...c, replies: insertCommentIntoTree(c.replies || [], node, parentId) };
    });
  }

  async function handleDeleteComment(commentId: string) {
    if (!canManageComments) return;

    const found = findCommentInTree(comments, commentId);
    if (!found) return;

    setComments((prev) => removeCommentFromTree(prev, commentId));

    try {
      const res = await fetch("/api/comments/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commentId }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to delete comment");
    } catch (e: any) {
      setComments((prev) => insertCommentIntoTree(prev, found.node, found.parentId));
      setCommentError(e?.message || "Failed to delete comment");
    }
  }

  function updateCommentStatusInTree(
    list: ThreadedComment[],
    commentId: string,
    nextStatus: "OPEN" | "RESOLVED"
  ): ThreadedComment[] {
    return list.map((c) => {
      if (c.id === commentId) return { ...c, status: nextStatus };
      return {
        ...c,
        replies: updateCommentStatusInTree(c.replies || [], commentId, nextStatus),
      };
    });
  }

  async function handleToggleResolved(commentId: string, resolved: boolean) {
    if (!canManageComments) return;

    const nextStatus: "OPEN" | "RESOLVED" = resolved ? "RESOLVED" : "OPEN";
    const rollbackStatus: "OPEN" | "RESOLVED" = resolved ? "OPEN" : "RESOLVED";

    setComments((prev) => updateCommentStatusInTree(prev, commentId, nextStatus));

    try {
      const res = await fetch("/api/comments/toggle-resolved", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ commentId, resolved }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to toggle resolved");

      const serverStatus = data.updated?.status as "OPEN" | "RESOLVED" | undefined;
      if (serverStatus) {
        setComments((prev) => updateCommentStatusInTree(prev, commentId, serverStatus));
      }
    } catch (e: any) {
      setComments((prev) => updateCommentStatusInTree(prev, commentId, rollbackStatus));
      setCommentError(e?.message || "Failed to toggle resolved");
    }
  }

  // Build compare versions model (ordered stack). Each side fetches its own
  // signed playback URL (see VideoCompareView) rather than being passed one.
  const compareVersions = useMemo(() => {
    return versions.map((id, idx) => ({
      id,
      label: `v${idx + 1}`,
    }));
  }, [versions]);

  const compareLeft = leftVersionId ?? videoId;
  const compareRight =
    rightVersionId ??
    versions.find((v) => v !== compareLeft) ??
    versions[0] ??
    videoId;

  const showCommentsPanel = !isComparing;

  return (
    <div className="bg-[var(--surface-0)] text-[var(--text-1)] flex flex-col h-[100dvh]">
      <TopBar
        onBack={() => {
          if (backHref) router.push(backHref);
          else router.back();
        }}
        projectTitle={projectTitle ?? "Client Gallery"}
        videoTitle={currentLabel}
        version={videoId}
        versions={versions}
        onVersionChange={(nextId) => {
          if (!nextId || nextId === videoId) return;

          // If they change versions while comparing, exit compare so URL/state stays sane.
          if (isComparing) setIsComparing(false);

          if (mode === "token" && token) router.push(`/r/${token}/videos/${nextId}`);
          else if (mode === "client" && shareId) router.push(`/share/${shareId}/videos/${nextId}`);
          else if (mode === "owner" && backHref) router.push(`${backHref}/videos/${nextId}`);
          else router.push(`/videos/${nextId}`);
        }}
        canCompare={canCompare}
        isComparing={isComparing}
        onToggleCompare={toggleCompare}
        onSelectCompare={enterComparisonView}
        canDownload={canDownload}
        canShare={isOwner}
        onShare={() => setIsShareOpen(true)}
        onDownload={() => {
          window.location.href = downloadHref;
        }}
        commentsOpen={commentsOpen}
        onToggleComments={() => {
          if (isComparing) return;
          setCommentsOpen((v) => !v);
        }}
        showThemeToggle={!isOwner}
      />

      {!isComparing && (
        <ApprovalStatusBar
          isOwner={isOwner}
          canAct={canAddComment}
          status={approvalStatus}
          updatedAt={approvalUpdatedAt}
          isSubmitting={isSubmittingApproval}
          onApprove={() => submitApproval("APPROVED")}
          onRequestChanges={() => setRequestChangesOpen(true)}
          viewInfo={viewInfo}
        />
      )}

      {!isComparing && !isFirstVersion && (
        <ChangeNoteBar
          isOwner={isOwner}
          note={changeNote}
          onSave={saveChangeNote}
          isSaving={isSavingChangeNote}
        />
      )}

      {/* LAYOUT: hide comments column during compare.
          Below lg, comments render as a full-screen overlay (see CommentsPanel)
          instead of a side column, so the grid only ever has one real track.
          This is deliberately lg (1024px), not md (768px): a fixed 380px
          sidebar at md would eat most of the width on a portrait tablet
          (e.g. iPad at 768x1024), squeezing the video into a narrow column
          with huge unused letterbox bars above/below it. */}
      <div
        className={[
          "flex-1 min-h-0 overflow-hidden relative grid grid-cols-1",
          "lg:transition-[grid-template-columns] lg:duration-300 lg:ease-in-out",
          showCommentsPanel && commentsOpen
            ? "lg:grid-cols-[1fr_380px]"
            : "lg:grid-cols-[1fr_0px]",
        ].join(" ")}
      >
        <section ref={player.viewerRef} className="relative min-h-0 flex flex-col overflow-hidden">
          {/* COMPARE MODE */}
          {isComparing ? (
            <div className="flex-1 min-h-0">
              <VideoCompareScreen
                baseVideoId={videoId}
                versions={compareVersions}
                shareAuthToken={shareAuthToken}
                defaultLeftId={compareLeft}
                defaultRightId={compareRight}
              />
            </div>
          ) : (
            <>
              {/* SINGLE VIEW */}
              <div className="relative flex-1 min-h-0">
                <VideoStage
                  ref={player.videoRef}
                  className="h-full"
                  onLoadedMetadata={player.syncDuration}
                  onLoadedData={player.syncDuration}
                  onCanPlay={player.syncDuration}
                  onDurationChange={player.syncDuration}
                  onPlay={player.onPlay}
                  onPause={player.onPause}
                  onTimeUpdate={player.onTimeUpdate}
                />

                {player.sourceState !== "ready" && (
                  <div className="absolute inset-0 z-10 grid place-items-center bg-[var(--surface-0)]">
                    <div className="flex flex-col items-center gap-3 px-6 text-center">
                      {player.sourceState === "failed" ? (
                        <>
                          <div className="text-sm font-medium text-[var(--text-1)]">Processing failed</div>
                          <div className="max-w-xs text-xs text-[var(--text-3)]">
                            This video couldn't be processed. Try re-uploading it.
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[var(--border-2)] border-t-[var(--text-2)]" />
                          <div className="text-sm font-medium text-[var(--text-1)]">Processing your video…</div>
                          <div className="max-w-xs text-xs text-[var(--text-3)]">
                            This page will update on its own once it's ready — no need to refresh.
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {player.isCasting && (
                  <div className="absolute inset-0 grid place-items-center bg-black/90">
                    <div className="flex flex-col items-center gap-3 px-6 text-center">
                      <Cast className="h-10 w-10 text-[var(--text-2)]" />
                      <div className="text-sm font-medium text-[var(--text-1)]">
                        Casting to {player.castDeviceName ?? "your TV"}
                      </div>
                      <button
                        type="button"
                        onClick={player.stopCast}
                        className="rounded-lg border border-[var(--border-1)] px-3 py-1.5 text-xs font-semibold text-[var(--text-2)] hover:bg-[var(--surface-1)]"
                      >
                        Stop casting
                      </button>
                    </div>
                  </div>
                )}

                {isDrawingActive && (
                  <>
                    <DrawingOverlay
                      videoRef={player.videoRef}
                      interactive
                      value={draftAnnotation ?? { strokes: [] }}
                      onChange={setDraftAnnotation}
                    />

                    <div className="absolute inset-x-0 bottom-3 flex justify-center px-4">
                      <div className="flex items-center gap-2 rounded-xl border border-[var(--border-1)] bg-[var(--surface-0)]/95 px-3 py-2 shadow-2xl backdrop-blur">
                        <button
                          type="button"
                          onClick={() =>
                            setDraftAnnotation((prev) =>
                              prev && prev.strokes.length > 0
                                ? { strokes: prev.strokes.slice(0, -1) }
                                : prev
                            )
                          }
                          disabled={!draftAnnotation || draftAnnotation.strokes.length === 0}
                          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--text-2)] hover:bg-[var(--surface-2)] disabled:opacity-40"
                        >
                          <Undo2 className="h-3.5 w-3.5" />
                          Undo
                        </button>
                        <button
                          type="button"
                          onClick={() => setDraftAnnotation({ strokes: [] })}
                          disabled={!draftAnnotation || draftAnnotation.strokes.length === 0}
                          className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--text-2)] hover:bg-[var(--surface-2)] disabled:opacity-40"
                        >
                          <Eraser className="h-3.5 w-3.5" />
                          Clear
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsDrawingActive(false)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-solid)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-solid-fg)] hover:bg-[var(--accent-solid-hover)]"
                        >
                          <Check className="h-3.5 w-3.5" />
                          Done
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {!isDrawingActive && viewingAnnotation && (
                  <DrawingOverlay
                    videoRef={player.videoRef}
                    interactive={false}
                    value={viewingAnnotation}
                  />
                )}
              </div>

              <div className="shrink-0 bg-[var(--surface-0)]/90 backdrop-blur">
                <PlaybackControls
                  isPlaying={player.isPlaying}
                  onTogglePlay={player.togglePlay}
                  currentMs={player.currentMs}
                  durationMs={player.durationMs}
                  onSeek={player.seekToMs}
                  formatTime={player.formatTime}
                  markers={comments.map((c) => ({ id: c.id, timecodeMs: c.timecodeMs }))}
                  volume={player.volume}
                  muted={player.muted}
                  onToggleMute={player.toggleMute}
                  onVolumeChange={player.setVolumeSafe}
                  canAddComment={canAddComment}
                  onAddComment={handleAddComment}
                  loop={player.loop}
                  onToggleLoop={() => player.setLoop((v) => !v)}
                  playbackRate={player.playbackRate}
                  onPlaybackRateChange={player.setPlaybackRate}
                  qualityLevels={player.qualityLevels}
                  currentQualityIndex={player.currentQualityIndex}
                  isAutoQuality={player.isAutoQuality}
                  isHlsActive={player.isHlsActive}
                  onQualityChange={player.setQualityLevel}
                  isFullscreen={player.isFullscreen}
                  onToggleFullscreen={player.toggleFullscreen}
                  showAirPlay={player.isAirPlaySupported}
                  isAirPlayActive={player.isAirPlayActive}
                  onAirPlay={player.startAirPlay}
                  showCast={player.isCastAvailable}
                  isCasting={player.isCasting}
                  onCast={player.isCasting ? player.stopCast : player.startCast}
                />
              </div>

              <CommentComposerModal
                open={composerOpen && !isDrawingActive}
                onClose={() => setComposerOpen(false)}
                stampLabel={player.formatTime(stampMs)}
                body={commentBody}
                onBodyChange={setCommentBody}
                onSubmit={() => handlePostComment()}
                isPosting={isPosting}
                error={commentError}
                notice={isOnline ? null : connectionNotice}
                initials="BE"
                hasAnnotation={!isEmptyAnnotation(draftAnnotation)}
                onStartDrawing={() => setIsDrawingActive(true)}
                onRemoveAnnotation={() => setDraftAnnotation(null)}
              />
            </>
          )}
        </section>

        {/* COMMENTS (HIDDEN DURING COMPARE) */}
        {showCommentsPanel && (
          <CommentsPanel
            isToken={isToken}
            isOwner={isOwner}
            onToggleResolved={canManageComments ? handleToggleResolved : undefined}
            onDeleteComment={canManageComments ? handleDeleteComment : undefined}
            commentsOpen={commentsOpen}
            comments={comments}
            isLoadingComments={isLoadingComments}
            commentError={commentError}
            canAddComment={canAddComment}
            replyToId={replyToId}
            setReplyToId={setReplyToId}
            replyBody={replyBody}
            setReplyBody={setReplyBody}
            isReplying={isReplying}
            onSeek={player.seekToMs}
            formatTime={player.formatTime}
            onReplySubmit={({ parentId, timecodeMs }) =>
              handlePostComment({ parentId, timecodeMs })
            }
            onViewAnnotation={handleViewAnnotation}
            onDiscardFailed={handleDiscardFailed}
            notice={connectionNotice}
          />
        )}
      </div>

      {!isToken && (
        <ShareModal open={isShareOpen} onClose={() => setIsShareOpen(false)} videoId={videoId} />
      )}

      {!isOwner && (
        <RequestChangesModal
          open={requestChangesOpen}
          onClose={() => {
            setRequestChangesOpen(false);
            setRequestChangesError(null);
          }}
          note={requestChangesNote}
          onNoteChange={setRequestChangesNote}
          onSubmit={() => submitApproval("CHANGES_REQUESTED", requestChangesNote)}
          isSubmitting={isSubmittingApproval}
          error={requestChangesError}
        />
      )}
    </div>
  );
}