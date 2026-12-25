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

/**
 * Suma o resta varios productos de una sede con dos consultas, sin importar cuántos
 * sean. Bloquea siempre en el mismo orden. Si falta stock para restar, avisa con
 * `shortage` (el primer producto que no alcanza). Devuelve el saldo de cada uno.
 */
export async function moveStock(
  tx: Prisma.TransactionClient,
  locationId: string,
  deltas: Map<string, number>,
  shortage: (productId: string) => string,
): Promise<Map<string, number>> {
  const ids = [...deltas.keys()].sort();
  if (!ids.length) return new Map();
  await tx.$executeRaw`
    INSERT INTO "stock_levels" ("id", "product_id", "location_id", "quantity", "updated_at")
    SELECT gen_random_uuid(), p, ${locationId}::uuid, 0, now()
    FROM unnest(${ids}::uuid[]) AS p ORDER BY p
    ON CONFLICT ("product_id", "location_id") DO NOTHING`;
  const current = await tx.$queryRaw<{ id: string; quantity: number }[]>`
    SELECT "product_id" AS "id", "quantity" FROM "stock_levels"
    WHERE "location_id" = ${locationId}::uuid AND "product_id" = ANY(${ids}::uuid[])
    ORDER BY "product_id" FOR UPDATE`;
  const balances = new Map(
    current.map((r) => [r.id, r.quantity + deltas.get(r.id)!]),
  );
  for (const [id, balance] of balances)
    if (balance < 0) throw new BadRequestException(shortage(id));
  await tx.$executeRaw`
    UPDATE "stock_levels" s SET "quantity" = v.q, "updated_at" = now()
    FROM unnest(${ids}::uuid[], ${ids.map((id) => balances.get(id)!)}::int[]) AS v(p, q)
    WHERE s."location_id" = ${locationId}::uuid AND s."product_id" = v.p`;
  return balances;
}

/** Opciones para transacciones interactivas (la base está lejos: damos margen) */
export const TX_OPTIONS = { maxWait: 15_000, timeout: 60_000 };
