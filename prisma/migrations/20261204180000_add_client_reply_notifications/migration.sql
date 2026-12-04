-- Client reply notifications (lib/notify/flushReplyNotifications.ts).
ALTER TABLE "Org" ADD COLUMN "clientReplyNotify" TEXT NOT NULL DEFAULT 'EMAIL';
ALTER TABLE "ShareLink" ADD COLUMN "repliesNotifiedThroughAt" TIMESTAMP(3);

-- Every reply that already exists counts as notified: owners have already
-- answered these clients by other means, and the feature must never send a
-- backlog of old replies the first time it runs.
UPDATE "ShareLink" SET "repliesNotifiedThroughAt" = NOW();
