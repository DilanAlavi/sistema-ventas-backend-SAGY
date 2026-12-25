import { Injectable, NotFoundException } from '@nestjs/common';
import { LocationType, Prisma } from '@prisma/client';
import { addDays, boliviaToday, daysBetween } from '../common/dates';
import type { AuthUser } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { GENERIC_CUSTOMER } from '../sales/sales.service';
import type { QueryProductsDto } from './reports.dto';
import { ReportsService, periodDays } from './reports.service';
import {
  GENERAL,
  type LineFilters,
  saleFilters,
  saleLines,
} from './sale-lines';

interface Sums {
  units: number | null;
  net: Prisma.Decimal | null;
  sales: number;
}
interface SoldRow extends Sums {
  product_id: string | null;
  location_id: string | null;
}
interface ProductRow {
  id: string;
  code: string;
  name: string;
  category: string;
  brand: string;
  search: string;
  active: boolean;
  stock: number;
  last: string | null;
}
interface DetailRow extends Sums {
  g: number;
  location_id: string | null;
  presentation: string | null;
  pieces: number | null;
  quantity: number | null;
  customer_id: string | null;
}

/** Bits de GROUPING(location_id, presentation, pieces, customer_id) */
const DETAIL = { total: 15, location: 7, presentation: 9, customer: 14 };
const MONTHS = 12;

export interface Figures {
  /** Piezas reales: cantidad × piezas de la presentación, menos lo devuelto */
  units: number;
  net: string;
  sales: number;
}
const figures = (r?: Sums): Figures => ({
  units: r?.units ?? 0,
  net: (r?.net ?? new Prisma.Decimal(0)).toFixed(2),
  sales: r?.sales ?? 0,
});

// Una devolución no es otra venta: resta piezas y monto, no cuenta
const sums = Prisma.sql`
             sum(l.units)::int AS units, sum(l.amount) AS net,
             (count(DISTINCT l.sale_id) FILTER (WHERE l.is_sale))::int AS sales`;

/**
 * Productos más vendidos. Usa las mismas líneas que el reporte de ventas
 * (`saleLines`), así que los montos suman lo mismo en las dos pantallas.
 */
