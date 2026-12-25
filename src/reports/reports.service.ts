import { BadRequestException, Injectable } from '@nestjs/common';
import { LocationType, Prisma, Role } from '@prisma/client';
import { addDays, daysBetween } from '../common/dates';
import type { AuthUser } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import type { QueryReportDto } from './reports.dto';

export const PLUS_TYPE = 'PLUS';
const MAX_DAYS = 366;

interface Totals {
  sales: number;
  sold: Prisma.Decimal | null;
  returns: number;
  returned: Prisma.Decimal | null;
  net: Prisma.Decimal | null;
}
interface MoveRow extends Totals {
  /** Bits de GROUPING(day, location_id, seller_id, type): 0 = agrupado por esa columna */
  g: number;
  day: string | null;
  location_id: string | null;
  seller_id: string | null;
  type: string | null;
  cash: Prisma.Decimal | null;
  credit: Prisma.Decimal | null;
  cancelled: number;
  cancelled_total: Prisma.Decimal | null;
}
interface ItemRow {
  g: number;
  category: string | null;
  brand: string | null;
  units: number | null;
  net: Prisma.Decimal | null;
}
export interface ReportRow {
  key: string;
  name: string;
  sales: number;
  sold: string;
  returned: string;
  net: string;
}

const GROUP = { total: 15, day: 7, location: 11, seller: 13, type: 14 };
const ITEM_GROUP = { category: 1, brand: 2 };

const money = (d?: Prisma.Decimal | null) =>
  (d ?? new Prisma.Decimal(0)).toFixed(2);
