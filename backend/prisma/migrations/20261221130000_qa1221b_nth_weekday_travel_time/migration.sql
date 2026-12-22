-- QA 12-21 part B. Additive, nullable columns only; safe to run twice.

-- #3: scheduled tickets that repeat "monthly on the 3rd Thursday" / "the last
-- Friday". recurrence stays 'monthly'; recurrence_week is 1-4 or -1 (last),
-- recurrence_weekday 0 (Sunday) - 6 (Saturday). Null = the plain monthly
-- repeat on the same day of the month, as every existing row.
ALTER TABLE "scheduled_tickets"
  ADD COLUMN IF NOT EXISTS "recurrence_week" SMALLINT,
  ADD COLUMN IF NOT EXISTS "recurrence_weekday" SMALLINT;

-- #5: site-visit travel time on a Vacation Pulse booking, in local minutes
-- from midnight. Getting there is on the first day, coming back on the last;
-- the person counts as away during each window. Null = no travel that way.
ALTER TABLE "av_requests"
  ADD COLUMN IF NOT EXISTS "travel_out_start_minute" INTEGER,
  ADD COLUMN IF NOT EXISTS "travel_out_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "travel_back_start_minute" INTEGER,
  ADD COLUMN IF NOT EXISTS "travel_back_minutes" INTEGER;
