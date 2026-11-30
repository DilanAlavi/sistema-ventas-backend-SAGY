-- CreateEnum
CREATE TYPE "PresentationKind" AS ENUM ('PIEZA', 'PAR', 'JUEGO', 'DOCENA', 'MEDIA_DOCENA', 'PAQUETE', 'CAJA', 'OTRO');

-- CreateEnum
CREATE TYPE "PriceMode" AS ENUM ('FIXED', 'DERIVED');

-- AlterTable
ALTER TABLE "locations" ADD COLUMN     "price_zone_id" UUID;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "sale_multiple" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "wholesale_closed_only" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "price_zones" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "normalized_name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "price_zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_lists" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "normalized_name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_wholesale" BOOLEAN NOT NULL DEFAULT false,
    "fallback_list_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "price_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_presentations" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "kind" "PresentationKind" NOT NULL,
    "name" TEXT NOT NULL,
    "units" INTEGER,
    "cost_price" DECIMAL(12,2),
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_presentations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prices" (
    "id" UUID NOT NULL,
    "presentation_id" UUID NOT NULL,
    "zone_id" UUID NOT NULL,
    "price_list_id" UUID NOT NULL,
    "mode" "PriceMode" NOT NULL DEFAULT 'FIXED',
    "amount" DECIMAL(12,2),
    "source_presentation_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_history" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "presentation" TEXT NOT NULL,
    "zone" TEXT,
    "price_list" TEXT,
    "field" TEXT NOT NULL,
    "old_value" TEXT,
    "new_value" TEXT,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "price_zones_name_key" ON "price_zones"("name");

-- CreateIndex
CREATE UNIQUE INDEX "price_zones_normalized_name_key" ON "price_zones"("normalized_name");

-- CreateIndex
CREATE UNIQUE INDEX "price_lists_name_key" ON "price_lists"("name");

-- CreateIndex
CREATE UNIQUE INDEX "price_lists_normalized_name_key" ON "price_lists"("normalized_name");

-- CreateIndex
CREATE INDEX "product_presentations_product_id_idx" ON "product_presentations"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_presentations_product_id_name_key" ON "product_presentations"("product_id", "name");

-- CreateIndex
CREATE INDEX "prices_zone_id_price_list_id_idx" ON "prices"("zone_id", "price_list_id");

-- CreateIndex
CREATE UNIQUE INDEX "prices_presentation_id_zone_id_price_list_id_key" ON "prices"("presentation_id", "zone_id", "price_list_id");

-- CreateIndex
CREATE INDEX "price_history_product_id_created_at_idx" ON "price_history"("product_id", "created_at");

-- AddForeignKey
ALTER TABLE "locations" ADD CONSTRAINT "locations_price_zone_id_fkey" FOREIGN KEY ("price_zone_id") REFERENCES "price_zones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_fallback_list_id_fkey" FOREIGN KEY ("fallback_list_id") REFERENCES "price_lists"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_presentations" ADD CONSTRAINT "product_presentations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prices" ADD CONSTRAINT "prices_presentation_id_fkey" FOREIGN KEY ("presentation_id") REFERENCES "product_presentations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prices" ADD CONSTRAINT "prices_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "price_zones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prices" ADD CONSTRAINT "prices_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prices" ADD CONSTRAINT "prices_source_presentation_id_fkey" FOREIGN KEY ("source_presentation_id") REFERENCES "product_presentations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────
-- Seguridad y reglas de precios
-- ─────────────────────────────────────────────────────────────
ALTER TABLE "price_zones" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "price_lists" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "product_presentations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "prices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "price_history" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "prices"
  ADD CONSTRAINT "prices_amount_check" CHECK ("amount" IS NULL OR "amount" >= 0),
  ADD CONSTRAINT "prices_mode_check" CHECK (
    ("mode" = 'FIXED' AND "amount" IS NOT NULL) OR
    ("mode" = 'DERIVED' AND "source_presentation_id" IS NOT NULL)
  );

ALTER TABLE "product_presentations"
  ADD CONSTRAINT "product_presentations_units_check" CHECK ("units" IS NULL OR "units" > 0),
  ADD CONSTRAINT "product_presentations_cost_check" CHECK ("cost_price" IS NULL OR "cost_price" >= 0);

ALTER TABLE "products"
  ADD CONSTRAINT "products_sale_multiple_check" CHECK ("sale_multiple" >= 1);

-- El historial de precios no se edita ni se borra
CREATE OR REPLACE FUNCTION prevent_price_history_changes()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'price_history es inmutable: no se permite %', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER price_history_immutable
BEFORE UPDATE OR DELETE ON "price_history"
FOR EACH ROW EXECUTE FUNCTION prevent_price_history_changes();
