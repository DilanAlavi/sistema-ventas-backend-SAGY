import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, PurchaseStatus } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { boliviaToday, dayOf } from '../common/dates';
import { paginate } from '../common/dto/pagination.dto';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { TX_OPTIONS } from '../inventory/stock-ledger';
import { PrismaService } from '../prisma/prisma.service';
import { allocate } from '../sales/credit-math';
import {
  PurchaseDebtsService,
  type PurchaseBalance,
} from './purchase-debts.service';
import {
  amount,
  cents,
  paymentNumber,
  paymentStatus,
  purchaseNumber,
} from './purchase-math';
import {
  CreateSupplierPaymentDto,
  QuerySupplierPaymentsDto,
} from './purchases.dto';
import { SuppliersService } from './suppliers.service';

const userSelect = { id: true, firstName: true, lastName: true } as const;
const include = {
  supplier: { select: { id: true, name: true } },
  user: { select: userSelect },
  cancelledBy: { select: userSelect },
  allocations: {
    include: { purchase: { select: { id: true, number: true } } },
    orderBy: { purchase: { number: 'asc' } },
  },
  files: { where: { deletedAt: null }, select: { id: true } },
} satisfies Prisma.SupplierPaymentInclude;
type DbPayment = Prisma.SupplierPaymentGetPayload<{ include: typeof include }>;

const present = ({ files, allocations, ...p }: DbPayment) => ({
  ...p,
  amount: p.amount.toFixed(2),
  date: dayOf(p.date),
  receipts: files.length,
  purchases: allocations.map((a) => ({
    ...a.purchase,
    amount: a.amount.toFixed(2),
  })),
});

const presentBalance = (p: PurchaseBalance) => {
  const { over, state } = paymentStatus(p.total, p.paid);
  return {
    ...p,
    total: p.total === null ? null : amount(p.total),
    paid: amount(p.paid),
    balance: amount(p.balance),
    overpaid: amount(over),
    paymentState: state,
  };
};
const sum = <T>(rows: T[], f: (r: T) => number) =>
  rows.reduce((s, r) => s + f(r), 0);

