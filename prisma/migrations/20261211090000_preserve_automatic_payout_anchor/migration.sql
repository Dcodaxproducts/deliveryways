-- Keep the automatic cadence cursor separate from an off-cycle payout cutoff.
ALTER TABLE "restaurant_payout_schedules"
  ADD COLUMN "eligible_from_at" TIMESTAMPTZ,
  ADD COLUMN "automatic_anchor_at" TIMESTAMPTZ;

UPDATE "restaurant_payout_schedules"
SET "eligible_from_at" = "last_finalized_at",
    "automatic_anchor_at" = "last_finalized_at"
WHERE "last_finalized_at" IS NOT NULL;
