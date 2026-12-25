import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role, SaleStatus } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { cashNumber } from '../cash/cash-math';
import { CashService } from '../cash/cash.service';
import { addDays, boliviaToday, dayOf, daysBetween } from '../common/dates';
import { paginate } from '../common/dto/pagination.dto';
import { money } from '../common/pdf';
import { normalizeKey } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { TX_OPTIONS } from '../inventory/stock-ledger';
import { PrismaService } from '../prisma/prisma.service';
import { allocate, creditBlock } from './credit-math';
import {
  CreatePaymentDto,
  QueryReceivablesDto,
  UpdateCreditDto,
} from './dto/credit.dto';
import { receiptNumber, returnNumber, saleNumber } from './numbers';

type Db = PrismaService | Prisma.TransactionClient;

/** Venta a crédito con saldo pendiente (montos en centavos) */
export interface Debt {
  saleId: string;
  number: number;
  customerId: string;
  locationId: string;
  location: string;
  createdAt: Date;
  dueDate: string;
  credit: number;
  balance: number;
  /** Días de atraso (0: todavía no vence) */
  daysLate: number;
}

const userSelect = { id: true, firstName: true, lastName: true } as const;
const cents = (v: Prisma.Decimal | number) => Math.round(Number(v) * 100);
const amount = (c: number) => (c / 100).toFixed(2);
const sum = <T>(rows: T[], f: (r: T) => number) =>
  rows.reduce((s, r) => s + f(r), 0);
const overdueOf = (debts: Debt[]) =>
  sum(
    debts.filter((d) => d.daysLate > 0),
    (d) => d.balance,
  );

const presentDebt = (d: Debt) => ({
  ...d,
  credit: amount(d.credit),
  balance: amount(d.balance),
});

