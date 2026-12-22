-- Laptop returns with Assetron (22 Dec 2026): one row per return ticket.
-- An upgrade's row starts before the ticket exists (the choice waits for the approval).
CREATE TABLE IF NOT EXISTS "assetron_returns" (
  "id" SERIAL PRIMARY KEY,
  "workspace_id" INTEGER NOT NULL,
  "reason" VARCHAR(20) NOT NULL,
  "ticket_id" INTEGER,
  "source_ticket_id" INTEGER,
  "request_group_id" VARCHAR(64),
  "person_name" VARCHAR(255),
  "person_email" VARCHAR(255),
  "person_entra_id" VARCHAR(80),
  "candidates" JSONB,
  "planned_assets" JSONB,
  "return_id" VARCHAR(80),
  "items" JSONB,
  "others" JSONB,
  "state" VARCHAR(20) NOT NULL,
  "confirmed" BOOLEAN NOT NULL DEFAULT false,
  "posted_at" TIMESTAMP(3),
  "started_by_email" VARCHAR(255),
  "started_by_name" VARCHAR(255),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMP(3),
  "last_checked_at" TIMESTAMP(3),
  "last_error" TEXT,
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "assetron_returns_ticket_id_key" ON "assetron_returns" ("ticket_id");
CREATE UNIQUE INDEX IF NOT EXISTS "assetron_returns_request_group_id_key" ON "assetron_returns" ("request_group_id");
CREATE INDEX IF NOT EXISTS "assetron_returns_source_ticket_id_idx" ON "assetron_returns" ("source_ticket_id");
CREATE INDEX IF NOT EXISTS "assetron_returns_state_next_attempt_at_idx" ON "assetron_returns" ("state", "next_attempt_at");