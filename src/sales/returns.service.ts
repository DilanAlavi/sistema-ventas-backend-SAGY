import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { MovementType, Prisma, SaleStatus } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { cashNumber } from '../cash/cash-math';
import { CashService } from '../cash/cash.service';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { TX_OPTIONS, addStock } from '../inventory/stock-ledger';
import { toCents } from '../prices/pricing';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { CreateSaleReturnDto } from './dto/sales.dto';
import { SalesService, saleNumber } from './sales.service';

export const returnNumber = (n: number) => `DEV-${String(n).padStart(6, '0')}`;

@Injectable()
export class ReturnsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sales: SalesService,
    private readonly cash: CashService,
    private readonly settings: SettingsService,
  ) {}

  /** Devuelve parte de una venta, al precio al que se vendió. La venta no se modifica. */
  async create(
    actor: AuthUser,
    saleId: string,
    dto: CreateSaleReturnDto,
    ctx: RequestContext,
  ) {
    const sale = await this.sales.findOne(actor, saleId);
    if (sale.status === SaleStatus.CANCELLED)
      throw new ConflictException(
        'La venta está anulada: no hay nada que devolver',
      );

    // Juntar líneas repetidas para validar la cantidad total de cada una
    const wanted = new Map<string, number>();
    for (const i of dto.items)
      wanted.set(i.saleItemId, (wanted.get(i.saleItemId) ?? 0) + i.quantity);
    const itemById = new Map(sale.items.map((i) => [i.id, i]));
    for (const id of wanted.keys()) {
      if (!itemById.has(id))
        throw new BadRequestException(
          'Uno de los productos no es de esa venta',
        );
    }

    const trackStock = await this.settings.get('deductStockOnSale');
    const created = await this.prisma.$transaction(async (tx) => {
      // Bloquea la venta: dos devoluciones a la vez no pueden pasarse de lo vendido
      const [locked] = await tx.$queryRaw<{ status: string }[]>`
        SELECT "status"::text AS "status" FROM "sales"
        WHERE "id" = ${saleId}::uuid FOR UPDATE`;
      if (locked.status !== SaleStatus.COMPLETED)
        throw new ConflictException(
          'La venta está anulada: no hay nada que devolver',
        );
      const previous = await tx.saleReturnItem.groupBy({
        by: ['saleItemId'],
        where: { saleItemId: { in: [...wanted.keys()] } },
        _sum: { quantity: true },
      });
      const returned = new Map(
        previous.map((p) => [p.saleItemId, p._sum.quantity ?? 0]),
      );

      let totalCents = 0;
      const lines: Prisma.SaleReturnItemCreateManySaleReturnInput[] = [];
      const perProduct = new Map<string, number>();
      for (const [saleItemId, quantity] of wanted) {
        const item = itemById.get(saleItemId)!;
        const left = item.quantity - (returned.get(saleItemId) ?? 0);
        if (quantity > left) {
          throw new BadRequestException(
            left > 0
              ? `${item.productCode}: solo se puede devolver hasta ${left} (${item.presentationName})`
              : `${item.productCode}: ya se devolvió todo`,
          );
        }
        const subtotalCents = toCents(item.unitPrice)! * quantity;
        totalCents += subtotalCents;
        lines.push({
          saleItemId,
          quantity,
          unitPrice: item.unitPrice,
          subtotal: subtotalCents / 100,
        });
        perProduct.set(
          item.productId,
          (perProduct.get(item.productId) ?? 0) + item.units * quantity,
        );
      }

      const { session } = await this.cash.refundSession(tx, actor, sale);
      // Vuelve al stock si se controla el inventario, o si esa venta lo había descontado
      const stockReturned = trackStock || sale.stockDeducted;
      const ret = await tx.saleReturn.create({
        data: {
          saleId,
          locationId: sale.locationId,
          userId: actor.id,
          cashSessionId: session.id,
          reason: dto.reason,
          total: totalCents / 100,
          stockReturned,
          items: { createMany: { data: lines } },
        },
      });
      const label = `DEVOLUCIÓN ${returnNumber(ret.number)} DE ${saleNumber(sale.number)}`;
      if (totalCents > 0) {
        await this.cash.addRefund(tx, actor, {
          sessionId: session.id,
          saleId,
          amount: totalCents / 100,
          reason: label,
        });
      }
      if (stockReturned) {
        const movements: Prisma.StockMovementCreateManyInput[] = [];
        for (const [productId, qty] of perProduct) {
          movements.push({
            productId,
            locationId: sale.locationId,
            type: MovementType.RETURN,
            quantity: qty,
            balanceAfter: await addStock(tx, productId, sale.locationId, qty),
            pieces: qty,
            reason: label,
            note: dto.reason,
            userId: actor.id,
            saleId,
          });
        }
        await tx.stockMovement.createMany({ data: movements });
      }
      return { ...ret, cash: cashNumber(session.number) };
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SALE_RETURNED,
      entity: 'SaleReturn',
      entityId: created.id,
      details: {
        target: returnNumber(created.number),
        sale: saleNumber(sale.number),
        total: created.total.toFixed(2),
        reason: dto.reason,
        cash: created.cash,
        items: [...wanted].map(([id, quantity]) => {
          const i = itemById.get(id)!;
          return `${quantity} ${i.presentationName} ${i.productCode}`;
        }),
      },
    });
    return {
      returnId: created.id,
      returnNumber: created.number,
      sale: await this.sales.findOne(actor, saleId),
    };
  }
}
