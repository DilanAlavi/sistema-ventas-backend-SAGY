-- CreateEnum
CREATE TYPE "CashSessionStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateEnum
CREATE TYPE "CashMovementType" AS ENUM ('INCOME', 'WITHDRAWAL', 'REFUND', 'CREDIT_PAYMENT');

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "cash_session_id" UUID;

-- CreateTable
CREATE TABLE "cash_sessions" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "location_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "status" "CashSessionStatus" NOT NULL DEFAULT 'OPEN',
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMP(3),
    "opening_amount" DECIMAL(12,2) NOT NULL,
    "expected_amount" DECIMAL(12,2),
    "counted_amount" DECIMAL(12,2),
    "difference" DECIMAL(12,2),
    "closing_note" TEXT,
    "summary" JSONB,
    "admin_note" TEXT,
    "admin_note_by_id" UUID,
    "admin_note_at" TIMESTAMP(3),

    CONSTRAINT "cash_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_movements" (
    "id" UUID NOT NULL,
    "cash_session_id" UUID NOT NULL,
    "type" "CashMovementType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "sale_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_movements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cash_sessions_number_key" ON "cash_sessions"("number");

-- CreateIndex
CREATE INDEX "cash_sessions_location_id_opened_at_idx" ON "cash_sessions"("location_id", "opened_at");

-- CreateIndex
CREATE INDEX "cash_sessions_user_id_opened_at_idx" ON "cash_sessions"("user_id", "opened_at");

-- CreateIndex
CREATE INDEX "cash_sessions_opened_at_idx" ON "cash_sessions"("opened_at");

-- CreateIndex
CREATE INDEX "cash_movements_cash_session_id_created_at_idx" ON "cash_movements"("cash_session_id", "created_at");

-- CreateIndex
CREATE INDEX "cash_movements_sale_id_idx" ON "cash_movements"("sale_id");

-- CreateIndex
CREATE INDEX "sales_cash_session_id_idx" ON "sales"("cash_session_id");

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_cash_session_id_fkey" FOREIGN KEY ("cash_session_id") REFERENCES "cash_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_sessions" ADD CONSTRAINT "cash_sessions_admin_note_by_id_fkey" FOREIGN KEY ("admin_note_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_cash_session_id_fkey" FOREIGN KEY ("cash_session_id") REFERENCES "cash_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────────────────────────────────────────
-- Seguridad y reglas de caja
-- ─────────────────────────────────────────────────────────────
ALTER TABLE "cash_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cash_movements" ENABLE ROW LEVEL SECURITY;

-- Un usuario solo tiene una caja abierta a la vez.
-- Es un índice sobre una expresión para que Prisma no intente borrarlo en la próxima migración.
CREATE UNIQUE INDEX "cash_sessions_one_open_per_user"
  ON "cash_sessions" ((CASE WHEN "status" = 'OPEN' THEN "user_id" END));

ALTER TABLE "cash_sessions"
  ADD CONSTRAINT "cash_sessions_amounts_check" CHECK ("opening_amount" >= 0 AND ("counted_amount" IS NULL OR "counted_amount" >= 0)),
  ADD CONSTRAINT "cash_sessions_closed_check" CHECK (
    ("status" = 'OPEN' AND "closed_at" IS NULL AND "expected_amount" IS NULL AND "counted_amount" IS NULL AND "difference" IS NULL)
    OR ("status" = 'CLOSED' AND "closed_at" IS NOT NULL AND "expected_amount" IS NOT NULL AND "counted_amount" IS NOT NULL
        AND "difference" IS NOT NULL AND "difference" = "counted_amount" - "expected_amount" AND "summary" IS NOT NULL)
  );

ALTER TABLE "cash_movements"
  ADD CONSTRAINT "cash_movements_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "cash_movements_reason_check" CHECK (btrim("reason") <> '');

-- Una caja cerrada no se reabre ni se modifica: solo admite la nota del administrador
CREATE OR REPLACE FUNCTION prevent_closed_cash_session_changes()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'cash_sessions no permite DELETE';
  END IF;
  IF OLD."status" = 'CLOSED'
     AND (to_jsonb(NEW) - ARRAY['admin_note', 'admin_note_by_id', 'admin_note_at'])
         IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['admin_note', 'admin_note_by_id', 'admin_note_at']) THEN
    RAISE EXCEPTION 'La caja cerrada no se puede modificar';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER cash_sessions_closed_immutable
BEFORE UPDATE OR DELETE ON "cash_sessions"
FOR EACH ROW EXECUTE FUNCTION prevent_closed_cash_session_changes();

CREATE OR REPLACE FUNCTION prevent_cash_movement_changes()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'cash_movements es inmutable: no se permite %', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER cash_movements_immutable
BEFORE UPDATE OR DELETE ON "cash_movements"
FOR EACH ROW EXECUTE FUNCTION prevent_cash_movement_changes();
