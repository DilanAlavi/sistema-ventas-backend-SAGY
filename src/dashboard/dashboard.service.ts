import { Injectable, NotFoundException } from '@nestjs/common';
import {
  CashSessionStatus,
  LocationType,
  Prisma,
  QuoteStatus,
  Role,
  TransferStatus,
} from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { SessionsService } from '../audit/sessions.service';
import { addDays, boliviaToday } from '../common/dates';
import type { AuthUser } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { PurchaseDebtsService } from '../purchases/purchase-debts.service';
import { CreditService } from '../sales/credit.service';

const CHART_DAYS = 30;
const TOP = 5;

/** De quién son los números: toda la empresa, una sede o un vendedor */
interface Scope {
  locationId?: string;
  sellerId?: string;
}
interface DayRow {
  day: string;
  sales: number;
  sold: Prisma.Decimal | null;
  returned: Prisma.Decimal | null;
  net: Prisma.Decimal;
  net_so_far: Prisma.Decimal | null;
}
interface TopRow {
  id: string;
  code: string;
  name: string;
  today_units: number;
  today_net: Prisma.Decimal;
  month_units: number;
  month_net: Prisma.Decimal;
}

const money = (d?: Prisma.Decimal | null) =>
  (d ?? new Prisma.Decimal(0)).toFixed(2);
const bolivianDate = (day: string) => new Date(`${day}T00:00:00-04:00`);
/** Hora de Bolivia: HH:MM:SS.mmm */
const boliviaTime = () =>
  new Date(Date.now() - 4 * 3600_000).toISOString().slice(11, 23);

