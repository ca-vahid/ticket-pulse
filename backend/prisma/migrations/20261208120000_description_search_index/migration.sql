-- Perf Phase 3H (8 Dec 2026): a slim search table for ticket descriptions.
--
-- Phase 3G moved the header search's message half onto ticket_thread_search
-- (~29 ms). The other half of the same query, the ticket's own subject +
-- description, still matched tickets_fts_idx and then ranked with
-- ts_rank(to_tsvector(subject || ' ' || description_text)): a common word
-- re-parses thousands of long descriptions, and the bitmap heap scan rechecks
-- (re-parses) too (~1.7 s in production). This table keeps one row per ticket
-- with the parsed tsvector STORED, exactly the tickets_fts_idx expression, so
-- ranking reads `tsv` and nothing is re-parsed. The rows are small (no text),
-- so a lossy recheck is cheap. `tickets` itself is not rewritten or altered.
--
-- Only workspace_id and created_at are copied: the query's workspace filter
-- and the description's date (its occurred_at and the 12-month window). The
-- rest stays on `tickets`, read the way the message half already reads it:
-- the open-ticket scope through the once-per-query hashed list of open ticket
-- ids, and the noise/grouping rule in the `visible` step (a primary-key join
-- for every hit, which the count needs anyway). Status and noise change long
-- after a ticket is written, so copying them would mean far more trigger
-- traffic for no gain. See buildConversationSql.
--
-- HOW TO APPLY (production; safe before the merge): as ONE transaction, so a
-- lock timeout rolls everything back instead of leaving half of it:
--   psql "<url>" -1 -v ON_ERROR_STOP=1 -f prisma/migrations/20261208120000_description_search_index/migration.sql
-- then record it:  npx prisma migrate resolve --applied 20261208120000_description_search_index
-- Every statement is idempotent (IF NOT EXISTS / OR REPLACE): re-running is a
-- no-op, so on a lock timeout just run it again.
--
-- What it does NOT create: the GIN index on `tsv`. Building it on the empty
-- table would make the backfill maintain it row by row (slower, and a bloated
-- index). It is built once, after the backfill, with CREATE INDEX
-- CONCURRENTLY by `node scripts/backfill-thread-search.mjs --target
-- descriptions --build-index` (which also runs ANALYZE). Migration
-- 20261208120100_description_search_tsv_index records that index for Prisma
-- (a no-op once --build-index has run). Search refuses to read this table
-- until that index exists and is valid, so an empty or half-filled table is
-- never searched while the index is missing.
--
-- No other indexes: the search query filters workspace, date window and open
-- tickets on the rows the GIN match returns, so a btree would only cost
-- writes. Deletes find rows by the primary key (ticket_id) through the FK
-- cascade.
--
-- Rows come from scripts/backfill-thread-search.mjs --target descriptions, in
-- small batches; the triggers below keep new and edited tickets current from
-- the moment this commits, so the backfill only has to cover what existed
-- before. Search reads this table only when the switch is on (app_settings
-- `thread_search_table` = 'on', or env THREAD_SEARCH_TABLE=on; the same switch
-- as the message table) AND this table's GIN index is valid; until then the
-- description half runs the old expression and this table is just kept up to
-- date.
--
-- Locks: CREATE TABLE ... REFERENCES and CREATE TRIGGER each take a SHARE ROW
-- EXCLUSIVE lock on tickets (blocks writes, not reads) until the transaction
-- commits — milliseconds. lock_timeout makes it fail fast instead of queueing
-- behind a long transaction (a sync batch) and stalling the app's writes.
--
-- WARNING: the trigger function and triggers are not expressible in
-- schema.prisma. `prisma migrate diff` does not manage triggers, so it will
-- not propose dropping them, but never hand-edit them away either: without
-- them the table drifts from the tickets.
--
-- ROLLBACK (the app keeps working on the old expression once the index is
-- gone; the message table is not affected).
-- THE ORDER IS MANDATORY: drop both triggers FIRST, then the function, then
-- the table. Dropping only the table leaves the triggers calling a function
-- that inserts into a missing table, and EVERY ticket INSERT fails.
-- Run as one transaction (psql -1); on a lock timeout, re-run it:
--   SET lock_timeout = '2s';
--   DROP TRIGGER IF EXISTS ticket_description_search_ins ON tickets;
--   DROP TRIGGER IF EXISTS ticket_description_search_upd ON tickets;
--   DROP FUNCTION IF EXISTS ticket_description_search_sync();
--   DROP TABLE IF EXISTS ticket_description_search;
--   DELETE FROM _prisma_migrations WHERE migration_name IN
--     ('20261208120000_description_search_index', '20261208120100_description_search_tsv_index');
-- (Dropping the table also drops the GIN index, which turns the description
-- half back to the old expression within a minute; the switch can stay on.)

