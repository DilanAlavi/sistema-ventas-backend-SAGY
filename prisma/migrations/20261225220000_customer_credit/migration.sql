-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "credit_days" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "credit_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "credit_limit" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "credit_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "credit_authorized_by_id" UUID,
ADD COLUMN     "credit_note" TEXT,
ADD COLUMN     "due_date" DATE;

-- Columna calculada: necesita que "credit_amount" ya exista
ALTER TABLE "sales" ADD COLUMN "cash_amount" DECIMAL(12,2) GENERATED ALWAYS AS ("total" - "credit_amount") STORED;

-- AlterTable
ALTER TABLE "sale_returns" ADD COLUMN     "credit_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ALTER COLUMN "cash_session_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "customer_payments" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "customer_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "balance_after" DECIMAL(12,2) NOT NULL,
    "user_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "cash_session_id" UUID NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_payment_allocations" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "customer_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customer_payments_number_key" ON "customer_payments"("number");

-- CreateIndex
CREATE INDEX "customer_payments_customer_id_created_at_idx" ON "customer_payments"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "customer_payments_cash_session_id_idx" ON "customer_payments"("cash_session_id");

-- CreateIndex
CREATE INDEX "customer_payment_allocations_sale_id_idx" ON "customer_payment_allocations"("sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_payment_allocations_payment_id_sale_id_key" ON "customer_payment_allocations"("payment_id", "sale_id");

-- CreateIndex
CREATE INDEX "sales_customer_id_created_at_idx" ON "sales"("customer_id", "created_at");

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_credit_authorized_by_id_fkey" FOREIGN KEY ("credit_authorized_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_cash_session_id_fkey" FOREIGN KEY ("cash_session_id") REFERENCES "cash_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "customer_payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "customer_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payment_allocations" ADD CONSTRAINT "customer_payment_allocations_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────────────────────────────────────────
-- Seguridad y reglas de crédito y cobranza
-- "cash_amount" es calculada: las ventas ya registradas quedan como contado, y la
-- versión anterior de la API puede seguir vendiendo mientras se publica la nueva
-- ─────────────────────────────────────────────────────────────
ALTER TABLE "customer_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "customer_payment_allocations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "customers"
  ADD CONSTRAINT "customers_credit_check"
  CHECK ("credit_limit" >= 0 AND "credit_days" >= 0 AND (NOT "credit_enabled" OR ("credit_limit" > 0 AND "credit_days" > 0)));

-- Lo recibido más lo que queda a crédito cubre el total (al contado es la misma regla de antes)
ALTER TABLE "sales" DROP CONSTRAINT "sales_amounts_check";
ALTER TABLE "sales"
  ADD CONSTRAINT "sales_amounts_check"
  CHECK ("total" >= 0 AND "paid" >= 0 AND "paid" + "credit_amount" >= "total" AND "change" = "paid" + "credit_amount" - "total");

ALTER TABLE "sales"
  ADD CONSTRAINT "sales_credit_amount_check" CHECK ("credit_amount" >= 0 AND "credit_amount" <= "total"),
  ADD CONSTRAINT "sales_credit_data_check" CHECK ("credit_amount" = 0 OR ("customer_id" IS NOT NULL AND "due_date" IS NOT NULL)),
  ADD CONSTRAINT "sales_credit_note_check" CHECK ("credit_authorized_by_id" IS NULL OR btrim(COALESCE("credit_note", '')) <> '');

ALTER TABLE "sale_returns"
  ADD CONSTRAINT "sale_returns_credit_check" CHECK ("credit_amount" >= 0 AND "credit_amount" <= "total"),
  ADD CONSTRAINT "sale_returns_cash_check" CHECK ("cash_session_id" IS NOT NULL OR "credit_amount" = "total");

ALTER TABLE "customer_payments"
  ADD CONSTRAINT "customer_payments_amount_check" CHECK ("amount" > 0 AND "balance_after" >= 0);

ALTER TABLE "customer_payment_allocations"
  ADD CONSTRAINT "customer_payment_allocations_amount_check" CHECK ("amount" > 0);

-- Un abono registrado no se modifica ni se borra
CREATE OR REPLACE FUNCTION prevent_customer_payment_changes()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% es inmutable: no se permite %', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER customer_payments_immutable
BEFORE UPDATE OR DELETE ON "customer_payments"
FOR EACH ROW EXECUTE FUNCTION prevent_customer_payment_changes();

CREATE TRIGGER customer_payment_allocations_immutable
BEFORE UPDATE OR DELETE ON "customer_payment_allocations"
FOR EACH ROW EXECUTE FUNCTION prevent_customer_payment_changes();
