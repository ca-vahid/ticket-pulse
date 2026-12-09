-- QA 12-08 #5: what non-reviewers see about AI assignment, per workspace.
-- 0 hidden, 1 top 3 names, 2 + reasoning, 3 + stages and the read-only run view.
-- NULL = not chosen yet; the app derives it from ai_suggestions_for_basic
-- (off -> 0, on -> 1). No backfill: existing rows keep NULL.
ALTER TABLE "assignment_configs" ADD COLUMN IF NOT EXISTS "ai_visibility_level" INTEGER;
