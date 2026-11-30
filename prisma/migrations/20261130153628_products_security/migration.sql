-- Seguridad: RLS en las tablas nuevas (bloquea la Data API pública de Supabase)
ALTER TABLE "categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "brands" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;

-- Secuencia para generar códigos de barras EAN-13 internos únicos (prefijo 20)
CREATE SEQUENCE IF NOT EXISTS "product_barcode_seq" START 1;

-- El empaque solo admite cantidades positivas
ALTER TABLE "products"
  ADD CONSTRAINT "products_units_per_package_check" CHECK ("units_per_package" IS NULL OR "units_per_package" > 0),
  ADD CONSTRAINT "products_packages_per_box_check" CHECK ("packages_per_box" IS NULL OR "packages_per_box" > 0),
  ADD CONSTRAINT "products_units_per_box_check" CHECK ("units_per_box" IS NULL OR "units_per_box" > 0);
