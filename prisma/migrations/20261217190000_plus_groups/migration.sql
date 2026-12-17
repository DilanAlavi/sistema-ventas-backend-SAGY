-- Estados Plus: grupos de productos con precio Plus + clientes mayoristas que lo reciben
CREATE TABLE "plus_groups" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "normalized_name" TEXT NOT NULL,
    "is_main" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "plus_groups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "plus_groups_name_key" ON "plus_groups"("name");
CREATE UNIQUE INDEX "plus_groups_normalized_name_key" ON "plus_groups"("normalized_name");
-- Solo un PLUS principal
CREATE UNIQUE INDEX "plus_groups_one_main" ON "plus_groups"("is_main") WHERE "is_main";

CREATE TABLE "plus_group_products" (
    "group_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "plus_group_products_pkey" PRIMARY KEY ("group_id", "product_id")
);
CREATE INDEX "plus_group_products_product_id_idx" ON "plus_group_products"("product_id");

CREATE TABLE "plus_group_customers" (
    "group_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "plus_group_customers_pkey" PRIMARY KEY ("group_id", "customer_id")
);
CREATE INDEX "plus_group_customers_customer_id_idx" ON "plus_group_customers"("customer_id");

ALTER TABLE "plus_group_products" ADD CONSTRAINT "plus_group_products_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "plus_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "plus_group_products" ADD CONSTRAINT "plus_group_products_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "plus_group_customers" ADD CONSTRAINT "plus_group_customers_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "plus_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "plus_group_customers" ADD CONSTRAINT "plus_group_customers_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "plus_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plus_group_products" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plus_group_customers" ENABLE ROW LEVEL SECURITY;

-- El PLUS principal: sus clientes reciben precio Plus en TODOS los productos con precio Plus
INSERT INTO "plus_groups" ("id", "name", "normalized_name", "is_main", "updated_at")
VALUES (gen_random_uuid(), 'PLUS', 'PLUS', true, CURRENT_TIMESTAMP);
