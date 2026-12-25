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
import { fromCents, presentationUnits, toCents } from '../prices/pricing';
import { PlusService } from '../prices/plus.service';
import { PricesService } from '../prices/prices.service';
import { PrismaService } from '../prisma/prisma.service';
import { SettingsService } from '../settings/settings.service';
import { CreditService } from './credit.service';
import { saleNumber } from './numbers';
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
    private readonly prices: PricesService,
    private readonly settings: SettingsService,
    private readonly plus: PlusService,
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

  /** Tipo de cliente por defecto (CLIENTE GENERAL): el primer minorista activo, ej. MENOR 1 */
  async defaultList() {
    const list = await this.prisma.priceList.findFirst({
      where: { isActive: true, isWholesale: false, isSpecial: false },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    if (!list)
      throw new BadRequestException('No hay tipos de cliente configurados');
    return list;
  }

  private allLists() {
    return this.prisma.priceList.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  /** Productos para el buscador de la caja, con precios de TODOS los tipos de cliente */
  async catalog(actor: AuthUser, q: CatalogQueryDto) {
    const location = await this.sellingLocation(actor, q.locationId);
    const zoneId = location.priceZone.id;
    const terms = normalizeKey(q.search).split(' ').filter(Boolean);
    const [lists, products, defaultList] = await Promise.all([
      this.allLists(),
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
        include: {
          brand: { select: { name: true } },
          presentations: {
            where: { isActive: true },
            orderBy: { sortOrder: 'asc' },
            include: {
              prices: { where: { zoneId } },
              tiers: { where: { zoneId }, orderBy: { minUnits: 'asc' } },
            },
          },
        },
        orderBy: { code: 'asc' },
        take: 12,
      }),
      this.defaultList(),
    ]);
    const exact = q.search.trim().toUpperCase();
    products.sort(
      (a, b) =>
        Number(b.barcode === exact || b.code === exact) -
        Number(a.barcode === exact || a.code === exact),
    );
    const activeLists = lists.filter((l) => l.isActive);

    return {
      location: {
        id: location.id,
        name: location.name,
        zone: location.priceZone.name,
      },
      defaultListId: defaultList.id,
      items: products.map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        barcode: p.barcode,
        brand: p.brand,
        baseUnit: p.baseUnit,
        saleMultiple: p.saleMultiple,
        wholesaleClosedOnly: p.wholesaleClosedOnly,
        /** Unidades mínimas de un empaque cerrado (para la regla de mayoristas) */
        minClosedUnits: p.unitsPerPackage ?? p.unitsPerBox ?? null,
        exactMatch: p.barcode === exact || p.code === exact,
        presentations: this.prices
          .effectiveTable(
            p,
            p.presentations,
            p.presentations.flatMap((x) => x.prices),
            lists,
            false,
          )
          .map((x) => ({
            ...x,
            prices: Object.fromEntries(
              activeLists.map((l) => [l.id, x.prices[l.id] ?? null]),
            ),
            /** Precio por cantidad de cada tipo de cliente (con su respaldo) */
            tiers: Object.fromEntries(
              activeLists.map((l) => [
                l.id,
                this.tiersFor(
                  p.presentations.find((pp) => pp.id === x.id),
                  l.id,
                  lists,
                ).map((t) => ({
                  minUnits: t.minUnits,
                  amount: fromCents(toCents(t.amount)),
                })),
              ]),
            ),
          })),
      })),
    };
  }

  /**
   * Precios por cantidad que aplican a un tipo de cliente: los de la lista que da
   * el precio normal (la propia o su respaldo, ej. MENOR 2 → MENOR 1).
   * Ordenados de menor a mayor cantidad.
   */
  private tiersFor<
    T extends { priceListId: string; minUnits: number; amount: Prisma.Decimal },
  >(
    pres: { prices: { priceListId: string }[]; tiers: T[] } | undefined,
    listId: string,
    lists: { id: string; fallbackListId: string | null }[],
  ): T[] {
    if (!pres) return [];
    const byId = new Map(lists.map((l) => [l.id, l]));
    const seen = new Set<string>();
    let cur = byId.get(listId);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (pres.prices.some((p) => p.priceListId === cur!.id)) {
        const id = cur.id;
        return pres.tiers
          .filter((t) => t.priceListId === id)
          .sort((a, b) => a.minUnits - b.minUnits);
      }
      cur = cur.fallbackListId ? byId.get(cur.fallbackListId) : undefined;
    }
    return [];
  }

  // ───────────────────────────── Registrar venta ─────────────────────────────

  async create(actor: AuthUser, dto: CreateSaleDto, ctx: RequestContext) {
    const location = await this.sellingLocation(actor, dto.locationId);
    const zoneId = location.priceZone.id;
    // Sin caja abierta no se vende (se vuelve a verificar al guardar)
    await this.cash.requireOpen(this.prisma, actor.id, location);

    const customer = dto.customerId
      ? await this.prisma.customer.findUnique({
          where: { id: dto.customerId },
          include: { priceList: true },
        })
      : null;
    if (dto.customerId && (!customer || !customer.isActive)) {
      throw new BadRequestException('El cliente no existe o está desactivado');
    }
    const list = customer ? customer.priceList : await this.defaultList();
    const plus = await this.plus.contextFor(customer);
    if (!list.isActive)
      throw new BadRequestException(
        `El tipo de cliente ${list.name} está desactivado`,
      );

    const productIds = [...new Set(dto.items.map((i) => i.productId))];
    const [lists, products] = await Promise.all([
      this.allLists(),
      this.prisma.product.findMany({
        where: { id: { in: productIds } },
        include: {
          presentations: {
            include: {
              prices: { where: { zoneId } },
              tiers: { where: { zoneId } },
            },
          },
        },
      }),
    ]);
    const productMap = new Map(products.map((p) => [p.id, p]));
    const tables = new Map<
      string,
      ReturnType<PricesService['effectiveTable']>
    >();

    // Juntar líneas repetidas (mismo producto y presentación)
    const merged = new Map<
      string,
      { productId: string; presentationId: string; quantity: number }
    >();
    for (const i of dto.items) {
      const key = `${i.productId}|${i.presentationId}`;
      const prev = merged.get(key);
      merged.set(
        key,
        prev ? { ...prev, quantity: prev.quantity + i.quantity } : { ...i },
      );
    }

    // Piezas de cada producto en toda la venta (para el precio por cantidad)
    const productUnits = new Map<string, number>();
    for (const item of merged.values()) {
      const product = productMap.get(item.productId);
      const pres = product?.presentations.find(
        (p) => p.id === item.presentationId,
      );
      if (!product || !pres) continue;
      const units = presentationUnits(pres, product) ?? 0;
      productUnits.set(
        product.id,
        (productUnits.get(product.id) ?? 0) + units * item.quantity,
      );
    }

    const lines: Prisma.SaleItemCreateWithoutSaleInput[] = [];
    let totalCents = 0;
    for (const item of merged.values()) {
      const product = productMap.get(item.productId);
      if (!product || !product.isActive)
        throw new BadRequestException(
          'Uno de los productos no existe o está desactivado',
        );
      const pres = product.presentations.find(
        (p) => p.id === item.presentationId && p.isActive,
      );
      if (!pres)
        throw new BadRequestException(
          `${product.code}: presentación no válida`,
        );

      if (!tables.has(product.id)) {
        tables.set(
          product.id,
          this.prices.effectiveTable(
            product,
            product.presentations,
            product.presentations.flatMap((x) => x.prices),
            lists,
            false,
          ),
        );
      }
      const row = tables.get(product.id)!.find((x) => x.id === pres.id);
      // Precio Plus: cliente mayorista en un estado que incluye este producto y
      // la presentación tiene precio Plus propio (ej. solo la caja cerrada)
      const plusEff =
        plus && PlusService.applies(plus, product.id)
          ? row?.prices[plus.plusListId]
          : undefined;
      const eff =
        plusEff && !plusEff.inherited ? plusEff : row?.prices[list.id];
      if (!row || !eff || !row.units) {
        throw new BadRequestException(
          `${product.code} ${product.name}: no se vende por ${pres.name} a ${list.name} en la zona ${location.priceZone.name}`,
        );
      }
      // Al por mayor solo paquetes/cajas cerrados (si el producto lo pide)
      const minClosed = product.unitsPerPackage ?? product.unitsPerBox;
      if (
        list.isWholesale &&
        product.wholesaleClosedOnly &&
        minClosed &&
        row.units < minClosed
      ) {
        throw new BadRequestException(
          `${product.code}: al por mayor solo se vende por paquete o caja cerrada (no por ${pres.name})`,
        );
      }
      // Se vende de N en N (ej: solo en pares)
      if ((row.units * item.quantity) % product.saleMultiple !== 0) {
        throw new BadRequestException(
          `${product.code}: se vende de ${product.saleMultiple} en ${product.saleMultiple}`,
        );
      }
      // Precio por cantidad (no aplica sobre un precio Plus)
      const tier =
        eff === plusEff
          ? undefined
          : this.tiersFor(pres, list.id, lists)
              .filter((t) => t.minUnits <= (productUnits.get(product.id) ?? 0))
              .at(-1);
      const unitCents = tier ? toCents(tier.amount)! : toCents(eff.amount)!;
      const subtotalCents = unitCents * item.quantity;
      totalCents += subtotalCents;
      lines.push({
        product: { connect: { id: product.id } },
        productCode: product.code,
        productName: product.name,
        presentationId: pres.id,
        presentationName: pres.name,
        units: row.units,
        quantity: item.quantity,
        unitPrice: unitCents / 100,
        subtotal: subtotalCents / 100,
      });
    }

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
          items: { create: lines },
        },
      });
      if (deduct) {
        // Descontar stock por producto (en unidad base)
        const perProduct = new Map<string, { qty: number; label: string }>();
        for (const l of lines) {
          const id = l.product.connect!.id!;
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
