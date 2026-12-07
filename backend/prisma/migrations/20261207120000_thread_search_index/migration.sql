-- Perf Phase 3G (7 Dec 2026): a slim search table for message-text search.
--
-- The header search's "conversations" section ranked matches with
-- ts_rank(to_tsvector(body_text)), re-parsing every matching body (a common
-- word matches thousands of long e-mails), and with 4 MB work_mem the bitmap
-- over the 1.65 GB ticket_thread_entries heap goes lossy, so rechecks re-parse
-- too (~2.4 s). This table keeps one row per searchable entry with the parsed
-- tsvector STORED: ranking reads `tsv`, nothing is re-parsed, and the rows are
-- small (no bodies), so a lossy recheck is cheap. ticket_thread_entries itself
-- is not rewritten or altered.
--
-- HOW TO APPLY (production; safe before the merge): as ONE transaction, so a
-- lock timeout rolls everything back instead of leaving half of it:
--   psql "<url>" -1 -v ON_ERROR_STOP=1 -f prisma/migrations/20261207120000_thread_search_index/migration.sql
-- then record it:  npx prisma migrate resolve --applied 20261207120000_thread_search_index
-- Every statement is idempotent (IF NOT EXISTS / OR REPLACE): re-running is a
-- no-op, so on a lock timeout just run it again.
--
-- What it does NOT create: the GIN index on `tsv`. Building it on the empty
-- table would make the backfill maintain it row by row (slower, and a bloated
-- index). It is built once, after the backfill, with CREATE INDEX
-- CONCURRENTLY by `node scripts/backfill-thread-search.mjs --build-index`
-- (which also runs ANALYZE). Migration 20261207120100_thread_search_tsv_index
-- records that index for Prisma (a no-op once --build-index has run). Search
-- refuses to read this table until that index exists and is valid.
--
-- No other indexes: the search query filters workspace, date window and open
-- tickets on the rows the GIN match returns (see buildConversationSql), so a
-- (workspace_id, occurred_at) or (ticket_id) btree would only cost writes.
-- Deletes find rows by the primary key (entry_id) through the FK cascade.
--
-- Rows come from scripts/backfill-thread-search.mjs, in small batches; the
-- triggers below keep new and edited entries current from the moment this
-- commits, so the backfill only has to cover what existed before. Search reads
-- this table only when the switch is on (app_settings `thread_search_table` =
-- 'on', or env THREAD_SEARCH_TABLE=on) AND the GIN index is valid; until then
-- the old query runs and this table is just kept up to date.
--
-- Locks: CREATE TABLE ... REFERENCES and CREATE TRIGGER each take a SHARE ROW
-- EXCLUSIVE lock on ticket_thread_entries (blocks writes, not reads) until the
-- transaction commits — milliseconds. lock_timeout makes it fail fast instead
-- of queueing behind a long transaction and stalling the app's writes.
--
-- WARNING: the trigger function and triggers are not expressible in
-- schema.prisma. `prisma migrate diff` does not manage triggers, so it will
-- not propose dropping them, but never hand-edit them away either: without
-- them the table drifts from the threads.
--
-- ROLLBACK (the app keeps working on the old query while the switch is off).
-- THE ORDER IS MANDATORY: drop both triggers FIRST, then the function, then
-- the table. Dropping only the table leaves the triggers calling a function
-- that inserts into a missing table, and EVERY thread-entry INSERT fails.
-- Run as one transaction (psql -1); on a lock timeout, re-run it:
--   SET lock_timeout = '2s';
--   DROP TRIGGER IF EXISTS ticket_thread_search_ins ON ticket_thread_entries;
--   DROP TRIGGER IF EXISTS ticket_thread_search_upd ON ticket_thread_entries;
--   DROP FUNCTION IF EXISTS ticket_thread_search_sync();
--   DROP TABLE IF EXISTS ticket_thread_search;
--   DELETE FROM _prisma_migrations WHERE migration_name IN
--     ('20261207120000_thread_search_index', '20261207120100_thread_search_tsv_index');
-- (Dropping the table also drops the GIN index; turn the switch off first.)

