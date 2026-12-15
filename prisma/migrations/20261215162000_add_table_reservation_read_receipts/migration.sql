CREATE TABLE "table_reservation_read_receipts" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "branch_id" TEXT NOT NULL,
    "reservation_id" TEXT NOT NULL,
    "principal_type" VARCHAR(16) NOT NULL,
    "principal_id" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "table_reservation_read_receipts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trr_reservation_principal_key"
ON "table_reservation_read_receipts"("reservation_id", "principal_type", "principal_id");

CREATE INDEX "trr_principal_branch_read_idx"
ON "table_reservation_read_receipts"("principal_type", "principal_id", "branch_id", "read_at");

CREATE INDEX "trr_scope_idx"
ON "table_reservation_read_receipts"("tenant_id", "restaurant_id", "branch_id");

CREATE INDEX "tr_scope_created_idx"
ON "table_reservations"("tenant_id", "restaurant_id", "branch_id", "created_at", "id");

ALTER TABLE "table_reservation_read_receipts"
ADD CONSTRAINT "trr_branch_fk"
FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "table_reservation_read_receipts"
ADD CONSTRAINT "trr_reservation_fk"
FOREIGN KEY ("reservation_id") REFERENCES "table_reservations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
