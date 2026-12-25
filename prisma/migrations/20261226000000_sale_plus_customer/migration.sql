-- Reportes: la venta recuerda si el cliente recibía precios Plus al comprar.
-- Las ventas anteriores quedan con su tipo de cliente (MAYOR 1, MAYOR 2…)
ALTER TABLE "sales" ADD COLUMN "plus_customer" BOOLEAN NOT NULL DEFAULT false;
