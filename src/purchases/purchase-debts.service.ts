import { Injectable } from '@nestjs/common';
import { Prisma, PurchaseStatus } from '@prisma/client';
import { boliviaToday, dayOf, daysBetween } from '../common/dates';
import { PrismaService } from '../prisma/prisma.service';
import { cents } from './purchase-math';

type Db = PrismaService | Prisma.TransactionClient;

/** Compra vigente con sus montos, en centavos */
export interface PurchaseBalance {
  id: string;
  number: number;
  supplierId: string;
  status: PurchaseStatus;
  date: string;
  invoiceNumber: string | null;
  location: string;
  total: number | null;
  paid: number;
  /** Lo que falta pagar (0 si faltan costos) */
  balance: number;
  /** Días desde la compra */
  days: number;
}

/** Cuánto se compró, se pagó y se debe. Todo sale de compras y pagos, sin saldos guardados */
@Injectable()
export class PurchaseDebtsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Lo pagado a cada compra, sin contar pagos anulados */
  async paid(db: Db, purchaseIds: string[]) {
    const rows = await db.supplierPaymentAllocation.groupBy({
      by: ['purchaseId'],
      where: {
        purchaseId: { in: purchaseIds },
        payment: { cancelledAt: null },
      },
      _sum: { amount: true },
    });
    return new Map(rows.map((r) => [r.purchaseId, cents(r._sum.amount ?? 0)]));
  }

  /** Compras no anuladas, de la más antigua a la más nueva */
  async balances(
    db: Db,
    f: { supplierId?: string; purchaseId?: string } = {},
  ): Promise<PurchaseBalance[]> {
    const purchases = await db.purchase.findMany({
      where: {
        supplierId: f.supplierId,
        id: f.purchaseId,
        status: { not: PurchaseStatus.CANCELLED },
      },
      select: {
        id: true,
        number: true,
        supplierId: true,
        status: true,
        date: true,
        invoiceNumber: true,
        total: true,
        location: { select: { name: true } },
      },
      orderBy: [{ date: 'asc' }, { number: 'asc' }],
    });
    const paid = await this.paid(
      db,
      purchases.map((p) => p.id),
    );
    const today = boliviaToday();
    return purchases.map((p) => {
      const total = p.total === null ? null : cents(p.total);
      const own = paid.get(p.id) ?? 0;
      const date = dayOf(p.date);
      return {
        ...p,
        location: p.location.name,
        date,
        total,
        paid: own,
        balance: total === null ? 0 : Math.max(0, total - own),
        days: Math.max(0, daysBetween(date, today)),
      };
    });
  }

  /** Solo se debe lo que ya llegó: un pedido en camino todavía no es deuda */
  async debts(db: Db, supplierId?: string) {
    return (await this.balances(db, { supplierId })).filter(
      (p) => p.status === PurchaseStatus.RECEIVED && p.balance > 0,
    );
  }

  /** Lo que se debe en total (lo mismo que suma `debts`), calculado en la base */
  async dueSummary() {
    const [row] = await this.prisma.$queryRaw<
      { total: Prisma.Decimal; purchases: number; suppliers: number }[]
    >`
      SELECT COALESCE(SUM(d."balance"), 0) AS "total",
             COUNT(*)::int AS "purchases",
             COUNT(DISTINCT d."supplier_id")::int AS "suppliers"
      FROM (
        SELECT p."supplier_id", p."total" - COALESCE((
          SELECT SUM(x."amount")
          FROM "supplier_payment_allocations" x
          JOIN "supplier_payments" y ON y."id" = x."payment_id" AND y."cancelled_at" IS NULL
          WHERE x."purchase_id" = p."id"
        ), 0) AS "balance"
        FROM "purchases" p
        WHERE p."status" = 'RECEIVED' AND p."total" IS NOT NULL
      ) d
      WHERE d."balance" > 0`;
    return { ...row, total: row.total.toFixed(2) };
  }

  /** Total comprado (recibido), pagado y saldo de cada proveedor */
  async totals(supplierIds: string[]) {
    const rows = await this.prisma.$queryRaw<
      {
        supplier_id: string;
        purchased: Prisma.Decimal;
        paid: Prisma.Decimal;
        due: Prisma.Decimal;
      }[]
    >`
      SELECT p."supplier_id",
             COALESCE(SUM(p."total") FILTER (WHERE p."status" = 'RECEIVED'), 0) AS "purchased",
             COALESCE(SUM(a."paid"), 0) AS "paid",
             COALESCE(SUM(GREATEST(p."total" - COALESCE(a."paid", 0), 0))
                      FILTER (WHERE p."status" = 'RECEIVED'), 0) AS "due"
      FROM "purchases" p
      LEFT JOIN (
        SELECT x."purchase_id", SUM(x."amount") AS "paid"
        FROM "supplier_payment_allocations" x
        JOIN "supplier_payments" y ON y."id" = x."payment_id" AND y."cancelled_at" IS NULL
        GROUP BY x."purchase_id"
      ) a ON a."purchase_id" = p."id"
      WHERE p."status" <> 'CANCELLED' AND p."supplier_id"::text = ANY(${supplierIds})
      GROUP BY p."supplier_id"`;
    return new Map(
      rows.map((r) => [
        r.supplier_id,
        {
          purchased: cents(r.purchased),
          paid: cents(r.paid),
          due: cents(r.due),
        },
      ]),
    );
  }

  /**
   * Bloquea la cuenta del proveedor: pagos, recepciones, costos y anulaciones
   * simultáneas se hacen de una en una. Orden siempre: proveedor → compra → stock.
   */
  async lock(tx: Prisma.TransactionClient, supplierId: string) {
    await tx.$queryRaw`
      SELECT "id" FROM "suppliers" WHERE "id" = ${supplierId}::uuid FOR NO KEY UPDATE`;
  }
}
