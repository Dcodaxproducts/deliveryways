# POS Phase 2 Issue 7 — branch menu price API

All money values in this contract are decimal strings with at most two fraction digits. JSON numbers are rejected for writes.

## Read effective prices

`GET /api/v1/menu/branch-overrides/items/:menuItemId/prices`

Query:

- `branchId`: required for restaurant-wide admins; inferred and enforced for branch-scoped accounts.
- `cursor`: optional opaque variation cursor.
- `limit`: default 50, minimum 1, maximum 100.

Response:

`data.menuItem` contains `basePrice`, nullable `overridePrice`, `effectivePrice`, and `priceSource`. `data.variations` contains the same price fields plus base/override update timestamps. `data.revision` is the aggregate optimistic-concurrency revision (`0` when no branch override exists). `meta.cursor` and `meta.hasMore` page the active, non-deleted variations in deterministic `sortOrder,id` order.

## Atomically replace prices

`PUT /api/v1/menu/branch-overrides/items/:menuItemId/prices`

Body:

```json
{
  "branchId": "branch-id",
  "expectedRevision": 3,
  "basePriceOverride": "10.25",
  "variationOverrides": [
    { "variationId": "variation-1", "priceOverride": "3.15" },
    { "variationId": "variation-2", "priceOverride": null }
  ]
}
```

`variationOverrides` is a full replacement and must contain each currently active, non-deleted applicable variation exactly once (maximum 200). `null` removes an override and inherits the restaurant-wide base. The base override, all variation override removals/inserts, and revision increment commit in one serializable transaction.

A successful write returns the next `revision`. A stale write returns HTTP 409 with code `BRANCH_MENU_PRICE_REVISION_CONFLICT` and, when available, `currentRevision`. Retrying the identical completed payload with its original revision is a no-op success with `idempotentReplay: true`; a different payload with that stale revision remains a 409.

## Scope and rollout

The existing branch override roles remain supported: `SUPER_ADMIN`, `BUSINESS_ADMIN`, `BRANCH_ADMIN`, and authorized `STAFF`. Every read/write verifies tenant, restaurant, selected branch, item ownership, and staff branch access. Inactive/deleted branches and deleted items are rejected; inactive/deleted variations are not returned and cannot be written.

Migration `20261215140000_add_branch_menu_price_overrides` must run before the API image. It is not applied by this change; see the migration README for forward, rollback, backfill, and lock analysis.
