import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  MovementType,
  Prisma,
  PurchaseStatus,
  Role,
  StockUnit,
} from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { boliviaToday, dayOf } from '../common/dates';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { TX_OPTIONS, moveStock } from '../inventory/stock-ledger';
import { minToBase } from '../inventory/stock-math';
import { presentationUnits } from '../prices/pricing';
import { PrismaService } from '../prisma/prisma.service';
import { PurchaseDebtsService } from './purchase-debts.service';
import {
  amount,
  cents,
  costFor,
  lineCents,
  paymentStatus,
  purchaseNumber,
} from './purchase-math';
import {
  ApplyCostsDto,
  CreatePurchaseDto,
  QueryPurchasesDto,
  ReceivePurchaseDto,
  UpdateCostsDto,
  UpdatePurchaseDto,
} from './purchases.dto';

const userSelect = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
} as const;
const productSelect = {
  id: true,
  code: true,
  name: true,
  barcode: true,
  baseUnit: true,
  unitsPerPackage: true,
  packagesPerBox: true,
  unitsPerBox: true,
} as const;
const include = {
  supplier: {
    select: {
      id: true,
      name: true,
      documentNumber: true,
      phone: true,
      city: true,
    },
  },
  location: { select: { id: true, code: true, name: true, type: true } },
  createdBy: { select: userSelect },
  receivedBy: { select: userSelect },
  cancelledBy: { select: userSelect },
  items: {
    include: { product: { select: productSelect } },
    orderBy: [{ product: { code: 'asc' } }, { unit: 'asc' }],
  },
} satisfies Prisma.PurchaseInclude;
type DbPurchase = Prisma.PurchaseGetPayload<{ include: typeof include }>;
type Tx = Prisma.TransactionClient;

const decimal = (c: number) => new Prisma.Decimal(amount(c));

/**
 * Compras a proveedores. El Admin ve y hace todo; Inventario registra y recibe
 * las de su sede, sin ver costos ni montos.
 */
