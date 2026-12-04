-- Per-share opt-out for client reply notifications (Manage shares).
ALTER TABLE "ShareLink" ADD COLUMN "notifyReplies" BOOLEAN NOT NULL DEFAULT true;