const byNet = (a: { net: string; name: string }, b: typeof a) =>
  Number(b.net) - Number(a.net) || a.name.localeCompare(b.name);

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  /** El Admin Sucursal solo ve su sede, pida lo que pida */
  private scope(actor: AuthUser, locationId?: string) {
    return actor.role === Role.ADMIN ? locationId : actor.locationId;
  }

  /** Sedes que venden y vendedores que se pueden elegir en los filtros */
  async filters(actor: AuthUser) {
    const id = this.scope(actor);
    const [locations, sellers] = await Promise.all([
      this.prisma.location.findMany({
        where: { id, type: { not: LocationType.WAREHOUSE } },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.user.findMany({
        where: { salesMade: { some: { locationId: id } } },
        select: { id: true, username: true, firstName: true, lastName: true },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      }),
    ]);
    return { locations, sellers };
  }

  /**
   * Reporte de ventas. Mismas reglas que Ventas del día:
   * - la venta cuenta el día en que se hizo; si se anula, deja de sumar;
   * - la devolución resta el día en que se hace, a la sede y al vendedor de la venta.
   * Todo se agrupa en PostgreSQL y se lee en una sola transacción, para que
   * los cuadros cuadren entre sí aunque se venda mientras tanto.
   */
  async sales(actor: AuthUser, q: QueryReportDto) {
    const days = daysBetween(q.from, q.to) + 1;
    if (days < 1)
      throw new BadRequestException(
        'La fecha inicial no puede ser posterior a la final',
      );
    if (days > MAX_DAYS)
      throw new BadRequestException('Elige un rango de hasta un año');
    const locationId = this.scope(actor, q.locationId);

    // created_at se guarda en UTC: el día de Bolivia empieza a las 04:00
    const within = (column: Prisma.Sql) => Prisma.sql`
      ${column} >= ${q.from}::date + interval '4 hours'
      AND ${column} < ${addDays(q.to, 1)}::date + interval '4 hours'`;
    const filters = Prisma.sql`
      ${locationId ? Prisma.sql`AND s.location_id = ${locationId}::uuid` : Prisma.empty}
      ${q.sellerId ? Prisma.sql`AND s.seller_id = ${q.sellerId}::uuid` : Prisma.empty}`;
    const day = (column: Prisma.Sql) =>
      Prisma.sql`to_char(${column} - interval '4 hours', 'YYYY-MM-DD')`;
    const saleDate = Prisma.sql`s.created_at`;
    const returnDate = Prisma.sql`r.created_at`;
    const type = Prisma.sql`CASE WHEN s.plus_customer THEN ${PLUS_TYPE} ELSE s.price_list_name END`;

    const moves = this.prisma.$queryRaw<MoveRow[]>`
      WITH moves AS (
        SELECT ${day(saleDate)} AS day, s.location_id, s.seller_id, ${type} AS type,
               s.status = 'COMPLETED' AS is_sale, false AS is_return,
               s.total AS amount, s.cash_amount AS cash, s.credit_amount AS credit
        FROM sales s
        WHERE ${within(saleDate)} ${filters}
        UNION ALL
        SELECT ${day(returnDate)}, s.location_id, s.seller_id, ${type},
               false, true,
               r.total, r.total - r.credit_amount, r.credit_amount
        FROM sale_returns r
        JOIN sales s ON s.id = r.sale_id
        WHERE ${within(returnDate)} ${filters}
      )
      SELECT GROUPING(day, location_id, seller_id, type) AS g,
             day, location_id, seller_id, type,
             (count(*) FILTER (WHERE is_sale))::int AS sales,
             sum(amount) FILTER (WHERE is_sale) AS sold,
             (count(*) FILTER (WHERE is_return))::int AS returns,
             sum(amount) FILTER (WHERE is_return) AS returned,
             sum(CASE WHEN is_sale THEN amount WHEN is_return THEN -amount END) AS net,
             sum(CASE WHEN is_sale THEN cash WHEN is_return THEN -cash END) AS cash,
             sum(CASE WHEN is_sale THEN credit WHEN is_return THEN -credit END) AS credit,
             (count(*) FILTER (WHERE NOT is_sale AND NOT is_return))::int AS cancelled,
             sum(amount) FILTER (WHERE NOT is_sale AND NOT is_return) AS cancelled_total
      FROM moves
      GROUP BY GROUPING SETS ((), (day), (location_id), (seller_id), (type))`;

    const items = this.prisma.$queryRaw<ItemRow[]>`
      WITH lines AS (
        SELECT i.product_id, i.quantity * i.units AS units, i.subtotal AS amount
        FROM sales s
        JOIN sale_items i ON i.sale_id = s.id
        WHERE s.status = 'COMPLETED' AND ${within(saleDate)} ${filters}
        UNION ALL
        SELECT i.product_id, -ri.quantity * i.units, -ri.subtotal
        FROM sale_returns r
        JOIN sales s ON s.id = r.sale_id
        JOIN sale_return_items ri ON ri.return_id = r.id
        JOIN sale_items i ON i.id = ri.sale_item_id
        WHERE ${within(returnDate)} ${filters}
      )
      SELECT GROUPING(c.name, b.name) AS g, c.name AS category, b.name AS brand,
             sum(l.units)::int AS units, sum(l.amount) AS net
      FROM lines l
      JOIN products p ON p.id = l.product_id
      JOIN categories c ON c.id = p.category_id
      JOIN brands b ON b.id = p.brand_id
      GROUP BY GROUPING SETS ((c.name), (b.name))`;

    const [moveRows, itemRows, locations, lists] =
      await this.prisma.$transaction(
        [
          moves,
          items,
          this.prisma.location.findMany({
            select: { id: true, name: true, type: true, isActive: true },
            orderBy: { name: 'asc' },
          }),
          this.prisma.priceList.findMany({
            where: { isActive: true, isSpecial: false },
            select: { name: true },
            orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
          }),
        ],
        { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
      );

    const pick = (g: number) => moveRows.filter((r) => r.g === g);
    const row = (key: string, name: string, r?: Totals): ReportRow => ({
      key,
      name,
      sales: r?.sales ?? 0,
      sold: money(r?.sold),
      returned: money(r?.returned),
      net: money(r?.net),
    });

    const total = pick(GROUP.total)[0] as MoveRow | undefined;
    const net = total?.net ?? new Prisma.Decimal(0);
    const count = total?.sales ?? 0;

    const byDay = new Map(pick(GROUP.day).map((r) => [r.day!, r]));
    const byLocation = new Map(
      pick(GROUP.location).map((r) => [r.location_id!, r]),
    );
    const byType = new Map(pick(GROUP.type).map((r) => [r.type!, r]));

    const sellerRows = pick(GROUP.seller);
    const sellers = await this.prisma.user.findMany({
      where: { id: { in: sellerRows.map((r) => r.seller_id!) } },
      select: { id: true, firstName: true, lastName: true, username: true },
    });
    const sellerName = new Map(
      sellers.map((s) => [s.id, `${s.firstName} ${s.lastName}`]),
    );
    // Los tipos de cliente siempre se ven, aunque estén en cero; al final, los
    // que ya no existen pero tienen ventas en el rango
    const typeNames = [
      ...new Set([...lists.map((l) => l.name), PLUS_TYPE, ...byType.keys()]),
    ];
    const itemsBy = (g: number, name: 'category' | 'brand') =>
      itemRows
        .filter((r) => r.g === g)
        .map((r) => ({
          name: r[name]!,
          units: r.units ?? 0,
          net: money(r.net),
        }))
        .sort(byNet);

    return {
      from: q.from,
      to: q.to,
      location: locations.find((l) => l.id === locationId)?.name ?? null,
      seller: q.sellerId ? await this.sellerLabel(q.sellerId) : null,
      summary: {
        /** Vendido menos devuelto */
        net: money(net),
        sold: money(total?.sold),
        sales: count,
        /** Neto entre cantidad de ventas */
        averageTicket: money(count ? net.div(count) : null),
        cancelled: total?.cancelled ?? 0,
        cancelledTotal: money(total?.cancelled_total),
        returns: total?.returns ?? 0,
        returned: money(total?.returned),
        cash: money(total?.cash),
        credit: money(total?.credit),
      },
      days: Array.from({ length: days }, (_, i) => {
        const d = addDays(q.from, i);
        return row(d, d, byDay.get(d));
      }),
      locations: locations
        .filter(
          (l) =>
            byLocation.has(l.id) ||
            (l.isActive &&
              l.type !== LocationType.WAREHOUSE &&
              (!locationId || l.id === locationId)),
        )
        .map((l) => row(l.id, l.name, byLocation.get(l.id)))
        .sort(byNet),
      sellers: sellerRows
        .map((r) => row(r.seller_id!, sellerName.get(r.seller_id!) ?? '—', r))
        // Quien solo tiene ventas anuladas no vendió nada en el rango
        .filter((r) => r.sales > 0 || Number(r.returned) > 0)
        .sort(byNet),
      types: typeNames.map((name) => row(name, name, byType.get(name))),
      categories: itemsBy(ITEM_GROUP.category, 'category'),
      brands: itemsBy(ITEM_GROUP.brand, 'brand'),
    };
  }

  private async sellerLabel(id: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      select: { firstName: true, lastName: true },
    });
    return u ? `${u.firstName} ${u.lastName}` : '—';
  }
}

export type SalesReport = Awaited<ReturnType<ReportsService['sales']>>;