@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly credit: CreditService,
    private readonly debts: PurchaseDebtsService,
  ) {}

  /**
   * Cada rol recibe solo lo que puede ver en las demás pantallas:
   * - Admin: todo, o la sucursal que elija;
   * - Admin Sucursal: su sede, pida lo que pida (sin deudas a proveedores);
   * - Vendedor: solo lo suyo de hoy;
   * - Inventario: los envíos por recibir, sin montos.
   */
  async get(actor: AuthUser, requested?: string) {
    const today = boliviaToday();
    const base = { date: today };

    if (actor.role === Role.INVENTORY)
      return {
        ...base,
        scope: 'inventory' as const,
        transfers: await this.transfers(actor.locationId),
      };

    if (actor.role === Role.SELLER) {
      const own = { sellerId: actor.id, locationId: actor.locationId };
      const [sales, top, cash, quotes] = await Promise.all([
        this.sales(own, today, today),
        this.top(own, today, today),
        this.openCash({ userId: actor.id }),
        this.quotes({ userId: actor.id, locationId: own.locationId }, today),
      ]);
      return {
        ...base,
        scope: 'seller' as const,
        sales: { today: sales.today },
        top: { today: top.today },
        cash,
        quotes,
      };
    }

    const isAdmin = actor.role === Role.ADMIN;
    const locationId = isAdmin ? requested : actor.locationId;
    const month = `${today.slice(0, 8)}01`;
    const [locations, sales, top, cash, receivable, payable, ...rest] =
      await Promise.all([
        isAdmin ? this.sellingLocations() : undefined,
        this.sales({ locationId }, addDays(today, 1 - CHART_DAYS), today),
        this.top({ locationId }, month, today),
        this.openCash({ locationId }),
        this.receivable(locationId),
        // Solo el Admin ve lo que se debe a proveedores
        isAdmin ? this.debts.dueSummary() : undefined,
        this.quotes({ locationId }, month),
        this.transfers(locationId),
        this.team(locationId, today),
      ]);
    if (locations && locationId && !locations.some((l) => l.id === locationId))
      throw new NotFoundException('Sucursal no encontrada');
    const [quotes, transfers, team] = rest;
    return {
      ...base,
      scope: isAdmin ? ('company' as const) : ('location' as const),
      locations,
      sales,
      top,
      cash,
      receivable,
      payable,
      quotes,
      transfers,
      team,
    };
  }

  private sellingLocations() {
    return this.prisma.location.findMany({
      where: { type: { not: LocationType.WAREHOUSE } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  private filters({ locationId, sellerId }: Scope) {
    return Prisma.sql`
      ${locationId ? Prisma.sql`AND s.location_id = ${locationId}::uuid` : Prisma.empty}
      ${sellerId ? Prisma.sql`AND s.seller_id = ${sellerId}::uuid` : Prisma.empty}`;
  }

  /** created_at se guarda en UTC: el día de Bolivia empieza a las 04:00 */
  private within(column: Prisma.Sql, from: string, to: string) {
    return Prisma.sql`
      ${column} >= ${from}::date + interval '4 hours'
      AND ${column} < ${addDays(to, 1)}::date + interval '4 hours'`;
  }

  /**
   * Mismas reglas que Reportes y Ventas del día: las anuladas no suman y la
   * devolución resta el día en que se hace, a la sede y al vendedor de la venta.
   */
  private async sales(scope: Scope, from: string, today: string) {
    const time = boliviaTime();
    const filters = this.filters(scope);
    const rows = await this.prisma.$queryRaw<DayRow[]>`
      WITH moves AS (
        SELECT s.created_at - interval '4 hours' AS at, true AS is_sale, s.total AS amount
        FROM sales s
        WHERE s.status = 'COMPLETED'
          AND ${this.within(Prisma.sql`s.created_at`, from, today)} ${filters}
        UNION ALL
        SELECT r.created_at - interval '4 hours', false, -r.total
        FROM sale_returns r
        JOIN sales s ON s.id = r.sale_id
        WHERE ${this.within(Prisma.sql`r.created_at`, from, today)} ${filters}
      )
      SELECT to_char(at, 'YYYY-MM-DD') AS day,
             (count(*) FILTER (WHERE is_sale))::int AS sales,
             sum(amount) FILTER (WHERE is_sale) AS sold,
             -sum(amount) FILTER (WHERE NOT is_sale) AS returned,
             sum(amount) AS net,
             sum(amount) FILTER (WHERE at::time <= ${time}::time) AS net_so_far
      FROM moves
      GROUP BY 1`;
    const byDay = new Map(rows.map((r) => [r.day, r]));
    const now = byDay.get(today);
    /** Un día anterior: lo que llevaba a esta misma hora y lo que terminó vendiendo */
    const previous = (daysAgo: number) => {
      const date = addDays(today, -daysAgo);
      const row = byDay.get(date);
      return { date, soFar: money(row?.net_so_far), net: money(row?.net) };
    };
    return {
      today: {
        net: money(now?.net),
        sales: now?.sales ?? 0,
        /** Neto entre cantidad de ventas, igual que en Reportes */
        averageTicket: money(now?.sales ? now.net.div(now.sales) : null),
        returned: money(now?.returned),
      },
      yesterday: previous(1),
      lastWeek: previous(7),
      days: Array.from({ length: CHART_DAYS }, (_, i) => {
        const day = addDays(today, i + 1 - CHART_DAYS);
        const row = byDay.get(day);
        return {
          key: day,
          name: day,
          sales: row?.sales ?? 0,
          sold: money(row?.sold),
          returned: money(row?.returned),
          net: money(row?.net),
        };
      }),
    };
  }

  /** Los que más dinero vendieron (sin lo devuelto), hoy y desde `from` */
  private async top(scope: Scope, from: string, today: string) {
    const filters = this.filters(scope);
    const rows = await this.prisma.$queryRaw<TopRow[]>`
      WITH lines AS (
        SELECT i.product_id, s.created_at AS at, i.quantity * i.units AS units, i.subtotal AS amount
        FROM sales s
        JOIN sale_items i ON i.sale_id = s.id
        WHERE s.status = 'COMPLETED'
          AND ${this.within(Prisma.sql`s.created_at`, from, today)} ${filters}
        UNION ALL
        SELECT i.product_id, r.created_at, -ri.quantity * i.units, -ri.subtotal
        FROM sale_returns r
        JOIN sales s ON s.id = r.sale_id
        JOIN sale_return_items ri ON ri.return_id = r.id
        JOIN sale_items i ON i.id = ri.sale_item_id
        WHERE ${this.within(Prisma.sql`r.created_at`, from, today)} ${filters}
      ), totals AS (
        SELECT product_id,
               COALESCE(sum(units) FILTER (WHERE at >= ${today}::date + interval '4 hours'), 0)::int AS today_units,
               COALESCE(sum(amount) FILTER (WHERE at >= ${today}::date + interval '4 hours'), 0) AS today_net,
               sum(units)::int AS month_units,
               sum(amount) AS month_net
        FROM lines
        GROUP BY product_id
      ), ranked AS (
        SELECT *, row_number() OVER (ORDER BY today_net DESC, today_units DESC, product_id) AS today_rank,
               row_number() OVER (ORDER BY month_net DESC, month_units DESC, product_id) AS month_rank
        FROM totals
      )
      SELECT p.id, p.code, p.name, k.today_units, k.today_net, k.month_units, k.month_net
      FROM ranked k
      JOIN products p ON p.id = k.product_id
      WHERE k.today_rank <= ${TOP} OR k.month_rank <= ${TOP}`;
    const best = (period: 'today' | 'month') =>
      rows
        .map((r) => ({
          id: r.id,
          code: r.code,
          name: r.name,
          units: r[`${period}_units`],
          net: money(r[`${period}_net`]),
        }))
        .filter((r) => Number(r.net) > 0)
        .sort(
          (a, b) =>
            Number(b.net) - Number(a.net) ||
            b.units - a.units ||
            a.id.localeCompare(b.id),
        )
        .slice(0, TOP);
    return { today: best('today'), month: best('month') };
  }

  /** Cajas abiertas ahora, primero la que lleva más tiempo */
  private openCash(where: Prisma.CashSessionWhereInput) {
    return this.prisma.cashSession.findMany({
      where: { ...where, status: CashSessionStatus.OPEN },
      select: {
        id: true,
        number: true,
        openedAt: true,
        user: { select: { firstName: true, lastName: true } },
        location: { select: { id: true, name: true } },
      },
      orderBy: { openedAt: 'asc' },
    });
  }

  private async receivable(locationId?: string) {
    const debts = await this.credit.debts(this.prisma, { locationId });
    const late = debts.filter((d) => d.daysLate > 0);
    const total = (rows: typeof debts) =>
      (rows.reduce((s, d) => s + d.balance, 0) / 100).toFixed(2);
    const customers = (rows: typeof debts) =>
      new Set(rows.map((d) => d.customerId)).size;
    return {
      total: total(debts),
      customers: customers(debts),
      overdue: total(late),
      overdueCustomers: customers(late),
    };
  }

  /** Vigentes ahora y, de las hechas desde `from`, cuántas se volvieron venta */
  private async quotes(where: Prisma.QuoteWhereInput, from: string) {
    const made = { ...where, createdAt: { gte: bolivianDate(from) } };
    const [valid, created, converted] = await Promise.all([
      this.prisma.quote.aggregate({
        where: {
          ...where,
          status: QuoteStatus.VALID,
          validUntil: { gte: new Date(boliviaToday()) },
        },
        _count: true,
        _sum: { total: true },
      }),
      this.prisma.quote.count({ where: made }),
      this.prisma.quote.count({
        where: { ...made, status: QuoteStatus.CONVERTED },
      }),
    ]);
    return {
      valid: valid._count,
      validTotal: money(valid._sum.total),
      from,
      created,
      converted,
    };
  }

  /** En camino, esperando que el destino los reciba */
  private async transfers(destinationId?: string) {
    const pending = await this.prisma.transfer.aggregate({
      where: { status: TransferStatus.IN_TRANSIT, destinationId },
      _count: true,
      _min: { createdAt: true },
    });
    return { pending: pending._count, oldest: pending._min.createdAt };
  }

  private async team(locationId: string | undefined, today: string) {
    await this.sessions.closeStaleSessions();
    const since = { gte: bolivianDate(today) };
    const [active, online, failedLogins] = await Promise.all([
      this.prisma.user.count({ where: { locationId, isActive: true } }),
      this.prisma.userSession.count({
        where: { endedAt: null, user: { locationId } },
      }),
      this.prisma.auditLog.count({
        where: {
          locationId,
          action: AuditAction.LOGIN_FAILED,
          createdAt: since,
        },
      }),
    ]);
    return { active, online, failedLogins };
  }
}
