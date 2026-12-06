-- DS hand-over relay (Dec 2026): a hand-over team's members' own addresses.
-- On a ticket handed over to that team, mail from (or copied to) one of these
-- people counts as the team's: filed as an internal note, never reopening the
-- ticket, and they get none of the ticket's workflow notices.
-- Additive only, safe to run twice. A constant default is a metadata-only
-- change in PostgreSQL 11+ (no table rewrite).

ALTER TABLE "team_forwards" ADD COLUMN IF NOT EXISTS "member_emails" TEXT[] NOT NULL DEFAULT '{}';
