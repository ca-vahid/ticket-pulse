-- Semantic search (8 Dec 2026): a pgvector copy of ticket_embeddings.embedding.
--
-- Owner decisions (8 Dec 2026): pgvector enabled, ALL history embedded, the
-- header search shows meaning matches as their own "Similar meaning" section.
-- ticket_embeddings keeps its float8[] `embedding` (the source of truth that
-- ticketSimilaritySearchService and the related-tickets card read); this adds
-- `vec vector(256)`, the same numbers as a pgvector value, so an HNSW index
-- can rank by cosine distance in the database (semanticSearchService).
--
-- Why a trigger and not an app-side write: Prisma cannot write an
-- Unsupported("vector") column, so every writer (upsertForTicket, the
-- sweeps, embedTicketBatch, scripts, a hand-run UPDATE) would need a raw SQL
-- follow-up, and one forgotten path leaves rows the search never finds. A
-- BEFORE INSERT / BEFORE UPDATE OF embedding trigger sets NEW.vec in the same
-- row write: no second statement, no window where the two disagree, and a
-- writer that does not know `vec` exists stays correct. The cost is one
-- 256-number cast per embedding write.
--
-- The trigger never fails a write: an embedding that is NULL, not a flat
-- (one-dimensional) list of 256 numbers, or holds NULL / NaN / Infinity (pgvector rejects those) gets vec =
-- NULL, and search ignores that row. Checked up front rather than with an
-- EXCEPTION block, which would open a subtransaction per row (a 2,000-row
-- backfill batch would overflow the subtransaction cache).
--
-- Dev databases without pgvector: the DO block below skips the extension,
-- column and trigger with a NOTICE, so `prisma migrate deploy` still runs;
-- the search section then stays empty there (it checks the column + index).
--
-- HOW TO APPLY (production; safe before the merge), as ONE transaction:
--   psql "<url>" -1 -v ON_ERROR_STOP=1 -f prisma/migrations/20261208130000_ticket_embeddings_vec/migration.sql
-- then record it:  npx prisma migrate resolve --applied 20261208130000_ticket_embeddings_vec
-- Every statement is idempotent (IF NOT EXISTS / OR REPLACE): on a lock
-- timeout, run it again. Then fill `vec` for the rows written before the
-- trigger existed (the trigger only sees new writes):
--   node scripts/embed-all-tickets.mjs --prod --backfill-vec
-- which runs, in id ranges of 2,000, each its own short transaction:
--   UPDATE ticket_embeddings SET embedding = embedding
--   WHERE id > $lo AND id <= $hi AND vec IS NULL AND embedding IS NOT NULL;
-- (SET embedding = embedding fires the trigger, so the backfill uses the very
-- same conversion rule as every later write; updated_at is app-managed and
-- does not move.)
--
-- What it does NOT create: the HNSW index. Built on an empty column it would
-- be maintained row by row through the backfill (slow, and a worse graph). It
-- is built once, after the backfill, with CREATE INDEX CONCURRENTLY by
--   node scripts/embed-all-tickets.mjs --prod --build-index
-- and migration 20261208130100_ticket_embeddings_vec_hnsw_index records it (a
-- no-op once built). Search reads `vec` only while that index is VALID.
--
-- Locks: CREATE EXTENSION takes none on app tables. ADD COLUMN (nullable, no
-- default: no table rewrite) takes ACCESS EXCLUSIVE on ticket_embeddings for
-- milliseconds; CREATE TRIGGER takes SHARE ROW EXCLUSIVE. lock_timeout makes
-- them fail fast instead of queueing behind a long transaction.
--
-- WARNING: the trigger and its function are not expressible in schema.prisma.
-- `prisma migrate diff` does not manage triggers, so it will not propose
-- dropping them, but never hand-edit them away: without the trigger, new
-- embeddings get no `vec` and the search silently stops seeing them.
--
-- ROLLBACK (the app keeps working: search treats a missing column or index as
-- "section empty", and nothing else reads vec). Run as one transaction (psql
-- -1); on a lock timeout, re-run it. ORDER: trigger, then function, then the
-- column (dropping the column also drops the HNSW index):
--   SET lock_timeout = '2s';
--   DROP TRIGGER IF EXISTS ticket_embeddings_vec_sync ON ticket_embeddings;
--   DROP FUNCTION IF EXISTS ticket_embeddings_vec_sync();
--   ALTER TABLE ticket_embeddings DROP COLUMN IF EXISTS vec;
--   DELETE FROM _prisma_migrations WHERE migration_name IN
--     ('20261208130000_ticket_embeddings_vec', '20261208130100_ticket_embeddings_vec_hnsw_index');
-- Leave the extension installed (DROP EXTENSION vector would fail while
-- anything uses it, and costs nothing while unused).

SET lock_timeout = '2s';

-- plpgsql resolves types at the first call, not here, so this function can be
-- created on a server without pgvector (the DO block then skips the trigger).
-- SET search_path FROM CURRENT pins the path this migration runs with (the
-- schema the extension and table live in), so `vector` resolves the same way
-- whoever writes the row and whatever their session's search_path is.
CREATE OR REPLACE FUNCTION ticket_embeddings_vec_sync() RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
BEGIN
  IF NEW.embedding IS NULL
     OR array_ndims(NEW.embedding) IS DISTINCT FROM 1
     OR cardinality(NEW.embedding) <> 256
     OR array_position(NEW.embedding, NULL) IS NOT NULL
     OR 'NaN'::float8 = ANY (NEW.embedding)
     OR 'Infinity'::float8 = ANY (NEW.embedding)
     OR '-Infinity'::float8 = ANY (NEW.embedding) THEN
    NEW.vec := NULL;
  ELSE
    NEW.vec := NEW.embedding::vector(256);
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    RAISE NOTICE 'pgvector is not available on this server: ticket_embeddings.vec not created (semantic search stays off here)';
    RETURN;
  END IF;
  CREATE EXTENSION IF NOT EXISTS vector;
  ALTER TABLE "ticket_embeddings" ADD COLUMN IF NOT EXISTS "vec" vector(256);
  -- UPDATE OF embedding: an update that does not touch the vector (none do
  -- today) keeps vec as it is.
  CREATE OR REPLACE TRIGGER ticket_embeddings_vec_sync
    BEFORE INSERT OR UPDATE OF embedding ON "ticket_embeddings"
    FOR EACH ROW EXECUTE FUNCTION ticket_embeddings_vec_sync();
END
$$;

RESET lock_timeout;
