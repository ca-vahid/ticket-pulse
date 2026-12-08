-- Semantic search (8 Dec 2026): the HNSW index on ticket_embeddings.vec.
--
-- PRODUCTION: do NOT apply this file to build the index. Build it AFTER the
-- vec backfill and the all-history embedding run, with CREATE INDEX
-- CONCURRENTLY:
--   node scripts/embed-all-tickets.mjs --prod --build-index
-- (drops an INVALID leftover first, retries on lock timeouts, then ANALYZE).
-- Once that has run, this file is a no-op (the index exists), so just record it:
--   npx prisma migrate resolve --applied 20261208130100_ticket_embeddings_vec_hnsw_index
--
-- Why a migration at all: so a fresh or dev database built from the history
-- gets the same index (`prisma migrate deploy` runs this plainly there: small
-- table, nobody waiting). A migration runs in a transaction, where
-- CONCURRENTLY is not allowed, hence the split from 20261208130000.
--
-- Guard: a plain (non-concurrent) build blocks every write to
-- ticket_embeddings until it ends. On a table with more than 10,000 vectors
-- (production) this file therefore does NOT build it: it skips with a NOTICE
-- and the script's CONCURRENTLY build is the way. Where the index already
-- exists nothing happens either.
--
-- Prisma 5 cannot express an HNSW index (no `type: Hnsw`), so schema.prisma
-- does not declare it. Like the SQL-only trigram and partial indexes on
-- tickets, `prisma migrate dev` / `migrate diff` will therefore propose
-- `DROP INDEX "ticket_embeddings_vec_hnsw_idx"`. NEVER accept that DROP.
--
-- m = 16, ef_construction = 64 are pgvector's defaults, written out so the
-- script and this file build the same thing. Cosine ops: text-embedding-3
-- vectors are unit length, and the search orders by `vec <=> query`.
--
-- Skipped (NOTICE) where 20261208130000 could not add the column (no pgvector).

SET lock_timeout = '2s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relname = 'ticket_embeddings'
      AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())
      AND a.attname = 'vec' AND NOT a.attisdropped
  ) THEN
    RAISE NOTICE 'ticket_embeddings.vec does not exist (no pgvector): HNSW index not created';
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c
    WHERE c.relname = 'ticket_embeddings_vec_hnsw_idx'
      AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())
  ) THEN
    RETURN;
  END IF;
  IF (SELECT count(*) FROM (SELECT 1 FROM "ticket_embeddings" WHERE "vec" IS NOT NULL LIMIT 10001) big) > 10000 THEN
    RAISE NOTICE 'ticket_embeddings has over 10,000 vectors: build the HNSW index CONCURRENTLY with scripts/embed-all-tickets.mjs --build-index';
    RETURN;
  END IF;
  CREATE INDEX IF NOT EXISTS "ticket_embeddings_vec_hnsw_idx"
    ON "ticket_embeddings" USING hnsw ("vec" vector_cosine_ops) WITH (m = 16, ef_construction = 64);
END
$$;

RESET lock_timeout;