/** Pagos a proveedores y lo que falta pagar. Solo Admin */
@Injectable()
export class SupplierPaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly debts: PurchaseDebtsService,
    private readonly suppliers: SuppliersService,
  ) {}

  async pay(
    actor: AuthUser,
    dto: CreateSupplierPaymentDto,
    ctx: RequestContext,
  ) {
    if (dto.date > boliviaToday())
      throw new BadRequestException('La fecha no puede ser futura');
    const supplier = await this.suppliers.findOne(dto.supplierId);
    const value = cents(dto.amount);
    const { payment, parts } = await this.prisma.$transaction(async (tx) => {
      await this.debts.lock(tx, supplier.id);
      let targets: PurchaseBalance[];
      if (dto.purchaseId) {
        targets = await this.debts.balances(tx, {
          supplierId: supplier.id,
          purchaseId: dto.purchaseId,
        });
        if (!targets.length)
          throw new BadRequestException(
            'Esa compra no existe, está anulada o es de otro proveedor',
          );
        if (targets[0].total === null)
          throw new BadRequestException(
            `Completa los costos de ${purchaseNumber(targets[0].number)} antes de pagarla`,
          );
      } else targets = await this.debts.debts(tx, supplier.id);
      const payable = sum(targets, (p) => p.balance);
      if (payable === 0)
        throw new BadRequestException(
          dto.purchaseId
            ? 'Esa compra ya está pagada'
            : 'No se le debe nada a este proveedor',
        );
      if (value > payable)
        throw new BadRequestException(
          `El pago supera lo que se debe${dto.purchaseId ? ' de esa compra' : ''}: Bs ${amount(payable)}`,
        );
      const parts = allocate(value, targets);
      const payment = await tx.supplierPayment.create({
        data: {
          supplierId: supplier.id,
          purchaseId: dto.purchaseId ?? null,
          amount: amount(value),
          date: new Date(dto.date),
          method: dto.method,
          reference: dto.reference ?? null,
          note: dto.note ?? null,
          userId: actor.id,
          allocations: {
            createMany: {
              data: parts.map((p) => ({
                purchaseId: p.debt.id,
                amount: amount(p.amount),
              })),
            },
          },
        },
        include,
      });
      return { payment, parts };
    }, TX_OPTIONS);
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SUPPLIER_PAYMENT,
      entity: 'SupplierPayment',
      entityId: payment.id,
      details: {
        target: supplier.name,
        receipt: paymentNumber(payment.number),
        amount: amount(value),
        method: payment.method,
        reference: payment.reference,
        purchases: parts.map(
          (p) => `${purchaseNumber(p.debt.number)} (Bs ${amount(p.amount)})`,
        ),
      },
    });
    return present(payment);
  }

  /** Corrige un pago mal registrado: la deuda vuelve y el pago queda en el historial */
  async cancel(
    actor: AuthUser,
    id: string,
    reason: string,
    ctx: RequestContext,
  ) {
    const current = await this.prisma.supplierPayment.findUnique({
      where: { id },
      include,
    });
    if (!current) throw new NotFoundException('Pago no encontrado');
    await this.prisma.$transaction(async (tx) => {
      await this.debts.lock(tx, current.supplierId);
      const { count } = await tx.supplierPayment.updateMany({
        where: { id, cancelledAt: null },
        data: {
          cancelledAt: new Date(),
          cancelledById: actor.id,
          cancelReason: reason,
        },
      });
      if (!count) throw new ConflictException('Ese pago ya está anulado');
    }, TX_OPTIONS);
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SUPPLIER_PAYMENT_CANCELLED,
      entity: 'SupplierPayment',
      entityId: id,
      details: {
        target: current.supplier.name,
        receipt: paymentNumber(current.number),
        amount: current.amount.toFixed(2),
        reason,
      },
    });
    return present(
      await this.prisma.supplierPayment.findUniqueOrThrow({
        where: { id },
        include,
      }),
    );
  }

  async findAll(q: QuerySupplierPaymentsDto) {
    const where: Prisma.SupplierPaymentWhereInput = {
      supplierId: q.supplierId,
      method: q.method,
      cancelledAt: q.cancelled ? undefined : null,
      date: {
        gte: q.from ? new Date(q.from) : undefined,
        lte: q.to ? new Date(q.to) : undefined,
      },
    };
    const [data, total, paid] = await Promise.all([
      this.prisma.supplierPayment.findMany({
        where,
        include,
        orderBy: [{ date: 'desc' }, { number: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.supplierPayment.count({ where }),
      this.prisma.supplierPayment.aggregate({
        where: { AND: [where, { cancelledAt: null }] },
        _sum: { amount: true },
      }),
    ]);
    return {
      ...paginate(data.map(present), total, q),
      totalPaid: amount(cents(paid._sum.amount ?? 0)),
    };
  }

  /** Por pagar: proveedores con deuda, primero la más antigua */
  async payable() {
    const debts = await this.debts.debts(this.prisma);
    const bySupplier = new Map<string, PurchaseBalance[]>();
    for (const d of debts)
      bySupplier.set(d.supplierId, [
        ...(bySupplier.get(d.supplierId) ?? []),
        d,
      ]);
    const [suppliers, withoutCost] = await Promise.all([
      this.prisma.supplier.findMany({
        where: { id: { in: [...bySupplier.keys()] } },
        select: { id: true, name: true, phone: true, city: true },
      }),
      this.prisma.purchase.count({
        where: { status: PurchaseStatus.RECEIVED, total: null },
      }),
    ]);
    return {
      total: amount(sum(debts, (d) => d.balance)),
      purchases: debts.length,
      /** Compras recibidas sin costos: todavía no se sabe cuánto se debe */
      withoutCost,
      suppliers: suppliers
        .map((s) => {
          const own = bySupplier.get(s.id)!;
          return {
            ...s,
            due: amount(sum(own, (d) => d.balance)),
            oldest: own[0].date,
            days: own[0].days,
            purchases: own.map(presentBalance),
          };
        })
        .sort(
          (a, b) =>
            a.oldest.localeCompare(b.oldest) || a.name.localeCompare(b.name),
        ),
    };
  }

  /** Ficha del proveedor: compras, total comprado, saldo y pagos */
  async account(supplierId: string) {
    const [supplier, balances, payments, totals] = await Promise.all([
      this.suppliers.findOne(supplierId),
      this.debts.balances(this.prisma, { supplierId }),
      this.prisma.supplierPayment.findMany({
        where: { supplierId },
        include,
        orderBy: [{ date: 'desc' }, { number: 'desc' }],
      }),
      this.debts.totals([supplierId]),
    ]);
    const t = totals.get(supplierId) ?? { purchased: 0, paid: 0, due: 0 };
    return {
      supplier,
      purchased: amount(t.purchased),
      paid: amount(t.paid),
      due: amount(t.due),
      /** Pagos por adelantado de pedidos que todavía no llegan */
      advances: amount(
        sum(
          balances.filter((p) => p.status === PurchaseStatus.ORDERED),
          (p) => p.paid,
        ),
      ),
      /** Pagado de más: llegó menos de lo que se pagó */
      overpaid: amount(
        sum(
          balances.filter((p) => p.status === PurchaseStatus.RECEIVED),
          (p) => paymentStatus(p.total, p.paid).over,
        ),
      ),
      withoutCost: balances.filter((p) => p.total === null).length,
      purchases: [...balances].reverse().map(presentBalance),
      payments: payments.map(present),
    };
  }
}
