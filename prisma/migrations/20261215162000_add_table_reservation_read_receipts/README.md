# Table reservation read receipts

- Additive table only; no existing rows are rewritten or backfilled.
- Existing reservations begin unread for each operator until the POS renders and acknowledges them.
- DDL does not rewrite `table_reservations`; it adds one bounded-query index, which briefly takes a SHARE lock while PostgreSQL builds it. Schedule the guarded migration for low traffic after measuring the index build on a Production-sized clone.
- Deploy migration before the API image. Roll back by dropping `table_reservation_read_receipts` and `tr_scope_created_idx`; this loses only acknowledgement state and the supporting index, not reservations.
- Before Production: take and restore-test a PostgreSQL backup, rehearse forward/rollback on a Production-sized clone, inspect constraints/indexes, and run scoped unread/mark/relaunch acceptance.
