-- AlterEnum
ALTER TYPE "MovementType" ADD VALUE 'RETURN';

-- CreateTable
CREATE TABLE "sale_returns" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "sale_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "cash_session_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "total" DECIMAL(12,2) NOT NULL,
    "stock_returned" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_returns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_return_items" (
    "id" UUID NOT NULL,
    "return_id" UUID NOT NULL,
    "sale_item_id" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price" DECIMAL(12,2) NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "sale_return_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sale_returns_number_key" ON "sale_returns"("number");

-- CreateIndex
CREATE INDEX "sale_returns_sale_id_idx" ON "sale_returns"("sale_id");

-- CreateIndex
CREATE INDEX "sale_returns_location_id_created_at_idx" ON "sale_returns"("location_id", "created_at");

-- CreateIndex
CREATE INDEX "sale_returns_created_at_idx" ON "sale_returns"("created_at");

-- CreateIndex
CREATE INDEX "sale_return_items_sale_item_id_idx" ON "sale_return_items"("sale_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_return_items_return_id_sale_item_id_key" ON "sale_return_items"("return_id", "sale_item_id");

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_returns" ADD CONSTRAINT "sale_returns_cash_session_id_fkey" FOREIGN KEY ("cash_session_id") REFERENCES "cash_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_items" ADD CONSTRAINT "sale_return_items_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "sale_returns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_return_items" ADD CONSTRAINT "sale_return_items_sale_item_id_fkey" FOREIGN KEY ("sale_item_id") REFERENCES "sale_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────────────────────────────────────────
-- Seguridad y reglas de devoluciones
-- ─────────────────────────────────────────────────────────────
ALTER TABLE "sale_returns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sale_return_items" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "sale_returns"
  ADD CONSTRAINT "sale_returns_total_check" CHECK ("total" >= 0),
  ADD CONSTRAINT "sale_returns_reason_check" CHECK (btrim("reason") <> '');

ALTER TABLE "sale_return_items"
  ADD CONSTRAINT "sale_return_items_quantity_check" CHECK ("quantity" > 0),
  ADD CONSTRAINT "sale_return_items_amounts_check" CHECK ("unit_price" >= 0 AND "subtotal" = "unit_price" * "quantity");

-- Una devolución registrada no se modifica ni se borra
CREATE OR REPLACE FUNCTION prevent_sale_return_changes()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% es inmutable: no se permite %', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER sale_returns_immutable
BEFORE UPDATE OR DELETE ON "sale_returns"
FOR EACH ROW EXECUTE FUNCTION prevent_sale_return_changes();

CREATE TRIGGER sale_return_items_immutable
BEFORE UPDATE OR DELETE ON "sale_return_items"
FOR EACH ROW EXECUTE FUNCTION prevent_sale_return_changes();
