# Branch variation availability overrides

This additive migration creates a separate availability table. It deliberately does not alter the existing required Decimal price_override column, so the previous API can continue reading and writing prices after the migration and after status-only writes by the new API.

## Forward order

1. Back up the database.
2. Apply 20261215140000_add_branch_menu_price_overrides if not already applied.
3. Apply this migration while the old API may still be running.
4. Verify the new table and three indexes/FKs.
5. Deploy the new API.

Existing rows need no backfill. Missing availability rows mean inherited master availability. The migration is metadata-only plus an empty table and indexes; it does not rewrite price rows.

## Application rollback

Rolling the API back does not require a schema rollback. Leave the additive availability table in place. The old API ignores it, and all old required price rows remain valid. Status-only writes cannot create nullable price rows.

## Schema rollback

Only after every new API instance has been rolled back and status history is exported if needed:

    DROP TABLE IF EXISTS "branch_menu_item_variation_availability_overrides";

Dropping the table discards branch variation availability history but does not alter prices, master menu records, orders, or snapshots.
