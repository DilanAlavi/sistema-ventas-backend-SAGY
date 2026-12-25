import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CashMovementType,
  CashSessionStatus,
  PaymentMethod,
  Prisma,
  Role,
  SaleStatus,
} from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { paginate } from '../common/dto/pagination.dto';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { TX_OPTIONS } from '../inventory/stock-ledger';
import { resolveSellingLocation } from '../locations/selling-location';
import { PrismaService } from '../prisma/prisma.service';
import { cashNumber, differenceCents, expectedCents } from './cash-math';
import {
  CashAdminNoteDto,
  CashMovementDto,
  CloseCashDto,
  OpenCashDto,
  QueryCashSessionsDto,
} from './dto/cash.dto';

type Db = PrismaService | Prisma.TransactionClient;

/** Resumen del turno (montos como texto con 2 decimales, igual que el resto de la API) */
export type CashSummary = {
  salesCount: number;
  /** Efectivo cobrado en ventas (sin la parte a crédito) */
  salesTotal: string;
  /** Vendido a crédito: no entra al cajón. Falta en turnos cerrados antes del crédito */
  creditSales?: string;
  cancelledCount: number;
  cancelledTotal: string;
  refunds: string;
  creditPayments: string;
  income: string;
  withdrawals: string;
  expected: string;
};

const userSelect = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
} as const;

const sessionInclude = {
  location: { select: { id: true, code: true, name: true, type: true } },
  user: { select: userSelect },
  adminNoteBy: { select: userSelect },
} as const;

const cents = (v: Prisma.Decimal | number | null | undefined) =>
  v == null ? 0 : Math.round(Number(v) * 100);
const amount = (c: number) => (c / 100).toFixed(2);

/** El frontend usa el código para ofrecer "Abrir caja" */
const noOpenCash = (message: string) =>
  new ConflictException({ statusCode: 409, code: 'CASH_NOT_OPEN', message });