@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly debts: PurchaseDebtsService,
  ) {}

  // ───────────────────────────── Consultas ─────────────────────────────

  async findAll(actor: AuthUser, q: QueryPurchasesDto) {
    const isAdmin = actor.role === Role.ADMIN;
    const where: Prisma.PurchaseWhereInput = {
      supplierId: q.supplierId,
      status: q.status,
      AND: [
        { locationId: q.locationId },
        ...(isAdmin ? [] : [{ locationId: actor.locationId }]),
        ...(q.productId
          ? [{ items: { some: { productId: q.productId } } }]
          : []),
      ],
      date: {
        gte: q.from ? new Date(q.from) : undefined,
        lte: q.to ? new Date(q.to) : undefined,
      },
    };
    if (q.search) {
      const term = normalizeKey(q.search);
      const num = /^(?:COM-?)?0*(\d{1,9})$/.exec(term);
      where.OR = [
        ...(num ? [{ number: Number(num[1]) }] : []),
        { invoiceNumber: { contains: q.search, mode: 'insensitive' } },
        { supplier: { searchText: { contains: term } } },
        { items: { some: { product: { searchText: { contains: term } } } } },
      ];
    }
    const [data, total] = await Promise.all([
      this.prisma.purchase.findMany({
        where,
        include,
        orderBy: [{ date: 'desc' }, { number: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.purchase.count({ where }),
    ]);
    const paid = await this.debts.paid(
      this.prisma,
      data.map((p) => p.id),
    );
    return paginate(
      data.map((p) => this.present(actor, p, paid.get(p.id) ?? 0)),
      total,
      q,
    );
  }

  async findOne(actor: AuthUser, id: string) {
    const purchase = await this.load(this.prisma, actor, id);
    const paid = await this.debts.paid(this.prisma, [id]);
    const payments =
      actor.role === Role.ADMIN
        ? await this.prisma.supplierPaymentAllocation.findMany({
            where: { purchaseId: id },
            include: {
              payment: {
                select: {
                  id: true,
                  number: true,
                  date: true,
                  method: true,
                  reference: true,
                  cancelledAt: true,
                },
              },
            },
            orderBy: { payment: { number: 'asc' } },
          })
        : [];
    return {
      ...this.present(actor, purchase, paid.get(id) ?? 0),
      payments: payments.map((a) => ({
        ...a.payment,
        date: dayOf(a.payment.date),
        amount: a.amount.toFixed(2),
      })),
    };
  }

  /** Compras de un producto: a quién, cuándo y a qué costo (ficha del producto) */
  async byProduct(productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: productSelect,
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    const items = await this.prisma.purchaseItem.findMany({
      where: { productId, purchase: { status: { not: 'CANCELLED' } } },
      include: {
        purchase: {
          select: {
            id: true,
            number: true,
            date: true,
            status: true,
            supplier: { select: { id: true, name: true } },
            location: { select: { name: true } },
          },
        },
      },
      orderBy: [
        { purchase: { date: 'desc' } },
        { purchase: { number: 'desc' } },
      ],
      take: 200,
    });
    return {
      product,
      items: items.map((i) => ({
        id: i.id,
        purchaseId: i.purchase.id,
        number: i.purchase.number,
        date: dayOf(i.purchase.date),
        status: i.purchase.status,
        supplier: i.purchase.supplier,
        location: i.purchase.location.name,
        unit: i.unit,
        unitsPer: i.unitsPer,
        quantity: i.quantity,
        baseQuantity: i.receivedQuantity ?? i.quantity * i.unitsPer,
        unitCost: i.unitCost?.toFixed(2) ?? null,
        /** Costo de una pieza: permite comparar cajas con piezas sueltas */
        pieceCost: i.unitCost
          ? (Number(i.unitCost) / i.unitsPer).toFixed(4)
          : null,
        subtotal: i.subtotal?.toFixed(2) ?? null,
      })),
    };
  }

  /** Quita costos y montos a quien no es Admin */
  private present(actor: AuthUser, p: DbPurchase, paid: number) {
    const isAdmin = actor.role === Role.ADMIN;
    const { total, items, ...rest } = p;
    const ordered = p.status === PurchaseStatus.ORDERED;
    const pay = paymentStatus(total === null ? null : cents(total), paid);
    return {
      ...rest,
      date: dayOf(p.date),
      items: items.map(({ unitCost, subtotal, ...i }) => ({
        ...i,
        baseQuantity: i.quantity * i.unitsPer,
        ...(isAdmin
          ? {
              unitCost: unitCost?.toFixed(2) ?? null,
              subtotal: subtotal?.toFixed(2) ?? null,
            }
          : {}),
      })),
      ...(isAdmin
        ? {
            total: total?.toFixed(2) ?? null,
            paid: amount(paid),
            due: pay.due === null ? null : amount(pay.due),
            overpaid: amount(pay.over),
            paymentState:
              p.status === PurchaseStatus.CANCELLED ? null : pay.state,
          }
        : {}),
      canReceive: ordered,
      canCancel: ordered || (isAdmin && p.status === PurchaseStatus.RECEIVED),
    };
  }

  private async load(db: PrismaService | Tx, actor: AuthUser, id: string) {
    const purchase = await db.purchase.findUnique({ where: { id }, include });
    if (
      !purchase ||
      (actor.role !== Role.ADMIN && purchase.locationId !== actor.locationId)
    )
      throw new NotFoundException('Compra no encontrada');
    return purchase;
  }

  /** Bloquea proveedor y compra, y devuelve la compra como está en ese momento */
  private async lockAndLoad(tx: Tx, actor: AuthUser, id: string) {
    const found = await tx.purchase.findUnique({
      where: { id },
      select: { supplierId: true },
    });
    if (!found) throw new NotFoundException('Compra no encontrada');
    await this.debts.lock(tx, found.supplierId);
    return this.load(tx, actor, id);
  }

  // ───────────────────────────── Registrar ─────────────────────────────

  async create(actor: AuthUser, dto: CreatePurchaseDto, ctx: RequestContext) {
    const isAdmin = actor.role === Role.ADMIN;
    if (!isAdmin && dto.locationId !== actor.locationId)
      throw new ForbiddenException('Solo puedes registrar compras de tu sede');
    if (
      !isAdmin &&
      dto.items.some((i) => i.unitCost !== undefined && i.unitCost !== null)
    )
      throw new ForbiddenException('Solo el Administrador registra costos');
    this.assertNotFuture(dto.date);

    const [supplier, location, products] = await Promise.all([
      this.prisma.supplier.findUnique({ where: { id: dto.supplierId } }),
      this.prisma.location.findUnique({ where: { id: dto.locationId } }),
      this.prisma.product.findMany({
        where: { id: { in: dto.items.map((i) => i.productId) } },
        select: { ...productSelect, isActive: true },
      }),
    ]);
    if (!supplier?.isActive)
      throw new BadRequestException(
        'El proveedor no existe o está desactivado',
      );
    if (!location?.isActive)
      throw new BadRequestException(
        'La sede de destino no existe o está desactivada',
      );
    const byId = new Map(products.map((p) => [p.id, p]));
    const seen = new Set<string>();
    const items = dto.items.map((i) => {
      const product = byId.get(i.productId);
      if (!product)
        throw new BadRequestException('Uno de los productos no existe');
      if (!product.isActive)
        throw new BadRequestException(`${product.code} está desactivado`);
      const key = `${i.productId}-${i.unit}`;
      if (seen.has(key))
        throw new BadRequestException(
          `${product.code} está repetido en la misma presentación`,
        );
      seen.add(key);
      const units = minToBase(1, i.unit, product);
      if (!units.ok)
        throw new BadRequestException(`${product.code}: ${units.error}`);
      const base = i.quantity * units.value;
      if (base > 10_000_000)
        throw new BadRequestException(
          `${product.code}: la cantidad es demasiado grande`,
        );
      return {
        productId: i.productId,
        unit: i.unit,
        unitsPer: units.value,
        quantity: i.quantity,
        unitCost: i.unitCost ?? null,
        subtotal:
          typeof i.unitCost === 'number'
            ? decimal(lineCents(base, cents(i.unitCost), units.value))
            : null,
      };
    });

    const id = await this.prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.create({
        data: {
          supplierId: supplier.id,
          locationId: location.id,
          date: new Date(dto.date),
          invoiceNumber: dto.invoiceNumber ?? null,
          notes: dto.notes ?? null,
          total: this.totalOf(items),
          createdById: actor.id,
          items: { createMany: { data: items } },
        },
        include,
      });
      if (dto.received)
        await this.enterStock(
          tx,
          actor,
          purchase,
          new Map(purchase.items.map((i) => [i.id, i.quantity * i.unitsPer])),
          null,
        );
      return purchase.id;
    }, TX_OPTIONS);

    const saved = await this.load(this.prisma, actor, id);
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PURCHASE_CREATED,
      entity: 'Purchase',
      entityId: id,
      details: {
        target: purchaseNumber(saved.number),
        supplier: supplier.name,
        location: location.name,
        invoice: saved.invoiceNumber,
        total: saved.total?.toFixed(2) ?? null,
        items: this.describe(saved),
      },
    });
    if (dto.received) await this.auditReceived(actor, ctx, saved);
    return this.findOne(actor, id);
  }

  /** Datos de la factura, fecha y notas */
  async update(
    actor: AuthUser,
    id: string,
    dto: UpdatePurchaseDto,
    ctx: RequestContext,
  ) {
    if (dto.date) this.assertNotFuture(dto.date);
    const { before, after, number } = await this.prisma.$transaction(
      async (tx) => {
        const p = await this.lockAndLoad(tx, actor, id);
        this.assertNotCancelled(p);
        const current: Record<string, string | null> = {
          date: dayOf(p.date),
          invoiceNumber: p.invoiceNumber,
          notes: p.notes,
        };
        const changed = (['date', 'invoiceNumber', 'notes'] as const).filter(
          (f) => dto[f] !== undefined && (dto[f] ?? null) !== current[f],
        );
        if (changed.length)
          await tx.purchase.update({
            where: { id },
            data: {
              date: dto.date ? new Date(dto.date) : undefined,
              invoiceNumber: dto.invoiceNumber,
              notes: dto.notes,
            },
          });
        const pick = (o: Record<string, string | null | undefined>) =>
          Object.fromEntries(changed.map((f) => [f, o[f] ?? null]));
        return {
          number: p.number,
          before: pick(current),
          after: pick({ ...dto }),
        };
      },
      TX_OPTIONS,
    );
    if (Object.keys(after).length)
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.PURCHASE_UPDATED,
        entity: 'Purchase',
        entityId: id,
        details: { target: purchaseNumber(number), before, after },
      });
    return this.findOne(actor, id);
  }

  /** Solo Admin: completa o corrige los costos */
  async updateCosts(
    actor: AuthUser,
    id: string,
    dto: UpdateCostsDto,
    ctx: RequestContext,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const p = await this.lockAndLoad(tx, actor, id);
      this.assertNotCancelled(p);
      const costs = new Map(dto.items.map((i) => [i.itemId, i.unitCost]));
      for (const itemId of costs.keys())
        if (!p.items.some((i) => i.id === itemId))
          throw new BadRequestException('Ese producto no es de esta compra');
      const changes: string[] = [];
      const items = p.items.map((i) => {
        const next = costs.get(i.id);
        if (next === undefined) return i;
        const unitCost = next === null ? null : decimal(cents(next));
        if ((i.unitCost?.toFixed(2) ?? null) !== (unitCost?.toFixed(2) ?? null))
          changes.push(
            `${i.product.code} ${i.unit}: ${i.unitCost?.toFixed(2) ?? 'sin costo'} → ${unitCost?.toFixed(2) ?? 'sin costo'}`,
          );
        return {
          ...i,
          unitCost,
          subtotal: this.subtotalOf({ ...i, unitCost }),
        };
      });
      const total = this.totalOf(items);
      const paid = (await this.debts.paid(tx, [id])).get(id) ?? 0;
      if (paid > 0 && (total === null || cents(total) < paid))
        throw new BadRequestException(
          `Ya se pagaron Bs ${amount(paid)} de esta compra: el total no puede quedar por debajo. Si el pago está mal, anúlalo primero`,
        );
      if (changes.length) await this.saveAmounts(tx, id, items, total);
      return { number: p.number, before: p.total, total, changes };
    }, TX_OPTIONS);
    if (result.changes.length)
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.PURCHASE_UPDATED,
        entity: 'Purchase',
        entityId: id,
        details: {
          target: purchaseNumber(result.number),
          before: { total: result.before?.toFixed(2) ?? null },
          after: { total: result.total?.toFixed(2) ?? null },
          items: result.changes,
        },
      });
    return this.findOne(actor, id);
  }

  // ───────────────────────────── Recibir ─────────────────────────────

  async receive(
    actor: AuthUser,
    id: string,
    dto: ReceivePurchaseDto,
    ctx: RequestContext,
  ) {
    const received = new Map(
      dto.items.map((i) => [i.itemId, i.receivedQuantity]),
    );
    await this.prisma.$transaction(async (tx) => {
      const p = await this.lockAndLoad(tx, actor, id);
      if (p.status !== PurchaseStatus.ORDERED)
        throw new ConflictException(
          p.status === PurchaseStatus.RECEIVED
            ? 'Esta compra ya fue recibida'
            : 'Esta compra está anulada',
        );
      for (const i of p.items)
        if (!received.has(i.id))
          throw new BadRequestException(
            `Falta indicar cuánto llegó de ${i.product.code}`,
          );
      if (received.size !== p.items.length)
        throw new BadRequestException(
          'Uno de los productos no es de esta compra',
        );
      if (![...received.values()].some((q) => q > 0))
        throw new BadRequestException(
          'No llegó nada: si el pedido no va a llegar, anula la compra',
        );
      if (dto.invoiceNumber)
        await tx.purchase.update({
          where: { id },
          data: { invoiceNumber: dto.invoiceNumber },
        });
      await this.enterStock(tx, actor, p, received, dto.note ?? null);
    }, TX_OPTIONS);
    await this.auditReceived(
      actor,
      ctx,
      await this.load(this.prisma, actor, id),
    );
    return this.findOne(actor, id);
  }

  /** Marca RECIBIDA, suma al stock lo que llegó y recalcula el total */
  private async enterStock(
    tx: Tx,
    actor: AuthUser,
    p: DbPurchase,
    received: Map<string, number>,
    note: string | null,
  ) {
    const items = p.items.map((i) => {
      const receivedQuantity = received.get(i.id)!;
      return {
        ...i,
        receivedQuantity,
        subtotal: this.subtotalOf({ ...i, receivedQuantity }),
      };
    });
    await tx.purchase.update({
      where: { id: p.id },
      data: {
        status: PurchaseStatus.RECEIVED,
        receivedById: actor.id,
        receivedAt: new Date(),
        receiveNote: note,
        hasDifferences: items.some(
          (i) => i.receivedQuantity !== i.quantity * i.unitsPer,
        ),
      },
    });
    await this.saveAmounts(tx, p.id, items, this.totalOf(items));

    await this.moveItems(
      tx,
      p,
      items.map((i) => ({ ...i, delta: i.receivedQuantity })),
      (i) => {
        const ordered = i.quantity * i.unitsPer;
        const exact = i.delta === ordered;
        return {
          type: MovementType.ENTRY,
          boxes: exact && i.unit === StockUnit.CAJA ? i.quantity : 0,
          packages: exact && i.unit === StockUnit.PAQUETE ? i.quantity : 0,
          pieces: exact && i.unit !== StockUnit.PIEZA ? 0 : i.delta,
          reason: `COMPRA ${purchaseNumber(p.number)} A ${p.supplier.name}`,
          note: exact
            ? note
            : `LLEGÓ ${i.delta} DE ${ordered}${note ? ` · ${note}` : ''}`,
          userId: actor.id,
        };
      },
    );
  }

  /** Mueve el stock de cada línea y deja su movimiento en el kardex */
  private async moveItems<T extends { productId: string; delta: number }>(
    tx: Tx,
    p: DbPurchase,
    lines: T[],
    movement: (
      line: T,
    ) => Pick<
      Prisma.StockMovementCreateManyInput,
      'type' | 'boxes' | 'packages' | 'pieces' | 'reason' | 'note' | 'userId'
    >,
  ) {
    const moved = lines.filter((l) => l.delta !== 0);
    // Un producto puede venir en dos presentaciones (cajas y piezas sueltas)
    const deltas = new Map<string, number>();
    for (const l of moved)
      deltas.set(l.productId, (deltas.get(l.productId) ?? 0) + l.delta);
    const balances = await moveStock(tx, p.locationId, deltas, (id) => {
      const { code } = p.items.find((i) => i.productId === id)!.product;
      return `No hay suficiente stock de ${code} en ${p.location.name} para devolver la compra: parte ya se vendió o se movió`;
    });
    const running = new Map(
      [...balances].map(([id, b]) => [id, b - deltas.get(id)!]),
    );
    await tx.stockMovement.createMany({
      data: moved.map((l) => {
        const balanceAfter = running.get(l.productId)! + l.delta;
        running.set(l.productId, balanceAfter);
        return {
          ...movement(l),
          productId: l.productId,
          locationId: p.locationId,
          purchaseId: p.id,
          quantity: l.delta,
          balanceAfter,
        };
      }),
    });
  }

  // ───────────────────────────── Anular ─────────────────────────────

  async cancel(
    actor: AuthUser,
    id: string,
    reason: string,
    ctx: RequestContext,
  ) {
    const purchase = await this.prisma.$transaction(async (tx) => {
      const p = await this.lockAndLoad(tx, actor, id);
      this.assertNotCancelled(p);
      const wasReceived = p.status === PurchaseStatus.RECEIVED;
      if (wasReceived && actor.role !== Role.ADMIN)
        throw new ForbiddenException(
          'La mercadería ya entró al stock: solo el Administrador puede anular esta compra',
        );
      const paid = (await this.debts.paid(tx, [id])).get(id) ?? 0;
      if (paid > 0)
        throw new BadRequestException(
          actor.role === Role.ADMIN
            ? `Esta compra tiene pagos por Bs ${amount(paid)}. Anula primero esos pagos`
            : 'Esta compra ya tiene pagos: pide al Administrador que la anule',
        );
      await tx.purchase.update({
        where: { id },
        data: {
          status: PurchaseStatus.CANCELLED,
          cancelledById: actor.id,
          cancelledAt: new Date(),
          cancelReason: reason,
        },
      });
      if (wasReceived)
        await this.moveItems(
          tx,
          p,
          p.items.map((i) => ({ ...i, delta: -(i.receivedQuantity ?? 0) })),
          (i) => ({
            type: MovementType.PURCHASE_CANCEL,
            pieces: -i.delta,
            reason: `COMPRA ${purchaseNumber(p.number)} ANULADA`,
            note: reason,
            userId: actor.id,
          }),
        );
      return { ...p, wasReceived };
    }, TX_OPTIONS);
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PURCHASE_CANCELLED,
      entity: 'Purchase',
      entityId: id,
      details: {
        target: purchaseNumber(purchase.number),
        supplier: purchase.supplier.name,
        location: purchase.location.name,
        reason,
        stockReverted: purchase.wasReceived,
      },
    });
    return this.findOne(actor, id);
  }

  // ───────────────────────────── Costo del producto ─────────────────────────────

  /** Costo actual y el que quedaría con esta compra, por presentación */
  async costChanges(
    actor: AuthUser,
    id: string,
    db: PrismaService | Tx = this.prisma,
  ) {
    const p = await this.load(db, actor, id);
    if (p.status !== PurchaseStatus.RECEIVED)
      throw new BadRequestException(
        'El costo se actualiza cuando la compra ya fue recibida',
      );
    const lines = new Map<string, { base: number; subtotal: number }[]>();
    const missing = new Set<string>();
    for (const i of p.items) {
      if (i.subtotal === null) missing.add(i.productId);
      else
        lines.set(i.productId, [
          ...(lines.get(i.productId) ?? []),
          { base: i.receivedQuantity ?? 0, subtotal: cents(i.subtotal) },
        ]);
    }
    const presentations = await db.productPresentation.findMany({
      where: { productId: { in: [...lines.keys()] }, isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    const products = new Map(p.items.map((i) => [i.productId, i.product]));
    return [...products.values()]
      .filter((x) => !missing.has(x.id) && lines.has(x.id))
      .map((product) => ({
        product: { id: product.id, code: product.code, name: product.name },
        presentations: presentations
          .filter((x) => x.productId === product.id)
          .flatMap((x) => {
            const units = presentationUnits(x, product);
            const next = units ? costFor(lines.get(product.id)!, units) : null;
            if (next === null) return [];
            const before = x.costPrice?.toFixed(2) ?? null;
            const after = amount(next);
            return [
              {
                id: x.id,
                name: x.name,
                units,
                before,
                after,
                changes: before !== after,
              },
            ];
          }),
      }))
      .filter((x) => x.presentations.length > 0);
  }

  /** Aplica el costo de esta compra a los productos elegidos */
  async applyCosts(
    actor: AuthUser,
    id: string,
    dto: ApplyCostsDto,
    ctx: RequestContext,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      const p = await this.lockAndLoad(tx, actor, id);
      const chosen = (await this.costChanges(actor, id, tx)).filter((c) =>
        dto.productIds.includes(c.product.id),
      );
      if (chosen.length !== new Set(dto.productIds).size)
        throw new BadRequestException(
          'Uno de los productos no tiene costo en esta compra',
        );
      const rows = chosen.flatMap((c) =>
        c.presentations
          .filter((x) => x.changes)
          .map((x) => ({ ...x, product: c.product })),
      );
      for (const r of rows)
        await tx.productPresentation.update({
          where: { id: r.id },
          data: { costPrice: r.after },
        });
      await tx.priceHistory.createMany({
        data: rows.map((r) => ({
          productId: r.product.id,
          presentation: r.name,
          field: 'COSTO',
          oldValue: r.before,
          newValue: r.after,
          userId: actor.id,
        })),
      });
      return { number: p.number, rows };
    }, TX_OPTIONS);
    if (result.rows.length)
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.PRODUCT_COST_UPDATED,
        entity: 'Purchase',
        entityId: id,
        details: {
          target: purchaseNumber(result.number),
          items: result.rows.map(
            (r) =>
              `${r.product.code} ${r.name}: ${r.before ?? 'sin costo'} → ${r.after}`,
          ),
        },
      });
    return { updated: result.rows.length };
  }

  // ───────────────────────────── Utilidades ─────────────────────────────

  private subtotalOf(i: {
    quantity: number;
    unitsPer: number;
    receivedQuantity: number | null;
    unitCost: Prisma.Decimal | null;
  }) {
    if (i.unitCost === null) return null;
    const base = i.receivedQuantity ?? i.quantity * i.unitsPer;
    return decimal(lineCents(base, cents(i.unitCost), i.unitsPer));
  }

  /** null si falta algún costo: un total incompleto se leería como la deuda real */
  private totalOf(items: { subtotal: Prisma.Decimal | null }[]) {
    if (items.some((i) => i.subtotal === null)) return null;
    const total = items.reduce((s, i) => s + cents(i.subtotal!), 0);
    if (total > 999_999_999_999)
      throw new BadRequestException(
        'El total de la compra es demasiado grande',
      );
    return decimal(total);
  }

  private async saveAmounts(
    tx: Tx,
    id: string,
    items: {
      id: string;
      unitCost: Prisma.Decimal | null;
      subtotal: Prisma.Decimal | null;
      receivedQuantity: number | null;
    }[],
    total: Prisma.Decimal | null,
  ) {
    // Una sola consulta: con 300 productos, una por línea tardaría demasiado
    const rows = JSON.stringify(
      items.map((i) => ({
        id: i.id,
        cost: i.unitCost?.toFixed(2) ?? null,
        subtotal: i.subtotal?.toFixed(2) ?? null,
        received: i.receivedQuantity,
      })),
    );
    await tx.$executeRaw`
      UPDATE "purchase_items" t
      SET "unit_cost" = v.cost, "subtotal" = v.subtotal, "received_quantity" = v.received
      FROM jsonb_to_recordset(${rows}::jsonb)
        AS v(id uuid, cost numeric, subtotal numeric, received int)
      WHERE t."id" = v.id`;
    await tx.purchase.update({ where: { id }, data: { total } });
  }

  private describe(p: DbPurchase) {
    return p.items.map((i) => `${i.quantity} ${i.unit} ${i.product.code}`);
  }

  private auditReceived(actor: AuthUser, ctx: RequestContext, p: DbPurchase) {
    return this.audit.logFor(actor, ctx, {
      action: AuditAction.PURCHASE_RECEIVED,
      entity: 'Purchase',
      entityId: p.id,
      details: {
        target: purchaseNumber(p.number),
        supplier: p.supplier.name,
        location: p.location.name,
        hasDifferences: p.hasDifferences,
        items: p.items.map(
          (i) =>
            `${i.product.code}: llegó ${i.receivedQuantity} de ${i.quantity * i.unitsPer}`,
        ),
        note: p.receiveNote,
      },
    });
  }

  private assertNotCancelled(p: DbPurchase) {
    if (p.status === PurchaseStatus.CANCELLED)
      throw new ConflictException('Esta compra está anulada');
  }

  private assertNotFuture(date: string) {
    if (date > boliviaToday())
      throw new BadRequestException('La fecha no puede ser futura');
  }
}