@Injectable()
export class CreditService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cash: CashService,
  ) {}

  // ───────────────────────────── Deudas ─────────────────────────────

  /**
   * Ventas con saldo, de la más antigua a la más nueva:
   * saldo = crédito − abonos aplicados − devoluciones que bajaron la deuda.
   */
  async debts(
    db: Db,
    f: { customerId?: string; saleId?: string; locationId?: string } = {},
  ): Promise<Debt[]> {
    const rows = await db.$queryRaw<
      {
        id: string;
        number: number;
        customer_id: string;
        location_id: string;
        location: string;
        created_at: Date;
        due_date: Date;
        credit_amount: Prisma.Decimal;
        balance: Prisma.Decimal;
      }[]
    >`
      SELECT * FROM (
        SELECT s."id", s."number", s."customer_id", s."location_id",
               l."name" AS "location", s."created_at", s."due_date", s."credit_amount",
               s."credit_amount"
                 - COALESCE((SELECT SUM(a."amount") FROM "customer_payment_allocations" a WHERE a."sale_id" = s."id"), 0)
                 - COALESCE((SELECT SUM(r."credit_amount") FROM "sale_returns" r WHERE r."sale_id" = s."id"), 0)
                 AS "balance"
        FROM "sales" s JOIN "locations" l ON l."id" = s."location_id"
        WHERE s."status" = 'COMPLETED' AND s."credit_amount" > 0
          ${f.customerId ? Prisma.sql`AND s."customer_id" = ${f.customerId}::uuid` : Prisma.empty}
          ${f.saleId ? Prisma.sql`AND s."id" = ${f.saleId}::uuid` : Prisma.empty}
          ${f.locationId ? Prisma.sql`AND s."location_id" = ${f.locationId}::uuid` : Prisma.empty}
      ) d WHERE d."balance" > 0
      ORDER BY d."created_at", d."number"`;
    const today = boliviaToday();
    return rows.map((r) => {
      const dueDate = dayOf(r.due_date);
      return {
        saleId: r.id,
        number: r.number,
        customerId: r.customer_id,
        locationId: r.location_id,
        location: r.location,
        createdAt: r.created_at,
        dueDate,
        credit: cents(r.credit_amount),
        balance: cents(r.balance),
        daysLate: Math.max(0, daysBetween(dueDate, today)),
      };
    });
  }

  /** Saldo pendiente de una venta, en centavos */
  async saleDebt(db: Db, saleId: string) {
    return (await this.debts(db, { saleId }))[0]?.balance ?? 0;
  }

  /** Lo abonado a una venta, en centavos */
  async paidOnSale(db: Db, saleId: string) {
    const r = await db.customerPaymentAllocation.aggregate({
      where: { saleId },
      _sum: { amount: true },
    });
    return cents(r._sum.amount ?? 0);
  }

  /**
   * Bloquea la cuenta del cliente: ventas a crédito, abonos, devoluciones y
   * anulaciones simultáneas se hacen de una en una. Orden siempre: cliente → venta → caja
   * (un abono también toca la venta: con otro orden se bloquearían entre sí).
   */
  async lockAccount(tx: Prisma.TransactionClient, customerId: string) {
    await tx.$queryRaw`
      SELECT "id" FROM "customers" WHERE "id" = ${customerId}::uuid FOR NO KEY UPDATE`;
  }

  // ───────────────────────────── Vender a crédito ─────────────────────────────

  /** Valida el crédito y devuelve los datos que se guardan en la venta */
  async authorize(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    customerId: string,
    requested: number,
    note?: string | null,
  ) {
    await this.lockAccount(tx, customerId);
    const customer = await tx.customer.findUniqueOrThrow({
      where: { id: customerId },
    });
    if (!customer.creditEnabled)
      throw new BadRequestException(
        `${customer.name} no tiene crédito habilitado`,
      );
    const debts = await this.debts(tx, { customerId });
    const block = creditBlock({
      limit: cents(customer.creditLimit),
      debt: sum(debts, (d) => d.balance),
      overdue: overdueOf(debts),
      requested,
    });
    if (block && (actor.role !== Role.ADMIN || !note)) {
      throw new ConflictException({
        statusCode: 409,
        code: 'CREDIT_BLOCKED',
        message:
          actor.role === Role.ADMIN
            ? `${block}. Para autorizarla igual, escribe una nota.`
            : `${block}. Solo el Administrador puede autorizar esta venta.`,
      });
    }
    return {
      dueDate: new Date(addDays(boliviaToday(), customer.creditDays)),
      ...(block ? { creditAuthorizedById: actor.id, creditNote: note } : {}),
    };
  }

  /** Solo el Admin: habilitar crédito, límite y plazo */
  async updateTerms(
    actor: AuthUser,
    customerId: string,
    dto: UpdateCreditDto,
    ctx: RequestContext,
  ) {
    if (dto.creditEnabled && (dto.creditLimit <= 0 || dto.creditDays < 1))
      throw new BadRequestException(
        'Para habilitar el crédito indica un límite y los días de plazo',
      );
    const current = await this.customer(customerId);
    const updated = await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        creditEnabled: dto.creditEnabled,
        creditLimit: dto.creditLimit,
        creditDays: dto.creditDays,
      },
    });
    const view = (c: typeof updated) => ({
      creditEnabled: c.creditEnabled,
      creditLimit: c.creditLimit.toFixed(2),
      creditDays: c.creditDays,
    });
    const a = view(current);
    const b = view(updated);
    const changed = (Object.keys(b) as (keyof typeof b)[]).filter(
      (k) => a[k] !== b[k],
    );
    if (changed.length) {
      const pick = (v: typeof b) =>
        Object.fromEntries(changed.map((k) => [k, v[k]]));
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.CREDIT_LIMIT_CHANGED,
        entity: 'Customer',
        entityId: customerId,
        details: { target: updated.name, before: pick(a), after: pick(b) },
      });
    }
    return { id: customerId, ...b };
  }

  // ───────────────────────────── Abonos ─────────────────────────────

  async pay(
    actor: AuthUser,
    customerId: string,
    dto: CreatePaymentDto,
    ctx: RequestContext,
  ) {
    const customer = await this.customer(customerId);
    const value = cents(dto.amount);
    const result = await this.prisma.$transaction(async (tx) => {
      await this.lockAccount(tx, customerId);
      const debts = await this.debts(tx, { customerId });
      const total = sum(debts, (d) => d.balance);
      const targets = dto.saleId
        ? debts.filter((d) => d.saleId === dto.saleId)
        : debts;
      const payable = sum(targets, (d) => d.balance);
      if (payable === 0)
        throw new BadRequestException(
          dto.saleId ? 'Esa venta no tiene saldo pendiente' : 'No debe nada',
        );
      if (value > payable)
        throw new BadRequestException(
          `El abono supera lo que debe${dto.saleId ? ' de esa venta' : ''}: Bs ${amount(payable)}`,
        );
      const session = await this.cash.requireAnyOpen(
        tx,
        actor.id,
        'Abre tu caja antes de registrar un abono',
      );
      const parts = allocate(value, targets);
      const payment = await tx.customerPayment.create({
        data: {
          customerId,
          amount: value / 100,
          balanceAfter: (total - value) / 100,
          userId: actor.id,
          locationId: session.locationId,
          cashSessionId: session.id,
          note: dto.note ?? null,
          allocations: {
            createMany: {
              data: parts.map((p) => ({
                saleId: p.debt.saleId,
                amount: p.amount / 100,
              })),
            },
          },
        },
      });
      await this.cash.addCreditPayment(tx, actor, {
        sessionId: session.id,
        amount: value / 100,
        reason: `ABONO ${receiptNumber(payment.number)} DE ${customer.name}`,
      });
      return { payment, session, parts };
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.CUSTOMER_PAYMENT,
      entity: 'CustomerPayment',
      entityId: result.payment.id,
      details: {
        target: customer.name,
        receipt: receiptNumber(result.payment.number),
        amount: amount(value),
        balance: result.payment.balanceAfter.toFixed(2),
        cash: cashNumber(result.session.number),
        sales: result.parts.map(
          (p) => `${saleNumber(p.debt.number)} (Bs ${amount(p.amount)})`,
        ),
      },
    });
    return {
      id: result.payment.id,
      number: result.payment.number,
      amount: amount(value),
      balanceAfter: result.payment.balanceAfter.toFixed(2),
    };
  }

  async payment(customerId: string, id: string) {
    const payment = await this.prisma.customerPayment.findFirst({
      where: { id, customerId },
      include: {
        customer: { select: { name: true, documentNumber: true } },
        user: { select: userSelect },
        location: { select: { name: true } },
        cashSession: { select: { number: true } },
        allocations: {
          include: {
            sale: { select: { number: true, createdAt: true, dueDate: true } },
          },
          orderBy: { sale: { number: 'asc' } },
        },
      },
    });
    if (!payment) throw new NotFoundException('Abono no encontrado');
    return payment;
  }

  // ───────────────────────────── Cuentas por cobrar ─────────────────────────────

  async receivables(q: QueryReceivablesDto) {
    const debts = await this.debts(this.prisma, { locationId: q.locationId });
    const byCustomer = new Map<string, Debt[]>();
    for (const d of debts)
      byCustomer.set(d.customerId, [
        ...(byCustomer.get(d.customerId) ?? []),
        d,
      ]);

    const terms = normalizeKey(q.search ?? '')
      .split(' ')
      .filter(Boolean);
    const customers = await this.prisma.customer.findMany({
      where: {
        id: { in: [...byCustomer.keys()] },
        AND: terms.map((t) => ({ searchText: { contains: t } })),
      },
      select: {
        id: true,
        name: true,
        documentNumber: true,
        phone: true,
        payments: {
          orderBy: { number: 'desc' },
          take: 1,
          select: { createdAt: true, amount: true },
        },
      },
    });
    const all = customers
      .map(({ payments, ...c }) => {
        const own = byCustomer.get(c.id)!;
        return {
          ...c,
          sales: own.length,
          balance: sum(own, (d) => d.balance),
          overdue: overdueOf(own),
          daysLate: Math.max(...own.map((d) => d.daysLate)),
          lastPayment: payments[0] ?? null,
        };
      })
      .filter((c) => !q.overdue || c.overdue > 0)
      // Primero los más atrasados
      .sort(
        (a, b) =>
          b.daysLate - a.daysLate ||
          b.balance - a.balance ||
          a.name.localeCompare(b.name),
      );
    const page = all
      .slice((q.page - 1) * q.pageSize, q.page * q.pageSize)
      .map((c) => ({
        ...c,
        balance: amount(c.balance),
        overdue: amount(c.overdue),
      }));
    return {
      ...paginate(page, all.length, q),
      summary: {
        customers: all.length,
        balance: amount(sum(all, (c) => c.balance)),
        overdue: amount(sum(all, (c) => c.overdue)),
      },
    };
  }

  /** Cuenta corriente: lo que debe, por vencer, y cada movimiento con su saldo */
  async account(customerId: string) {
    const customer = await this.customer(customerId);
    const [debts, sales, payments] = await Promise.all([
      this.debts(this.prisma, { customerId }),
      this.prisma.sale.findMany({
        where: { customerId, creditAmount: { gt: 0 } },
        include: {
          location: { select: { name: true } },
          payments: { select: { amount: true } },
          returns: true,
        },
      }),
      this.prisma.customerPayment.findMany({
        where: { customerId },
        include: { location: { select: { name: true } } },
      }),
    ]);

    type Entry = {
      type: 'SALE' | 'PAYMENT' | 'RETURN' | 'CANCEL';
      id: string;
      date: Date;
      number: string;
      detail: string;
      location: string;
      /** + aumenta la deuda, − la baja */
      delta: number;
    };
    const entries: Entry[] = payments.map((p) => ({
      type: 'PAYMENT',
      id: p.id,
      date: p.createdAt,
      number: receiptNumber(p.number),
      detail: `Abono en efectivo${p.note ? ` · ${p.note}` : ''}`,
      location: p.location.name,
      delta: -cents(p.amount),
    }));
    for (const s of sales) {
      const base = { id: s.id, location: s.location.name };
      const credit = cents(s.creditAmount);
      const cash = cents(s.total) - credit;
      entries.push({
        ...base,
        type: 'SALE',
        date: s.createdAt,
        number: saleNumber(s.number),
        detail: cash
          ? `Venta de Bs ${money(s.total)}, pagó Bs ${money(cash / 100)}`
          : 'Venta a crédito',
        delta: credit,
      });
      for (const r of s.returns)
        if (cents(r.creditAmount) > 0)
          entries.push({
            ...base,
            type: 'RETURN',
            date: r.createdAt,
            number: returnNumber(r.number),
            detail: `Devolución de ${saleNumber(s.number)}`,
            delta: -cents(r.creditAmount),
          });
      if (s.status === SaleStatus.CANCELLED) {
        // Se anula lo que faltaba pagar; lo ya abonado se devolvió en efectivo
        const paid = sum(s.payments, (p) => cents(p.amount));
        entries.push({
          ...base,
          type: 'CANCEL',
          date: s.cancelledAt!,
          number: saleNumber(s.number),
          detail: `Venta anulada${paid ? ` · se devolvieron Bs ${money(paid / 100)} abonados` : ''}`,
          delta: -(credit - paid),
        });
      }
    }
    entries.sort((a, b) => a.date.getTime() - b.date.getTime());
    let running = 0;
    const statement = entries.map(({ delta, ...e }) => {
      running += delta;
      return {
        ...e,
        charge: delta > 0 ? amount(delta) : null,
        credit: delta > 0 ? null : amount(-delta),
        balance: amount(running),
      };
    });

    const balance = sum(debts, (d) => d.balance);
    return {
      customer: {
        id: customer.id,
        name: customer.name,
        documentNumber: customer.documentNumber,
        phone: customer.phone,
        priceList: customer.priceList.name,
        creditEnabled: customer.creditEnabled,
        creditLimit: customer.creditLimit.toFixed(2),
        creditDays: customer.creditDays,
      },
      balance: amount(balance),
      overdue: amount(overdueOf(debts)),
      daysLate: Math.max(0, ...debts.map((d) => d.daysLate)),
      available: amount(
        customer.creditEnabled
          ? Math.max(0, cents(customer.creditLimit) - balance)
          : 0,
      ),
      debts: debts.map(presentDebt),
      statement,
    };
  }

  private async customer(id: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      include: { priceList: { select: { name: true } } },
    });
    if (!customer) throw new NotFoundException('Cliente no encontrado');
    return customer;
  }
}