@Injectable()
export class CashService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────────── Uso desde Ventas ─────────────────────────────

  /**
   * Caja abierta del usuario en esa sede. Dentro de una transacción la bloquea,
   * para que no se pueda cerrar mientras se registra la operación.
   */
  async requireOpen(
    db: Db,
    userId: string,
    location: { id: string; name: string },
    message = 'Abre tu caja antes de vender',
  ) {
    const session = await this.lockOpen(db, userId);
    if (!session) throw noOpenCash(message);
    if (session.locationId !== location.id) {
      throw noOpenCash(
        `Tu caja abierta es de ${session.location.name}. Ciérrala y abre una en ${location.name}.`,
      );
    }
    return session;
  }

  /**
   * Efectivo devuelto al anular una venta:
   * - Si su turno sigue abierto, la venta deja de sumar en ese turno.
   * - Si su turno ya cerró (o es anterior al módulo), el arqueo cerrado no cambia:
   *   el efectivo sale de la caja abierta de quien anula, como devolución.
   * - Lo abonado después a una venta a crédito siempre se devuelve como movimiento.
   * - Si el cliente no pagó nada, no interviene ninguna caja.
   */
  async refundCancelledSale(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    sale: {
      id: string;
      cashSessionId: string | null;
      total: Prisma.Decimal;
      creditAmount: Prisma.Decimal;
      location: { id: string; name: string };
    },
    label: string,
    /** Abonos recibidos por esa venta, en centavos */
    collected = 0,
  ) {
    const cash = cents(sale.total) - cents(sale.creditAmount);
    if (cash + collected === 0) return;
    const { session, isSaleSession } = await this.refundSession(
      tx,
      actor,
      sale,
    );
    const refund = (isSaleSession ? 0 : cash) + collected;
    if (refund === 0) return;
    await this.addRefund(tx, actor, {
      sessionId: session.id,
      saleId: sale.id,
      amount: refund / 100,
      reason: `${label} ANULADA`,
    });
    return cashNumber(session.number);
  }

  /**
   * Caja de donde sale el efectivo que se devuelve: la del turno de la venta si
   * sigue abierta; si ya cerró, la caja abierta de quien hace la operación.
   */
  async refundSession(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    sale: {
      cashSessionId: string | null;
      location: { id: string; name: string };
    },
  ) {
    if (sale.cashSessionId) {
      const [own] = await tx.$queryRaw<
        { id: string; number: number; status: string }[]
      >`
        SELECT "id", "number", "status"::text AS "status" FROM "cash_sessions"
        WHERE "id" = ${sale.cashSessionId}::uuid FOR UPDATE`;
      if (own?.status === CashSessionStatus.OPEN)
        return { session: own, isSaleSession: true };
    }
    const session = await this.requireOpen(
      tx,
      actor.id,
      sale.location,
      'La caja de esa venta ya se cerró. Abre tu caja: el efectivo devuelto saldrá de ella.',
    );
    return { session, isSaleSession: false };
  }

  /** Caja abierta del usuario, sea cual sea su sede */
  async requireAnyOpen(
    tx: Prisma.TransactionClient,
    userId: string,
    message: string,
  ) {
    const session = await this.lockOpen(tx, userId);
    if (!session) throw noOpenCash(message);
    return session;
  }

  /** Abono de un cliente: entra al cajón */
  addCreditPayment(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    p: { sessionId: string; amount: number; reason: string },
  ) {
    return tx.cashMovement.create({
      data: {
        cashSessionId: p.sessionId,
        type: CashMovementType.CREDIT_PAYMENT,
        amount: p.amount,
        reason: p.reason,
        userId: actor.id,
      },
    });
  }

  addRefund(
    tx: Prisma.TransactionClient,
    actor: AuthUser,
    refund: {
      sessionId: string;
      saleId: string;
      amount: Prisma.Decimal | number;
      reason: string;
    },
  ) {
    return tx.cashMovement.create({
      data: {
        cashSessionId: refund.sessionId,
        type: CashMovementType.REFUND,
        amount: refund.amount,
        reason: refund.reason,
        userId: actor.id,
        saleId: refund.saleId,
      },
    });
  }

  private async lockOpen(db: Db, userId: string) {
    const [row] = await db.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "cash_sessions"
      WHERE "user_id" = ${userId}::uuid AND "status" = 'OPEN' FOR UPDATE`;
    if (!row) return null;
    return db.cashSession.findUnique({
      where: { id: row.id },
      include: sessionInclude,
    });
  }

  // ───────────────────────────── Turno propio ─────────────────────────────

  async current(actor: AuthUser) {
    const open = await this.prisma.cashSession.findFirst({
      where: { userId: actor.id, status: CashSessionStatus.OPEN },
      select: { id: true },
    });
    return { session: open ? await this.findOne(actor, open.id) : null };
  }

  async open(actor: AuthUser, dto: OpenCashDto, ctx: RequestContext) {
    const location = await resolveSellingLocation(
      this.prisma,
      actor,
      dto.locationId,
    );
    // Evita gastar un número de caja; el índice único cubre los intentos simultáneos
    const existing = await this.prisma.cashSession.count({
      where: { userId: actor.id, status: CashSessionStatus.OPEN },
    });
    if (existing) throw new ConflictException('Ya tienes una caja abierta');

    let session: { id: string; number: number };
    try {
      session = await this.prisma.cashSession.create({
        data: {
          locationId: location.id,
          userId: actor.id,
          openingAmount: dto.openingAmount,
        },
        select: { id: true, number: true },
      });
    } catch (e) {
      // Índice único: una sola caja abierta por usuario (también con doble clic)
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException('Ya tienes una caja abierta');
      }
      throw e;
    }
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.CASH_OPENED,
      entity: 'CashSession',
      entityId: session.id,
      details: {
        target: cashNumber(session.number),
        location: location.name,
        openingAmount: dto.openingAmount.toFixed(2),
      },
    });
    return this.findOne(actor, session.id);
  }

  async addMovement(
    actor: AuthUser,
    dto: CashMovementDto,
    ctx: RequestContext,
  ) {
    const session = await this.prisma.$transaction(async (tx) => {
      const s = await this.lockOpen(tx, actor.id);
      if (!s) throw noOpenCash('No tienes una caja abierta');
      if (dto.type === CashMovementType.WITHDRAWAL) {
        const { expected } = await this.summarize(tx, s);
        if (cents(dto.amount) > cents(Number(expected))) {
          throw new BadRequestException(
            `No puedes retirar Bs ${dto.amount.toFixed(2)}: en la caja hay Bs ${expected}`,
          );
        }
      }
      await tx.cashMovement.create({
        data: {
          cashSessionId: s.id,
          type: dto.type,
          amount: dto.amount,
          reason: dto.reason,
          userId: actor.id,
        },
      });
      return s;
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.CASH_MOVEMENT,
      entity: 'CashSession',
      entityId: session.id,
      details: {
        target: cashNumber(session.number),
        location: session.location.name,
        type: dto.type,
        amount: dto.amount.toFixed(2),
        reason: dto.reason,
      },
    });
    return this.findOne(actor, session.id);
  }

  async close(actor: AuthUser, dto: CloseCashDto, ctx: RequestContext) {
    const closed = await this.prisma.$transaction(async (tx) => {
      const s = await this.lockOpen(tx, actor.id);
      if (!s) throw noOpenCash('No tienes una caja abierta');
      const summary = await this.summarize(tx, s);
      const expected = cents(Number(summary.expected));
      const difference = differenceCents(cents(dto.countedAmount), expected);
      return tx.cashSession.update({
        where: { id: s.id },
        data: {
          status: CashSessionStatus.CLOSED,
          closedAt: new Date(),
          expectedAmount: expected / 100,
          countedAmount: dto.countedAmount,
          difference: difference / 100,
          closingNote: dto.note ?? null,
          summary,
        },
        include: sessionInclude,
      });
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.CASH_CLOSED,
      entity: 'CashSession',
      entityId: closed.id,
      details: {
        target: cashNumber(closed.number),
        location: closed.location.name,
        expected: closed.expectedAmount!.toFixed(2),
        counted: closed.countedAmount!.toFixed(2),
        difference: closed.difference!.toFixed(2),
      },
    });
    return this.findOne(actor, closed.id);
  }

  // ───────────────────────────── Consultas ─────────────────────────────

  private async summarize(
    db: Db,
    s: { id: string; openingAmount: Prisma.Decimal },
  ): Promise<CashSummary> {
    const [sales, movements] = await Promise.all([
      db.sale.groupBy({
        by: ['status'],
        where: { cashSessionId: s.id, paymentMethod: PaymentMethod.CASH },
        _sum: { total: true, creditAmount: true },
        _count: { _all: true },
      }),
      db.cashMovement.groupBy({
        by: ['type'],
        where: { cashSessionId: s.id },
        _sum: { amount: true },
      }),
    ]);
    const completed = sales.find((x) => x.status === SaleStatus.COMPLETED);
    const cancelled = sales.find((x) => x.status === SaleStatus.CANCELLED);
    const moved = (type: CashMovementType) =>
      cents(movements.find((m) => m.type === type)?._sum.amount);

    const creditSales = cents(completed?._sum.creditAmount);
    const totals = {
      opening: cents(s.openingAmount),
      // A crédito no entra efectivo
      sales: cents(completed?._sum.total) - creditSales,
      refunds: moved(CashMovementType.REFUND),
      creditPayments: moved(CashMovementType.CREDIT_PAYMENT),
      income: moved(CashMovementType.INCOME),
      withdrawals: moved(CashMovementType.WITHDRAWAL),
    };
    return {
      salesCount: completed?._count._all ?? 0,
      salesTotal: amount(totals.sales),
      creditSales: amount(creditSales),
      cancelledCount: cancelled?._count._all ?? 0,
      cancelledTotal: amount(cents(cancelled?._sum.total)),
      refunds: amount(totals.refunds),
      creditPayments: amount(totals.creditPayments),
      income: amount(totals.income),
      withdrawals: amount(totals.withdrawals),
      expected: amount(expectedCents(totals)),
    };
  }

  /** Dueño del turno, Admin Sucursal de la sede o Admin */
  async findOne(actor: AuthUser, id: string) {
    const session = await this.prisma.cashSession.findUnique({
      where: { id },
      include: {
        ...sessionInclude,
        movements: {
          orderBy: { createdAt: 'asc' },
          include: { user: { select: userSelect } },
        },
      },
    });
    const allowed =
      session &&
      (actor.role === Role.ADMIN ||
        session.userId === actor.id ||
        (actor.role === Role.BRANCH_ADMIN &&
          session.locationId === actor.locationId));
    if (!allowed) throw new NotFoundException('Caja no encontrada');

    // Cerrada: el resumen quedó congelado. Abierta: se calcula al momento.
    const summary =
      session.status === CashSessionStatus.CLOSED
        ? (session.summary as CashSummary)
        : await this.summarize(this.prisma, session);
    return { ...session, summary };
  }

  async findAll(actor: AuthUser, q: QueryCashSessionsDto) {
    const where: Prisma.CashSessionWhereInput = {
      locationId: actor.role === Role.ADMIN ? q.locationId : actor.locationId,
      userId: q.userId,
      status: q.status,
      openedAt:
        q.from || q.to
          ? {
              gte: q.from ? new Date(q.from) : undefined,
              lte: q.to ? new Date(q.to) : undefined,
            }
          : undefined,
    };
    const [data, total] = await Promise.all([
      this.prisma.cashSession.findMany({
        where,
        include: sessionInclude,
        orderBy: { openedAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.cashSession.count({ where }),
    ]);
    return paginate(data, total, q);
  }

  /** Usuarios con algún turno (para el filtro del historial) */
  users(actor: AuthUser) {
    return this.prisma.user.findMany({
      where: {
        cashSessions: {
          some:
            actor.role === Role.ADMIN ? {} : { locationId: actor.locationId },
        },
      },
      select: userSelect,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
  }

  // ───────────────────────────── Corrección ─────────────────────────────

  /** Una caja cerrada no se reabre: el Admin deja una nota */
  async setAdminNote(
    actor: AuthUser,
    id: string,
    dto: CashAdminNoteDto,
    ctx: RequestContext,
  ) {
    const session = await this.findOne(actor, id);
    if (session.status !== CashSessionStatus.CLOSED)
      throw new BadRequestException(
        'La nota de corrección es para cajas cerradas',
      );
    await this.prisma.cashSession.update({
      where: { id },
      data: {
        adminNote: dto.note,
        adminNoteById: actor.id,
        adminNoteAt: new Date(),
      },
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.CASH_NOTE_UPDATED,
      entity: 'CashSession',
      entityId: id,
      details: {
        target: cashNumber(session.number),
        before: { note: session.adminNote },
        after: { note: dto.note },
      },
    });
    return this.findOne(actor, id);
  }
}
