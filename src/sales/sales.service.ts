import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  LocationType,
  MovementType,
  Prisma,
  QuoteStatus,
  Role,
  SaleStatus,
} from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { CashService } from '../cash/cash.service';
import { boliviaToday, dayOf } from '../common/dates';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { TX_OPTIONS, addStock, removeStock } from '../inventory/stock-ledger';
import { resolveSellingLocation } from '../locations/selling-location';
import { PrismaService } from '../prisma/prisma.service';
import { keptPrices, quoteState } from '../quotes/quote-math';
import { SettingsService } from '../settings/settings.service';
import { CreditService } from './credit.service';
import { quoteNumber, saleNumber } from './numbers';
import { SalePricingService, catalogInclude } from './sale-pricing.service';
import {
  CancelSaleDto,
  CatalogQueryDto,
  CreateSaleDto,
  QuerySalesDto,
} from './dto/sales.dto';

export const GENERIC_CUSTOMER = 'CLIENTE GENERAL';

const userSelect = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
} as const;

const HAS_RETURNS =
  'La venta ya tiene devoluciones: no se puede anular. Devuelve lo que falta.';

const sumTotals = (rows: { total: Prisma.Decimal }[]) =>
  rows.reduce((s, r) => s.plus(r.total), new Prisma.Decimal(0)).toFixed(2);

/** Rango de un día en hora de Bolivia (UTC-4) */
function boliviaDay(date?: string) {
  const day = date ?? boliviaToday();
  return {
    day,
    gte: new Date(`${day}T00:00:00-04:00`),
    lte: new Date(`${day}T23:59:59.999-04:00`),
  };
}

const MANAGERS: Role[] = [Role.ADMIN, Role.BRANCH_ADMIN];

const saleInclude = {
  items: {
    orderBy: { productCode: 'asc' },
    include: { returnItems: { select: { quantity: true } } },
  },
  location: { select: { id: true, code: true, name: true, type: true } },
  seller: { select: userSelect },
  cancelledBy: { select: userSelect },
  creditAuthorizedBy: { select: userSelect },
  quote: { select: { id: true, number: true } },
  returns: {
    orderBy: { number: 'asc' },
    include: {
      user: { select: userSelect },
      cashSession: { select: { number: true } },
      items: {
        include: {
          saleItem: {
            select: {
              productCode: true,
              productName: true,
              presentationName: true,
              units: true,
            },
          },
        },
      },
    },
  },
} satisfies Prisma.SaleInclude;

