import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * Operaciones atómicas sobre el stock (dentro de una transacción).
 * Cada una es una sola consulta y devuelve el saldo resultante.
 */

/** Suma stock (crea la fila si no existe) */
export async function addStock(
  tx: Prisma.TransactionClient,
  productId: string,
  locationId: string,
  quantity: number,
): Promise<number> {
  const rows = await tx.$queryRaw<{ quantity: number }[]>`
    INSERT INTO "stock_levels" ("id", "product_id", "location_id", "quantity", "updated_at")
    VALUES (gen_random_uuid(), ${productId}::uuid, ${locationId}::uuid, ${quantity}::int, now())
    ON CONFLICT ("product_id", "location_id")
    DO UPDATE SET "quantity" = "stock_levels"."quantity" + EXCLUDED."quantity", "updated_at" = now()
    RETURNING "quantity"`;
  return rows[0].quantity;
}

/** Resta stock solo si alcanza; si no, lanza un error claro */
export async function removeStock(
  tx: Prisma.TransactionClient,
  productId: string,
  locationId: string,
  quantity: number,
  label: string,
): Promise<number> {
  const rows = await tx.$queryRaw<{ quantity: number }[]>`
    UPDATE "stock_levels"
    SET "quantity" = "quantity" - ${quantity}::int, "updated_at" = now()
    WHERE "product_id" = ${productId}::uuid
      AND "location_id" = ${locationId}::uuid
      AND "quantity" >= ${quantity}::int
    RETURNING "quantity"`;
  if (rows.length === 0) {
    throw new BadRequestException(`No hay suficiente stock de ${label}`);
  }
  return rows[0].quantity;
}

/** Opciones para transacciones interactivas (la base está lejos: damos margen) */
export const TX_OPTIONS = { maxWait: 15_000, timeout: 60_000 };
