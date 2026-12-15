# Branch menu price overrides migration

## Forward
Adds a non-null `revision` (default `1`) to existing branch item overrides and creates the branch/item/variation price override table with ownership foreign keys and lookup indexes. The application treats no item override row as revision `0`.

## Backfill
No data rewrite is required. PostgreSQL supplies revision `1` to existing rows from the constant default. Existing base-price overrides keep their values. Variation rows start empty and therefore inherit restaurant-wide item/variation pricing.

## Lock / rollout analysis
`ALTER TABLE ... ADD COLUMN ... DEFAULT 1` requires a brief `ACCESS EXCLUSIVE` metadata lock (no table rewrite on supported PostgreSQL versions). Table/index creation is isolated to the new empty table. Deploy the migration before the new API image; the previous image ignores both additions. Run only through the guarded migration release process after a restore-tested backup.

## Rollback
After rolling the API back, run:

```sql
DROP TABLE IF EXISTS "branch_menu_item_variation_overrides";
ALTER TABLE "branch_menu_item_overrides" DROP COLUMN IF EXISTS "revision";
```

Rollback discards newly-created branch variation overrides and revision history, but leaves pre-existing base branch overrides intact. Export the new table first if those writes must be preserved.
