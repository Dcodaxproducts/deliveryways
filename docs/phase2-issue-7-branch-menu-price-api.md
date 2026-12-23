# POS item and variation management API

Money writes remain decimal strings with at most two fraction digits. JSON numbers are rejected.

## Bounded item-management list

GET /api/v1/menu/items?branchId=<assigned-branch>&includeInactive=true&page=1&limit=...

The existing bounded paginated list now returns branchEffectivePrice/effectivePrice, priceOverride, baseAvailability, availabilityOverride, effectiveAvailability, availabilitySource, and variationStatusSummary { total, available, unavailable } on every item card. Branch-deactivated items remain present for reactivation. Branch relations are loaded as bounded Prisma includes in the list query; there is no per-card management GET.

## Aggregate read

GET /api/v1/menu/branch-overrides/items/:menuItemId/prices

Each item and variation returns basePrice, overridePrice, effectivePrice, priceSource, baseAvailability, availabilityOverride, effectiveAvailability, and availabilitySource (BASE or BRANCH_OVERRIDE), plus timestamps. Branch-inactive rows remain visible. Master-inactive items are never effectively available; master-inactive/deleted variations are excluded from the editable set. Pagination remains deterministic and bounded to 1–100.

## Atomic replacement

PUT /api/v1/menu/branch-overrides/items/:menuItemId/prices

    {
      "branchId": "branch-id",
      "expectedRevision": 3,
      "basePriceOverride": "10.25",
      "itemAvailabilityOverride": false,
      "variationOverrides": [
        { "variationId": "v1", "priceOverride": "3.15", "availabilityOverride": true },
        { "variationId": "v2", "priceOverride": null, "availabilityOverride": false }
      ]
    }

Availability fields are optional for backward compatibility. Omission preserves the current explicit or inherited status and never reactivates an entry. Prices retain the existing full-replacement semantics. Applicable master variation IDs are re-read and validated inside the serializable write transaction. Only currently applicable price/status rows are replaced; inactive/deleted master variation history is retained. A stale identical retry succeeds as idempotentReplay; a differing stale write returns BRANCH_MENU_PRICE_REVISION_CONFLICT.

## Authorization

SUPER_ADMIN, BUSINESS_ADMIN, BRANCH_ADMIN, and ordinary STAFF with existing menu-management permissions retain their prior behavior. Database-verified POS_PRINTER accounts may use only the management list and aggregate GET/PUT for their authenticated tenant, restaurant, and assigned branch. POS permissions do not grant ordinary STAFF menu access. Legacy master item/category mutation routes remain blocked for POS_PRINTER.

Customer menus, order quotes including split sections, and integration/POS catalogs apply branch variation prices and exclude branch-inactive variations. The integration catalog resolves the same item-specific, linked-category, or category variation precedence as order/menu paths.

## Migration

20261223100000_add_branch_menu_availability_overrides is additive: status is stored in a separate table while the old required Decimal price table remains unchanged. Apply migration before the new API. Application rollback is safe without schema rollback because the old API ignores the status table. See the migration README for exact forward and schema rollback order. No migration is applied by this change.
