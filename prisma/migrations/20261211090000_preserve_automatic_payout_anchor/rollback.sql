-- Preserve the furthest handled cutoff for the old application before removing
-- the split cursors. This intentionally favors no duplicate payout over cadence.
UPDATE "restaurant_payout_schedules"
SET "last_finalized_at" = GREATEST(
  COALESCE("last_finalized_at", '-infinity'::timestamptz),
  COALESCE("eligible_from_at", '-infinity'::timestamptz)
)
WHERE "eligible_from_at" IS NOT NULL;

ALTER TABLE "restaurant_payout_schedules"
  DROP COLUMN IF EXISTS "eligible_from_at",
  DROP COLUMN IF EXISTS "automatic_anchor_at";