@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pricing: SalePricingService,
    private readonly settings: SettingsService,
    private readonly cash: CashService,
    private readonly credit: CreditService,
  ) {}

  // ───────────────────────────── Sede y precios ─────────────────────────────

  /** Sedes donde el usuario puede vender (con zona de precios) */
  async sellingLocations(actor: AuthUser) {
    return this.prisma.location.findMany({
      where: {
        isActive: true,
        type: { not: LocationType.WAREHOUSE },
        priceZoneId: { not: null },
        ...(actor.role === Role.ADMIN ? {} : { id: actor.locationId }),
      },
      select: {
        id: true,
        code: true,
        name: true,
        type: true,
        priceZone: { select: { id: true, name: true } },
      },
      orderBy: { name: 'asc' },
    });
  }

  private sellingLocation(actor: AuthUser, requested?: string) {
    return resolveSellingLocation(this.prisma, actor, requested);
  }

  /** Productos para el buscador de la caja, con precios de TODOS los tipos de cliente */
  async catalog(actor: AuthUser, q: CatalogQueryDto) {
    const location = await this.sellingLocation(actor, q.locationId);
    const zoneId = location.priceZone.id;
    const terms = normalizeKey(q.search).split(' ').filter(Boolean);
    const [lists, products, defaultList] = await Promise.all([
      this.pricing.allLists(),
      this.prisma.product.findMany({
        where: {
          isActive: true,
          // Solo lo que se vende en esta sucursal
          presentations: { some: { prices: { some: { zoneId } } } },
          AND: terms.map((term) => ({
            OR: [
              { searchText: { contains: term } },
              { brand: { normalizedName: { contains: term } } },
            ],
          })),
        },
        include: catalogInclude(zoneId),
        orderBy: { code: 'asc' },
        take: 12,
      }),
      this.pricing.defaultList(),
    ]);
    const exact = q.search.trim().toUpperCase();
    products.sort(
      (a, b) =>
        Number(b.barcode === exact || b.code === exact) -
        Number(a.barcode === exact || a.code === exact),
    );

    return {
      location: {
        id: location.id,
        name: location.name,
        zone: location.priceZone.name,
      },
      defaultListId: defaultList.id,
      items: this.pricing.catalogItems(products, lists).map((p) => ({
        ...p,
        exactMatch: p.barcode === exact || p.code === exact,
      })),
    };
  }

  // ───────────────────────────── Registrar venta ─────────────────────────────

  async create(actor: AuthUser, dto: CreateSaleDto, ctx: RequestContext) {
    const location = await this.sellingLocation(actor, dto.locationId);
    // Sin caja abierta no se vende (se vuelve a verificar al guardar)
    await this.cash.requireOpen(this.prisma, actor.id, location);

    const quote = dto.quoteId
      ? await this.quoteToConvert(actor, dto, location)
      : null;
    const { customer, list, plus, lines, totalCents } =
      await this.pricing.price(
        location.priceZone,
        dto.customerId,
        dto.items,
        quote && dto.keepQuotedPrices
          ? keptPrices(quote.items, dto.items)
          : undefined,
      );

    const paidCents = Math.round(dto.paid * 100);
    const creditCents = Math.round((dto.credit ?? 0) * 100);
    if (creditCents > totalCents)
      throw new BadRequestException(
        `El monto a crédito supera el total (Bs ${(totalCents / 100).toFixed(2)})`,
      );
    if (creditCents && !customer)
      throw new BadRequestException(
        `No se vende a crédito a ${GENERIC_CUSTOMER}: elige un cliente`,
      );
    const cashCents = totalCents - creditCents;
    if (paidCents < cashCents) {
      throw new BadRequestException(
        `El monto recibido (Bs ${(paidCents / 100).toFixed(2)}) no alcanza ${creditCents ? 'la parte en efectivo' : 'el total'} (Bs ${(cashCents / 100).toFixed(2)})`,
      );
    }

    const deduct = await this.settings.get('deductStockOnSale');
    const sale = await this.prisma.$transaction(async (tx) => {
      const creditTerms = creditCents
        ? await this.credit.authorize(
            tx,
            actor,
            customer!.id,
            creditCents,
            dto.creditNote,
          )
        : {};
      const cashSession = await this.cash.requireOpen(tx, actor.id, location);
      if (quote) {
        // Dos cajas no convierten la misma cotización
        const taken = await tx.quote.updateMany({
          where: { id: quote.id, status: QuoteStatus.VALID },
          data: { status: QuoteStatus.CONVERTED },
        });
        if (!taken.count)
          throw new ConflictException(
            `${quoteNumber(quote.number)} ya se convirtió o se anuló`,
          );
      }
      const created = await tx.sale.create({
        data: {
          cashSessionId: cashSession.id,
          locationId: location.id,
          zoneName: location.priceZone.name,
          customerId: customer?.id ?? null,
          customerName: customer?.name ?? GENERIC_CUSTOMER,
          customerDocument: customer?.documentNumber ?? null,
          priceListName: list.name,
          plusCustomer: !!plus,
          sellerId: actor.id,
          total: totalCents / 100,
          paid: paidCents / 100,
          change: (paidCents - cashCents) / 100,
          creditAmount: creditCents / 100,
          ...creditTerms,
          stockDeducted: deduct,
          quoteId: quote?.id ?? null,
          items: { create: lines },
        },
      });
      if (deduct) {
        // Descontar stock por producto (en unidad base)
        const perProduct = new Map<string, { qty: number; label: string }>();
        for (const l of lines) {
          const id = l.productId;
          const prev = perProduct.get(id);
          perProduct.set(id, {
            qty: (prev?.qty ?? 0) + l.units * l.quantity,
            label: `${l.productCode} en ${location.name}`,
          });
        }
        const movements: Prisma.StockMovementCreateManyInput[] = [];
        for (const [productId, { qty, label }] of perProduct) {
          const balance = await removeStock(
            tx,
            productId,
            location.id,
            qty,
            label,
          );
          movements.push({
            productId,
            locationId: location.id,
            type: MovementType.SALE,
            quantity: -qty,
            balanceAfter: balance,
            pieces: qty,
            reason: `VENTA ${saleNumber(created.number)}`,
            userId: actor.id,
            saleId: created.id,
          });
        }
        await tx.stockMovement.createMany({ data: movements });
      }
      return created;
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SALE_CREATED,
      entity: 'Sale',
      entityId: sale.id,
      details: {
        target: saleNumber(sale.number),
        total: (totalCents / 100).toFixed(2),
        customer: sale.customerName,
        items: lines.length,
      },
    });
    if (quote) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.QUOTE_CONVERTED,
        entity: 'Quote',
        entityId: quote.id,
        details: {
          target: quoteNumber(quote.number),
          sale: saleNumber(sale.number),
          customer: quote.customerName,
          quoted: quote.total.toFixed(2),
          total: (totalCents / 100).toFixed(2),
          keptPrices: !!dto.keepQuotedPrices,
        },
      });
    }
    if (creditCents) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.CREDIT_SALE,
        entity: 'Sale',
        entityId: sale.id,
        details: {
          target: sale.customerName,
          sale: saleNumber(sale.number),
          credit: (creditCents / 100).toFixed(2),
          cash: (cashCents / 100).toFixed(2),
          dueDate: dayOf(sale.dueDate!),
          ...(sale.creditNote ? { authorizedNote: sale.creditNote } : {}),
        },
      });
    }
    return this.present(actor, sale.id);
  }

  /** Cotización que se está cobrando, ya validada */
  private async quoteToConvert(
    actor: AuthUser,
    dto: CreateSaleDto,
    location: { id: string },
  ) {
    const quote = await this.prisma.quote.findUnique({
      where: { id: dto.quoteId! },
      include: { items: true, location: { select: { name: true } } },
    });
    if (
      !quote ||
      (actor.role !== Role.ADMIN && quote.locationId !== actor.locationId)
    )
      throw new NotFoundException('Cotización no encontrada');
    const name = quoteNumber(quote.number);
    if (quote.locationId !== location.id)
      throw new BadRequestException(
        `${name} es de ${quote.location.name}: cóbrala con una caja de esa sede`,
      );
    const state = quoteState(quote);
    if (state === 'CONVERTED')
      throw new ConflictException(`${name} ya se convirtió en venta`);
    if (state === 'CANCELLED')
      throw new ConflictException(`${name} está anulada`);
    if (dto.keepQuotedPrices) {
      if (state === 'EXPIRED')
        throw new BadRequestException(
          `${name} está vencida: se cobra con los precios de hoy`,
        );
      if ((dto.customerId ?? null) !== quote.customerId)
        throw new BadRequestException(
          'Los precios cotizados son solo para el cliente de la cotización',
        );
    }
    return quote;
  }

  // ───────────────────────────── Consultas ─────────────────────────────

  async findOne(actor: AuthUser, id: string) {
    const sale = await this.present(actor, id);
    if (actor.role !== Role.ADMIN && sale.locationId !== actor.locationId) {
      throw new NotFoundException('Venta no encontrada');
    }
    // El vendedor solo ve sus propias ventas del día
    if (!MANAGERS.includes(actor.role)) {
      const today = boliviaDay();
      if (
        sale.sellerId !== actor.id ||
        sale.createdAt < today.gte ||
        sale.createdAt > today.lte
      ) {
        throw new NotFoundException('Venta no encontrada');
      }
    }
    return sale;
  }

  /** Venta con lo devuelto y lo que el usuario puede hacer con ella */
  private async present(actor: AuthUser, id: string) {
    const sale = await this.prisma.sale.findUnique({
      where: { id },
      include: saleInclude,
    });
    if (!sale) throw new NotFoundException('Venta no encontrada');
    const items = sale.items.map(({ returnItems, ...item }) => ({
      ...item,
      returnedQuantity: returnItems.reduce((s, r) => s + r.quantity, 0),
    }));
    const manages =
      sale.status === SaleStatus.COMPLETED &&
      (actor.role === Role.ADMIN ||
        (actor.role === Role.BRANCH_ADMIN &&
          sale.locationId === actor.locationId));
    const creditBalance = sale.creditAmount.gt(0)
      ? await this.credit.saleDebt(this.prisma, id)
      : 0;
    return {
      ...sale,
      items,
      /** Lo que falta pagar de la parte a crédito */
      creditBalance: (creditBalance / 100).toFixed(2),
      returnedTotal: sumTotals(sale.returns),
      // Con devoluciones ya no se anula: se devuelve lo que falta
      canCancel: manages && sale.returns.length === 0,
      canReturn: manages && items.some((i) => i.returnedQuantity < i.quantity),
    };
  }

  async findAll(actor: AuthUser, q: QuerySalesDto) {
    // El vendedor solo ve sus ventas de hoy, pida lo que pida en los filtros
    const ownOnly = !MANAGERS.includes(actor.role);
    if (ownOnly) q = { ...q, date: undefined, from: undefined, to: undefined };
    const range =
      q.from || q.to
        ? {
            gte: q.from ? new Date(q.from) : undefined,
            lte: q.to ? new Date(q.to) : undefined,
          }
        : (({ gte, lte }) => ({ gte, lte }))(boliviaDay(q.date));
    const where: Prisma.SaleWhereInput = {
      createdAt: range,
      locationId: actor.role === Role.ADMIN ? q.locationId : actor.locationId,
      sellerId: ownOnly ? actor.id : q.sellerId,
      status: q.status,
    };
    if (q.search) {
      const num = Number(q.search.replace(/\D/g, ''));
      where.OR = [
        ...(num ? [{ number: num }] : []),
        { customerName: { contains: q.search.toUpperCase() } },
        { customerDocument: { contains: q.search.toUpperCase() } },
      ];
    }
    const completedWhere = { ...where, status: SaleStatus.COMPLETED };
    // Las devoluciones restan el día en que se hacen (igual que en la caja),
    // aunque la venta sea de otro día: así un día ya cerrado no cambia
    const saleWhere = { ...where, createdAt: undefined, status: undefined };

    const [rows, total, completed, cancelled, bySeller, returns] =
      await Promise.all([
        this.prisma.sale.findMany({
          where,
          include: {
            location: { select: { id: true, name: true } },
            seller: { select: userSelect },
            _count: { select: { items: true } },
            returns: { select: { total: true } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (q.page - 1) * q.pageSize,
          take: q.pageSize,
        }),
        this.prisma.sale.count({ where }),
        this.prisma.sale.aggregate({
          where: completedWhere,
          _sum: { total: true, creditAmount: true },
          _count: true,
        }),
        this.prisma.sale.count({
          where: { ...where, status: SaleStatus.CANCELLED },
        }),
        this.prisma.sale.groupBy({
          by: ['sellerId'],
          where: completedWhere,
          _sum: { total: true },
          _count: { _all: true },
        }),
        this.prisma.saleReturn.findMany({
          where: { createdAt: range, sale: saleWhere },
          select: { total: true, sale: { select: { sellerId: true } } },
        }),
      ]);
    const data = rows.map(({ returns: made, ...s }) => ({
      ...s,
      returnedTotal: sumTotals(made),
    }));
    const soldTotal = completed._sum.total ?? new Prisma.Decimal(0);
    const returnsTotal = sumTotals(returns);

    // Neto por vendedor: la devolución resta a quien hizo la venta
    const perSeller = new Map(
      bySeller.map((s) => [
        s.sellerId,
        {
          count: s._count._all,
          total: s._sum.total ?? new Prisma.Decimal(0),
        },
      ]),
    );
    for (const r of returns) {
      const prev = perSeller.get(r.sale.sellerId) ?? {
        count: 0,
        total: new Prisma.Decimal(0),
      };
      perSeller.set(r.sale.sellerId, {
        ...prev,
        total: prev.total.minus(r.total),
      });
    }
    const sellers = await this.prisma.user.findMany({
      where: { id: { in: [...perSeller.keys()] } },
      select: userSelect,
    });
    const sellerMap = new Map(sellers.map((s) => [s.id, s]));

    return {
      ...paginate(data, total, q),
      summary: {
        completedCount: completed._count,
        completedTotal: soldTotal.toFixed(2),
        /** De lo vendido, cuánto fue a crédito */
        creditTotal: (
          completed._sum.creditAmount ?? new Prisma.Decimal(0)
        ).toFixed(2),
        returnsCount: returns.length,
        returnsTotal,
        /** Vendido menos devuelto */
        netTotal: soldTotal.minus(returnsTotal).toFixed(2),
        cancelledCount: cancelled,
        bySeller: [...perSeller]
          .map(([sellerId, s]) => ({
            seller: sellerMap.get(sellerId),
            count: s.count,
            total: s.total.toFixed(2),
          }))
          .sort((a, b) => Number(b.total) - Number(a.total)),
      },
    };
  }

  // ───────────────────────────── Anular ─────────────────────────────

  async cancel(
    actor: AuthUser,
    id: string,
    dto: CancelSaleDto,
    ctx: RequestContext,
  ) {
    const sale = await this.findOne(actor, id);
    if (sale.status === SaleStatus.CANCELLED)
      throw new ConflictException('La venta ya está anulada');
    if (sale.returns.length) throw new ConflictException(HAS_RETURNS);
    if (!sale.canCancel) {
      throw new ForbiddenException(
        'Solo el Administrador o el Admin Sucursal de la sede pueden anular ventas',
      );
    }

    const refundedFrom = await this.prisma.$transaction(async (tx) => {
      const onCredit = sale.creditAmount.gt(0);
      if (onCredit) await this.credit.lockAccount(tx, sale.customerId!);
      // Bloquea la venta: no se anula y se devuelve a la vez
      await tx.$queryRaw`SELECT "id" FROM "sales" WHERE "id" = ${id}::uuid FOR UPDATE`;
      if (await tx.saleReturn.count({ where: { saleId: id } }))
        throw new ConflictException(HAS_RETURNS);
      const refund = await this.cash.refundCancelledSale(
        tx,
        actor,
        sale,
        `VENTA ${saleNumber(sale.number)}`,
        onCredit ? await this.credit.paidOnSale(tx, id) : 0,
      );
      const result = await tx.sale.updateMany({
        where: { id, status: SaleStatus.COMPLETED },
        data: {
          status: SaleStatus.CANCELLED,
          cancelledById: actor.id,
          cancelledAt: new Date(),
          cancelReason: dto.reason,
        },
      });
      if (result.count === 0)
        throw new ConflictException('La venta ya está anulada');
      // La cotización queda libre para volver a cobrarse
      if (sale.quoteId)
        await tx.quote.updateMany({
          where: { id: sale.quoteId, status: QuoteStatus.CONVERTED },
          data: { status: QuoteStatus.VALID },
        });
      if (sale.stockDeducted) {
        // Devolver el stock que se descontó
        const perProduct = new Map<string, number>();
        for (const i of sale.items) {
          perProduct.set(
            i.productId,
            (perProduct.get(i.productId) ?? 0) + i.units * i.quantity,
          );
        }
        const movements: Prisma.StockMovementCreateManyInput[] = [];
        for (const [productId, qty] of perProduct) {
          const balance = await addStock(tx, productId, sale.locationId, qty);
          movements.push({
            productId,
            locationId: sale.locationId,
            type: MovementType.SALE_CANCEL,
            quantity: qty,
            balanceAfter: balance,
            pieces: qty,
            reason: `VENTA ${saleNumber(sale.number)} ANULADA`,
            note: dto.reason,
            userId: actor.id,
            saleId: sale.id,
          });
        }
        await tx.stockMovement.createMany({ data: movements });
      }
      return refund;
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SALE_CANCELLED,
      entity: 'Sale',
      entityId: id,
      details: {
        target: saleNumber(sale.number),
        total: sale.total.toFixed(2),
        reason: dto.reason,
        ...(refundedFrom ? { refundedFrom } : {}),
        ...(sale.creditAmount.gt(0) ? { voidedDebt: sale.creditBalance } : {}),
      },
    });
    return this.findOne(actor, id);
  }
}
