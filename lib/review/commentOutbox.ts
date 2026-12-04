import type { Annotation } from "@/lib/annotations/types";

/**
 * Browser-side persistence for the review screen's comments, so a flaky or
 * dropped connection never loses a reviewer's work:
 *
 * - Outbox: comments the reviewer has posted that haven't reached the
 *   server yet. Each carries a clientId the create routes dedupe on
 *   (Comment.clientId), so resending one that actually landed is harmless.
 * - Draft: the comment (or reply) still being written, so a refresh or
 *   closed tab doesn't lose it.
 *
 * Both are keyed per review scope (who's reviewing + which video) and live
 * only in this browser's localStorage. Every access is wrapped in try/catch:
 * private browsing or blocked storage just means no persistence, never a
 * broken screen.
 */

export type OutboxEntry = {
  clientId: string;
  url: string;
  payload: Record<string, unknown>;
  // Where to show the queued comment in the thread.
  parentId: string | null;
  timecodeMs: number;
  body: string;
  annotation: Annotation | null;
  role: "OWNER" | "CLIENT";
  queuedAt: string;
};

export type CommentDraft = {
  body: string;
  stampMs: number;
  annotation: Annotation | null;
  composerOpen: boolean;
  replyToId: string | null;
  replyBody: string;
};

const OUTBOX_PREFIX = "filmnotes:comment-outbox:v1:";
const DRAFT_PREFIX = "filmnotes:comment-draft:v1:";

/** One scope per reviewer identity + video: a share token, or the owner app. */
export function reviewScope(mode: string, token: string | undefined, videoId: string): string {
  return `${mode}:${token ?? "owner"}:${videoId}`;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full/blocked -- the in-memory state still works this session.
  }
}

export function loadOutbox(scope: string): OutboxEntry[] {
  const entries = readJson<OutboxEntry[]>(OUTBOX_PREFIX + scope);
  return Array.isArray(entries) ? entries.filter((e) => e && typeof e.clientId === "string") : [];
}

export function saveOutbox(scope: string, entries: OutboxEntry[]) {
  writeJson(OUTBOX_PREFIX + scope, entries.length ? entries : null);
}

export function loadDraft(scope: string): CommentDraft | null {
  return readJson<CommentDraft>(DRAFT_PREFIX + scope);
}

export function saveDraft(scope: string, draft: CommentDraft | null) {
  writeJson(DRAFT_PREFIX + scope, draft);
}

export function newClientId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // crypto.randomUUID needs a secure context; share links are always
    // https, but stay safe on anything else.
    return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
}

export type SendResult =
  | { kind: "sent"; comment: Record<string, unknown> }
  // Worth trying again later: no connection, timeout, server hiccup.
  | { kind: "retry" }
  // Won't succeed by retrying (link revoked, comments disabled, etc.).
  | { kind: "rejected"; error: string };

const SEND_TIMEOUT_MS = 20_000;

export async function sendOutboxEntry(entry: OutboxEntry): Promise<SendResult> {
  let res: Response;
  try {
    res = await fetch(entry.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...entry.payload, clientId: entry.clientId }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    // Offline, DNS failure, or timed out on a slow connection. If it timed
    // out after actually landing, the retry's clientId dedupes it.
    return { kind: "retry" };
  }

  const data = await res.json().catch(() => null);

  if (res.ok && data?.comment) return { kind: "sent", comment: data.comment };
  if (res.status >= 500 || res.status === 408 || res.status === 429) return { kind: "retry" };
  return { kind: "rejected", error: data?.error || `Couldn't post comment (${res.status})` };
}
