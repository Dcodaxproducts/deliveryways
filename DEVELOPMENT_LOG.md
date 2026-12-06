# Development Log

## 2026-11-02 — Guest reservation release blockers corrected

- Recomposed this feature onto cumulative release base `81d362bc7eeee350d6012f9e92ef7b4f6252d44f` (`origin/fix/landing-settings-reflection-20261024`), which contains `origin/develop` `35ab16057318c97545e598ce13727d9e6c0c5f36` plus the 228 cumulative production/release commits through the landing-settings freshness fix.
- Read-only deployment evidence records API production at `4f2a050881ad60e7e489f7574a2f5fe7e6c00fcc`. Git proves it is an ancestor of the cumulative base and of this feature, so the reservation candidate omits no deployed commit.
- Replaced synthetic guest users/profile metadata writes with additive `table_reservations` persistence. Authenticated reservations retain nullable `customer_id`; all rows store immutable guest contact snapshots. Public responses remain PII-free, while admin reads remain role/restaurant/branch scoped.
- Added durable idempotency for authenticated and guest flows: unique `(idempotency_scope, client_request_id)`, SHA-256 normalized payload fingerprint, transaction advisory lock, stable replay, and HTTP 409 for key reuse with a different payload.
- Serialized capacity claims with a branch-row `FOR UPDATE` lock and overlap count inside the same transaction. Canonical duration remains 30 minutes; auto-accept never confirms more than configured `tableCount`.
- Added server-authoritative public slot checks for regular opening hours, holiday overrides/ranges, blackout ranges, breaks, temporary closures, future time, and 30-minute slot alignment. Checks use the configured branch timezone when present, then restaurant settings, then the platform schedule timezone, with UTC only as a safe invalid/missing-config fallback. The public branch contract returns the resolved timezone so browsers convert the selected branch wall time to the correct instant. Authenticated callers retain the prior future-date-only acceptance behavior.
- Capacity is unified while legacy metadata remains readable: durable create/admin confirmation and legacy admin confirmation serialize on the branch row and count both durable rows and overlapping legacy metadata confirmations before accepting capacity.
- Existing authenticated note compatibility is preserved; the newly introduced 500-character restriction was removed from the shared DTO.
- Added explicit `TRUST_PROXY` allowlist handling. Forwarded IP headers remain untrusted by default. Nest throttling remains process-local because this repository has no canonical Redis throttler storage; multi-instance deployments must add shared storage before relying on a global aggregate limit.

### Migration 20261102133000

- **Forward:** additive table creation, four foreign keys, unique idempotency index, three read/capacity indexes, and DB checks for duration, guest count, and status. No existing table rewrite or data lock beyond short catalog locks for create/index/foreign-key operations.
- **Compatibility/backfill:** reads merge new rows with legacy `profile.metadata.customerApp.tableReservations`. New writes use only the durable table. Backfill legacy JSON in bounded batches after validating branch/restaurant ownership; synthesize deterministic legacy idempotency scopes/keys and fingerprints; compare counts/statuses before retiring the fallback.
- **Rollback:** revert application first so old code does not write the new table, export `table_reservations`, then `DROP TABLE table_reservations`. Rollback loses rows created after cutover unless they are transformed back into profile metadata; therefore it is an operational/data migration, not an automatic down migration.
- **Rehearsal:** all 103 migrations applied successfully to disposable PostgreSQL 16; Prisma reported schema current and all expected indexes/check/FK constraints were verified. The disposable container was removed. No live/staging database was touched.

### Performance/security

- Create path: branch lookup + indexed idempotency lookup; one short transaction with advisory/branch lock, optional indexed overlap count, and one insert. Same-branch creates serialize deliberately; different branches proceed independently.
- Customer durable reads are capped at 100 rows; admin durable reads at 500 during legacy merge. Capacity lookup uses `(branch_id, reservation_date, status)`.
- Public response includes only reservation id, branch, date, guest count, note, status, and creation time. Contact snapshots are restricted to admin flows. Public route remains 5 requests/minute per trusted client IP. Bearer-token/public JSON requests do not rely on cookie authentication, so CSRF is not the control boundary; origin/CORS remains storefront-compatible and abuse is controlled by validation, idempotency, and throttling.


### Final compatibility and verification

- Existing authenticated callers remain backward compatible: `clientRequestId` is optional on `POST /customer-app/table-reservations`; when supplied it is honored durably, while legacy callers receive a server-generated key. The public anonymous contract still requires the UUID. Legacy metadata-era list/cancel/status flows remain as read/update fallback during backfill.
- Reservation email recipients are scoped intentionally: Business Admins are selected within the tenant, while Branch Admins remain constrained to the reservation restaurant and branch.
- The current package entitlement evidence has `tableBooking=false`. The subscription feature guard remains enforced and is not bypassed; releasing code alone will not expose reservations until an authorized package/subscription change enables table booking.
- Focused customer-app service/DTO coverage passes, including durable list/cancel/admin status, public branch routing, timezone/DST, authenticated compatibility, idempotency, and combined-store capacity. The disposable PostgreSQL concurrency suite previously passed 2/2; this follow-up has no schema or migration delta. Prisma generate/validate, typecheck, build, full lint, and diff checks passed.
- Full API regression run excluding the unrelated date-stale package-plan spec: 140 suites passed, 1 skipped; 1,528 tests passed, 3 skipped. The unfiltered run passed every other suite and failed only the pre-existing `PackagePlansService › does not generate an invoice before its billing period closes` expectation because its fixed 2026-11-01 period is already closed on 2026-12-06; no package-plan code was touched.
