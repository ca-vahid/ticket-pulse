-- Emergency ISP information (QA 12-15 item 3): the office sites' ISP sheets,
-- shown on the On-call page ("Emergency ISP information" tab) to the on-call
-- rotation and admins, edited by admins. New tables only; nothing existing
-- changes. Safe to run twice. Credentials are never stored: the importer and
-- every write remove them first, and only a vault entry's NAME is kept.
--   * sections: the site page kept verbatim (sections -> blocks of fields,
--     tables, lists, text), redacted;
--   * page_info: the page's own owner / last verified / next review text;
--   * isp_site_changes: who imported, edited or verified what, and when
--     (before/after are redacted copies of the section).

CREATE TABLE IF NOT EXISTS "isp_sites" (
  "id" SERIAL NOT NULL,
  "workspace_id" INTEGER NOT NULL,
  "slug" VARCHAR(120) NOT NULL,
  "name" VARCHAR(200) NOT NULL,
  "heading" VARCHAR(200),
  "region" VARCHAR(40),
  "country" VARCHAR(80),
  "site_group" VARCHAR(20) NOT NULL DEFAULT 'other',
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "sections" JSONB NOT NULL DEFAULT '[]',
  "page_info" JSONB,
  "owner" VARCHAR(200),
  "last_verified_at" TIMESTAMPTZ(6),
  "last_verified_by" VARCHAR(255),
  "next_review_at" DATE,
  "source_hash" VARCHAR(64),
  "imported_at" TIMESTAMPTZ(6),
  "imported_by" VARCHAR(255),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_by" VARCHAR(255),
  CONSTRAINT "isp_sites_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "isp_sites_workspace_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "isp_sites_workspace_id_slug_key" ON "isp_sites" ("workspace_id", "slug");
CREATE INDEX IF NOT EXISTS "idx_isp_sites_ws_order" ON "isp_sites" ("workspace_id", "sort_order");

CREATE TABLE IF NOT EXISTS "isp_site_changes" (
  "id" SERIAL NOT NULL,
  "site_id" INTEGER NOT NULL,
  "workspace_id" INTEGER NOT NULL,
  "action" VARCHAR(20) NOT NULL,
  "section_id" VARCHAR(40),
  "section_title" VARCHAR(200),
  "actor_email" VARCHAR(255),
  "actor_name" VARCHAR(255),
  "before" JSONB,
  "after" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "isp_site_changes_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "isp_site_changes_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "isp_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "idx_isp_site_changes_site" ON "isp_site_changes" ("site_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_isp_site_changes_ws" ON "isp_site_changes" ("workspace_id", "created_at");
