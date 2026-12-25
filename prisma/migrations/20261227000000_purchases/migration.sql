-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('ORDERED', 'RECEIVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SupplierPaymentMethod" AS ENUM ('CASH', 'TRANSFER', 'QR', 'CHECK');

-- CreateEnum
CREATE TYPE "FileKind" AS ENUM ('PRODUCT_IMAGE', 'PURCHASE_INVOICE', 'PURCHASE_GOODS', 'PAYMENT_RECEIPT');

-- AlterEnum
ALTER TYPE "MovementType" ADD VALUE 'PURCHASE_CANCEL';

-- AlterTable
ALTER TABLE "stock_movements" ADD COLUMN     "purchase_id" UUID;

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "document_number" TEXT,
    "phone" TEXT,
    "city" TEXT,
    "address" TEXT,
    "contact" TEXT,
    "notes" TEXT,
    "search_text" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchases" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "supplier_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "status" "PurchaseStatus" NOT NULL DEFAULT 'ORDERED',
    "date" DATE NOT NULL,
    "invoice_number" TEXT,
    "total" DECIMAL(12,2),
    "notes" TEXT,
    "has_differences" BOOLEAN NOT NULL DEFAULT false,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_by_id" UUID,
    "received_at" TIMESTAMP(3),
    "receive_note" TEXT,
    "cancelled_by_id" UUID,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,

    CONSTRAINT "purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_items" (
    "id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "unit" "StockUnit" NOT NULL,
    "units_per" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "received_quantity" INTEGER,
    "unit_cost" DECIMAL(12,2),
    "subtotal" DECIMAL(12,2),

    CONSTRAINT "purchase_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payments" (
    "id" UUID NOT NULL,
    "number" SERIAL NOT NULL,
    "supplier_id" UUID NOT NULL,
    "purchase_id" UUID,
    "amount" DECIMAL(12,2) NOT NULL,
    "date" DATE NOT NULL,
    "method" "SupplierPaymentMethod" NOT NULL,
    "reference" TEXT,
    "note" TEXT,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_by_id" UUID,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,

    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_payment_allocations" (
    "id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,

    CONSTRAINT "supplier_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "files" (
    "id" UUID NOT NULL,
    "kind" "FileKind" NOT NULL,
    "product_id" UUID,
    "purchase_id" UUID,
    "payment_id" UUID,
    "path" TEXT NOT NULL,
    "thumb_path" TEXT,
    "name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "is_main" BOOLEAN NOT NULL DEFAULT false,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_by_id" UUID,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_document_number_key" ON "suppliers"("document_number");

-- CreateIndex
CREATE INDEX "suppliers_name_idx" ON "suppliers"("name");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_number_key" ON "purchases"("number");

-- CreateIndex
CREATE INDEX "purchases_supplier_id_date_idx" ON "purchases"("supplier_id", "date");

-- CreateIndex
CREATE INDEX "purchases_location_id_date_idx" ON "purchases"("location_id", "date");

-- CreateIndex
CREATE INDEX "purchases_date_idx" ON "purchases"("date");

-- CreateIndex
CREATE INDEX "purchase_items_product_id_idx" ON "purchase_items"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_items_purchase_id_product_id_unit_key" ON "purchase_items"("purchase_id", "product_id", "unit");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payments_number_key" ON "supplier_payments"("number");

-- CreateIndex
CREATE INDEX "supplier_payments_supplier_id_date_idx" ON "supplier_payments"("supplier_id", "date");

-- CreateIndex
CREATE INDEX "supplier_payments_date_idx" ON "supplier_payments"("date");

-- CreateIndex
CREATE INDEX "supplier_payment_allocations_purchase_id_idx" ON "supplier_payment_allocations"("purchase_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_payment_allocations_payment_id_purchase_id_key" ON "supplier_payment_allocations"("payment_id", "purchase_id");

-- CreateIndex
CREATE UNIQUE INDEX "files_path_key" ON "files"("path");

-- CreateIndex
CREATE INDEX "files_product_id_idx" ON "files"("product_id");

-- CreateIndex
CREATE INDEX "files_purchase_id_idx" ON "files"("purchase_id");

-- CreateIndex
CREATE INDEX "files_payment_id_idx" ON "files"("payment_id");

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_location_id_fkey" FOREIGN KEY ("location_id") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_received_by_id_fkey" FOREIGN KEY ("received_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "supplier_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_purchase_id_fkey" FOREIGN KEY ("purchase_id") REFERENCES "purchases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "supplier_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "files" ADD CONSTRAINT "files_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;



-- ─────────────────────────────────────────────────────────────
-- Seguridad y reglas de compras, pagos y archivos
-- ─────────────────────────────────────────────────────────────
ALTER TABLE "suppliers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "purchase_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "supplier_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "supplier_payment_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "files" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "purchases"
  ADD CONSTRAINT "purchases_total_check" CHECK ("total" IS NULL OR "total" >= 0),
  ADD CONSTRAINT "purchases_received_check" CHECK ("status" <> 'RECEIVED' OR ("received_at" IS NOT NULL AND "received_by_id" IS NOT NULL)),
  ADD CONSTRAINT "purchases_cancelled_check" CHECK ("status" <> 'CANCELLED' OR ("cancelled_at" IS NOT NULL AND "cancelled_by_id" IS NOT NULL AND btrim(COALESCE("cancel_reason", '')) <> ''));

ALTER TABLE "purchase_items"
  ADD CONSTRAINT "purchase_items_quantity_check" CHECK ("quantity" > 0 AND "units_per" > 0 AND ("received_quantity" IS NULL OR "received_quantity" >= 0)),
  ADD CONSTRAINT "purchase_items_cost_check" CHECK (("unit_cost" IS NULL) = ("subtotal" IS NULL) AND COALESCE("unit_cost", 0) >= 0 AND COALESCE("subtotal", 0) >= 0);

ALTER TABLE "supplier_payments"
  ADD CONSTRAINT "supplier_payments_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "supplier_payments_cancelled_check" CHECK (
    ("cancelled_at" IS NULL AND "cancelled_by_id" IS NULL AND "cancel_reason" IS NULL)
    OR ("cancelled_at" IS NOT NULL AND "cancelled_by_id" IS NOT NULL AND btrim(COALESCE("cancel_reason", '')) <> ''));

ALTER TABLE "supplier_payment_allocations"
  ADD CONSTRAINT "supplier_payment_allocations_amount_check" CHECK ("amount" > 0);

-- Cada archivo pertenece a una sola cosa, según su tipo
ALTER TABLE "files"
  ADD CONSTRAINT "files_owner_check" CHECK (
    ("kind" = 'PRODUCT_IMAGE') = ("product_id" IS NOT NULL)
    AND ("kind" IN ('PURCHASE_INVOICE', 'PURCHASE_GOODS')) = ("purchase_id" IS NOT NULL)
    AND ("kind" = 'PAYMENT_RECEIPT') = ("payment_id" IS NOT NULL)),
  ADD CONSTRAINT "files_size_check" CHECK ("size" > 0);

-- Una sola foto principal por producto
CREATE UNIQUE INDEX "files_product_main_key" ON "files"("product_id") WHERE "is_main" AND "deleted_at" IS NULL;

-- Un pago solo puede pasar de vigente a anulado; no se edita ni se borra
CREATE OR REPLACE FUNCTION prevent_supplier_payment_changes()
RETURNS trigger AS $$
BEGIN
  IF TG_TABLE_NAME = 'supplier_payments' AND TG_OP = 'UPDATE' THEN
    IF OLD."cancelled_at" IS NULL AND NEW."cancelled_at" IS NOT NULL
       AND (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by_id' - 'cancel_reason')
         = (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by_id' - 'cancel_reason') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION '% es inmutable: no se permite %', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER supplier_payments_immutable
BEFORE UPDATE OR DELETE ON "supplier_payments"
FOR EACH ROW EXECUTE FUNCTION prevent_supplier_payment_changes();

CREATE TRIGGER supplier_payment_allocations_immutable
BEFORE UPDATE OR DELETE ON "supplier_payment_allocations"
FOR EACH ROW EXECUTE FUNCTION prevent_supplier_payment_changes();

-- Buckets privados de Supabase Storage (fuera de Supabase no existe "storage": se omite)
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets ("id", "name", "public", "file_size_limit", "allowed_mime_types")
    VALUES
      ('product-images', 'product-images', false, 307200, ARRAY['image/jpeg', 'image/png', 'image/webp']),
      ('purchase-files', 'purchase-files', false, 3145728, ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
    ON CONFLICT ("id") DO NOTHING;
  END IF;
END $$;
