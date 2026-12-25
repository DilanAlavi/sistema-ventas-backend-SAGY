import { Prisma } from '@prisma/client';
import { addDays } from '../common/dates';

export const PLUS_TYPE = 'PLUS';
/** Ventas sin cliente registrado (CLIENTE GENERAL) */
export const GENERAL = 'general';

export interface LineFilters {
  /** Días de Bolivia, incluidos */
  from: string;
  to: string;
  locationId?: string;
  sellerId?: string;
  /** Un cliente, o GENERAL */
  customerId?: string;
  /** Tipo de cliente al comprar, o PLUS */
  type?: string;
  productId?: string;
}

/** Quien estaba en Precios Plus cuenta como PLUS, no en su tipo mayorista */
export const customerType = Prisma.sql`CASE WHEN s.plus_customer THEN ${PLUS_TYPE} ELSE s.price_list_name END`;

/** created_at se guarda en UTC: el día de Bolivia empieza a las 04:00 */
export const withinDays = (column: Prisma.Sql, from: string, to: string) =>
  Prisma.sql`
      ${column} >= ${from}::date + interval '4 hours'
      AND ${column} < ${addDays(to, 1)}::date + interval '4 hours'`;

export function saleFilters(f: Omit<LineFilters, 'from' | 'to'>) {
  const and = (on: unknown, sql: Prisma.Sql) => (on ? sql : Prisma.empty);
  return Prisma.sql`
      ${and(f.locationId, Prisma.sql`AND s.location_id = ${f.locationId}::uuid`)}
      ${and(f.sellerId, Prisma.sql`AND s.seller_id = ${f.sellerId}::uuid`)}
      ${and(f.type, Prisma.sql`AND ${customerType} = ${f.type}`)}
      ${
        f.customerId === GENERAL
          ? Prisma.sql`AND s.customer_id IS NULL`
          : and(
              f.customerId,
              Prisma.sql`AND s.customer_id = ${f.customerId}::uuid`,
            )
      }`;
}

/**
 * Productos vendidos (+) y devueltos (−), en piezas y en Bs. Las anuladas no
 * entran; la devolución resta el día en que se hace, a la sede de la venta.
 */
export function saleLines(f: LineFilters) {
  const filters = saleFilters(f);
  const product = f.productId
    ? Prisma.sql`AND i.product_id = ${f.productId}::uuid`
    : Prisma.empty;
  return Prisma.sql`
        SELECT i.product_id, s.id AS sale_id, true AS is_sale, s.location_id, s.customer_id,
               s.created_at AS at, i.presentation_name AS presentation, i.units AS pieces,
               i.quantity AS quantity, i.quantity * i.units AS units, i.subtotal AS amount
        FROM sales s
        JOIN sale_items i ON i.sale_id = s.id
        WHERE s.status = 'COMPLETED' AND ${withinDays(Prisma.sql`s.created_at`, f.from, f.to)}
          ${filters} ${product}
        UNION ALL
        SELECT i.product_id, s.id, false, s.location_id, s.customer_id,
               r.created_at, i.presentation_name, i.units,
               -ri.quantity, -ri.quantity * i.units, -ri.subtotal
        FROM sale_returns r
        JOIN sales s ON s.id = r.sale_id
        JOIN sale_return_items ri ON ri.return_id = r.id
        JOIN sale_items i ON i.id = ri.sale_item_id
        WHERE ${withinDays(Prisma.sql`r.created_at`, f.from, f.to)}
          ${filters} ${product}`;
}
