-- Existing branch item overrides become revision 1. New aggregates begin at revision 1;
-- an absent aggregate is represented by revision 0 at the API boundary.
ALTER TABLE "branch_menu_item_overrides"
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE "branch_menu_item_variation_overrides" (
  "id" TEXT NOT NULL,
  "branch_id" TEXT NOT NULL,
  "menu_item_id" TEXT NOT NULL,
  "variation_id" TEXT NOT NULL,
  "price_override" DECIMAL(10,2) NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "branch_menu_item_variation_overrides_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "branch_menu_var_override_scope_key"
  ON "branch_menu_item_variation_overrides" ("branch_id", "menu_item_id", "variation_id");
CREATE INDEX "branch_menu_var_override_item_variation_idx"
  ON "branch_menu_item_variation_overrides" ("menu_item_id", "variation_id");
CREATE INDEX "branch_menu_var_override_variation_idx"
  ON "branch_menu_item_variation_overrides" ("variation_id");

ALTER TABLE "branch_menu_item_variation_overrides"
  ADD CONSTRAINT "branch_menu_item_variation_overrides_branch_id_fkey"
  FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "branch_menu_item_variation_overrides"
  ADD CONSTRAINT "branch_menu_item_variation_overrides_menu_item_id_fkey"
  FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "branch_menu_item_variation_overrides"
  ADD CONSTRAINT "branch_menu_item_variation_overrides_variation_id_fkey"
  FOREIGN KEY ("variation_id") REFERENCES "menu_item_variations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