SET lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS "ticket_thread_search" (
  "entry_id"     INTEGER      NOT NULL,
  "ticket_id"    INTEGER      NOT NULL,
  "workspace_id" INTEGER      NOT NULL,
  "occurred_at"  TIMESTAMP(3) NOT NULL,
  "is_private"   BOOLEAN      NOT NULL DEFAULT false,
  "tsv"          tsvector     NOT NULL,
  CONSTRAINT "ticket_thread_search_pkey" PRIMARY KEY ("entry_id"),
  -- A deleted entry (or a deleted ticket, which cascades to its entries)
  -- removes its search row through this cascade; no DELETE trigger needed.
  CONSTRAINT "ticket_thread_search_entry_id_fkey" FOREIGN KEY ("entry_id")
    REFERENCES "ticket_thread_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- One row per entry whose body has at least one searchable word. Privacy is
-- the app's own rule (conversationParticipantsService / handOverForward):
-- is_private = true OR visibility = 'private' (case-insensitive). The body is
-- cut at 100,000 characters before parsing so one huge pasted log can never
-- produce a tsvector over Postgres' 1 MB limit and fail the thread write.
-- An entry whose body is empty, NULL, or only stop words has no row (it could
-- never match a search), and an edit that empties a body removes its row.
CREATE OR REPLACE FUNCTION ticket_thread_search_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_tsv tsvector;
BEGIN
  v_tsv := to_tsvector('english', coalesce(left(NEW.body_text, 100000), ''));
  IF length(v_tsv) = 0 THEN
    IF TG_OP = 'UPDATE' THEN
      DELETE FROM ticket_thread_search WHERE entry_id = NEW.id;
    END IF;
    RETURN NULL;
  END IF;
  INSERT INTO ticket_thread_search (entry_id, ticket_id, workspace_id, occurred_at, is_private, tsv)
  VALUES (
    NEW.id, NEW.ticket_id, NEW.workspace_id, NEW.occurred_at,
    coalesce(NEW.is_private, false) OR lower(coalesce(NEW.visibility, '')) = 'private',
    v_tsv
  )
  ON CONFLICT (entry_id) DO UPDATE SET
    ticket_id    = EXCLUDED.ticket_id,
    workspace_id = EXCLUDED.workspace_id,
    occurred_at  = EXCLUDED.occurred_at,
    is_private   = EXCLUDED.is_private,
    tsv          = EXCLUDED.tsv;
  RETURN NULL;
END;
$$;

-- Two triggers on one function: the UPDATE one only fires when a column the
-- search row copies actually changed (FreshService re-syncs rewrite body_text
-- with the same text; those skip the re-parse). PostgreSQL 14+ (prod is 16).
CREATE OR REPLACE TRIGGER ticket_thread_search_ins
  AFTER INSERT ON ticket_thread_entries
  FOR EACH ROW EXECUTE FUNCTION ticket_thread_search_sync();

CREATE OR REPLACE TRIGGER ticket_thread_search_upd
  AFTER UPDATE OF body_text, is_private, visibility, occurred_at, ticket_id, workspace_id ON ticket_thread_entries
  FOR EACH ROW
  WHEN (
    OLD.body_text    IS DISTINCT FROM NEW.body_text
    OR OLD.is_private   IS DISTINCT FROM NEW.is_private
    OR OLD.visibility   IS DISTINCT FROM NEW.visibility
    OR OLD.occurred_at  IS DISTINCT FROM NEW.occurred_at
    OR OLD.ticket_id    IS DISTINCT FROM NEW.ticket_id
    OR OLD.workspace_id IS DISTINCT FROM NEW.workspace_id
  )
  EXECUTE FUNCTION ticket_thread_search_sync();

RESET lock_timeout;
