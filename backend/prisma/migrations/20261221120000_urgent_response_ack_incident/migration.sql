-- Urgent response (QA 12-21). Additive only, safe to run twice.
--
-- Settings:
--   ack_enabled            the owner can say "I'm on it" (ticket page, e-mail, Teams, text)
--   owner_view_acks        the owner having the ticket open and focused for a minute pauses the clock 30 minutes
--   after_hours_auto_page  a ticket the AI rates Urgent after hours pages on-call and goes to them
ALTER TABLE "urgent_response_settings"
  ADD COLUMN IF NOT EXISTS "ack_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "owner_view_acks" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "after_hours_auto_page" BOOLEAN NOT NULL DEFAULT false;

-- Clocks: one incident per ticket. The team is told once per incident, measured
-- from the first clock start; a move restarts the owner's clock but not the incident.
--   incident_started_at  when the first clock of this incident started
--   team_notified_at     when the team was told (once per incident)
--   paused_until         the owner's "opened it" soft acknowledgement holds the clock until then
ALTER TABLE "urgent_response_clocks"
  ADD COLUMN IF NOT EXISTS "incident_started_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "team_notified_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "paused_until" TIMESTAMPTZ(6);

-- IT (workspace 1) pages on-call automatically after hours (asked 19 Dec 2026).
-- Written with an audit row like a save from the Rules tab; only once.
UPDATE "urgent_response_settings" SET "after_hours_auto_page" = true
 WHERE "workspace_id" = 1 AND "after_hours_auto_page" = false
   AND NOT EXISTS (SELECT 1 FROM "urgent_response_settings_changes" c WHERE c."workspace_id" = 1 AND c."field" = 'afterHoursAutoPage');
INSERT INTO "urgent_response_settings_changes" ("workspace_id", "changed_by", "changed_by_name", "field", "before", "after")
SELECT 1, 'migration 20261221120000', 'Ticket Pulse release 4.4.89', 'afterHoursAutoPage', 'false'::jsonb, 'true'::jsonb
 WHERE EXISTS (SELECT 1 FROM "urgent_response_settings" s WHERE s."workspace_id" = 1 AND s."after_hours_auto_page" = true)
   AND NOT EXISTS (SELECT 1 FROM "urgent_response_settings_changes" c WHERE c."workspace_id" = 1 AND c."field" = 'afterHoursAutoPage');
