"use client";

import { useEffect, useRef } from "react";

const DEBOUNCE_MS = 15 * 60 * 1000; // 15 minutes of inactivity after the last comment

type Opts = {
  enabled: boolean;
  /** Flush endpoint: client comments -> /api/comments/notify-flush, owner replies -> /api/owner/replies/notify-flush. */
  url: string;
  /** JSON body for the endpoint; null means "can't flush" (e.g. no token yet). */
  payload: Record<string, unknown> | null;
  videoId: string;
  /** Bump this whenever a new comment/reply is successfully posted, to reset the debounce timer. */
  commentsVersion: number;
};

/**
 * Batches notifications instead of firing one per comment -- client comments
 * to the agency (lib/notify/flushCommentNotifications.ts) and the agency's
 * replies to clients (lib/notify/flushReplyNotifications.ts): flushes 15 minutes
 * after the reviewer's last comment, or immediately if they leave the page
 * or switch to another video in the gallery first. A daily cron
 * (app/api/cron/flush-comment-notifications/route.ts) is the fallback for
 * cases neither signal catches (tab killed, network failure, etc.).
 */
export function useFlushCommentNotifications({ enabled, url, payload, videoId, commentsVersion }: Opts) {
  // A ref (not useCallback) so effects below can add listeners once and
  // still always call the latest enabled/token/videoId via this closure.
  const flush = useRef<() => void>(() => {});
  flush.current = () => {
    if (!enabled || !payload) return;
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {});
  };

  // Effect A: debounce -- reset a 15-minute timer every time a new comment lands.
  useEffect(() => {
    if (!enabled || commentsVersion === 0) return;

    const timer = setTimeout(() => flush.current(), DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, commentsVersion]);

  // Effect B: flush immediately if the reviewer leaves the tab/page.
  useEffect(() => {
    if (!enabled) return;

    function onPageHide() {
      flush.current();
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") flush.current();
    }

    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled]);

  // Effect C: flush when switching to a different video within the same
  // gallery (in-app navigation -- no real page unload, so B won't fire).
  useEffect(() => {
    if (!enabled) return;
    return () => flush.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, videoId]);
}
