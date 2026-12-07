-- 1-year log retention (7 Dec 2026, logRetentionService): age indexes so the
-- nightly prune finds "the newest row older than the cutoff" and walks the
-- old rows without scanning the tables. Existing composite indexes lead with
-- workspace_id / provider / workflow_id, so none of them serves a plain age range.
-- assignment_pipeline_runs(created_at) already exists; the steps tables are
-- reached through their run (pipeline_run_id / run_id indexes).
-- Plus the three soft links the "keep this run" checks probe for every
-- candidate run, which had no index: ticket_hand_backs(pipeline_run_id),
-- ticket_proposed_replies(workflow_run_id), auto_help_pending_acks(workflow_run_id).
--
-- PRODUCTION: apply BY HAND first, one at a time, with CREATE INDEX CONCURRENTLY
-- (never lock a live table — notification_deliveries and ai_provider_attempts
-- are written all day), using these exact names, then record this migration as
-- applied. A migration runs in a transaction, where CONCURRENTLY is not
-- allowed, so this file uses plain CREATE INDEX IF NOT EXISTS: a no-op once the
-- indexes exist, a normal build on a fresh or dev database. Additive, safe to
-- run twice.
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "notification_workflow_runs_started_at_idx" ON "notification_workflow_runs" ("started_at");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "notification_deliveries_created_at_idx" ON "notification_deliveries" ("created_at");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "ai_provider_attempts_started_at_idx" ON "ai_provider_attempts" ("started_at");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "ai_provider_health_events_created_at_idx" ON "ai_provider_health_events" ("created_at");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_hand_backs_pipeline_run" ON "ticket_hand_backs" ("pipeline_run_id");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "ticket_proposed_replies_workflow_run_id_idx" ON "ticket_proposed_replies" ("workflow_run_id");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_auto_help_pending_acks_workflow_run" ON "auto_help_pending_acks" ("workflow_run_id");

CREATE INDEX IF NOT EXISTS "notification_workflow_runs_started_at_idx"
  ON "notification_workflow_runs" ("started_at");

CREATE INDEX IF NOT EXISTS "notification_deliveries_created_at_idx"
  ON "notification_deliveries" ("created_at");

CREATE INDEX IF NOT EXISTS "ai_provider_attempts_started_at_idx"
  ON "ai_provider_attempts" ("started_at");

CREATE INDEX IF NOT EXISTS "ai_provider_health_events_created_at_idx"
  ON "ai_provider_health_events" ("created_at");

CREATE INDEX IF NOT EXISTS "idx_hand_backs_pipeline_run"
  ON "ticket_hand_backs" ("pipeline_run_id");

CREATE INDEX IF NOT EXISTS "ticket_proposed_replies_workflow_run_id_idx"
  ON "ticket_proposed_replies" ("workflow_run_id");

CREATE INDEX IF NOT EXISTS "idx_auto_help_pending_acks_workflow_run"
  ON "auto_help_pending_acks" ("workflow_run_id");
