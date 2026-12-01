# Finance correctness and manual payout invoices

## Domain contract

- **FIN-1** Normal order history remains lifecycle-complete: `PLACED` is visible and filterable in ordinary order lists/exports.
- **FIN-2** Financial acceptance begins only at `CONFIRMED`. Eligible statuses are `CONFIRMED`, `PREPARING`, `READY_FOR_PICKUP`, `PICKED_UP`, `READY_TO_SERVE`, `SERVED`, `OUT_FOR_DELIVERY`, and `DELIVERED`. `PLACED` can transition to `REJECTED` without restaurant acceptance, so payment alone must not make it revenue or payout-eligible. `PAYMENT_PENDING`, `PLACED`, `REJECTED`, `CANCELLED`, `FAILED`, and `REFUNDED` are excluded from financial surfaces.
- **FIN-3** Reports, subscription order/fee calculations, wallet availability, payout eligibility/calculation, generated snapshots, and payout PDFs use FIN-2. Historical persisted snapshots remain immutable.
- **FIN-4** Payout cadence and subscription billing period are independent. Weekly payout windows use restaurant-local contiguous boundaries; the first period may be partial, and monthly subscription UI must not be interpreted as a payout window. Restaurant-paid transaction fees are deducted only where `transactionFeePayer=RESTAURANT`; customer-paid fees are not deducted again. Only paid charge and refunded refund provider transactions contribute.
- **PDF-1** The colored payout PDF header contains DeliveryWay identity/legal lines only, never restaurant name/address. Restaurant legal/accounting identity stays in the body.
- **PDF-2** Payout PDF titles, labels, descriptions, dates, and fallback copy render in requested `en` or `de`; persisted manual invoices store the locale and render from their immutable snapshot.
- **MAN-1** `GET /admin/package-plans/payouts/invoice/preview` is a non-mutating Superadmin preview. `POST /admin/package-plans/payouts/invoice/generate` matches the frontend adapter contract: `Idempotency-Key` plus `{restaurantId, period:{from,to}, locale, idempotencyKey}`. The legacy `POST /admin/package-plans/payouts/invoices/manual` remains compatible and supports explicit reason/dry-run fields. Scope is restaurant-wide because payout ledger/schedule/commission caps are restaurant-scoped.
- **MAN-2** Preview builds a bounded snapshot only. Finalization takes the canonical restaurant payout schedule lock, uses canonical calculation/persistence/allocation, records actor/source/idempotency/reason/locale in snapshot and event metadata, and creates history.
- **MAN-3** The same idempotency key and payload are replay-safe; reusing a key with changed period or locale conflicts. Any finalized overlapping window conflicts. Legacy overlap override is preview-only because allowing duplicate finalized accounting allocations would violate payout correctness.
- **MAN-4** Concurrency is serialized by the restaurant schedule lock and database uniqueness; conflicts are explicit and cannot create duplicate ledger allocations or payouts.

## Bounds and performance

Canonical payout reads stay restaurant-scoped and bounded by existing wallet/invoice limits. History remains deterministic and bulk-hydrated. No cache is added: accounting correctness and immediate consistency outweigh reusable read latency.
