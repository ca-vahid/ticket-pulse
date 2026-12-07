-- WARNING: tickets_subject_trgm_idx, requesters_name_ilike_trgm_idx,
-- requesters_email_ilike_trgm_idx (GIN trigram) and the partial indexes
-- tickets_requester_unlinked_idx, tickets_csat_pending_idx and
-- tickets_origin_ws_idx are NOT in schema.prisma (Prisma cannot express them).
-- `prisma migrate dev` / `migrate diff` will therefore propose DROP INDEX for
-- them. NEVER accept or apply such a drop — search, requester linking and the
-- CSAT job depend on them. Edit any generated migration to remove those lines.
--
-- Performance plan Phase 0 (6 Dec 2026, plans/PERF_SNAPPY_PLAN.md): indexes for
-- the queries that read the whole workspace once tickets grew to 148k rows.
--
-- These were already built BY HAND in production with CREATE INDEX CONCURRENTLY
-- (migration-index-locks rule: never lock a live table). A migration runs in a
-- transaction, where CONCURRENTLY is not allowed, so this file uses plain
-- CREATE INDEX IF NOT EXISTS with the exact production names: on production it
-- is a no-op, on a fresh or dev database it builds them. Additive, safe to run
-- twice. On a large non-production copy, build them CONCURRENTLY by hand first.

-- sync_logs: "latest successful sync of type X", "running syncs", "recent logs".
CREATE INDEX IF NOT EXISTS "sync_logs_ws_status_type_completed_idx"
  ON "sync_logs" ("workspace_id", "status", "syncType", "completed_at" DESC);
CREATE INDEX IF NOT EXISTS "sync_logs_ws_status_started_idx"
  ON "sync_logs" ("workspace_id", "status", "started_at");
CREATE INDEX IF NOT EXISTS "sync_logs_ws_started_idx"
  ON "sync_logs" ("workspace_id", "started_at" DESC);

-- tickets: default list sort (created, newest first) and every Analytics range.
CREATE INDEX IF NOT EXISTS "tickets_ws_created_at_idx"
  ON "tickets" ("workspace_id", "created_at" DESC);

-- Trigram indexes for ILIKE '%…%' (Prisma's `contains, mode: insensitive`).
-- The lower() trigram indexes from search v3 serve the fuzzy similarity query
-- only; ILIKE on the bare column needs these. Not expressible in schema.prisma.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS "tickets_subject_trgm_idx"
  ON "tickets" USING GIN ("subject" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "requesters_name_ilike_trgm_idx"
  ON "requesters" USING GIN ("name" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "requesters_email_ilike_trgm_idx"
  ON "requesters" USING GIN ("email" gin_trgm_ops);

-- Partial indexes for background jobs (not expressible in schema.prisma).
-- Requester linking: only tickets that still lack a local requester.
CREATE INDEX IF NOT EXISTS "tickets_requester_unlinked_idx"
  ON "tickets" ("requester_freshservice_id")
  WHERE "requester_id" IS NULL AND "requester_freshservice_id" IS NOT NULL;
-- CSAT pick: tickets without a survey response, least recently checked first.
CREATE INDEX IF NOT EXISTS "tickets_csat_pending_idx"
  ON "tickets" ("workspace_id", "csat_checked_at" ASC NULLS FIRST, "created_at" DESC)
  WHERE "csat_response_id" IS NULL;
-- Mirror / FreshService-linked tickets per origin and workspace.
CREATE INDEX IF NOT EXISTS "tickets_origin_ws_idx"
  ON "tickets" ("origin", "workspace_id")
  WHERE "freshservice_ticket_id" IS NOT NULL;
