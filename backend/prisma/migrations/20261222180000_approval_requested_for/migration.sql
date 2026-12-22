-- Who a hardware request is for, when it is not the ticket's requester (22 Dec 2026).
-- A laptop held in Assetron already records its owner; this covers hand-entered hardware.
ALTER TABLE "ticket_approvals" ADD COLUMN IF NOT EXISTS "requested_for_email" VARCHAR(255);
ALTER TABLE "ticket_approvals" ADD COLUMN IF NOT EXISTS "requested_for_name" VARCHAR(255);
