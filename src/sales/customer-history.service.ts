import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { LocationType, Prisma, Role, SaleStatus } from '@prisma/client';
import { addDays, boliviaToday, daysBetween } from '../common/dates';
import { paginate } from '../common/dto/pagination.dto';
import type { AuthUser } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { customerInclude } from './customers.service';
import type { CustomerHistoryDto } from './dto/customer-history.dto';

const userSelect = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
} as const;

interface SummaryRow {
  purchases: number;
  days: number;
  first: string | null;
  last: string | null;
  bought: Prisma.Decimal | null;
  returned: Prisma.Decimal | null;
}
interface ProductRow {
  location_id: string;
  id: string;
  code: string;
  name: string;
  units: number;
  net: Prisma.Decimal;
  purchases: number;
  last: string;
}

const zero = new Prisma.Decimal(0);

/**
 * Lo que compró un cliente. Las anuladas se ven en la lista, pero no suman.
 * Cada compra cuenta lo que el cliente se quedó: a la venta se le resta lo que
 * devolvió, sin importar qué día, para que la lista sume igual que el resumen.
 */
@Injectable()
export class CustomerHistoryService {
  constructor(private readonly prisma: PrismaService) {}

  async customer(id: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: customerInclude,
    });
    if (!customer) throw new NotFoundException('Cliente no encontrado');
    return customer;
  }

  /** Compras, de la más reciente a la más antigua, con el resumen y las sedes para filtrar */
  async purchases(actor: AuthUser, id: string, q: CustomerHistoryDto) {
    const { locationId, from, to } = this.scope(actor, q);
    await this.customer(id);
    const where = this.where(id, locationId, from, to);
    const [rows, total, cancelled, summary, locations] = await Promise.all([
      this.sales(where, { skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.sale.count({ where }),
      this.prisma.sale.count({
        where: { ...where, status: SaleStatus.CANCELLED },
      }),
      this.summary(id, locationId, from, to),
      this.prisma.location.findMany({
        where: {
          id: this.ownLocation(actor),
          // Una sucursal cerrada se sigue pudiendo elegir si el cliente compró ahí
          OR: [
            { isActive: true, type: { not: LocationType.WAREHOUSE } },
            { sales: { some: { customerId: id } } },
          ],
        },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    return {
      ...paginate(rows, total, q),
      summary: { ...summary, cancelled },
      locations,
    };
  }

  /** Lo que lleva en cada sucursal, por monto. Lo devuelto por completo no aparece */
  async products(actor: AuthUser, id: string, q: CustomerHistoryDto) {
    const { locationId, from, to } = this.scope(actor, q);
    await this.customer(id);
    // La última compra se busca en toda la historia: con un rango de fechas, un
    // producto que el cliente sigue llevando no debe parecer abandonado
    const rows = await this.prisma.$queryRaw<ProductRow[]>`
      WITH lines AS (
        SELECT s.location_id, s.id AS sale_id, s.created_at, i.product_id,
               (i.quantity - COALESCE(r.quantity, 0)) * i.units AS units,
               i.subtotal - COALESCE(r.subtotal, 0) AS amount,
               (true ${this.within(from, to)}) AS in_range
        FROM sales s
        JOIN sale_items i ON i.sale_id = s.id
        LEFT JOIN LATERAL (
          SELECT sum(ri.quantity) AS quantity, sum(ri.subtotal) AS subtotal
          FROM sale_return_items ri
          WHERE ri.sale_item_id = i.id
        ) r ON true
        WHERE s.customer_id = ${id}::uuid AND s.status = 'COMPLETED'
          ${this.at(locationId)}
      )
      SELECT l.location_id, p.id, p.code, p.name,
             (sum(l.units) FILTER (WHERE l.in_range))::int AS units,
             sum(l.amount) FILTER (WHERE l.in_range) AS net,
             (count(DISTINCT l.sale_id) FILTER (WHERE l.in_range))::int AS purchases,
             to_char(max(l.created_at) - interval '4 hours', 'YYYY-MM-DD') AS last
      FROM lines l
      JOIN products p ON p.id = l.product_id
      WHERE l.units > 0
      GROUP BY l.location_id, p.id
      HAVING bool_or(l.in_range)
      ORDER BY net DESC, units DESC, p.code`;
    const locations = await this.prisma.location.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.location_id))] } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const today = boliviaToday();
    return locations.map((l) => ({
      ...l,
      products: rows
        .filter((r) => r.location_id === l.id)
        .map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          units: r.units,
          net: r.net.toFixed(2),
          purchases: r.purchases,
          lastPurchase: r.last,
          daysSince: daysBetween(r.last, today),
        })),
    }));
  }

  /** Todo lo filtrado, para el Excel */
  async export(actor: AuthUser, id: string, q: CustomerHistoryDto) {
    const { locationId, from, to } = this.scope(actor, q);
    const customer = await this.customer(id);
    const where = this.where(id, locationId, from, to);
    const [sales, items, summary, products, location] = await Promise.all([
      this.sales(where),
      this.prisma.saleItem.findMany({
        where: { sale: { ...where, status: SaleStatus.COMPLETED } },
        select: {
          saleId: true,
          productCode: true,
          productName: true,
          presentationName: true,
          units: true,
          quantity: true,
          unitPrice: true,
          subtotal: true,
          returnItems: { select: { quantity: true, subtotal: true } },
        },
        orderBy: { productCode: 'asc' },
      }),
      this.summary(id, locationId, from, to),
      this.products(actor, id, q),
      locationId
        ? this.prisma.location.findUnique({
            where: { id: locationId },
            select: { name: true },
          })
        : null,
    ]);
    return {
      customer: {
        name: customer.name,
        documentNumber: customer.documentNumber,
        phone: customer.phone,
        type: customer.priceList.name,
      },
      from,
      to,
      location: location?.name ?? null,
      sales,
      items,
      summary,
      products,
    };
  }

  /** El Admin Sucursal solo ve lo que el cliente compró en su sede */
  private ownLocation(actor: AuthUser) {
    return actor.role === Role.ADMIN ? undefined : actor.locationId;
  }

  private scope(actor: AuthUser, q: CustomerHistoryDto) {
    if (q.from && q.to && q.from > q.to)
      throw new BadRequestException(
        'La fecha inicial no puede ser posterior a la final',
      );
    return {
      locationId: this.ownLocation(actor) ?? q.locationId,
      from: q.from,
      to: q.to,
    };
  }

  private where(
    customerId: string,
    locationId?: string,
    from?: string,
    to?: string,
  ) {
    return {
      customerId,
      locationId,
      createdAt: {
        gte: from ? new Date(`${from}T00:00:00-04:00`) : undefined,
        lt: to ? new Date(`${addDays(to, 1)}T00:00:00-04:00`) : undefined,
      },
    } satisfies Prisma.SaleWhereInput;
  }

  // created_at se guarda en UTC: el día de Bolivia empieza a las 04:00
  private within(from?: string, to?: string) {
    return Prisma.sql`
      ${from ? Prisma.sql`AND s.created_at >= ${from}::date + interval '4 hours'` : Prisma.empty}
      ${to ? Prisma.sql`AND s.created_at < ${addDays(to, 1)}::date + interval '4 hours'` : Prisma.empty}`;
  }

  private at(locationId?: string) {
    return locationId
      ? Prisma.sql`AND s.location_id = ${locationId}::uuid`
      : Prisma.empty;
  }

  private async sales(
    where: Prisma.SaleWhereInput,
    page: { skip?: number; take?: number } = {},
  ) {
    const rows = await this.prisma.sale.findMany({
      where,
      select: {
        id: true,
        number: true,
        createdAt: true,
        status: true,
        total: true,
        creditAmount: true,
        location: { select: { id: true, name: true } },
        seller: { select: userSelect },
        returns: { select: { total: true } },
        _count: { select: { items: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { number: 'desc' }],
      ...page,
    });
    return rows.map(({ returns, ...s }) => ({
      ...s,
      returnedTotal: returns
        .reduce((sum, r) => sum.plus(r.total), zero)
        .toFixed(2),
    }));
  }

  private async summary(
    id: string,
    locationId?: string,
    from?: string,
    to?: string,
  ) {
    const [r] = await this.prisma.$queryRaw<SummaryRow[]>`
      WITH bought AS (
        SELECT s.total, (s.created_at - interval '4 hours')::date AS day,
               (SELECT sum(r.total) FROM sale_returns r WHERE r.sale_id = s.id) AS returned
        FROM sales s
        WHERE s.customer_id = ${id}::uuid AND s.status = 'COMPLETED'
          ${this.at(locationId)} ${this.within(from, to)}
      )
      SELECT count(*)::int AS purchases, count(DISTINCT day)::int AS days,
             min(day)::text AS first, max(day)::text AS last,
             sum(total) AS bought, sum(returned) AS returned
      FROM bought`;
    const bought = r.bought ?? zero;
    const returned = r.returned ?? zero;
    const net = bought.minus(returned);
    return {
      /** Comprado menos devuelto */
      net: net.toFixed(2),
      bought: bought.toFixed(2),
      returned: returned.toFixed(2),
      purchases: r.purchases,
      averageTicket: (r.purchases ? net.div(r.purchases) : zero).toFixed(2),
      firstPurchase: r.first,
      lastPurchase: r.last,
      daysSinceLast: r.last ? daysBetween(r.last, boliviaToday()) : null,
      /** Cada cuántos días viene. Varias compras en un día son una sola visita */
      everyDays:
        r.days > 1
          ? Math.round((daysBetween(r.first!, r.last!) / (r.days - 1)) * 10) /
            10
          : null,
    };
  }
}

export type CustomerHistory = Awaited<
  ReturnType<CustomerHistoryService['export']>
>;
