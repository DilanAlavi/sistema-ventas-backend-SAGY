-- Precio por cantidad (ej: desde 20 piezas el juego baja de 40 a 35)
CREATE TABLE "price_tiers" (
    "id" UUID NOT NULL,
    "presentation_id" UUID NOT NULL,
    "zone_id" UUID NOT NULL,
    "price_list_id" UUID NOT NULL,
    "min_units" INTEGER NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    CONSTRAINT "price_tiers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "price_tiers_min_units_check" CHECK ("min_units" >= 2),
    CONSTRAINT "price_tiers_amount_check" CHECK ("amount" >= 0)
);
CREATE UNIQUE INDEX "price_tiers_presentation_id_zone_id_price_list_id_min_units_key" ON "price_tiers"("presentation_id", "zone_id", "price_list_id", "min_units");
CREATE INDEX "price_tiers_zone_id_idx" ON "price_tiers"("zone_id");

ALTER TABLE "price_tiers" ADD CONSTRAINT "price_tiers_presentation_id_fkey" FOREIGN KEY ("presentation_id") REFERENCES "product_presentations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "price_tiers" ADD CONSTRAINT "price_tiers_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "price_zones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "price_tiers" ADD CONSTRAINT "price_tiers_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "price_tiers" ENABLE ROW LEVEL SECURITY;