SET lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS "ticket_description_search" (
  "ticket_id"    INTEGER      NOT NULL,
  "workspace_id" INTEGER      NOT NULL,
  "created_at"   TIMESTAMP(3) NOT NULL,
  "tsv"          tsvector     NOT NULL,
  CONSTRAINT "ticket_description_search_pkey" PRIMARY KEY ("ticket_id"),
  -- A deleted ticket removes its search row through this cascade; no DELETE
  -- trigger needed.
  CONSTRAINT "ticket_description_search_ticket_id_fkey" FOREIGN KEY ("ticket_id")
    REFERENCES "tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- One row per ticket whose subject + description has at least one searchable
-- word: exactly the tickets_fts_idx expression, with the description cut at
-- 100,000 characters before parsing (as ticket_thread_search_sync does) so one
-- huge pasted log can never produce a tsvector over Postgres' 1 MB limit and
-- fail the ticket write. A ticket whose subject and description are empty,
-- NULL, or only stop words has no row (it could never match a search), and an
-- edit that empties them removes its row.
CREATE OR REPLACE FUNCTION ticket_description_search_sync() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_tsv tsvector;
BEGIN
  v_tsv := to_tsvector('english', coalesce(NEW.subject, '') || ' ' || coalesce(left(NEW.description_text, 100000), ''));
  IF length(v_tsv) = 0 THEN
    IF TG_OP = 'UPDATE' THEN
      DELETE FROM ticket_description_search WHERE ticket_id = NEW.id;
    END IF;
    RETURN NULL;
  END IF;
  INSERT INTO ticket_description_search (ticket_id, workspace_id, created_at, tsv)
  VALUES (NEW.id, NEW.workspace_id, NEW.created_at, v_tsv)
  ON CONFLICT (ticket_id) DO UPDATE SET
    workspace_id = EXCLUDED.workspace_id,
    created_at   = EXCLUDED.created_at,
    tsv          = EXCLUDED.tsv;
  RETURN NULL;
END;
$$;

-- Two triggers on one function: the UPDATE one only fires when a column the
-- search row copies (or parses) actually changed. The sync rewrites tickets
-- constantly with the same subject and description; those skip the re-parse,
-- and updates that touch neither column (status, assignee, timestamps) do not
-- fire it at all. PostgreSQL 14+ (prod is 16).
CREATE OR REPLACE TRIGGER ticket_description_search_ins
  AFTER INSERT ON tickets
  FOR EACH ROW EXECUTE FUNCTION ticket_description_search_sync();

CREATE OR REPLACE TRIGGER ticket_description_search_upd
  AFTER UPDATE OF subject, description_text, workspace_id, created_at ON tickets
  FOR EACH ROW
  WHEN (
    OLD.subject          IS DISTINCT FROM NEW.subject
    OR OLD.description_text IS DISTINCT FROM NEW.description_text
    OR OLD.workspace_id     IS DISTINCT FROM NEW.workspace_id
    OR OLD.created_at       IS DISTINCT FROM NEW.created_at
  )
  EXECUTE FUNCTION ticket_description_search_sync();

RESET lock_timeout;
