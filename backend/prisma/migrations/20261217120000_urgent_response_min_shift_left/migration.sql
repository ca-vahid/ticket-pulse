-- Urgent response (QA 12-17, TP-16874): the "When assigning" and "When it
-- becomes urgent" layers only pick somebody with at least this many minutes
-- of shift left (0 = off). Additive: one column with a default, existing rows
-- take 30. Safe to run twice.
ALTER TABLE "urgent_response_settings"
  ADD COLUMN IF NOT EXISTS "assign_min_shift_left_minutes" INTEGER NOT NULL DEFAULT 30;
