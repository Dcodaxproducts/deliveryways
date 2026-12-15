# POS table reservation unread contract (Phase 2 Issue 14)

## Root cause

Reservation creation already persisted one branch-scoped admin in-app notification and sent a one-time email/push attempt, but reservation rows had no per-operator read state. The generic notification summary was not a safe substitute: STAFF was excluded from summary/list routes, reservation notifications were not claimable by staff, and the shared notification `seenAt` would let one admin clear another operator's badge. There is also no table-reservation websocket event; existing realtime delivery covers orders and chat only.

## Authoritative API

All routes require JWT + role + tenant guards and accept SUPER_ADMIN, BUSINESS_ADMIN, BRANCH_ADMIN, or STAFF/POS Printer. Every request is for one exact branch. Branch Admin/POS Printer branch scope is forced from the token; staff assignments and tenant/restaurant/branch ownership are revalidated server-side.

### Poll unread summary

`GET /api/v1/customer-app/admin/table-reservations/unread-summary?restaurantId=<id>&branchId=<id>`

`restaurantId` is required only when the token has no restaurant scope. Response:

```json
{
  "data": { "unreadCount": 3, "hasMore": false },
  "message": "Unread table reservation summary fetched successfully"
}
```

The count is per authenticated principal and exact branch. It is capped at 999; `hasMore=true` means render `999+`. Poll on login/relaunch/resume, branch change, after reservation-list refresh, and on a bounded foreground interval. Realtime alerts may trigger an immediate poll, but the database summary is authoritative after reconnect or a missed alert.

### Mark only rendered reservations seen

Every admin-list row declares whether it participates in durable read tracking:

```json
{
  "id": "display-row-id",
  "readTrackingSupported": true,
  "durableReservationId": "durable-reservation-id"
}
```

Durable rows return `readTrackingSupported: true` and their canonical ID in `durableReservationId`. Legacy metadata-only rows return `readTrackingSupported: false` and `durableReservationId: null`. Updated clients should submit only non-null durable IDs. During rolling upgrades the endpoint also ignores metadata-only or unknown IDs in a mixed batch, so they do not prevent valid durable acknowledgements. A durable ID that exists in a different restaurant or branch remains an atomic 404: no receipt from that request is written.

`POST /api/v1/customer-app/admin/table-reservations/seen`

```json
{
  "restaurantId": "restaurant-id-if-required",
  "branchId": "selected-branch-id",
  "reservationIds": ["reservation-id-1", "reservation-id-2"]
}
```

Send supported durable IDs only after those rows are successfully rendered in the reservation screen (maximum 100 unique IDs per request). Response:

```json
{
  "data": { "markedCount": 2 },
  "message": "Table reservations marked as seen successfully"
}
```

Retries are idempotent: existing receipts are skipped and return `markedCount: 0`. Metadata-only or unknown IDs are ignored for rolling-client compatibility. If any durable ID visible in the authenticated tenant is outside the exact restaurant/branch scope, the whole request returns 404 and writes nothing. Cross-tenant IDs remain invisible and cannot create receipts. After success, poll the summary again. Do not clear the local badge optimistically before success.

## Race and persistence semantics

Read state is a durable receipt keyed by `(reservationId, principalType, principalId)`, not a timestamp cursor. A reservation that commits during a mark-seen request is absent from that request's explicit ID set and therefore remains unread. Different operators retain independent state. Reinstall/relaunch/reconnect uses the authenticated principal's server state; changing branch cannot leak or clear another branch.

The compatibility scan for metadata-only reservations is deterministically bounded to 100 active customers per list request (or one exact customer when `customerId` is supplied). Durable reservation retrieval remains bounded to 500 rows and the rendered page to at most 50 rows. The list therefore performs one durable query, one bounded legacy-customer query, and one bulk branch lookup; it performs no per-reservation/customer query and uses no cache.

## Migration and rollout

Apply `20261215162000_add_table_reservation_read_receipts` before the API image. It creates one additive receipt table and indexes; there is no reservation rewrite/backfill. Existing reservations intentionally begin unread. Before Production: backup and restore-test PostgreSQL, rehearse forward/rollback on a Production-sized clone, then test two users/two branches, idempotent retries, concurrent reservation creation, app relaunch, and reconnect. No deployment was performed by this change.
