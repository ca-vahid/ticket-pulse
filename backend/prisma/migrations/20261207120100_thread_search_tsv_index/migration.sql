-- Perf Phase 3G (7 Dec 2026): the GIN index on ticket_thread_search.tsv.
--
-- PRODUCTION: do NOT apply this file to build the index. Build it AFTER the
-- backfill with CREATE INDEX CONCURRENTLY:
--   node scripts/backfill-thread-search.mjs --prod --build-index
-- (drops an INVALID leftover first, retries on lock timeouts, then ANALYZE).
-- Once that has run, this statement is a no-op (IF NOT EXISTS, same name and
-- definition), so just record it:
--   npx prisma migrate resolve --applied 20261207120100_thread_search_tsv_index
--
-- Why a migration at all: schema.prisma declares this index on the
-- TicketThreadSearch model (@@index([tsv], type: Gin)). With it here,
-- `prisma migrate diff` is clean against the migration history AND against a
-- production database where --build-index created it — neither side proposes
-- a CREATE or a DROP. On a fresh or dev database `prisma migrate deploy` runs
-- this plainly, which is fine there (small table, nobody waiting on it).
-- A migration runs in a transaction, where CONCURRENTLY is not allowed, hence
-- the split.
CREATE INDEX IF NOT EXISTS "ticket_thread_search_tsv_idx"
  ON "ticket_thread_search" USING GIN ("tsv");
