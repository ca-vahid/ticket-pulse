-- Hand-over to another team (DS hand-over, Nov 2026): a team-forward row can
-- hand a ticket over (forward it, tell the requester, close it here), and the
-- ticket records which team took it, when and who handed it over.
-- Additive only, safe to run twice. Nullable columns and constant defaults are
-- metadata-only changes in PostgreSQL 11+ (no table rewrite on "tickets").

ALTER TABLE "team_forwards" ADD COLUMN IF NOT EXISTS "handover_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "team_forwards" ADD COLUMN IF NOT EXISTS "show_in_assignee" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "team_forwards" ADD COLUMN IF NOT EXISTS "notify_requester" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "handed_over_to" TEXT;
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "handed_over_at" TIMESTAMPTZ(6);
ALTER TABLE "tickets" ADD COLUMN IF NOT EXISTS "handed_over_by" TEXT;