@Injectable()
export class ProductReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reports: ReportsService,
  ) {}

  /**
   * Todos los productos con lo que se vendió en cada sucursal. Los que no se
   * vendieron vienen en cero: son la lista «sin ventas» y permiten buscar cualquiera.
   */
  async products(actor: AuthUser, q: QueryProductsDto) {
    const f = this.filters(actor, q);
    const catalog = this.catalog(q);
    const [sold, products, locations, customer] = await Promise.all([
      this.prisma.$queryRaw<SoldRow[]>`
        WITH lines AS (${saleLines(f)})
        SELECT l.product_id, l.location_id, ${sums}
        FROM lines l
        JOIN products p ON p.id = l.product_id
        WHERE true ${catalog}
        GROUP BY GROUPING SETS ((l.product_id, l.location_id), (l.location_id), ())`,
      this.prisma.$queryRaw<ProductRow[]>`
        SELECT p.id, p.code, p.name, c.name AS category, b.name AS brand,
               p.search_text AS search, p.is_active AS active,
               COALESCE(k.stock, 0)::int AS stock,
               to_char(v.last - interval '4 hours', 'YYYY-MM-DD') AS last
        FROM products p
        JOIN categories c ON c.id = p.category_id
        JOIN brands b ON b.id = p.brand_id
        LEFT JOIN (
          SELECT product_id, sum(quantity) AS stock
          FROM stock_levels
          ${f.locationId ? Prisma.sql`WHERE location_id = ${f.locationId}::uuid` : Prisma.empty}
          GROUP BY product_id
        ) k ON k.product_id = p.id
        LEFT JOIN (
          SELECT i.product_id, max(s.created_at) AS last
          FROM sales s
          JOIN sale_items i ON i.sale_id = s.id
          WHERE s.status = 'COMPLETED' ${saleFilters(f)}
          GROUP BY i.product_id
        ) v ON v.product_id = p.id
        WHERE true ${catalog}
        ORDER BY p.code`,
      this.locations(),
      this.customerName(q.customerId),
    ]);

    const byProduct = new Map<string, Record<string, Figures>>();
    const byLocation = new Map<string, SoldRow>();
    let total: SoldRow | undefined;
    for (const r of sold) {
      if (r.product_id) {
        const cells = byProduct.get(r.product_id) ?? {};
        cells[r.location_id!] = figures(r);
        byProduct.set(r.product_id, cells);
      } else if (r.location_id) byLocation.set(r.location_id, r);
      else total = r;
    }
    const today = boliviaToday();
    return {
      from: q.from,
      to: q.to,
      location: locations.find((l) => l.id === f.locationId)?.name ?? null,
      type: q.type ?? null,
      customer,
      totals: figures(total),
      locations: locations
        .filter((l) => this.shown(l, f.locationId) || byLocation.has(l.id))
        .map((l) => ({
          id: l.id,
          name: l.name,
          ...figures(byLocation.get(l.id)),
        })),
      products: products
        .filter((p) => p.active || byProduct.has(p.id))
        .map((p) => {
          const cells = byProduct.get(p.id) ?? {};
          return {
            id: p.id,
            code: p.code,
            name: p.name,
            category: p.category,
            brand: p.brand,
            search: p.search,
            active: p.active,
            stock: p.stock,
            lastSale: p.last,
            daysSince: p.last ? daysBetween(p.last, today) : null,
            ...addUp(Object.values(cells)),
            byLocation: cells,
          };
        }),
    };
  }

  /** Clientes que compraron en el periodo, para elegir uno */
  async customers(actor: AuthUser, q: QueryProductsDto) {
    const rows = await this.prisma.$queryRaw<
      (Sums & { id: string | null; name: string | null; products: number })[]
    >`
      WITH lines AS (${saleLines(this.filters(actor, q))})
      SELECT c.id, c.name, count(DISTINCT l.product_id)::int AS products, ${sums}
      FROM lines l
      JOIN products p ON p.id = l.product_id
      LEFT JOIN customers c ON c.id = l.customer_id
      WHERE true ${this.catalog(q)}
      GROUP BY c.id
      ORDER BY net DESC, units DESC, c.name`;
    return rows.map((r) => ({
      id: r.id ?? GENERAL,
      name: r.name ?? GENERIC_CUSTOMER,
      products: r.products,
      ...figures(r),
    }));
  }

  /** Ficha: cómo se vende un producto en el periodo, y mes a mes durante un año */
  async product(actor: AuthUser, id: string, q: QueryProductsDto) {
    const f = { ...this.filters(actor, q), productId: id };
    const product = await this.prisma.product.findUnique({
      where: { id },
      select: {
        id: true,
        code: true,
        name: true,
        isActive: true,
        category: { select: { name: true } },
        brand: { select: { name: true } },
        stockLevels: {
          where: { locationId: f.locationId },
          select: { quantity: true },
        },
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    const months = lastMonths(q.to);
    const month = Prisma.sql`to_char(l.at - interval '4 hours', 'YYYY-MM')`;
    const [rows, monthRows, locations, customer] = await Promise.all([
      this.prisma.$queryRaw<DetailRow[]>`
        WITH lines AS (${saleLines(f)})
        SELECT GROUPING(l.location_id, l.presentation, l.pieces, l.customer_id) AS g,
               l.location_id, l.presentation, l.pieces, l.customer_id,
               sum(l.quantity)::int AS quantity, ${sums}
        FROM lines l
        GROUP BY GROUPING SETS ((), (l.location_id), (l.presentation, l.pieces), (l.customer_id))`,
      this.prisma.$queryRaw<(Sums & { month: string })[]>`
        WITH lines AS (${saleLines({ ...f, from: `${months[0]}-01` })})
        SELECT ${month} AS month, ${sums}
        FROM lines l
        GROUP BY 1`,
      this.locations(),
      this.customerName(q.customerId),
    ]);
    const pick = (g: number) => rows.filter((r) => r.g === g);
    const customerRows = pick(DETAIL.customer);
    const names = new Map(
      (
        await this.prisma.customer.findMany({
          where: {
            id: { in: customerRows.flatMap((r) => r.customer_id ?? []) },
          },
          select: { id: true, name: true },
        })
      ).map((c) => [c.id, c.name]),
    );
    const byLocation = new Map(
      pick(DETAIL.location).map((r) => [r.location_id!, r]),
    );
    const byMonth = new Map(monthRows.map((r) => [r.month, r]));
    return {
      from: q.from,
      to: q.to,
      location: locations.find((l) => l.id === f.locationId)?.name ?? null,
      type: q.type ?? null,
      customer,
      product: {
        id: product.id,
        code: product.code,
        name: product.name,
        active: product.isActive,
        category: product.category.name,
        brand: product.brand.name,
        stock: product.stockLevels.reduce((sum, l) => sum + l.quantity, 0),
      },
      totals: figures(pick(DETAIL.total)[0]),
      /** Los 12 meses que terminan en el último día elegido */
      months: months.map((m) => ({ month: m, ...figures(byMonth.get(m)) })),
      locations: locations
        .filter((l) => this.shown(l, f.locationId) || byLocation.has(l.id))
        .map((l) => ({
          id: l.id,
          name: l.name,
          ...figures(byLocation.get(l.id)),
        }))
        .sort(byUnits),
      presentations: pick(DETAIL.presentation)
        .map((r) => ({
          name: r.presentation!,
          pieces: r.pieces!,
          quantity: r.quantity ?? 0,
          ...figures(r),
        }))
        .sort(byUnits),
      customers: customerRows
        .map((r) => ({
          id: r.customer_id ?? GENERAL,
          name: r.customer_id
            ? (names.get(r.customer_id) ?? '—')
            : GENERIC_CUSTOMER,
          ...figures(r),
        }))
        .sort(byUnits),
    };
  }

  private filters(actor: AuthUser, q: QueryProductsDto): LineFilters {
    periodDays(q);
    return {
      from: q.from,
      to: q.to,
      locationId: this.reports.scope(actor, q.locationId),
      sellerId: q.sellerId,
      customerId: q.customerId,
      type: q.type,
    };
  }

  private catalog(q: QueryProductsDto) {
    return Prisma.sql`
      ${q.categoryId ? Prisma.sql`AND p.category_id = ${q.categoryId}::uuid` : Prisma.empty}
      ${q.brandId ? Prisma.sql`AND p.brand_id = ${q.brandId}::uuid` : Prisma.empty}`;
  }

  private locations() {
    return this.prisma.location.findMany({
      select: { id: true, name: true, type: true, isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  /** Las sucursales abiertas se ven aunque no hayan vendido nada */
  private shown(
    l: { id: string; type: LocationType; isActive: boolean },
    locationId?: string,
  ) {
    return locationId
      ? l.id === locationId
      : l.isActive && l.type !== LocationType.WAREHOUSE;
  }

  private async customerName(id?: string) {
    if (!id) return null;
    if (id === GENERAL) return GENERIC_CUSTOMER;
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      select: { name: true },
    });
    if (!customer) throw new NotFoundException('Cliente no encontrado');
    return customer.name;
  }
}

const byUnits = (a: Figures & { name: string }, b: typeof a) =>
  b.units - a.units ||
  Number(b.net) - Number(a.net) ||
  a.name.localeCompare(b.name);

/** Una venta es de una sola sucursal: también se pueden sumar */
function addUp(cells: Figures[]): Figures {
  const cents = cells.reduce((s, c) => s + Math.round(Number(c.net) * 100), 0);
  return {
    units: cells.reduce((s, c) => s + c.units, 0),
    net: (cents / 100).toFixed(2),
    sales: cells.reduce((s, c) => s + c.sales, 0),
  };
}

/** YYYY-MM de los 12 meses que terminan en el de `to` */
export function lastMonths(to: string) {
  const months = [to.slice(0, 7)];
  while (months.length < MONTHS)
    months.unshift(addDays(`${months[0]}-01`, -1).slice(0, 7));
  return months;
}

export type ProductsReport = Awaited<
  ReturnType<ProductReportsService['products']>
>;
export type ProductDetail = Awaited<
  ReturnType<ProductReportsService['product']>
>;
